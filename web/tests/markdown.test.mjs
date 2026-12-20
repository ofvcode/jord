// From web/ run npm exec --yes --package=node@22.22.1 -- node --experimental-strip-types --test tests/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { markdownOptions } from "../src/components/markdown/markup.ts";

function render(source, kind = "assistant", prefix = "message-") {
  return renderToStaticMarkup(createElement(Markdown, markdownOptions(source, kind, prefix), source));
}

test("soft breaks flow in answers and stay visible in prompts and thoughts", () => {
  assert.equal(render("one\ntwo"), "<p>one\ntwo</p>");
  for (const kind of ["user", "thought"]) assert.match(render("one\ntwo", kind), /one<br\/>\ntwo/);
  assert.match(render("one  \ntwo"), /one<br\/>\ntwo/);
  assert.match(render("one\n\ntwo"), /<p>one<\/p>\n<p>two<\/p>/);
});

test("heading anchors and footnote references stay within their own message", () => {
  for (const prefix of ["first-", "second-"]) {
    const html = render("# Intro\n\n# Intro\n\n[Intro](#intro) [^1]\n\n[^1]: note", "assistant", prefix);
    assert.ok(html.includes(`id="${prefix}intro" aria-level="4"`));
    assert.ok(html.includes(`id="${prefix}intro-1"`));
    for (const anchor of ["intro", "fn-1", "fnref-1"]) {
      assert.ok(html.includes(`href="#${prefix}${anchor}"`));
      assert.ok(html.includes(`id="${prefix}${anchor}"`));
    }
  }
});

test("GFM alignment, task states, strikethrough and nested lists survive sanitation", () => {
  const html = render("| Item | Qty |\n| :--- | ---: |\n| Pen | 12 |\n\n- [x] ~~done~~\n- [ ] later\n  - child");
  assert.match(html, /<th style="text-align:right">Qty/);
  assert.match(html, /<td style="text-align:right">12/);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 2);
  assert.equal((html.match(/checked=""/g) ?? []).length, 1);
  assert.match(html, /<del>done<\/del>/);
  assert.match(html, /later\n<ul>\n<li>child/);
});

test("alerts consume only the initial marker and keep their formatted content", () => {
  for (const name of ["note", "tip", "important", "warning", "caution"]) {
    const html = render(`> [!${name.toUpperCase()}]\n> **Details**`);
    assert.ok(html.includes(`data-alert="${name}"`));
    assert.match(html, /<strong>Details<\/strong>/);
    assert.doesNotMatch(html, /\[!/);
  }
  assert.match(render("> Regular [!NOTE]"), /Regular \[!NOTE\]/);
});

test("assistant HTML is sanitized, prompt HTML is literal and fenced code stays source", () => {
  const html = render('<kbd onclick="bad()">Ctrl</kbd> [broken](javascript:bad)\n\n<script>bad()</script>');
  assert.match(html, /<kbd>Ctrl<\/kbd>/);
  assert.doesNotMatch(html, /onclick|javascript:|<script/);
  assert.match(render("<kbd>Ctrl</kbd>", "user"), /&lt;kbd&gt;Ctrl&lt;\/kbd&gt;/);
  assert.match(render("```markdown\n# Title\n```"), /<pre><code class="language-markdown"># Title/);
  assert.match(render("Use $x^2$"), /\$x\^2\$/);
});
