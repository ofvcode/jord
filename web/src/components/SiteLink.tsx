import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Link2 } from "lucide-react";
import { getSiteIconUrl, getSiteMetaBatch, type SiteMeta } from "../api";

const STORAGE_KEY = "jord_site_meta_v1";
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const MISS_TTL_MS = 24 * 3600 * 1000;

type CachedEntry = SiteMeta & { at: number };

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d+(?:\.\d+){3}$/;

const memCache = new Map<string, CachedEntry>();
let storageLoaded = false;

function loadStorage(): void {
  if (storageLoaded) return;
  storageLoaded = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CachedEntry>;
    const now = Date.now();
    for (const [h, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== "object") continue;
      const ttl = entry.ok ? CACHE_TTL_MS : MISS_TTL_MS;
      if (now - (entry.at || 0) < ttl) memCache.set(h, entry);
    }
  } catch {
    /* ignore corrupt storage */
  }
}

function saveStorage(): void {
  try {
    const entries = [...memCache.entries()]
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, 250);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore quota errors */
  }
}

function getCached(host: string): SiteMeta | null {
  loadStorage();
  const entry = memCache.get(host);
  if (!entry) return null;
  const ttl = entry.ok ? CACHE_TTL_MS : MISS_TTL_MS;
  if (Date.now() - (entry.at || 0) >= ttl) {
    memCache.delete(host);
    return null;
  }
  return entry;
}

const pendingResolvers = new Map<string, Array<(meta: SiteMeta) => void>>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flushBatch(): void {
  flushTimer = null;
  const hosts = [...pendingResolvers.keys()];
  if (!hosts.length) return;
  const batch = hosts.slice(0, 24);
  const callbacks = new Map<string, Array<(meta: SiteMeta) => void>>();
  for (const h of batch) {
    callbacks.set(h, pendingResolvers.get(h) || []);
    pendingResolvers.delete(h);
  }
  if (pendingResolvers.size > 0) {
    flushTimer = setTimeout(flushBatch, 25);
  }
  void getSiteMetaBatch(batch)
    .then((sites) => {
      const now = Date.now();
      for (const h of batch) {
        const meta: SiteMeta = sites[h] || { ok: false, dark: null, light: null, invertDark: false };
        memCache.set(h, { ...meta, at: now });
        for (const cb of callbacks.get(h) || []) cb(meta);
      }
      saveStorage();
    })
    .catch(() => {
      const fallback: SiteMeta = { ok: false, dark: null, light: null, invertDark: false };
      for (const h of batch) {
        for (const cb of callbacks.get(h) || []) cb(fallback);
      }
    });
}

function requestSiteMeta(host: string, cb: (meta: SiteMeta) => void): () => void {
  const cached = getCached(host);
  if (cached) {
    cb(cached);
    return () => undefined;
  }
  let list = pendingResolvers.get(host);
  if (!list) {
    list = [];
    pendingResolvers.set(host, list);
  }
  list.push(cb);
  if (!flushTimer) flushTimer = setTimeout(flushBatch, 20);
  return () => {
    const arr = pendingResolvers.get(host);
    if (!arr) return;
    const idx = arr.indexOf(cb);
    if (idx >= 0) arr.splice(idx, 1);
    if (!arr.length) pendingResolvers.delete(host);
  };
}

export function extractPublicHost(href?: string): string {
  if (!href) return "";
  try {
    const u = new URL(href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const h = u.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    if (!h || h.length > 120 || IPV4_RE.test(h) || !HOST_RE.test(h)) return "";
    if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost")) return "";
    return h;
  } catch {
    return "";
  }
}

export function SiteLink({
  href,
  children,
  className = "jord-md-link",
}: {
  href?: string;
  children: ReactNode;
  className?: string;
}) {
  const host = extractPublicHost(href);
  const [meta, setMeta] = useState<SiteMeta | null>(() => (host ? getCached(host) : null));
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    if (!host) {
      setMeta(null);
      return;
    }
    const cached = getCached(host);
    if (cached) {
      setMeta(cached);
      return;
    }
    setMeta(null);
    return requestSiteMeta(host, (m) => setMeta(m));
  }, [host]);

  const style: (CSSProperties & { "--site-link-dark"?: string; "--site-link-light"?: string }) | undefined =
    meta?.dark || meta?.light
      ? {
          ...(meta.dark ? { "--site-link-dark": meta.dark } : {}),
          ...(meta.light ? { "--site-link-light": meta.light } : {}),
        }
      : undefined;

  const showLogo = Boolean(host && meta?.ok && !imgFailed);
  const trimmedHref = (href || "").trim();
  const isExternal = /^https?:\/\//i.test(trimmedHref);

  return (
    <a
      href={href}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noreferrer noopener" : undefined}
      className={className}
      style={style}
    >
      {showLogo ? (
        <img
          src={getSiteIconUrl(host)}
          alt=""
          width={14}
          height={14}
          loading="lazy"
          decoding="async"
          aria-hidden="true"
          className={`jord-md-link-logo${meta?.invertDark ? " is-invert-dark" : ""}`}
          onError={() => setImgFailed(true)}
        />
      ) : isExternal ? (
        <Link2 size={12} className="jord-md-link-icon" aria-hidden="true" />
      ) : null}
      {children}
    </a>
  );
}
