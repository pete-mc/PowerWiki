// Turns a pasted wiki link into the collection, project, wiki and page it
// names. A pasted link is how people point an assistant at a page, so every
// tool accepts one. Handles the built-in wiki's links (cloud, legacy
// visualstudio.com, Azure DevOps Server) and PowerWiki's own hub links.

import { HUB_ROUTE_PARAM, splitHashAnchor } from "../app/wiki/wikiHeadingLink";
import { normalizePagePath } from "../wiki/wikiPathEncoding";
import { normalizeCollectionUrl } from "./connections";

export interface PageLinkTarget {
  readonly collectionUrl: string;
  readonly project: string;
  /** Wiki id or name, when the link names one. */
  readonly wiki?: string;
  /** Page id from a built-in wiki link (`/_wiki/wikis/<wiki>/<id>/<slug>`). */
  readonly pageId?: number;
  /** Page path, when the link carries it directly. */
  readonly path?: string;
  readonly anchor?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parses a wiki or PowerWiki link; undefined when it is not one. */
export function parsePageLink(link: string): PageLinkTarget | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return undefined;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const markerIndex = segments.findIndex((segment) => segment === "_wiki" || segment === "_apps");
  if (markerIndex < 1) {
    return undefined;
  }
  const project = safeDecode(segments[markerIndex - 1]);
  const collectionPath = segments.slice(0, markerIndex - 1).join("/");
  let collectionUrl: string;
  try {
    collectionUrl = normalizeCollectionUrl(`${url.origin}/${collectionPath}`);
  } catch {
    return undefined;
  }

  if (segments[markerIndex] === "_apps") {
    return parseHubLink(url, collectionUrl, project);
  }

  // /_wiki/wikis/<wiki>[/<id>[/<slug>]]
  if (segments[markerIndex + 1] !== "wikis") {
    return undefined;
  }
  const wiki = segments[markerIndex + 2] ? safeDecode(segments[markerIndex + 2]) : undefined;
  const idSegment = segments[markerIndex + 3];
  const pageId = idSegment && /^\d+$/.test(idSegment) ? Number(idSegment) : undefined;
  const pagePath = url.searchParams.get("pagePath");
  const queryPageId = url.searchParams.get("pageId");
  const anchor = url.searchParams.get("anchor") ?? undefined;
  return {
    collectionUrl,
    project,
    wiki,
    pageId: pageId ?? (queryPageId && /^\d+$/.test(queryPageId) ? Number(queryPageId) : undefined),
    path: pagePath ? normalizePagePath(pagePath) : undefined,
    anchor
  };
}

/**
 * PowerWiki hub links: `.../_apps/hub/<contribution>?route=<route>#<route>`.
 * The route is `/wikis/<wiki name>/<path>`, `<wiki id>:<path>` or a bare path
 * in the default wiki, each optionally followed by `&anchor=<slug>`.
 */
function parseHubLink(url: URL, collectionUrl: string, project: string): PageLinkTarget | undefined {
  const route = url.searchParams.get(HUB_ROUTE_PARAM) ?? (url.hash ? safeDecode(url.hash.slice(1)) : "");
  if (!route) {
    return { collectionUrl, project };
  }
  const { pageHash, anchor } = splitHashAnchor(route);
  const normalized = pageHash.trim();
  const wikiPrefix = "/wikis/";
  if (normalized.startsWith(wikiPrefix)) {
    const remainder = normalized.slice(wikiPrefix.length);
    const slash = remainder.indexOf("/");
    const wiki = safeDecode(slash < 0 ? remainder : remainder.slice(0, slash));
    const path = slash < 0 ? "/" : normalizePagePath(safeDecode(remainder.slice(slash)));
    return { collectionUrl, project, wiki, path, anchor };
  }
  const colon = normalized.indexOf(":");
  if (colon > 0 && !normalized.startsWith("/")) {
    return {
      collectionUrl,
      project,
      wiki: normalized.slice(0, colon),
      path: normalizePagePath(safeDecode(normalized.slice(colon + 1))),
      anchor
    };
  }
  return { collectionUrl, project, path: normalizePagePath(safeDecode(normalized)), anchor };
}
