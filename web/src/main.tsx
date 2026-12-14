import { StrictMode, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { JordMascot } from "./components/JordMascot";

function PairedApp() {
  const [paired, setPaired] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const reset = () => setPaired(false);
    const abort = new AbortController();
    window.addEventListener("unpaired", reset);
    fetch("/api/device", { cache: "no-store", signal: abort.signal })
      .then(r => setPaired(r.ok))
      .catch(() => { if (!abort.signal.aborted) reset(); });
    return () => {
      abort.abort();
      window.removeEventListener("unpaired", reset);
    };
  }, []);
  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get("code");
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/pair", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({code}),
      });
      if (response.ok) setPaired(true);
      else setError("Check the code or run ./jord pair for a new one.");
    } catch { setError("Couldn’t connect to the bridge."); }
    finally { setBusy(false); }
  }
  if (paired === null) return null;
  if (paired) return <App />;
  return (
    <main className="jord-pair">
      <form onSubmit={pair}>
        <JordMascot size={84} mode={busy ? "thinking" : "idle"} />
        <h1>Connect your Hermes</h1>
        <p>Run <code>./jord pair</code> on your bridge and enter the one-time code here.</p>
        <small>{location.host}</small>
        <input name="code" aria-label="Pairing code" type="password" placeholder="Pairing code" autoComplete="one-time-code" required />
        <button disabled={busy}>Pair this device</button>
        <p role="alert">{error}</p>
      </form>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><PairedApp /></StrictMode>);
