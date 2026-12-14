import { useEffect, useRef, useState } from "react";
import { getBrowserPeekUrl } from "../api";

type Frame = { src: string; url: string; title: string };

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * A small live frame of the page Jord's browser is on while a run is browsing.
 * The bridge grabs it over DevTools, so it shows even when the browser isn't on the
 * bot desktop. Click to enlarge.
 */
export function BrowserPeek({ hint }: { hint?: string }) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [big, setBig] = useState(false);
  const bigRef = useRef(false);
  bigRef.current = big;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (!alive) return;
      let next = 1400;
      if (!document.hidden) {
        try {
          const res = await fetch(getBrowserPeekUrl(hint || "", Date.now(), bigRef.current ? 1280 : 640), { cache: "no-store" });
          if (res.status === 200) {
            const src = URL.createObjectURL(await res.blob());
            const img = new Image();
            img.src = src;
            await img.decode().catch(() => undefined); // swap only once decoded: no flicker
            if (!alive) {
              URL.revokeObjectURL(src);
              return;
            }
            setFrame({
              src,
              url: decodeURIComponent(res.headers.get("X-Page-Url") || ""),
              title: decodeURIComponent(res.headers.get("X-Page-Title") || ""),
            });
          } else if (res.status === 403) {
            return; // not the owner's device: never show it
          } else {
            next = 3000; // no browser open right now
          }
        } catch {
          next = 3000;
        }
      }
      if (alive) timer = setTimeout(tick, next);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [hint]);

  // Free each frame's blob once the next one is on screen.
  useEffect(() => {
    const src = frame?.src;
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [frame?.src]);

  if (!frame) return null;
  const host = hostOf(frame.url);
  return (
    <button
      type="button"
      className={`jord-peek${big ? " is-big" : ""}`}
      onClick={() => setBig((b) => !b)}
      title={frame.title || frame.url}
      aria-label={big ? "Shrink browser view" : "Enlarge browser view"}
    >
      <img src={frame.src} alt={frame.title || "Jord's browser"} draggable={false} />
      <span className="jord-peek-bar">
        <span className="jord-peek-dot" aria-hidden="true" />
        <span className="jord-peek-host">{host || "browser"}</span>
      </span>
    </button>
  );
}
