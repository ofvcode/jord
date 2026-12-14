import { useEffect, useRef, useState } from "react";
import { Check, Eye, EyeOff, HelpCircle, KeyRound, Lock, ShieldCheck, Terminal, X } from "lucide-react";
import type { ClarifyQuestionItem, GatewayServerRequest } from "../types";
import { SiteLink } from "./SiteLink";

interface PromptCardProps {
  request: GatewayServerRequest;
  onRespond: (requestId: string, result: Record<string, unknown>) => void;
}

export function PromptCard({ request, onRespond }: PromptCardProps) {
  const { id, method, params } = request;
  const [value, setValue] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Clarify state: qid -> selected string[] (for multi) or [single], plus custom text per qid
  const [selections, setSelections] = useState<Record<string, string[]>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});

  const primaryInputRef = useRef<HTMLInputElement | null>(null);
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setValue("");
    setIdentifier("");
    setShowSecret(false);
    setSubmitting(false);
    setSelections({});
    setCustomInputs({});
    const raf = window.requestAnimationFrame(() => {
      if (primaryInputRef.current) primaryInputRef.current.focus();
      else primaryButtonRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [id]);

  const submit = (result: Record<string, unknown>) => {
    if (submitting) return;
    setSubmitting(true);
    onRespond(id, result);
  };

  if (method === "secret") {
    const envVar = String(params.env_var || "SECRET");
    const promptText = String(params.prompt || `Enter value for ${envVar}`);
    const meta = (params.metadata && typeof params.metadata === "object"
      ? (params.metadata as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const urlHint = typeof meta.url === "string" && meta.url ? meta.url : null;

    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!value.trim()) return;
          submit({ value: value.trim() });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ value: "" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <KeyRound size={14} className="jord-prompt-icon" />
            <span>Secret required</span>
            <code className="jord-prompt-env">{envVar}</code>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Skip secret"
            onClick={() => submit({ value: "" })}
          >
            <X size={14} />
          </button>
        </div>
        <p className="jord-prompt-desc">
          {promptText}
          {urlHint ? (
            <>
              {" "}
              <SiteLink href={urlHint}>Get key</SiteLink>
            </>
          ) : null}
        </p>
        <div className="jord-prompt-input-row">
          <div className="jord-prompt-field-wrap">
            <input
              ref={primaryInputRef}
              type={showSecret ? "text" : "password"}
              className="jord-prompt-input"
              placeholder={`Paste ${envVar}…`}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <button
              type="button"
              className="jord-prompt-eye"
              aria-label={showSecret ? "Hide value" : "Show value"}
              onClick={() => setShowSecret((s) => !s)}
            >
              {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <button
            type="button"
            className="jord-prompt-btn is-ghost"
            onClick={() => submit({ value: "" })}
            disabled={submitting}
          >
            Skip
          </button>
          <button
            type="submit"
            className="jord-prompt-btn is-primary"
            disabled={submitting || !value.trim()}
          >
            Save
          </button>
        </div>
        <div className="jord-prompt-footnote">Saved securely to ~/.hermes/.env · never shown to the model</div>
      </form>
    );
  }

  if (method === "sudo") {
    const command = String(params.command || "");
    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!value) return;
          submit({ value });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ value: "" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <Lock size={14} className="jord-prompt-icon" />
            <span>Sudo password required</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Cancel sudo"
            onClick={() => submit({ value: "" })}
          >
            <X size={14} />
          </button>
        </div>
        {command ? <code className="jord-prompt-cmd">{command}</code> : null}
        <div className="jord-prompt-input-row">
          <div className="jord-prompt-field-wrap">
            <input
              ref={primaryInputRef}
              type={showSecret ? "text" : "password"}
              className="jord-prompt-input"
              placeholder="System password…"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <button
              type="button"
              className="jord-prompt-eye"
              aria-label={showSecret ? "Hide password" : "Show password"}
              onClick={() => setShowSecret((s) => !s)}
            >
              {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <button
            type="button"
            className="jord-prompt-btn is-ghost"
            onClick={() => submit({ value: "" })}
            disabled={submitting}
          >
            Cancel
          </button>
          <button type="submit" className="jord-prompt-btn is-primary" disabled={submitting || !value}>
            Authenticate
          </button>
        </div>
        <div className="jord-prompt-footnote">Used once for this command · never logged or sent to the model</div>
      </form>
    );
  }

  if (method === "vault.unlock_prompt") {
    const displayName = String(params.display_name || params.backend || "Password vault");
    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!value) return;
          submit({ value });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ value: "" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <ShieldCheck size={14} className="jord-prompt-icon" />
            <span>Unlock {displayName}</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Cancel vault unlock"
            onClick={() => submit({ value: "" })}
          >
            <X size={14} />
          </button>
        </div>
        <p className="jord-prompt-desc">Enter your master password to unlock {displayName} for this session.</p>
        <div className="jord-prompt-input-row">
          <div className="jord-prompt-field-wrap">
            <input
              ref={primaryInputRef}
              type={showSecret ? "text" : "password"}
              className="jord-prompt-input"
              placeholder="Master password…"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <button
              type="button"
              className="jord-prompt-eye"
              aria-label={showSecret ? "Hide password" : "Show password"}
              onClick={() => setShowSecret((s) => !s)}
            >
              {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <button
            type="button"
            className="jord-prompt-btn is-ghost"
            onClick={() => submit({ value: "" })}
            disabled={submitting}
          >
            Cancel
          </button>
          <button type="submit" className="jord-prompt-btn is-primary" disabled={submitting || !value}>
            Unlock
          </button>
        </div>
      </form>
    );
  }

  if (method === "vault.save_login") {
    const site = String(params.site || params.origin || "this site");
    const origin = String(params.origin || "");
    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!identifier.trim() || !value) return;
          submit({ value: JSON.stringify({ identifier: identifier.trim(), password: value }) });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ value: "" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <KeyRound size={14} className="jord-prompt-icon" />
            <span>Save login for {site}</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Cancel save login"
            onClick={() => submit({ value: "" })}
          >
            <X size={14} />
          </button>
        </div>
        {origin ? <p className="jord-prompt-desc">{origin}</p> : null}
        <div className="jord-prompt-stack">
          <input
            ref={primaryInputRef}
            type="text"
            className="jord-prompt-input"
            placeholder="Email or username"
            autoComplete="username"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
          />
          <div className="jord-prompt-input-row">
            <div className="jord-prompt-field-wrap">
              <input
                type={showSecret ? "text" : "password"}
                className="jord-prompt-input"
                placeholder="Password"
                autoComplete="current-password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              <button
                type="button"
                className="jord-prompt-eye"
                aria-label={showSecret ? "Hide password" : "Show password"}
                onClick={() => setShowSecret((s) => !s)}
              >
                {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <button
              type="button"
              className="jord-prompt-btn is-ghost"
              onClick={() => submit({ value: "" })}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="jord-prompt-btn is-primary"
              disabled={submitting || !identifier.trim() || !value}
            >
              Save
            </button>
          </div>
        </div>
        <div className="jord-prompt-footnote">Stored directly in your vault · credentials never enter the chat</div>
      </form>
    );
  }

  if (method === "vault.code") {
    const site = params.site ? String(params.site) : "";
    const hint = params.hint ? String(params.hint) : "";
    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!value.trim()) return;
          submit({ value: value.trim() });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ value: "" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <ShieldCheck size={14} className="jord-prompt-icon" />
            <span>Verification code{site ? ` · ${site}` : ""}</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Skip code"
            onClick={() => submit({ value: "" })}
          >
            <X size={14} />
          </button>
        </div>
        {hint ? <p className="jord-prompt-desc">{hint}</p> : null}
        <div className="jord-prompt-input-row">
          <input
            ref={primaryInputRef}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            className="jord-prompt-input"
            placeholder="Enter 2FA / OTP code…"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button
            type="button"
            className="jord-prompt-btn is-ghost"
            onClick={() => submit({ value: "" })}
            disabled={submitting}
          >
            Skip
          </button>
          <button type="submit" className="jord-prompt-btn is-primary" disabled={submitting || !value.trim()}>
            Submit
          </button>
        </div>
      </form>
    );
  }

  if (method === "approval") {
    const command = String(params.command || "");
    const description = String(params.description || "");
    const rawChoices = Array.isArray(params.choices) ? (params.choices as string[]) : ["once", "deny"];
    const labels: Record<string, string> = {
      once: "Allow once",
      session: "Allow session",
      always: "Always allow",
      deny: "Deny",
    };
    return (
      <div
        className="jord-prompt-card"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ choice: "deny" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <Terminal size={14} className="jord-prompt-icon" />
            <span>Approval required</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Deny"
            onClick={() => submit({ choice: "deny" })}
          >
            <X size={14} />
          </button>
        </div>
        {description ? <p className="jord-prompt-desc">{description}</p> : null}
        {command ? <code className="jord-prompt-cmd">{command}</code> : null}
        <div className="jord-prompt-actions">
          {/* Deny on its own at the left; the safest allow (once) last, as the primary action */}
          {[...rawChoices]
            .sort((a, b) => ["deny", "always", "session", "once"].indexOf(a) - ["deny", "always", "session", "once"].indexOf(b))
            .map((ch) => (
            <button
              key={ch}
              ref={ch === "once" ? primaryButtonRef : undefined}
              type="button"
              style={ch === "deny" ? { marginRight: "auto" } : undefined}
              className={`jord-prompt-btn ${ch === "once" ? "is-primary" : ch === "deny" ? "is-danger" : "is-ghost"}`}
              disabled={submitting}
              onClick={() => submit({ choice: ch })}
            >
              {labels[ch] || ch}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (method === "clarify") {
    const questions = Array.isArray(params.questions)
      ? (params.questions as ClarifyQuestionItem[])
      : [];
    const qKey = (q: ClarifyQuestionItem, idx: number) => q.qid || `q-${idx}`;

    const toggleChoice = (qid: string, choice: string, multi: boolean) => {
      setSelections((prev) => {
        const cur = prev[qid] || [];
        if (multi) {
          const next = cur.includes(choice) ? cur.filter((x) => x !== choice) : [...cur, choice];
          return { ...prev, [qid]: next };
        }
        return { ...prev, [qid]: cur[0] === choice ? [] : [choice] };
      });
      if (!multi) {
        setCustomInputs((prev) => (prev[qid] ? { ...prev, [qid]: "" } : prev));
      }
    };

    const buildAnswers = (): Record<string, string | null> => {
      const out: Record<string, string | null> = {};
      questions.forEach((q, idx) => {
        const key = qKey(q, idx);
        const picked = selections[key] || [];
        const custom = (customInputs[key] || "").trim();
        if (q.multi_select) {
          const combined = [...picked, ...(custom ? [custom] : [])];
          out[key] = combined.length > 0 ? combined.join(", ") : null;
        } else {
          out[key] = custom || picked[0] || null;
        }
      });
      return out;
    };

    const hasAnyAnswer = questions.some((q, idx) => {
      const key = qKey(q, idx);
      return (selections[key]?.length || 0) > 0 || Boolean((customInputs[key] || "").trim());
    });

    return (
      <form
        className="jord-prompt-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!hasAnyAnswer) return;
          submit({ answers: buildAnswers(), outcome: "submitted" });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            submit({ outcome: "cancelled" });
          }
        }}
      >
        <div className="jord-prompt-head">
          <span className="jord-prompt-title">
            <HelpCircle size={14} className="jord-prompt-icon" />
            <span>Quick question</span>
          </span>
          <button
            type="button"
            className="jord-prompt-close"
            aria-label="Cancel question"
            onClick={() => submit({ outcome: "cancelled" })}
          >
            <X size={14} />
          </button>
        </div>
        <div className="jord-prompt-clarify-list">
          {questions.map((q, qIdx) => {
            const key = qKey(q, qIdx);
            const picked = selections[key] || [];
            const choices = Array.isArray(q.choices) ? q.choices : [];
            return (
              <div key={key} className="jord-prompt-q">
                <div className="jord-prompt-q-text">{q.question}</div>
                {choices.length > 0 ? (
                  <div className="jord-prompt-choices">
                    {choices.map((ch) => {
                      const active = picked.includes(ch);
                      return (
                        <button
                          key={ch}
                          type="button"
                          className={`jord-prompt-choice${active ? " is-active" : ""}`}
                          onClick={() => toggleChoice(key, ch, Boolean(q.multi_select))}
                        >
                          <span className="jord-prompt-choice-mark">
                            {active ? <Check size={11} /> : null}
                          </span>
                          <span>{ch}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <input
                  ref={qIdx === 0 && choices.length === 0 ? primaryInputRef : undefined}
                  type="text"
                  className="jord-prompt-input is-compact"
                  placeholder={choices.length > 0 ? "Or type another answer…" : "Type your answer…"}
                  value={customInputs[key] || ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomInputs((prev) => ({ ...prev, [key]: val }));
                    if (!q.multi_select && val.trim()) {
                      setSelections((prev) => (prev[key]?.length ? { ...prev, [key]: [] } : prev));
                    }
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="jord-prompt-actions">
          <button
            type="button"
            className="jord-prompt-btn is-ghost"
            disabled={submitting}
            onClick={() => submit({ outcome: "cancelled" })}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="jord-prompt-btn is-primary"
            disabled={submitting || !hasAnyAnswer}
          >
            Send answer
          </button>
        </div>
      </form>
    );
  }

  return null;
}
