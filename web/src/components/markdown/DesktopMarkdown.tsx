import { memo, use, useId, useMemo, useRef, type ReactNode } from "react";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import Markdown, { type Components } from "react-markdown";
import { toString } from "hast-util-to-string";
import { CircleAlert, Info, Lightbulb, OctagonAlert, TriangleAlert } from "lucide-react";
import { looksLikePath } from "../chatParts";
import type { MessageKind } from "./ChatMarkdown";
import { CodeFence, CopyButton } from "./MarkdownTools";
import { markdownOptions } from "./markup";
import "@fontsource-variable/inter";
import "./markdown.css";

const alerts = {
  note: Info, tip: Lightbulb, important: CircleAlert, warning: TriangleAlert, caution: OctagonAlert,
};

function Table({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null);
  return (
    <div className="md-table">
      <div className="md-scroll"><table ref={ref}>{children}</table></div>
      <div className="md-actions">
        <CopyButton label="Copy table" getText={() => ref.current?.innerText ?? ""} />
      </div>
    </div>
  );
}

export interface DesktopProps {
  children: string;
  components?: Partial<MarkdownComponents>;
  kind: MessageKind;
  streaming?: boolean;
  math: boolean;
  preview?: boolean;
}

let mathPlugins: Promise<typeof import("./math")> | undefined;

const DesktopMarkdown = memo(function DesktopMarkdown({
  children, components, kind, streaming, math, preview,
}: DesktopProps) {
  const prefix = "md-" + useId() + "-";
  const mathSupport = math ? use(mathPlugins ??= import("./math")) : null;
  const renderers = useMemo<Components>(() => {
    const { link: Link, image: Image, inlineCode: Inline } = components ?? {};
    return {
      table: Table,
      a({ node, children, href, ...props }) {
        if (!href) return <>{children}</>;
        if (href.startsWith("#")) {
          return <a {...props} href={href} onClick={(event) => {
            event.preventDefault();
            document.getElementById(href.slice(1))?.scrollIntoView({ block: "nearest" });
          }}>{children}</a>;
        }
        if (Link) return <Link href={href}>{children}</Link>;
        return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
      },
      img({ src, alt }) {
        if (typeof src !== "string" || !src) return <>{alt}</>;
        return Image ? <Image src={src} alt={alt ?? ""} /> : <img src={src} alt={alt ?? ""} loading="lazy" />;
      },
      blockquote({ node, children }) {
        const name = String(node?.properties.dataAlert ?? "");
        const Icon = alerts[name as keyof typeof alerts];
        if (!Icon) return <blockquote>{children}</blockquote>;
        return (
          <div role="note" data-alert={name}>
            <p className="md-alert-label"><Icon size={14} />{name[0].toUpperCase() + name.slice(1)}</p>
            {children}
          </div>
        );
      },
      code({ children }) {
        return Inline && typeof children === "string" && looksLikePath(children)
          ? <Inline>{children}</Inline>
          : <code>{children}</code>;
      },
      pre({ node }) {
        if (!node) return null;
        const child = node.children[0];
        const classes = child?.type === "element" ? child.properties.className : [];
        const language = /(?:^|\s)language-(\S+)/.exec(Array.isArray(classes) ? classes.join(" ") : "")?.[1] ?? "";
        return (
          <CodeFence code={toString(node).replace(/\n$/, "")} language={language.toLowerCase()}
            streaming={streaming} allowPreview={!preview && kind === "assistant"}
            renderPreview={(text) => (
              <DesktopMarkdown components={components} kind={kind} math={math} preview>{text}</DesktopMarkdown>
            )} />
        );
      },
    };
  }, [components, kind, streaming, preview, math]);
  return (
    <div className="jord-markdown" data-kind={kind}>
      <Markdown
        {...markdownOptions(children, kind, prefix, mathSupport, Boolean(components?.inlineCode && components.link))}
        components={renderers}
      >{children}</Markdown>
    </div>
  );
});

export default DesktopMarkdown;
