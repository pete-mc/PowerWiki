// Paints a query tile (a query table with a `<!-- powerwiki: tile -->` marker;
// see queryFallbackMarker.ts): the query's count as one figure, coloured by its
// thresholds, linking to the query in Boards as the query table's header does.

import { isQueryId } from "./queryChart";
import {
  QUERY_TILE_ALERT_ATTR,
  QUERY_TILE_ATTR,
  QUERY_TILE_SELECTOR,
  QUERY_TILE_TITLE_ATTR,
  QUERY_TILE_WARN_ATTR,
} from "./queryFallbackMarker";
import {
  describeQueryTile,
  formatTileCount,
  queryTileLevel,
  type QueryCountData,
  type QueryTileSpec,
} from "./queryTile";

export type QueryCountLoader = (queryId: string) => Promise<QueryCountData>;

export const QUERY_TILE_UNAVAILABLE = "Azure Boards query counts are unavailable here.";
const INVALID_PLACEHOLDER = "Query tile: the tile's parameters are not valid.";

/** On a drawn tile: "normal", "warn" or "alert", for the stylesheet. */
export const QUERY_TILE_LEVEL_ATTR = "data-powerwiki-tile-level";
/** What the tile currently shows, so a repeat pass leaves it alone. */
const RENDERED_ATTR = "data-powerwiki-tile-rendered";

function threshold(element: HTMLElement, name: string): number | undefined | null {
  const text = element.getAttribute(name);
  if (text === null) {
    return undefined;
  }
  return /^\d{1,7}$/.test(text) ? Number(text) : null;
}

/**
 * Reads a tile placeholder's parameters back from the DOM. Raw HTML in a page
 * can carry the same attributes, so they are checked again; undefined when invalid.
 */
export function readQueryTileSpec(element: HTMLElement): QueryTileSpec | undefined {
  const queryId = element.getAttribute(QUERY_TILE_ATTR) ?? "";
  const warn = threshold(element, QUERY_TILE_WARN_ATTR);
  const alert = threshold(element, QUERY_TILE_ALERT_ATTR);
  if (!isQueryId(queryId) || warn === null || alert === null) {
    return undefined;
  }
  const title = element.getAttribute(QUERY_TILE_TITLE_ATTR)?.trim() || undefined;
  return { queryId, title, warn, alert };
}

export function renderQueryTileMessage(container: HTMLElement, message: string, isError = true): void {
  const state = `${isError ? "error" : "status"}:${message}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.removeAttribute(QUERY_TILE_LEVEL_ATTR);
  container.replaceChildren();
  container.classList.toggle("powerwiki-query-table-error", isError);

  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-table-status";
  paragraph.textContent = message;
  container.appendChild(paragraph);
}

/** Draws the figure. Idempotent, like the chart's painter. */
export function renderQueryTile(container: HTMLElement, spec: QueryTileSpec, data: QueryCountData): void {
  const title = spec.title ?? data.name ?? "Azure Boards query";
  const level = queryTileLevel(data.count, spec);
  const state = `tile:${title}|${data.count}|${data.truncated ? 1 : 0}|${level}|${data.nativeUrl ?? ""}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.setAttribute(QUERY_TILE_LEVEL_ATTR, level);
  container.classList.remove("powerwiki-query-table-error");
  container.replaceChildren();

  const description = describeQueryTile(title, data, level);
  // The same link the query table's "Open in Azure DevOps" uses; no link where
  // the host has no Boards URL to give.
  const body = document.createElement(data.nativeUrl ? "a" : "div");
  body.className = "powerwiki-query-tile-body";
  body.title = description;
  body.setAttribute("aria-label", description);
  if (body instanceof HTMLAnchorElement && data.nativeUrl) {
    body.href = data.nativeUrl;
    body.target = "_blank";
    body.rel = "noopener noreferrer";
  }

  const count = document.createElement("span");
  count.className = "powerwiki-query-tile-count";
  count.textContent = formatTileCount(data);
  body.appendChild(count);
  // A space, so Word and plain text read "12 Open bugs"; the stylesheet stacks them.
  body.appendChild(document.createTextNode(" "));

  const label = document.createElement("span");
  label.className = "powerwiki-query-tile-title";
  label.textContent = title;
  body.appendChild(label);

  // In a paragraph, so the Word export keeps the figure and its link together.
  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-tile-figure";
  paragraph.appendChild(body);
  container.appendChild(paragraph);
}

function placeholders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(QUERY_TILE_SELECTOR));
}

export interface QueryTileEnrichmentContext {
  readonly cache: Map<string, QueryCountData>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadQueryCount?: QueryCountLoader;
  readonly onSettled: () => void;
}

/** The live preview's pass: paints cached counts and starts one load per query. */
export function enrichQueryTiles(container: HTMLElement, ctx: QueryTileEnrichmentContext): void {
  for (const element of placeholders(container)) {
    const spec = readQueryTileSpec(element);
    if (!spec) {
      renderQueryTileMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    const cached = ctx.cache.get(spec.queryId);
    if (cached) {
      renderQueryTile(element, spec, cached);
      continue;
    }
    const cachedError = ctx.errorCache.get(spec.queryId);
    if (cachedError) {
      renderQueryTileMessage(element, cachedError);
      continue;
    }
    const load = ctx.onLoadQueryCount;
    if (!load) {
      ctx.errorCache.set(spec.queryId, QUERY_TILE_UNAVAILABLE);
      renderQueryTileMessage(element, QUERY_TILE_UNAVAILABLE);
      continue;
    }

    renderQueryTileMessage(element, `Loading query ${spec.queryId}.`, false);
    if (ctx.inFlight.has(spec.queryId)) {
      continue;
    }
    ctx.inFlight.add(spec.queryId);
    const queryId = spec.queryId;
    void load(queryId)
      .then((data) => {
        ctx.cache.set(queryId, data);
        ctx.errorCache.delete(queryId);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(queryId, formatTileError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(queryId);
        ctx.onSettled();
      });
  }
}

/** The exporters' pass: loads each count once and paints it. */
export async function loadQueryTilesForExport(container: HTMLElement, load: QueryCountLoader | undefined): Promise<void> {
  const loaded = new Map<string, Promise<QueryCountData>>();
  for (const element of placeholders(container)) {
    const spec = readQueryTileSpec(element);
    if (!spec) {
      renderQueryTileMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    if (!load) {
      renderQueryTileMessage(element, QUERY_TILE_UNAVAILABLE);
      continue;
    }
    let request = loaded.get(spec.queryId);
    if (!request) {
      request = load(spec.queryId);
      loaded.set(spec.queryId, request);
    }
    try {
      renderQueryTile(element, spec, await request);
    } catch (error) {
      renderQueryTileMessage(element, formatTileError(error));
    }
  }
}

function formatTileError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message ? `Unable to count the query: ${message}` : "Unable to count the query.";
}
