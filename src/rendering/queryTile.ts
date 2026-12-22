// A query tile: the number of work items a saved query returns, as one big
// figure, written as a comment on the line directly above a query table so the
// built-in wiki still shows the table (see queryFallbackMarker.ts):
//
//   <!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->
//   :::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
//   :::
//
// Pure: parsing, the threshold level and the figure's text. The DOM side is
// queryTileRender.ts.

import { tokenizeDirectiveArgs } from "./queryChart";

export interface QueryTileSpec {
  readonly queryId: string;
  readonly title?: string;
  /** At or above this count the tile shows as a warning. */
  readonly warn?: number;
  /** At or above this count the tile shows as an alert. */
  readonly alert?: number;
}

/** What a host returns for a tile: the count only, never the work items. */
export interface QueryCountData {
  readonly name?: string;
  readonly count: number;
  /** True when the query returned the most ids the host reads, so the count is a floor. */
  readonly truncated?: boolean;
  /** The query in Boards, as the query table links it. */
  readonly nativeUrl?: string;
}

export type QueryTileLevel = "normal" | "warn" | "alert";

export type QueryTileParseResult = { ok: true; spec: QueryTileSpec } | { ok: false; error: string };

const MAX_TITLE_LENGTH = 80;
const MAX_THRESHOLD = 1_000_000;

/** Parses a tile marker's parameters (everything after `tile`). */
export function parseQueryTileArgs(queryId: string, text: string): QueryTileParseResult {
  const tokens = tokenizeDirectiveArgs(text.trim());
  if (!tokens.ok) {
    return tokens;
  }

  let title: string | undefined;
  let warn: number | undefined;
  let alert: number | undefined;
  const seen = new Set<string>();

  for (const token of tokens.values) {
    if (token.key === undefined) {
      return { ok: false, error: `Unexpected "${token.value}". Parameters are written name=value.` };
    }
    const key = token.key.toLowerCase();
    if (key !== "title" && key !== "warn" && key !== "alert") {
      return { ok: false, error: `Unknown parameter "${token.key}". Use title, warn, alert or span.` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `The parameter "${token.key}" is given twice.` };
    }
    seen.add(key);

    if (key === "title") {
      title = cleanTitle(token.value) || undefined;
      continue;
    }
    const value = Number(token.value);
    if (!/^\d+$/.test(token.value) || value > MAX_THRESHOLD) {
      return { ok: false, error: `${key} must be a whole number from 0 to ${MAX_THRESHOLD}.` };
    }
    if (key === "warn") {
      warn = value;
    } else {
      alert = value;
    }
  }

  if (warn !== undefined && alert !== undefined && alert < warn) {
    return { ok: false, error: "alert must be at least warn: the alert threshold is the higher one." };
  }

  return { ok: true, spec: { queryId, title, warn, alert } };
}

/** Which threshold a count has reached: alert beats warn; no thresholds is normal. */
export function queryTileLevel(count: number, spec: Pick<QueryTileSpec, "warn" | "alert">): QueryTileLevel {
  if (spec.alert !== undefined && count >= spec.alert) {
    return "alert";
  }
  if (spec.warn !== undefined && count >= spec.warn) {
    return "warn";
  }
  return "normal";
}

/** The figure as shown: "1,234", or "20,000+" when the host stopped counting. */
export function formatTileCount(data: Pick<QueryCountData, "count" | "truncated">): string {
  const text = data.count.toLocaleString("en-GB");
  return data.truncated ? `${text}+` : text;
}

/** What a screen reader hears, and the tile's tooltip. */
export function describeQueryTile(title: string, data: Pick<QueryCountData, "count" | "truncated">, level: QueryTileLevel): string {
  const items = `${formatTileCount(data)} work item${data.count === 1 && !data.truncated ? "" : "s"}`;
  const state = level === "alert" ? ", at or above the alert threshold" : level === "warn" ? ", at or above the warning threshold" : "";
  return `${title}: ${items}${state}. Opens the query in Azure Boards.`;
}

function cleanTitle(value: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > MAX_TITLE_LENGTH ? `${clean.slice(0, MAX_TITLE_LENGTH - 1)}…` : clean;
}
