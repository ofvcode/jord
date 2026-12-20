import { resolveMediaUrl } from "../../api";

const MEDIA_LINE_RE = /^[ \t]*MEDIA:[ \t]*(\S+)[ \t]*$/gim;
const MD_LOCAL_MEDIA_LINK_RE =
  /(?<!!)\[([^\]]*)\]\(((?:file:\/\/)?(?:\/home\/|\/tmp\/|\/api\/media\?path=)[^)\s]+)\)/gi;
const MD_INLINE_IMG_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function safeDecodeURI(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

export function extractMediaPath(url: string): string {
  const clean = safeDecodeURIComponent(url).split("?")[0].toLowerCase();
  const pathParamMatch = url.match(/[?&]path=([^&]+)/i);
  return pathParamMatch ? safeDecodeURIComponent(pathParamMatch[1]).toLowerCase() : clean;
}

export function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov|m4v)$/.test(extractMediaPath(url));
}

export function isImageUrl(url: string): boolean {
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(extractMediaPath(url));
}

export function isLocalMediaHref(url: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  const isLocalTarget =
    trimmed.startsWith("file:///home/") ||
    trimmed.startsWith("file:///tmp/") ||
    trimmed.startsWith("/home/") ||
    trimmed.startsWith("/tmp/") ||
    trimmed.startsWith("/api/media?") ||
    trimmed.includes("/api/media?path=");
  return isLocalTarget && (isImageUrl(trimmed) || isVideoUrl(trimmed));
}

/** "Screenshot of the search results" → "the search results" (the image already says it's a screenshot). */
export function mediaCaption(label: string): string {
  const raw = (label || "").trim();
  const stripped = raw
    .replace(/^(?:(?:view|see|open|check(?:\s+out)?|here(?:'s|\s+is|\s+are))\s+)?(?:the\s+|a\s+|an\s+)?(?:screenshot|screen\s*shot|image|photo|picture|snapshot)s?(?:\s+of)?[\s:–-]*/i, "")
    .trim();
  return stripped || raw;
}

// A list item / line that is nothing but a link to local media: the image itself replaces it.
const MD_MEDIA_ONLY_LINE_RE =
  /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*\[([^\]]*)\]\(((?:file:\/\/)?(?:\/home\/|\/tmp\/|\/api\/media\?path=)[^)\s]+)\)[ \t]*$/gim;

export type SplitMediaResult = { cleanText: string; mediaUrls: string[]; captions: Record<string, string> };
const splitInlineMediaCache = new Map<string, SplitMediaResult>();
const SPLIT_MEDIA_CACHE_MAX = 600;
const FENCED_BLOCK_SPLIT_RE = /(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/gm;

export function splitInlineMedia(text: string): SplitMediaResult {
  const cached = splitInlineMediaCache.get(text);
  if (cached) return cached;

  // Fast path: if none of the media markers can possibly match, avoid regex work entirely
  if (!text.includes("MEDIA:") && !text.includes("/home/") && !text.includes("/tmp/") && !text.includes("/api/media")) {
    const empty: SplitMediaResult = { cleanText: text, mediaUrls: [], captions: {} };
    if (splitInlineMediaCache.size >= SPLIT_MEDIA_CACHE_MAX) {
      const firstKey = splitInlineMediaCache.keys().next().value;
      if (firstKey !== undefined) splitInlineMediaCache.delete(firstKey);
    }
    splitInlineMediaCache.set(text, empty);
    return empty;
  }

  const mediaUrls: string[] = [];
  const captions: Record<string, string> = {};
  const inlineImgResolved = new Set<string>();
  const resolvedSet = new Set<string>();

  const parts = text.split(FENCED_BLOCK_SPLIT_RE);
  const outParts = parts.map((segment, idx) => {
    // Odd indices are fenced code blocks — leave them untouched so code snippets aren't stripped.
    if (idx % 2 === 1) return segment;
    for (const m of segment.matchAll(MD_INLINE_IMG_RE)) {
      if (m[1]) inlineImgResolved.add(resolveMediaUrl(m[1].trim()));
    }
    const cleanedSeg = segment
      .replace(MEDIA_LINE_RE, (_m, rawPath: string) => {
        if (rawPath) {
          const p = rawPath.trim();
          const norm = resolveMediaUrl(p);
          if (!resolvedSet.has(norm)) {
            resolvedSet.add(norm);
            mediaUrls.push(p);
          }
        }
        return "";
      })
      .replace(MD_MEDIA_ONLY_LINE_RE, (whole, label: string, rawHref: string) => {
        const href = (rawHref || "").trim();
        if (!href || !isLocalMediaHref(href) || !(isImageUrl(href) || isVideoUrl(href))) return whole;
        const resolved = resolveMediaUrl(href);
        if (!resolvedSet.has(resolved)) {
          resolvedSet.add(resolved);
          mediaUrls.push(href);
        }
        if (label && label.trim()) captions[resolved] = mediaCaption(label);
        return "";
      });

    for (const m of cleanedSeg.matchAll(MD_LOCAL_MEDIA_LINK_RE)) {
      const rawHref = (m[2] || "").trim();
      if (rawHref && isLocalMediaHref(rawHref)) {
        const resolved = resolveMediaUrl(rawHref);
        if (!inlineImgResolved.has(resolved) && !resolvedSet.has(resolved)) {
          resolvedSet.add(resolved);
          mediaUrls.push(rawHref);
        }
      }
    }
    return cleanedSeg;
  });

  const cleanText = outParts.join("").replace(/\n{3,}/g, "\n\n").trim();
  const result: SplitMediaResult = { cleanText, mediaUrls, captions };
  if (splitInlineMediaCache.size >= SPLIT_MEDIA_CACHE_MAX) {
    const firstKey = splitInlineMediaCache.keys().next().value;
    if (firstKey !== undefined) splitInlineMediaCache.delete(firstKey);
  }
  splitInlineMediaCache.set(text, result);
  return result;
}
