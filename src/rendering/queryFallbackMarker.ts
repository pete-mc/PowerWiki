// Charts and work item trees that fall back to a query table in the built-in
// Azure DevOps wiki.
//
// The built-in wiki hides an HTML comment and still renders the query table
// under it, so PowerWiki reads options from a comment on the line directly
// above a query table:
//
//   <!-- powerwiki: chart type=pie groupBy=System.State -->
//   :::query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61
//   :::
//
//   <!-- powerwiki: tree layout=list hideDone -->
//   :::query-table be2a3b00-0fde-4d56-a66e-cc39ecd9d68f
//   :::
//
//   <!-- powerwiki: tile title="Open bugs" warn=5 alert=10 -->
//   :::query-table 23e3e0e7-ce7f-4999-b313-2009a368c463
//   :::
//
// `table` keeps the table as it is; it exists for a dashboard (dashboardPlugin.ts),
// where any widget may take `span=2` to cover two columns. Other kinds
// (`dashboard`, `end`, `pullrequests`) are not about the table below them, and
// are left to dashboardPlugin.ts.
//
// The options cannot go inside the directive: any extra word there makes the
// built-in wiki fail to recognise the query id.
//
// This runs on the token stream, before the comment is dropped by the
// sanitiser. A marker anywhere else (not alone on the line directly above a
// query table, or in code) is left alone, as the built-in wiki leaves it.

import type { StateCore, Token } from "markdown-it";

import {
  QUERY_CHART_ATTR,
  QUERY_CHART_GROUP_BY_ATTR,
  QUERY_CHART_TITLE_ATTR,
  QUERY_CHART_TOP_ATTR,
  QUERY_CHART_TYPE_ATTR,
  QUERY_FALLBACK_ATTR,
  QUERY_FALLBACK_TABLE_ATTR,
  QUERY_TREE_ATTR,
  WORK_ITEM_TREE_DIRECTION_ATTR,
  WORK_ITEM_TREE_HIDE_DONE_ATTR,
  WORK_ITEM_TREE_LAYOUT_ATTR,
  WORK_ITEM_TREE_TYPES_ATTR,
} from "./adoWorkItemsPlugin";
import { isQueryId, parseQueryChartArgs, tokenizeDirectiveArgs, type QueryChartSpec } from "./queryChart";
import { parseQueryTileArgs, type QueryTileSpec } from "./queryTile";
import { parseQueryTreeArgs, type QueryTreeSpec } from "./queryTree";

/** On a query tile: the query id; its options use the QUERY_TILE_* attributes. */
export const QUERY_TILE_ATTR = "data-powerwiki-query-tile";
export const QUERY_TILE_SELECTOR = `[${QUERY_TILE_ATTR}]`;
export const QUERY_TILE_TITLE_ATTR = "data-powerwiki-tile-title";
export const QUERY_TILE_WARN_ATTR = "data-powerwiki-tile-warn";
export const QUERY_TILE_ALERT_ATTR = "data-powerwiki-tile-alert";

/** What the query_table rule records on its token, so the marker rule can find it. */
export interface QueryTableTokenMeta {
  readonly queryTableId: string;
  /** The table's own HTML, kept when a marker turns it into a chart or tree. */
  readonly tableHtml: string;
  /** Columns the widget covers in a dashboard, from the marker's `span=`; set by the marker rule. */
  readonly span?: number;
}

export type FallbackKind = "chart" | "tree" | "tile" | "table";

export type FallbackMarker =
  | { readonly ok: true; readonly kind: "chart"; readonly spec: QueryChartSpec; readonly span: number }
  | { readonly ok: true; readonly kind: "tree"; readonly spec: QueryTreeSpec; readonly span: number }
  | { readonly ok: true; readonly kind: "tile"; readonly spec: QueryTileSpec; readonly span: number }
  | { readonly ok: true; readonly kind: "table"; readonly spec: { readonly queryId: string }; readonly span: number }
  | { readonly ok: false; readonly label: string; readonly error: string };

/** Marker kinds that describe the page rather than the query table under them. */
const STRUCTURE_KINDS = new Set(["dashboard", "end", "pullrequests"]);

export const MIN_WIDGET_SPAN = 1;
export const MAX_WIDGET_SPAN = 4;

// One comment on one line: `<!-- powerwiki: <kind> <params> -->`.
const MARKER = /^<!--[ \t]*powerwiki:[ \t]*([^\s>]*)(?:[ \t]+([^\r\n]*?))?[ \t]*-->$/i;

/** True when an HTML block is a PowerWiki marker comment, whatever its kind. */
export function isFallbackMarker(html: string): boolean {
  return MARKER.test(html.trim());
}

/** A marker comment's kind (lower case) and parameter text, or undefined when the HTML is not one. */
export function readMarker(html: string): { readonly kind: string; readonly params: string } | undefined {
  const match = MARKER.exec(html.trim());
  return match ? { kind: match[1].toLowerCase(), params: match[2] ?? "" } : undefined;
}

/**
 * Takes `span=N` out of a marker's parameters, which every dashboard widget
 * accepts, and gives back the rest for the kind's own parser.
 */
export function takeWidgetSpan(params: string): { ok: true; span: number; rest: string } | { ok: false; error: string } {
  const tokens = tokenizeDirectiveArgs(params.trim());
  if (!tokens.ok) {
    return tokens;
  }
  let span = 1;
  let seen = false;
  const rest: string[] = [];
  for (const token of tokens.values) {
    if (token.key?.toLowerCase() !== "span") {
      rest.push(token.key === undefined ? token.value : `${token.key}=${quoteArg(token.value)}`);
      continue;
    }
    if (seen) {
      return { ok: false, error: 'The parameter "span" is given twice.' };
    }
    seen = true;
    const value = Number(token.value);
    if (!/^\d+$/.test(token.value) || value < MIN_WIDGET_SPAN || value > MAX_WIDGET_SPAN) {
      return { ok: false, error: `span must be a whole number from ${MIN_WIDGET_SPAN} to ${MAX_WIDGET_SPAN}.` };
    }
    span = value;
  }
  return { ok: true, span, rest: rest.join(" ") };
}

/** Writes a value back the way the tokenizer reads it. */
function quoteArg(value: string): string {
  if (value !== "" && !/[\s"']/.test(value)) {
    return value;
  }
  return value.includes('"') ? `'${value}'` : `"${value}"`;
}

/**
 * Reads a marker comment for the query table `queryId` under it. Undefined when
 * the HTML is not a marker; an error for an unknown kind or invalid parameters.
 */
export function parseFallbackMarker(html: string, queryId: string): FallbackMarker | undefined {
  const marker = readMarker(html);
  if (!marker || STRUCTURE_KINDS.has(marker.kind)) {
    return undefined;
  }
  const { kind } = marker;
  const label = KIND_LABELS[kind as FallbackKind] ?? "PowerWiki";
  if (!Object.hasOwn(KIND_LABELS, kind)) {
    return {
      ok: false,
      label,
      error: kind
        ? `Unknown kind "${kind}" in the comment above this query table. Use chart, tree, tile or table.`
        : "Add a kind to the comment above this query table: chart, tree, tile or table.",
    };
  }
  if (!isQueryId(queryId)) {
    return { ok: false, label, error: `"${queryId}" is not a saved query id.` };
  }
  const taken = takeWidgetSpan(marker.params);
  if (!taken.ok) {
    return { ok: false, label, error: taken.error };
  }
  const { span, rest } = taken;

  if (kind === "chart") {
    const parsed = parseQueryChartArgs(`${queryId} ${rest}`);
    return parsed.ok ? { ok: true, kind, spec: parsed.spec, span } : { ok: false, label, error: parsed.error };
  }
  if (kind === "tree") {
    const parsed = parseQueryTreeArgs(queryId, rest);
    return parsed.ok ? { ok: true, kind, spec: parsed.spec, span } : { ok: false, label, error: parsed.error };
  }
  if (kind === "tile") {
    const parsed = parseQueryTileArgs(queryId, rest);
    return parsed.ok ? { ok: true, kind, spec: parsed.spec, span } : { ok: false, label, error: parsed.error };
  }
  if (rest.trim()) {
    return { ok: false, label, error: `Unexpected "${rest.trim()}". A table takes only span.` };
  }
  return { ok: true, kind: "table", spec: { queryId }, span };
}

const KIND_LABELS: Readonly<Record<FallbackKind, string>> = {
  chart: "Query chart",
  tree: "Work item tree",
  tile: "Query tile",
  table: "Query table",
};

type Escape = (value: string) => string;

/** The chart or tree that replaces a query table, wrapped with a slot for the table itself. */
export function fallbackHtml(marker: FallbackMarker, tableHtml: string, escape: Escape): string {
  if (!marker.ok) {
    return (
      '<div class="powerwiki-query-fallback-error powerwiki-query-table-error">' +
      `<p class="powerwiki-query-table-status">${escape(marker.label)}: ${escape(marker.error)}</p>` +
      "</div>\n" +
      tableHtml
    );
  }

  if (marker.kind === "table") {
    return tableHtml;
  }

  const { spec } = marker;
  const visual =
    marker.kind === "tile"
      ? `<div class="powerwiki-query-tile" ${QUERY_TILE_ATTR}="${escape(spec.queryId)}"` +
        (marker.spec.title ? ` ${QUERY_TILE_TITLE_ATTR}="${escape(marker.spec.title)}"` : "") +
        (marker.spec.warn !== undefined ? ` ${QUERY_TILE_WARN_ATTR}="${marker.spec.warn}"` : "") +
        (marker.spec.alert !== undefined ? ` ${QUERY_TILE_ALERT_ATTR}="${marker.spec.alert}"` : "") +
        ">Loading query count.</div>"
      : marker.kind === "chart"
      ? `<div class="powerwiki-query-chart" ${QUERY_CHART_ATTR}="${escape(spec.queryId)}"` +
        ` ${QUERY_CHART_TYPE_ATTR}="${marker.spec.type}"` +
        ` ${QUERY_CHART_GROUP_BY_ATTR}="${escape(marker.spec.groupBy)}"` +
        (marker.spec.title ? ` ${QUERY_CHART_TITLE_ATTR}="${escape(marker.spec.title)}"` : "") +
        ` ${QUERY_CHART_TOP_ATTR}="${marker.spec.top}">Loading query chart.</div>`
      : `<div class="powerwiki-workitem-tree powerwiki-query-tree" ${QUERY_TREE_ATTR}="${escape(spec.queryId)}"` +
        (marker.spec.types.length > 0 ? ` ${WORK_ITEM_TREE_TYPES_ATTR}="${escape(marker.spec.types.join(","))}"` : "") +
        (marker.spec.hideDone ? ` ${WORK_ITEM_TREE_HIDE_DONE_ATTR}="true"` : "") +
        (marker.spec.direction ? ` ${WORK_ITEM_TREE_DIRECTION_ATTR}="${marker.spec.direction}"` : "") +
        (marker.spec.layout ? ` ${WORK_ITEM_TREE_LAYOUT_ATTR}="${marker.spec.layout}"` : "") +
        ">Loading work item tree.</div>";

  return (
    `<div class="powerwiki-query-fallback" ${QUERY_FALLBACK_ATTR}="${marker.kind}">` +
    visual +
    `<div class="powerwiki-query-table" ${QUERY_FALLBACK_TABLE_ATTR}="${escape(spec.queryId)}" hidden></div>` +
    "</div>\n"
  );
}

/**
 * The core rule: a marker comment whose block ends on the line where a query
 * table starts, at the same nesting, turns that table into a chart or tree.
 */
export function applyQueryFallbackMarkers(state: StateCore, escape: Escape): void {
  const tokens = state.tokens;
  for (let index = 1; index < tokens.length; index += 1) {
    const table = tokens[index];
    const meta = table.meta as QueryTableTokenMeta | null;
    if (!meta?.queryTableId) {
      continue;
    }
    const comment: Token = tokens[index - 1];
    if (
      comment.type !== "html_block" ||
      !comment.map ||
      !table.map ||
      comment.map[1] !== table.map[0] ||
      comment.level !== table.level
    ) {
      continue;
    }
    const marker = parseFallbackMarker(comment.content, meta.queryTableId);
    if (!marker) {
      continue;
    }
    table.content = fallbackHtml(marker, meta.tableHtml, escape);
    if (marker.ok && marker.span > 1) {
      table.meta = { ...meta, span: marker.span } satisfies QueryTableTokenMeta;
    }
    // The comment is dropped by the sanitiser anyway; this keeps it out of the HTML.
    comment.content = "";
  }
}
