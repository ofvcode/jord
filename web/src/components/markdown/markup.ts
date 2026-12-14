import { defaultUrlTransform, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeRaw from "rehype-raw";
import GithubSlugger from "github-slugger";
import type { Root } from "hast";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

// Keep each message's headings and footnotes independent, even when several
// turns use the same [^1] reference. Only the existing file chip accepts file:.
function schema(prefix: string) {
  return {
    ...defaultSchema,
    clobberPrefix: prefix,
    attributes: {
      ...defaultSchema.attributes,
      code: [["className", /^language-./, "math-inline", "math-display"]],
    },
    protocols: {
      ...defaultSchema.protocols,
      href: [...(defaultSchema.protocols?.href ?? []), "file"],
    },
  };
}

function escapeHtml() {
  return (tree: Root) => {
    visit(tree, "raw", (node, index, parent) => {
      if (parent && index !== undefined) parent.children[index] = { type: "text", value: node.value };
    });
  };
}

function formatBlocks(prefix: string) {
  return (tree: Root) => {
    const slugs = new GithubSlugger();
    visit(tree, "element", (node) => {
      const { tagName, properties, children } = node;
      if (/^h[1-6]$/.test(tagName)) {
        properties.id ??= prefix + slugs.slug(toString(node));
        properties.ariaLevel = Math.min(Number(tagName[1]) + 3, 6);
      }
      if (tagName === "a" && typeof properties.href === "string" && properties.href.startsWith("#")) {
        properties.href = "#" + prefix + properties.href.slice(1);
      }
      if (tagName === "ol") {
        const start = Number(properties.start ?? 1);
        const count = children.filter((child) => child.type === "element" && child.tagName === "li").length;
        const digits = Math.max(String(start).length, String(start + count - 1).length);
        if (digits > 1) properties.style = `--list-gutter: ${digits + 1.5}ch`;
      }
      if (tagName !== "blockquote") return;
      const first = children.find((child) => child.type === "element");
      if (first?.tagName !== "p") return;
      const marker = first.children[0];
      if (marker?.type !== "text") return;
      const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i.exec(marker.value);
      if (!match) return;
      properties.dataAlert = match[1].toLowerCase();
      marker.value = marker.value.slice(match[0].length);
      if (!marker.value) {
        first.children.shift();
        if (first.children[0]?.type === "element" && first.children[0].tagName === "br") {
          first.children.shift();
        }
        if (!first.children.length) children.splice(children.indexOf(first), 1);
      }
    });
  };
}

export function markdownOptions(
  children: string,
  kind: "user" | "assistant" | "thought",
  prefix: string,
  mathSupport: typeof import("./math") | null = null,
  fileLinks = false,
): Options {
  const preserveLines = kind !== "assistant" || /^★ Insight(?:\s|─)/m.test(children);
  const remarkPlugins: Options["remarkPlugins"] = [remarkGfm];
  if (mathSupport) remarkPlugins.push(mathSupport.remarkMath);
  if (preserveLines) remarkPlugins.push(remarkBreaks);
  const rehypePlugins: Options["rehypePlugins"] = [
    kind === "user" ? escapeHtml : rehypeRaw,
    [rehypeSanitize, schema(prefix)],
    [formatBlocks, prefix],
  ];
  if (mathSupport) rehypePlugins.push([mathSupport.rehypeKatex, { trust: false, maxSize: 50 }]);
  return {
    remarkPlugins,
    remarkRehypeOptions: { clobberPrefix: "" },
    rehypePlugins,
    urlTransform: (url, key) =>
      key === "href" && fileLinks && /^file:\/\//i.test(url) ? url : defaultUrlTransform(url),
  };
}
