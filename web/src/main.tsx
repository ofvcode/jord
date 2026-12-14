import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  LogOut,
  Menu,
  Moon,
  Paperclip,
  Square,
  SquarePen,
  Sun,
  X,
} from "lucide-react";
import { JordMascot, type MascotMode } from "./components/JordMascot";
import Markdown from "./components/markdown/DesktopMarkdown";
import "@fontsource-variable/inter";
import "./style.css";

type Chat = { id: string; title: string; model?: string; isRunning?: boolean };
type Line = { id: string; role: string; content: string };
type Option = { id: string; name: string };
type Approval = {
  id: string;
  params: { description: string; command: string };
};
const problem = (e: unknown) =>
  e instanceof Error ? e.message : "Connection lost";
async function api<T>(path: string, body?: object): Promise<T> {
  const upload = body instanceof FormData;
  const res = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    headers: body && !upload ? { "Content-Type": "application/json" } : {},
    body: upload ? body : JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
  });
  if (res.status === 401 && path !== "pair") {
    window.dispatchEvent(new Event("unpaired"));
    throw Error("Pair this device again.");
  }
  if (!res.ok) throw Error((await res.text()).slice(0, 170));
  return res.json();
}
function App() {
  const [paired, setPaired] = useState<boolean | null>(null);
  const [dark, setDark] = useState(() => localStorage.theme !== "light");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const reset = () => {
      setPaired(false);
      setCode("");
      setError("");
    };
    window.addEventListener("unpaired", reset);
    api("chats")
      .then(() => setPaired(true))
      .catch(() => setPaired(false));
    return () => window.removeEventListener("unpaired", reset);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.theme = dark
      ? "dark"
      : "light";
  }, [dark]);
  async function pair(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("pair", { code });
      setCode("");
      setPaired(true);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  if (paired === null) return null;
  if (!paired)
    return (
      <main className="pair">
        <form onSubmit={pair}>
          <JordMascot size={90} mode={busy ? "thinking" : "idle"} />
          <h1>Connect your Hermes</h1>
          <p>
            Run <code>./jord pair</code> on your bridge and enter the one-time
            code here.
          </p>
          <small>{location.host}</small>
          <input
            aria-label="Pairing code"
            type="password"
            placeholder="Pairing code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="one-time-code"
            required
          />
          <button className="primary" disabled={busy || !code}>
            {busy ? "Connecting…" : "Pair this device"}
          </button>
          <div role="alert">{error}</div>
        </form>
      </main>
    );
  return (
    <Home
      dark={dark}
      toggle={() => setDark(!dark)}
      leave={() => setPaired(false)}
    />
  );
}
function Home({
  dark,
  toggle,
  leave,
}: {
  dark: boolean;
  toggle: () => void;
  leave: () => void;
}) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [selected, select] = useState("");
  const [id, setId] = useState("");
  const [menu, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    try {
      const data = await api<{ chats: Chat[]; device: string }>("chats");
      setChats(data.chats);
      setId(data.device);
    } catch (e) {
      setError(problem(e));
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 9000);
    return () => clearInterval(timer);
  }, []);
  async function create() {
    setBusy(true);
    show(false);
    setError("");
    try {
      const chat = await api<Chat>("chats", {});
      setChats((prev) => [chat, ...prev.filter((v) => v.id !== chat.id)]);
      select(chat.id);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  }
  const chat = chats.find((c) => c.id === selected);
  return (
    <div className="app">
      {menu && (
        <button
          className="veil"
          aria-label="Close menu"
          onClick={() => show(false)}
        />
      )}
      <aside className={menu ? "open" : ""}>
        <div className="brand">
          <JordMascot size={35} still /> Jord
        </div>
        <button onClick={create} disabled={busy} className="new">
          <SquarePen />
          {busy ? "Opening Hermes…" : "New chat"}
        </button>
        <small>Conversations</small>
        <nav>
          {chats.map((c) => (
            <button
              key={c.id}
              className={selected === c.id ? "selected" : ""}
              onClick={() => {
                show(false);
                select(c.id);
              }}
            >
              <span>{c.title}</span>
              {c.isRunning && <i />}
            </button>
          ))}
        </nav>
        <footer>
          <button onClick={toggle}>
            {dark ? <Sun /> : <Moon />}
            {dark ? "Light" : "Dark"} mode
          </button>
          <button
            onClick={async () => {
              try {
                await api("logout", {});
                leave();
              } catch (e) {
                setError(problem(e));
              }
            }}
          >
            <LogOut />
            Disconnect
          </button>
          <small title={location.host}>Device {id}</small>
        </footer>
      </aside>
      <main>
        <button
          aria-label="Conversations"
          className="mobile"
          onClick={() => show(true)}
        >
          <Menu />
        </button>
        {error && (
          <button role="alert" onClick={() => setError("")}>
            {error} <X />
          </button>
        )}
        {chat ? (
          <Conversation key={chat.id} chat={chat} refresh={refresh} />
        ) : (
          <div className="welcome">
            <JordMascot size={102} mode={busy ? "thinking" : "idle"} />
            <h1>{busy ? "Opening Hermes…" : "What’s on your mind?"}</h1>
            <button className="primary" disabled={busy} onClick={create}>
              <SquarePen />
              New chat
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
function Conversation({
  chat,
  refresh,
}: {
  chat: Chat;
  refresh: () => Promise<void>;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [live, setLive] = useState<string | null>(null);
  const [mode, setMode] = useState<MascotMode>("idle");
  const [status, setStatus] = useState("");
  const [draft, setDraft] = useState("");
  const [models, setModels] = useState<Option[]>([]);
  const [model, setModel] = useState(chat.model || "");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<Option[]>([]);
  const [approval, setApproval] = useState<Approval>();
  const [copied, copy] = useState("");
  const socket = useRef<WebSocket | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const key = chat.id;
  useEffect(() => {
    let disposed = false,
      retry = 0,
      generation = 0;
    api<{ models: Option[] }>("models?sessionId=" + key)
      .then((d) => setModels(d.models))
      .catch((e) => setError(problem(e)));
    function connect() {
      const ws = new WebSocket(
        location.origin.replace(/^http/, "ws") + "/api/ws/chat/" + key,
      );
      socket.current = ws;
      const current = ++generation;
      let sequence = Promise.resolve();
      ws.onmessage = (event) => {
        sequence = sequence
          .then(async () => {
            if (disposed || current !== generation) return;
            const msg = JSON.parse(event.data);
            switch (msg.type) {
              case "run_state": {
                const history = await api<{ messages: Line[] }>(
                  "chats/" + key + "/messages",
                );
                if (disposed || current !== generation || ws.readyState !== 1)
                  return;
                setLines(history.messages);
                setReady(true);
                setLive(msg.running ? msg.content : null);
                setMode(msg.running ? "thinking" : "idle");
                setStatus(msg.running ? "Thinking…" : "");
                const inbox = await api<{
                  items: { sessionId: string; request: Approval }[];
                }>("inbox");
                setApproval(
                  inbox.items.find((i) => i.sessionId === key)?.request,
                );
                break;
              }
              case "turn_start":
                setLines((p) => [
                  ...p.filter((l) => l.id !== msg.userMessage.id),
                  msg.userMessage,
                ]);
                setLive("");
                setMode("thinking");
                setStatus("Thinking…");
                void refresh();
                break;
              case "tool_start":
                setStatus(msg.title || "Working…");
                setMode("execute");
                break;
              case "delta":
                setMode("edit");
                setStatus("Writing…");
                setLive((p) => (p ?? "") + msg.text);
                break;
              case "server_request":
                setApproval(msg.request);
                break;
              case "server_request_ack":
                setApproval(undefined);
                break;
              case "error":
              case "done":
              case "cancelled": {
                const history = await api<{ messages: Line[] }>(
                  "chats/" + key + "/messages",
                );
                setLines(history.messages);
                setApproval(undefined);
                setLive(null);
                setStatus("");
                setMode("idle");
                if (msg.message) setError(msg.message);
                void refresh();
                break;
              }
              case "notice":
                setLive(null);
                setStatus("");
                setError(msg.text);
            }
          })
          .catch((e) => {
            setError(problem(e));
            ws.close();
          });
      };
      ws.onclose = () => {
        if (!disposed) {
          setReady(false);
          setApproval(undefined);
          void refresh();
          retry = window.setTimeout(connect, 2200);
        }
      };
    }
    connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [key]);
  useEffect(() => {
    if (follow.current) end.current?.scrollIntoView();
  }, [lines, live, approval]);
  const running = live !== null;
  function send() {
    if (
      !ready ||
      busy ||
      running ||
      (!draft.trim() && !files.length) ||
      socket.current?.readyState !== 1
    )
      return;
    socket.current.send(
      JSON.stringify({ type: "prompt", text: draft, attachments: files }),
    );
    follow.current = true;
    setDraft("");
    setFiles([]);
    setError("");
    setLive("");
    setStatus("Sending…");
    input.current?.focus();
  }
  async function answer(choice: string) {
    try {
      await api("inbox/respond", {
        sessionId: key,
        id: approval?.id,
        result: { choice },
      });
      setApproval(undefined);
    } catch (e) {
      setError(problem(e));
    }
  }
  return (
    <>
      <header>
        <JordMascot mode={mode} size={32} />
        <strong>{chat.title}</strong>
        <span>{!ready ? "Connecting…" : status}</span>
      </header>
      <section
        onScroll={(e) => {
          const s = e.currentTarget;
          follow.current = s.scrollHeight - s.clientHeight - s.scrollTop < 120;
        }}
      >
        <div className="paper">
          {!lines.length && !running && (
            <div className="welcome">
              <JordMascot size={80} />
              <h1>What’s on your mind?</h1>
            </div>
          )}
          {lines.map((line) =>
            line.role === "user" ? (
              <div className="bubble" key={line.id}>
                {line.content}
              </div>
            ) : (
              <article key={line.id}>
                <Markdown kind="assistant" math={false}>
                  {line.content}
                </Markdown>
                <button
                  title="Copy reply"
                  onClick={async () => {
                    await navigator.clipboard.writeText(line.content);
                    copy(line.id);
                    setTimeout(() => copy(""), 1600);
                  }}
                >
                  {copied === line.id ? <Check /> : <Copy />}
                </button>
              </article>
            ),
          )}
          {running && (
            <article>
              {live ? (
                <Markdown kind="assistant" math={false} streaming>
                  {live}
                </Markdown>
              ) : (
                <p>{status}</p>
              )}
            </article>
          )}
          <div ref={end} />
        </div>
      </section>
      <div className="dock">
        {error && (
          <button role="alert" onClick={() => setError("")}>
            {error}
            <X />
          </button>
        )}
        {approval && (
          <div className="review">
            <strong>{approval.params.description}</strong>
            <pre>{approval.params.command}</pre>
            <button onClick={() => answer("deny")}>Deny</button>
            <button className="primary" onClick={() => answer("allow_once")}>
              Allow once
            </button>
          </div>
        )}
        <div className="composer">
          {files.map((f) => (
            <button
              key={f.id}
              onClick={() =>
                setFiles((prev) => prev.filter((x) => x.id !== f.id))
              }
            >
              {f.name}
              <X />
            </button>
          ))}
          <textarea
            ref={input}
            rows={2}
            maxLength={100000}
            placeholder="Message Jord…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !matchMedia("(pointer:coarse)").matches
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="controls">
            <label title="Attach text or image" className="attach">
              <Paperclip />
              <input
                type="file"
                disabled={busy || files.length >= 4}
                aria-label="Attach file"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setBusy(true);
                  const form = new FormData();
                  form.append("file", file);
                  try {
                    const f = await api<Option>("uploads", form);
                    setFiles((prev) => [...prev, f]);
                  } catch (e) {
                    setError(problem(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
            </label>
            <label className="models">
              <select
                aria-label="Model"
                value={model}
                disabled={running || busy || !models.length}
                onChange={async (e) => {
                  const modelId = e.target.value;
                  setBusy(true);
                  try {
                    await api("models/select", { modelId, sessionId: key });
                    setModel(modelId);
                    void refresh();
                  } catch (e) {
                    setError(problem(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {!models.some((m) => m.id === model) && (
                  <option value={model}>{model || "Default model"}</option>
                )}
                {models.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </label>
            {running ? (
              <button
                aria-label="Stop"
                className="primary"
                onClick={() =>
                  socket.current?.send(JSON.stringify({ type: "cancel" }))
                }
              >
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button
                aria-label="Send"
                className="primary"
                disabled={!ready || busy || (!draft.trim() && !files.length)}
                onClick={send}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
