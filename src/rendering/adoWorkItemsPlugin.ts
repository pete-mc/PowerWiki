import type { MarkdownIt, StateBlock, StateCore, Token } from "markdown-it";

import { parseQueryChartArgs } from "./queryChart";
import { applyQueryFallbackMarkers, type QueryTableTokenMeta } from "./queryFallbackMarker";
import { parseWorkItemTreeArgs } from "./workItemTree";

/**
 * markdown-it 15 dropped its deep export paths, so `markdown-it/lib/token.mjs`
 * no longer resolves and `Token` is only exported as a type. The parser still
 * hands the constructor out on its state, which is the supported way to build
 * tokens outside a `state.push`, so it is threaded through the helpers below.
 */
type TokenConstructor = StateCore["Token"];

export const QUERY_TABLE_ATTR = "data-powerwiki-query-id";
export const QUERY_TABLE_SELECTOR = `[${QUERY_TABLE_ATTR}]`;
/** Carries the query id of a `::: query-chart :::` placeholder. */
export const QUERY_CHART_ATTR = "data-powerwiki-query-chart";
export const QUERY_CHART_SELECTOR = `[${QUERY_CHART_ATTR}]`;
export const QUERY_CHART_TYPE_ATTR = "data-powerwiki-chart-type";
export const QUERY_CHART_GROUP_BY_ATTR = "data-powerwiki-chart-group-by";
export const QUERY_CHART_TITLE_ATTR = "data-powerwiki-chart-title";
export const QUERY_CHART_TOP_ATTR = "data-powerwiki-chart-top";
/** Carries the root work item id of a `::: workitem-tree :::` placeholder. */
export const WORK_ITEM_TREE_ATTR = "data-powerwiki-workitem-tree";
export const WORK_ITEM_TREE_DEPTH_ATTR = "data-powerwiki-tree-depth";
export const WORK_ITEM_TREE_TYPES_ATTR = "data-powerwiki-tree-types";
export const WORK_ITEM_TREE_HIDE_DONE_ATTR = "data-powerwiki-tree-hide-done";
export const WORK_ITEM_TREE_DIRECTION_ATTR = "data-powerwiki-tree-direction";
export const WORK_ITEM_TREE_LAYOUT_ATTR = "data-powerwiki-tree-layout";
/**
 * Carries the query id of a work item tree drawn from a saved tree query (a
 * query table with a `<!-- powerwiki: tree -->` marker). Its options use the
 * WORK_ITEM_TREE_* attributes above, except depth, which the query decides.
 */
export const QUERY_TREE_ATTR = "data-powerwiki-query-tree";
/** On the wrapper of a query table drawn as a chart or tree: "chart" or "tree". */
export const QUERY_FALLBACK_ATTR = "data-powerwiki-fallback";
export const QUERY_FALLBACK_SELECTOR = `[${QUERY_FALLBACK_ATTR}]`;
/** On the wrapper's table slot: the query id the table loads once the reader asks for it. */
export const QUERY_FALLBACK_TABLE_ATTR = "data-powerwiki-fallback-table";
export const WORK_ITEM_ATTR = "data-powerwiki-work-item-id";
export const WORK_ITEM_SELECTOR = `[${WORK_ITEM_ATTR}]`;

/**
 * Adds Azure DevOps work item conveniences while keeping the stored Markdown
 * portable:
 *
 *   :::query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61
 *   :::
 *   ::: query-chart 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 type=pie groupBy=System.State :::
 *   ::: workitem-tree 1234 depth=2 :::
 *   #1234
 *
 * The older one-line query table "::: query-table <id> :::" still renders here,
 * but the built-in wiki cannot read it; see src/wiki/queryTableSyntax.ts. A
 * `<!-- powerwiki: chart … -->` or `<!-- powerwiki: tree … -->` comment
 * directly above a query table draws it as a chart or tree here and leaves the
 * table for the built-in wiki; see queryFallbackMarker.ts.
 */
export function adoWorkItemsPlugin(md: MarkdownIt): void {
  md.block.ruler.before("fence", "query_table", (state, startLine, endLine, silent) => {
    if (state.tShift[startLine] < 0) {
      return false;
    }

    const lineStart = state.bMarks[startLine] + state.tShift[startLine];
    const lineEnd = state.eMarks[startLine];
    const openingLine = state.src.slice(lineStart, lineEnd).trim();
    const inlineMatch = /^:::\s*query-table\s+([^\s:]+)\s*:::\s*$/i.exec(openingLine);
    const blockMatch = /^:::\s*query-table\s+([^\s:]+)\s*$/i.exec(openingLine);

    if (!inlineMatch && !blockMatch) {
      return false;
    }

    if (silent) {
      return true;
    }

    let nextLine = startLine + 1;
    if (blockMatch) {
      while (nextLine < endLine) {
        const closeStart = state.bMarks[nextLine] + state.tShift[nextLine];
        const closeEnd = state.eMarks[nextLine];
        if (state.src.slice(closeStart, closeEnd).trim() === ":::") {
          nextLine += 1;
          break;
        }
        nextLine += 1;
      }
    }

    const queryId = inlineMatch?.[1] ?? blockMatch?.[1] ?? "";
    const token = state.push("html_block", "", 0);
    token.content =
      `<div class="powerwiki-query-table" ${QUERY_TABLE_ATTR}="${md.utils.escapeHtml(queryId)}">` +
      "Loading query." +
      "</div>\n";
    // For a `<!-- powerwiki: … -->` marker directly above (queryFallbackMarker.ts).
    token.meta = { queryTableId: queryId, tableHtml: token.content } satisfies QueryTableTokenMeta;
    token.map = [startLine, nextLine];

    state.line = nextLine;
    return true;
  });

  md.block.ruler.before("fence", "query_chart", (state, startLine, endLine, silent) => {
    if (state.tShift[startLine] < 0) {
      return false;
    }

    const lineStart = state.bMarks[startLine] + state.tShift[startLine];
    const lineEnd = state.eMarks[startLine];
    const openingLine = state.src.slice(lineStart, lineEnd).trim();
    const inlineMatch = /^:::\s*query-chart(?:\s+(.*?))?\s*:::\s*$/i.exec(openingLine);
    const blockMatch = inlineMatch ? null : /^:::\s*query-chart(?:\s+(.*))?$/i.exec(openingLine);

    if (!inlineMatch && !blockMatch) {
      return false;
    }

    if (silent) {
      return true;
    }

    const nextLine = blockMatch ? skipToClosingFence(state, startLine + 1, endLine) : startLine + 1;
    const parsed = parseQueryChartArgs(inlineMatch?.[1] ?? blockMatch?.[1] ?? "");
    const escape = md.utils.escapeHtml;
    const token = state.push("html_block", "", 0);
    if (parsed.ok) {
      const { spec } = parsed;
      token.content =
        `<div class="powerwiki-query-chart" ${QUERY_CHART_ATTR}="${escape(spec.queryId)}"` +
        ` ${QUERY_CHART_TYPE_ATTR}="${spec.type}"` +
        ` ${QUERY_CHART_GROUP_BY_ATTR}="${escape(spec.groupBy)}"` +
        (spec.title ? ` ${QUERY_CHART_TITLE_ATTR}="${escape(spec.title)}"` : "") +
        ` ${QUERY_CHART_TOP_ATTR}="${spec.top}">` +
        "Loading query chart." +
        "</div>\n";
    } else {
      token.content =
        '<div class="powerwiki-query-chart powerwiki-query-table-error">' +
        `<p class="powerwiki-query-table-status">Query chart: ${escape(parsed.error)}</p>` +
        "</div>\n";
    }
    token.map = [startLine, nextLine];

    state.line = nextLine;
    return true;
  });

  md.block.ruler.before("fence", "workitem_tree", (state, startLine, endLine, silent) => {
    if (state.tShift[startLine] < 0) {
      return false;
    }

    const lineStart = state.bMarks[startLine] + state.tShift[startLine];
    const lineEnd = state.eMarks[startLine];
    const openingLine = state.src.slice(lineStart, lineEnd).trim();
    const inlineMatch = /^:::\s*workitem-tree(?:\s+(.*?))?\s*:::\s*$/i.exec(openingLine);
    const blockMatch = inlineMatch ? null : /^:::\s*workitem-tree(?:\s+(.*))?$/i.exec(openingLine);

    if (!inlineMatch && !blockMatch) {
      return false;
    }

    if (silent) {
      return true;
    }

    const nextLine = blockMatch ? skipToClosingFence(state, startLine + 1, endLine) : startLine + 1;
    const parsed = parseWorkItemTreeArgs(inlineMatch?.[1] ?? blockMatch?.[1] ?? "");
    const escape = md.utils.escapeHtml;
    const token = state.push("html_block", "", 0);
    if (parsed.ok) {
      const { spec } = parsed;
      token.content =
        `<div class="powerwiki-workitem-tree" ${WORK_ITEM_TREE_ATTR}="${spec.rootId}"` +
        ` ${WORK_ITEM_TREE_DEPTH_ATTR}="${spec.depth}"` +
        (spec.types.length > 0 ? ` ${WORK_ITEM_TREE_TYPES_ATTR}="${escape(spec.types.join(","))}"` : "") +
        (spec.hideDone ? ` ${WORK_ITEM_TREE_HIDE_DONE_ATTR}="true"` : "") +
        (spec.direction ? ` ${WORK_ITEM_TREE_DIRECTION_ATTR}="${spec.direction}"` : "") +
        (spec.layout ? ` ${WORK_ITEM_TREE_LAYOUT_ATTR}="${spec.layout}"` : "") +
        ">Loading work item tree.</div>\n";
    } else {
      token.content =
        '<div class="powerwiki-workitem-tree powerwiki-query-table-error">' +
        `<p class="powerwiki-query-table-status">Work item tree: ${escape(parsed.error)}</p>` +
        "</div>\n";
    }
    token.map = [startLine, nextLine];

    state.line = nextLine;
    return true;
  });

  md.core.ruler.after("block", "query_fallback_markers", (state) => {
    applyQueryFallbackMarkers(state, md.utils.escapeHtml);
  });

  md.core.ruler.after("inline", "work_item_badges", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline" || !token.children) {
        continue;
      }

      token.children = replaceWorkItemReferences(token.children, state.Token);
    }
  });
}

/** The line after the block's closing `:::`, or `endLine` when it is never closed. */
function skipToClosingFence(state: StateBlock, fromLine: number, endLine: number): number {
  let nextLine = fromLine;
  while (nextLine < endLine) {
    const closeStart = state.bMarks[nextLine] + state.tShift[nextLine];
    const closeEnd = state.eMarks[nextLine];
    nextLine += 1;
    if (state.src.slice(closeStart, closeEnd).trim() === ":::") {
      break;
    }
  }
  return nextLine;
}

function replaceWorkItemReferences(tokens: Token[], TokenCtor: TokenConstructor): Token[] {
  const replaced: Token[] = [];
  let linkDepth = 0;

  for (const token of tokens) {
    if (token.type === "link_open") {
      linkDepth += 1;
      replaced.push(token);
      continue;
    }

    if (token.type === "link_close") {
      linkDepth = Math.max(0, linkDepth - 1);
      replaced.push(token);
      continue;
    }

    if (token.type !== "text" || linkDepth > 0) {
      replaced.push(token);
      continue;
    }

    replaced.push(...splitWorkItemReferences(token, TokenCtor));
  }

  return replaced;
}

function splitWorkItemReferences(token: Token, TokenCtor: TokenConstructor): Token[] {
  const result: Token[] = [];
  const pattern = /(^|[^\w/])#([1-9]\d{0,9})(?=\b)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(token.content)) !== null) {
    const fullMatch = match[0];
    const prefix = match[1] ?? "";
    const id = match[2] ?? "";
    const badgeStart = match.index + prefix.length;

    if (badgeStart > cursor) {
      result.push(createTextToken(token.content.slice(cursor, badgeStart), TokenCtor));
    }

    result.push(createWorkItemBadge(id, TokenCtor));
    cursor = match.index + fullMatch.length;
  }

  if (cursor === 0) {
    return [token];
  }

  if (cursor < token.content.length) {
    result.push(createTextToken(token.content.slice(cursor), TokenCtor));
  }

  return result;
}

function createTextToken(content: string, TokenCtor: TokenConstructor): Token {
  const token = new TokenCtor("text", "", 0);
  token.content = content;
  return token;
}

function createWorkItemBadge(id: string, TokenCtor: TokenConstructor): Token {
  const wrapper = new TokenCtor("html_inline", "", 0);
  wrapper.content =
    `<a href="#" class="powerwiki-work-item-badge" ${WORK_ITEM_ATTR}="${id}" title="Open work item ${id}">#${id}</a>`;

  return wrapper;
}
