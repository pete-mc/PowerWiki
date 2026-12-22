// Maps a link to an allowlisted service onto that service's official embed URL.
//
// Pure: no DOM, no markdown-it. Two callers depend on it and they must agree:
//
// - `linkEmbedsPlugin` asks `toLinkEmbed` whether a bare link on a line of its
//   own is something to embed, and with what URL.
// - `sanitizeRenderedHtml` asks `canonicalEmbedFrameSrc` whether an `<iframe>`
//   may survive at all. Only a URL that this module itself would produce does;
//   every other frame - and any `javascript:`/`data:` source - is stripped.
//
// Both answers are rebuilt from parsed parts rather than passed through, so a
// stray query parameter, fragment, credential or port in the author's link can
// never reach the frame.
//
// Official embed formats (checked December 2026):
// - YouTube: https://support.google.com/youtube/answer/171780 - embed at
//   `/embed/<id>`, privacy-enhanced mode on `www.youtube-nocookie.com`, start
//   time as `?start=<seconds>`
//   (https://developers.google.com/youtube/player_parameters#start). The player
//   needs an HTTP Referer, hence `referrerpolicy` below.
// - Loom: https://support.atlassian.com/loom/docs/embed-your-video-into-a-webpage
//   - `https://www.loom.com/embed/<id>`.
// - Figma: https://developers.figma.com/docs/embeds/embed-figma-file/ -
//   `https://embed.figma.com/{design|board|proto}/<file key>?embed-host=<name>`,
//   optionally `node-id`.
// - Power BI "secure embed" (Embed report > Website or portal):
//   https://learn.microsoft.com/power-bi/collaborate-share/service-embed-secure -
//   `https://app.powerbi.com/reportEmbed?reportId=<id>&autoAuth=true`, plus
//   `groupId`, `ctid` and `pageName`. The viewer signs in to Power BI in the
//   frame (a sign-in pop-up); PowerWiki handles no tokens.

export type EmbedService = "youtube" | "loom" | "figma" | "powerbi";

export interface LinkEmbed {
  readonly service: EmbedService;
  /** The service's own name, for captions and the export fallback. */
  readonly serviceName: string;
  /** What is being embedded, for the frame's accessible title. */
  readonly kind: string;
  /** The official embed URL, rebuilt from parsed parts. */
  readonly embedUrl: string;
  /** The link as the author wrote it (https only), for "Open original". */
  readonly originalUrl: string;
}

export interface EmbedFramePolicy {
  /** Minimum `sandbox` tokens the service needs to play or sign in. */
  readonly sandbox: string;
  /** Permissions-Policy `allow` list - only what the player uses. */
  readonly allow: string;
}

/** Identifies this site to Figma, which requires an `embed-host`. */
export const FIGMA_EMBED_HOST = "powerwiki";

const SERVICE_NAMES: Record<EmbedService, { readonly name: string; readonly kind: string }> = {
  youtube: { name: "YouTube", kind: "YouTube video" },
  loom: { name: "Loom", kind: "Loom video" },
  figma: { name: "Figma", kind: "Figma file" },
  powerbi: { name: "Power BI", kind: "Power BI report" }
};

// Every service runs script in its own origin, so `allow-scripts` and
// `allow-same-origin` are the floor. `allow-popups` (+ escape) lets "Watch on
// YouTube" / "Open in Figma" open a normal tab, and Power BI's sign-in pop-up
// work. Nothing gets `allow-top-navigation` or `allow-modals`.
const POPUPS = "allow-popups allow-popups-to-escape-sandbox";
const FRAME_POLICIES: Record<EmbedService, EmbedFramePolicy> = {
  youtube: {
    sandbox: `allow-scripts allow-same-origin allow-presentation ${POPUPS}`,
    allow: "encrypted-media; picture-in-picture; fullscreen"
  },
  loom: {
    sandbox: `allow-scripts allow-same-origin allow-presentation ${POPUPS}`,
    allow: "fullscreen"
  },
  figma: {
    sandbox: `allow-scripts allow-same-origin ${POPUPS}`,
    allow: "fullscreen; clipboard-write"
  },
  powerbi: {
    // The sign-in prompt is a form inside the frame before it opens the pop-up.
    sandbox: `allow-scripts allow-same-origin allow-forms ${POPUPS}`,
    allow: "fullscreen"
  }
};

/** YouTube needs a Referer (error 153 without one); send only the origin. */
export const EMBED_REFERRER_POLICY = "strict-origin-when-cross-origin";

export function embedFramePolicy(service: EmbedService): EmbedFramePolicy {
  return FRAME_POLICIES[service];
}

/** What a frame shows ("YouTube video"), for its accessible title. */
export function embedKind(service: EmbedService): string {
  return SERVICE_NAMES[service].kind;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const LOOM_ID = /^[0-9a-f]{32}$/i;
const LOOM_SHARE_SEGMENT = /(?:^|-)([0-9a-f]{32})$/i;
const FIGMA_KEY = /^[A-Za-z0-9]{10,128}$/;
const FIGMA_NODE_ID = /^[0-9A-Za-z]+[-:][0-9A-Za-z]+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POWER_BI_PAGE = /^[A-Za-z0-9_]{1,128}$/;

/**
 * The embed for a link, or undefined when the link is not one of the
 * allowlisted services in a recognised shape.
 */
export function toLinkEmbed(href: string): LinkEmbed | undefined {
  const url = parseHttpsUrl(href);
  if (!url) {
    return undefined;
  }

  const embedUrl = embedUrlFor(url);
  if (!embedUrl) {
    return undefined;
  }
  const { service, src } = embedUrl;
  return {
    service,
    serviceName: SERVICE_NAMES[service].name,
    kind: SERVICE_NAMES[service].kind,
    embedUrl: src,
    originalUrl: url.href
  };
}

/**
 * The canonical form of an embed frame's `src`, or undefined if it is not an
 * embed URL PowerWiki would produce. The sanitizer keeps an `<iframe>` only
 * when this answers, and replaces its `src` with the answer.
 */
export function canonicalEmbedFrameSrc(src: string): { readonly service: EmbedService; readonly src: string } | undefined {
  const url = parseHttpsUrl(src);
  if (!url) {
    return undefined;
  }

  switch (url.hostname) {
    case "www.youtube-nocookie.com": {
      const id = /^\/embed\/([^/]+)$/.exec(url.pathname)?.[1];
      return id && YOUTUBE_ID.test(id) ? youtubeEmbed(id, readSeconds(url.searchParams.get("start"))) : undefined;
    }
    case "www.loom.com": {
      const id = /^\/embed\/([^/]+)$/.exec(url.pathname)?.[1];
      return id && LOOM_ID.test(id) ? loomEmbed(id) : undefined;
    }
    case "embed.figma.com": {
      const match = /^\/(design|board|proto)\/([^/]+)(?:\/[^/]*)?$/.exec(url.pathname);
      if (!match || !FIGMA_KEY.test(match[2]) || url.searchParams.get("embed-host") !== FIGMA_EMBED_HOST) {
        return undefined;
      }
      return figmaEmbed(match[1], match[2], url.searchParams.get("node-id"));
    }
    case "app.powerbi.com":
      return url.pathname === "/reportEmbed" ? powerBiFromReportEmbed(url) : undefined;
    default:
      return undefined;
  }
}

type EmbedTarget = { readonly service: EmbedService; readonly src: string };

function embedUrlFor(url: URL): EmbedTarget | undefined {
  const segments = url.pathname.split("/").filter(Boolean);
  switch (url.hostname) {
    case "youtube.com":
    case "www.youtube.com":
    case "m.youtube.com": {
      const time = readYouTubeTime(url.searchParams.get("t") ?? url.searchParams.get("start"));
      if (url.pathname === "/watch") {
        const id = url.searchParams.get("v");
        return id && YOUTUBE_ID.test(id) ? youtubeEmbed(id, time) : undefined;
      }
      if (segments.length === 2 && segments[0] === "shorts" && YOUTUBE_ID.test(segments[1])) {
        return youtubeEmbed(segments[1], time);
      }
      return undefined;
    }
    case "youtu.be": {
      const time = readYouTubeTime(url.searchParams.get("t") ?? url.searchParams.get("start"));
      return segments.length === 1 && YOUTUBE_ID.test(segments[0]) ? youtubeEmbed(segments[0], time) : undefined;
    }
    case "loom.com":
    case "www.loom.com": {
      // Share links may carry a title slug before the id: /share/My-Title-<id>.
      const id = segments.length === 2 && segments[0] === "share" ? LOOM_SHARE_SEGMENT.exec(segments[1])?.[1] : undefined;
      return id ? loomEmbed(id) : undefined;
    }
    case "figma.com":
    case "www.figma.com": {
      if (segments.length < 2 || segments.length > 3 || !FIGMA_KEY.test(segments[1])) {
        return undefined;
      }
      // `/file/` is Figma's older name for a design file.
      const type = segments[0] === "file" ? "design" : segments[0];
      if (type !== "design" && type !== "board" && type !== "proto") {
        return undefined;
      }
      return figmaEmbed(type, segments[1], url.searchParams.get("node-id"));
    }
    case "app.powerbi.com":
      return url.pathname === "/reportEmbed" ? powerBiFromReportEmbed(url) : powerBiFromReportPage(url, segments);
    default:
      return undefined;
  }
}

function youtubeEmbed(id: string, startSeconds: number | undefined): EmbedTarget {
  const start = startSeconds ? `?start=${startSeconds}` : "";
  return { service: "youtube", src: `https://www.youtube-nocookie.com/embed/${id}${start}` };
}

function loomEmbed(id: string): EmbedTarget {
  return { service: "loom", src: `https://www.loom.com/embed/${id.toLowerCase()}` };
}

function figmaEmbed(type: string, key: string, nodeId: string | null): EmbedTarget {
  const params = new URLSearchParams({ "embed-host": FIGMA_EMBED_HOST });
  if (nodeId && FIGMA_NODE_ID.test(nodeId)) {
    params.set("node-id", nodeId);
  }
  return { service: "figma", src: `https://embed.figma.com/${type}/${key}?${params.toString()}` };
}

function powerBiFromReportEmbed(url: URL): EmbedTarget | undefined {
  const reportId = url.searchParams.get("reportId");
  if (!reportId || !GUID.test(reportId)) {
    return undefined;
  }
  return powerBiEmbed(reportId, url.searchParams.get("groupId"), url.searchParams.get("ctid"), url.searchParams.get("pageName"));
}

/** `/groups/<workspace|me>/reports/<report>[/<page>]`, as copied from the address bar. */
function powerBiFromReportPage(url: URL, segments: readonly string[]): EmbedTarget | undefined {
  if (segments.length < 4 || segments.length > 5 || segments[0] !== "groups" || segments[2] !== "reports") {
    return undefined;
  }
  const [, group, , reportId, page] = segments;
  if (!GUID.test(reportId) || (group !== "me" && !GUID.test(group))) {
    return undefined;
  }
  return powerBiEmbed(reportId, group === "me" ? null : group, url.searchParams.get("ctid"), page ?? null);
}

function powerBiEmbed(reportId: string, groupId: string | null, ctid: string | null, pageName: string | null): EmbedTarget {
  const params = new URLSearchParams({ reportId: reportId.toLowerCase() });
  if (groupId && GUID.test(groupId)) {
    params.set("groupId", groupId.toLowerCase());
  }
  params.set("autoAuth", "true");
  if (ctid && GUID.test(ctid)) {
    params.set("ctid", ctid.toLowerCase());
  }
  if (pageName && POWER_BI_PAGE.test(pageName)) {
    params.set("pageName", pageName);
  }
  return { service: "powerbi", src: `https://app.powerbi.com/reportEmbed?${params.toString()}` };
}

/** https only, no credentials, no port: anything else is not one of these services. */
function parseHttpsUrl(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return undefined;
  }
  return url;
}

/** A plain number of seconds, as `start=` carries. */
function readSeconds(value: string | null): number | undefined {
  if (!value || !/^\d{1,6}$/.test(value)) {
    return undefined;
  }
  const seconds = Number(value);
  return seconds > 0 ? seconds : undefined;
}

/** YouTube's `t=`: `90`, `90s`, `1m30s` or `1h2m3s`. */
function readYouTubeTime(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const plain = readSeconds(value.replace(/s$/, ""));
  if (plain !== undefined && /^\d+s?$/.test(value)) {
    return plain;
  }
  const match = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$/.exec(value);
  if (!match || !(match[1] || match[2] || match[3])) {
    return undefined;
  }
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return seconds > 0 ? seconds : undefined;
}
