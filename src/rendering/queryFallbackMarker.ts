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
import { isQueryId, parseQueryChartArgs, type QueryChartSpec } from "./queryChart";
import { parseQueryTreeArgs, type QueryTreeSpec } from "./queryTree";

/** What the query_table rule records on its token, so the marker rule can find it. */
export interface QueryTableTokenMeta {
  readonly queryTableId: string;
  /** The table's own HTML, kept when a marker turns it into a chart or tree. */
  readonly tableHtml: string;
}

export type FallbackKind = "chart" | "tree";

export type FallbackMarker =
  | { readonly ok: true; readonly kind: "chart"; readonly spec: QueryChartSpec }
  | { readonly ok: true; readonly kind: "tree"; readonly spec: QueryTreeSpec }
  | { readonly ok: false; readonly label: string; readonly error: string };

// One comment on one line: `<!-- powerwiki: <kind> <params> -->`.
const MARKER = /^<!--[ \t]*powerwiki:[ \t]*([^\s>]*)(?:[ \t]+([^\r\n]*?))?[ \t]*-->$/i;

/** True when an HTML block is a PowerWiki marker comment, whatever its kind. */
export function isFallbackMarker(html: string): boolean {
  return MARKER.test(html.trim());
}

/**
 * Reads a marker comment for the query table `queryId` under it. Undefined when
 * the HTML is not a marker; an error for an unknown kind or invalid parameters.
 */
export function parseFallbackMarker(html: string, queryId: string): FallbackMarker | undefined {
  const match = MARKER.exec(html.trim());
  if (!match) {
    return undefined;
  }
  const kind = match[1].toLowerCase();
  const params = match[2] ?? "";

  if (kind === "chart") {
    if (!isQueryId(queryId)) {
      return { ok: false, label: "Query chart", error: `"${queryId}" is not a saved query id.` };
    }
    const parsed = parseQueryChartArgs(`${queryId} ${params}`);
    return parsed.ok ? { ok: true, kind, spec: parsed.spec } : { ok: false, label: "Query chart", error: parsed.error };
  }
  if (kind === "tree") {
    if (!isQueryId(queryId)) {
      return { ok: false, label: "Work item tree", error: `"${queryId}" is not a saved query id.` };
    }
    const parsed = parseQueryTreeArgs(queryId, params);
    return parsed.ok ? { ok: true, kind, spec: parsed.spec } : { ok: false, label: "Work item tree", error: parsed.error };
  }
  return {
    ok: false,
    label: "PowerWiki",
    error: kind
      ? `Unknown kind "${match[1]}" in the comment above this query table. Use chart or tree.`
      : "Add a kind to the comment above this query table: chart or tree.",
  };
}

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

  const { spec } = marker;
  const visual =
    marker.kind === "chart"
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
    // The comment is dropped by the sanitiser anyway; this keeps it out of the HTML.
    comment.content = "";
  }
}
