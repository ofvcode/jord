import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, CodeXml, Copy, Eye, FileCode2, WrapText, X, type LucideIcon } from "lucide-react";
import type { highlight } from "./highlight";

function Tool({ icon: Icon, label, onClick, pressed }: {
  icon: LucideIcon; label: string; onClick: () => void; pressed?: boolean;
}) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      <Icon size={14} aria-hidden />
    </button>
  );
}

export function CopyButton({ label, getText }: { label: string; getText: () => string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText());
      setStatus("Copied");
    } catch { setStatus("Copy failed"); }
  };
  return <Tool icon={status === "Copied" ? Check : Copy} label={status || label} onClick={copy} />;
}

type Tokens = Awaited<ReturnType<typeof highlight>>;
function Source({ code, language, streaming }: { code: string; language: string; streaming?: boolean }) {
  const [result, setResult] = useState<{ code: string; lang: string; tokens: Tokens }>();
  const lang = language === "patch" ? "diff" : language;
  useEffect(() => {
    if (!lang || /^(plain|text|plaintext|txt|mermaid)$/.test(lang) || code.length > 100_000) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      import("./highlight").then(({ highlight }) => highlight(code, lang)).then((tokens) => {
        if (!cancelled) setResult({ code, lang, tokens });
      }).catch(() => { /* Leave the plain source visible. */ });
    }, streaming ? 160 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [code, lang, streaming]);
  const lines = result?.code === code && result.lang === lang ? result.tokens : null;
  return (
    <pre tabIndex={0}><code>{lines ? lines.map((line, i) => (
      <Fragment key={i}>{i > 0 && "\n"}{line.map(({ content, htmlStyle }, j) => (
        <span key={j} style={htmlStyle as CSSProperties}>
          {content}
        </span>
      ))}</Fragment>
    )) : code}</code></pre>
  );
}

export function CodeFence({ code, language, streaming, allowPreview, renderPreview }: {
  code: string; language: string; streaming?: boolean; allowPreview: boolean; renderPreview: (text: string) => ReactNode;
}) {
  const [wrap, setWrap] = useState(true);
  const [preview, setPreview] = useState(false);
  const [image, setImage] = useState<{ code: string; url: { dark: string; light: string } }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const mermaid = language === "mermaid";
  useEffect(() => {
    if (!mermaid || streaming || code.length > 50_000) return;
    let cancelled = false;
    import("./diagram").then(({ diagram }) => diagram(code)).then((url) => {
      if (!cancelled) setImage({ code, url });
    }).catch(() => { /* Invalid diagrams stay readable as source. */ });
    return () => { cancelled = true; };
  }, [mermaid, code, streaming]);
  const url = mermaid && image?.code === code ? image.url : null;
  const markdown = allowPreview && /^(md|markdown|mdx)$/.test(language);
  const rendered = url ? !preview : markdown && preview;
  const diagramImage = url && (
    <>
      <img className="md-diagram-dark" src={url.dark} alt="Mermaid diagram" />
      <img className="md-diagram-light" src={url.light} alt="Mermaid diagram" />
    </>
  );
  return (
    <div className="md-fence" dir="ltr" data-language={language} data-wrap={wrap} data-diagram={url && rendered ? "" : undefined}>
      <div className="md-toolbar">
        {!(url && rendered) && <span title={language || "Text"} aria-label={`Language: ${language || "text"}`}><FileCode2 size={14} /></span>}
        <div className="md-actions" role="toolbar" aria-label="Code block actions">
          {!rendered && <Tool label={wrap ? "Disable line wrap" : "Enable line wrap"} icon={WrapText} pressed={wrap} onClick={() => setWrap(!wrap)} />}
          {(markdown || url) && (
            <Tool label={rendered ? "Show code" : url ? "Show diagram" : "Show rendered markdown"}
              icon={rendered ? CodeXml : Eye} onClick={() => setPreview(!preview)} />
          )}
          <CopyButton label="Copy code" getText={() => code} />
        </div>
      </div>
      {rendered ? (
        url ? (
          <button type="button" className="md-diagram" aria-label="Expand diagram" onClick={() => dialog.current?.showModal()}>
            {diagramImage}
          </button>
        ) : <div className="md-preview">{renderPreview(code)}</div>
      ) : (
        <Source code={code} language={language} streaming={streaming} />
      )}
      {url && (
        <dialog ref={dialog} aria-label="Expanded diagram" onClick={() => dialog.current?.close()}>
          <div className="md-actions"><Tool label="Close diagram" icon={X} onClick={() => dialog.current?.close()} /></div>
          {diagramImage}
        </dialog>
      )}
    </div>
  );
}
