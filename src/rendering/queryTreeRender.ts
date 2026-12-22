// Paints a work item tree drawn from a saved tree query (a query table with a
// `<!-- powerwiki: tree -->` marker; see queryFallbackMarker.ts). The drawing
// is the `::: workitem-tree :::` one (workItemTreeRender.ts); only where the
// work items come from differs.

import {
  QUERY_TREE_ATTR,
  WORK_ITEM_TREE_DIRECTION_ATTR,
  WORK_ITEM_TREE_HIDE_DONE_ATTR,
  WORK_ITEM_TREE_LAYOUT_ATTR,
  WORK_ITEM_TREE_TYPES_ATTR,
} from "./adoWorkItemsPlugin";
import { isQueryId } from "./queryChart";
import { notATreeQueryMessage, toQueryWorkItemTree, type QueryTreeData, type QueryTreeSpec } from "./queryTree";
import { parseTreeDirection, parseTreeLayout, parseTypeList } from "./workItemTree";
import { renderWorkItemTree, renderWorkItemTreeMessage, type WorkItemTreeRenderOptions } from "./workItemTreeRender";
import { setWidgetBusy } from "./widgetLoading";

export type QueryTreeLoader = (queryId: string) => Promise<QueryTreeData>;

export const QUERY_TREE_UNAVAILABLE = "Azure Boards work item trees are unavailable here.";
const INVALID_PLACEHOLDER = "Work item tree: the tree's parameters are not valid.";

/**
 * Set on a tree whose query is not a parent–child tree query: the wrapper then
 * shows the message and the query's table together (queryFallbackRender.ts).
 */
export const QUERY_TREE_FLAT_ATTR = "data-powerwiki-query-tree-flat";

/**
 * Reads a query tree placeholder's parameters back from the DOM, checked again
 * as raw HTML in a page can carry the same attributes; undefined when invalid.
 */
export function readQueryTreeSpec(element: HTMLElement): QueryTreeSpec | undefined {
  const queryId = element.getAttribute(QUERY_TREE_ATTR) ?? "";
  const typesText = element.getAttribute(WORK_ITEM_TREE_TYPES_ATTR);
  const types = typesText === null ? { ok: true as const, types: [] } : parseTypeList(typesText);
  const directionText = element.getAttribute(WORK_ITEM_TREE_DIRECTION_ATTR);
  const direction = directionText === null ? undefined : parseTreeDirection(directionText);
  const layoutText = element.getAttribute(WORK_ITEM_TREE_LAYOUT_ATTR);
  const layout = layoutText === null ? undefined : parseTreeLayout(layoutText);

  if (!isQueryId(queryId) || !types.ok || (directionText !== null && !direction) || (layoutText !== null && !layout)) {
    return undefined;
  }
  return {
    queryId,
    types: types.types,
    hideDone: element.getAttribute(WORK_ITEM_TREE_HIDE_DONE_ATTR) === "true",
    ...(direction ? { direction } : {}),
    ...(layout ? { layout } : {}),
  };
}

/**
 * Draws a query's tree, or says why it cannot: not a tree query (the table is
 * then shown with the message), or no work items.
 */
export function renderQueryTree(
  container: HTMLElement,
  spec: QueryTreeSpec,
  data: QueryTreeData,
  options: Pick<WorkItemTreeRenderOptions, "narrow" | "forExport"> = {}
): void {
  const notATree = notATreeQueryMessage(data.queryKind);
  container.toggleAttribute(QUERY_TREE_FLAT_ATTR, Boolean(notATree));
  if (notATree) {
    renderWorkItemTreeMessage(container, notATree);
    return;
  }
  if (data.roots.length === 0) {
    renderWorkItemTreeMessage(container, "No work items matched this query.", false);
    return;
  }
  const tree = toQueryWorkItemTree(spec, data);
  renderWorkItemTree(container, tree.spec, tree.data, {
    ...options,
    query: { name: data.name, nativeUrl: data.nativeUrl, queryRoot: tree.queryRoot },
  });
}

export interface QueryTreeEnrichmentContext {
  readonly cache: Map<string, QueryTreeData>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadQueryTree?: QueryTreeLoader;
  readonly onSettled: () => void;
  readonly narrow?: boolean;
}

/** The live preview's pass: paints cached results and starts one load per query. Safe to repeat. */
export function enrichQueryTrees(container: HTMLElement, ctx: QueryTreeEnrichmentContext): void {
  for (const element of placeholders(container)) {
    const spec = readQueryTreeSpec(element);
    if (!spec) {
      renderWorkItemTreeMessage(element, INVALID_PLACEHOLDER);
      continue;
    }

    setWidgetBusy(element, false);
    const key = spec.queryId;
    const cached = ctx.cache.get(key);
    if (cached) {
      renderQueryTree(element, spec, cached, { narrow: ctx.narrow });
      continue;
    }
    const cachedError = ctx.errorCache.get(key);
    if (cachedError) {
      renderWorkItemTreeMessage(element, cachedError);
      continue;
    }

    const load = ctx.onLoadQueryTree;
    if (!load) {
      ctx.errorCache.set(key, QUERY_TREE_UNAVAILABLE);
      renderWorkItemTreeMessage(element, QUERY_TREE_UNAVAILABLE);
      continue;
    }

    renderWorkItemTreeMessage(element, `Loading query ${spec.queryId}.`, false);
    setWidgetBusy(element, true);
    if (ctx.inFlight.has(key)) {
      continue;
    }
    ctx.inFlight.add(key);
    void load(spec.queryId)
      .then((data) => {
        ctx.cache.set(key, data);
        ctx.errorCache.delete(key);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(key, formatError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(key);
        ctx.onSettled();
      });
  }
}

/** The exporters' pass: loads each query once and paints its tree before Mermaid runs. */
export async function loadQueryTreesForExport(container: HTMLElement, load: QueryTreeLoader | undefined): Promise<void> {
  const loaded = new Map<string, Promise<QueryTreeData>>();
  for (const element of placeholders(container)) {
    const spec = readQueryTreeSpec(element);
    if (!spec) {
      renderWorkItemTreeMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    if (!load) {
      renderWorkItemTreeMessage(element, QUERY_TREE_UNAVAILABLE);
      continue;
    }
    let data = loaded.get(spec.queryId);
    if (!data) {
      data = load(spec.queryId);
      loaded.set(spec.queryId, data);
    }
    try {
      renderQueryTree(element, spec, await data, { forExport: true });
    } catch (error: unknown) {
      renderWorkItemTreeMessage(element, formatError(error));
    }
  }
}

function placeholders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[${QUERY_TREE_ATTR}]`));
}

function formatError(error: unknown): string {
  return error instanceof Error ? `Unable to load work item tree: ${error.message}` : "Unable to load work item tree.";
}
