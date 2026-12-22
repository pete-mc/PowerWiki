// Paints a `::: workitem-tree :::` placeholder: a header like the query
// table's, then a <pre class="mermaid"> holding the generated flowchart. The
// live preview and the exporters run their usual Mermaid pass afterwards, and
// the preview then makes each drawn work item clickable and focusable
// (Mermaid's own `click` directives are off under securityLevel "strict").

import {
  QUERY_TREE_ATTR,
  WORK_ITEM_TREE_ATTR,
  WORK_ITEM_TREE_DEPTH_ATTR,
  WORK_ITEM_TREE_DIRECTION_ATTR,
  WORK_ITEM_TREE_HIDE_DONE_ATTR,
  WORK_ITEM_TREE_LAYOUT_ATTR,
  WORK_ITEM_TREE_TYPES_ATTR,
} from "./adoWorkItemsPlugin";
import {
  describeWorkItemTree,
  MAX_TREE_DEPTH,
  MIN_TREE_DEPTH,
  parseTreeDirection,
  parseTreeLayout,
  parseTypeList,
  parseWorkItemId,
  toWorkItemTreeDiagram,
  workItemIdFromNodeId,
  type TreeLayout,
  type WorkItemTreeData,
  type WorkItemTreeSpec,
} from "./workItemTree";
import { createExportTreeList, createTreeList, TREE_ITEM_ATTR, TREE_ITEM_SELECTOR } from "./workItemTreeList";
import { setWidgetBusy } from "./widgetLoading";

export { TREE_ITEM_ATTR, TREE_ITEM_SELECTOR };

/** What the container currently shows, so a repeat enrichment pass leaves a drawn tree alone. */
const RENDERED_ATTR = "data-powerwiki-tree-rendered";
/** The view the reader switched to with the header's toggle; forgotten when the page re-renders. */
const VIEW_CHOICE_ATTR = "data-powerwiki-tree-choice";
/** On the header's "Show list" / "Show diagram" button: the view it switches to. */
export const TREE_VIEW_TOGGLE_ATTR = "data-powerwiki-tree-view-toggle";
const TREE_VIEW_TOGGLE_SELECTOR = `[${TREE_VIEW_TOGGLE_ATTR}]`;
/** Every drawn tree: a `::: workitem-tree :::`, or one drawn from a tree query. */
const ANY_TREE_SELECTOR = `[${WORK_ITEM_TREE_ATTR}], [${QUERY_TREE_ATTR}]`;

/**
 * Reads a tree placeholder's parameters back from the DOM. The renderer wrote
 * them from a validated directive, but raw HTML in a page can carry the same
 * attributes, so they are checked again; an invalid set yields undefined.
 */
export function readWorkItemTreeSpec(element: HTMLElement): WorkItemTreeSpec | undefined {
  const rootId = parseWorkItemId(element.getAttribute(WORK_ITEM_TREE_ATTR) ?? "");
  const depthText = element.getAttribute(WORK_ITEM_TREE_DEPTH_ATTR) ?? "";
  const depth = Number(depthText);
  const typesText = element.getAttribute(WORK_ITEM_TREE_TYPES_ATTR);
  const types = typesText === null ? { ok: true as const, types: [] } : parseTypeList(typesText);
  const directionText = element.getAttribute(WORK_ITEM_TREE_DIRECTION_ATTR);
  const direction = directionText === null ? undefined : parseTreeDirection(directionText);
  const layoutText = element.getAttribute(WORK_ITEM_TREE_LAYOUT_ATTR);
  const layout = layoutText === null ? undefined : parseTreeLayout(layoutText);

  if (
    rootId === undefined ||
    !/^\d$/.test(depthText) ||
    depth < MIN_TREE_DEPTH ||
    depth > MAX_TREE_DEPTH ||
    !types.ok ||
    (directionText !== null && !direction) ||
    (layoutText !== null && !layout)
  ) {
    return undefined;
  }

  return {
    rootId,
    depth,
    types: types.types,
    hideDone: element.getAttribute(WORK_ITEM_TREE_HIDE_DONE_ATTR) === "true",
    ...(direction ? { direction } : {}),
    ...(layout ? { layout } : {}),
  };
}

/** Cache key for a tree's data: filters are applied in the browser, so only the depth matters. */
export function workItemTreeKey(spec: Pick<WorkItemTreeSpec, "rootId" | "depth">): string {
  return `${spec.rootId}|${spec.depth}`;
}

export function renderWorkItemTreeMessage(container: HTMLElement, message: string, isError = true): void {
  const state = `${isError ? "error" : "status"}:${message}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.replaceChildren();
  container.classList.toggle("powerwiki-query-table-error", isError);

  const paragraph = document.createElement("p");
  paragraph.className = "powerwiki-query-table-status";
  paragraph.textContent = message;
  container.appendChild(paragraph);
}

export interface WorkItemTreeRenderOptions {
  /** The app is in its narrow (phone) layout: a tree without `layout=` shows as a list. */
  readonly narrow?: boolean;
  /** Painting for Word or PDF: no toggle, and a plain bullet list for `layout=list`. */
  readonly forExport?: boolean;
  /** The tree comes from a saved tree query: its header names the query, not the root. */
  readonly query?: {
    readonly name?: string;
    readonly nativeUrl?: string;
    /** The root is the box standing for the query, so it is not counted as a work item. */
    readonly queryRoot: boolean;
  };
}

/**
 * The view a tree shows: the one the reader switched to, else the directive's
 * `layout`, else a list in the narrow layout and a diagram everywhere else.
 * Exports print the directive's layout, or the diagram.
 */
export function chooseTreeView(spec: WorkItemTreeSpec, options: WorkItemTreeRenderOptions, choice?: string | null): TreeLayout {
  if (options.forExport) {
    return spec.layout ?? "diagram";
  }
  return parseTreeLayout(choice ?? "") ?? spec.layout ?? (options.narrow ? "list" : "diagram");
}

/**
 * Draws the tree for loaded data. Idempotent: when the container already shows
 * this exact tree (drawn or still waiting for Mermaid) it is left as is, so
 * re-running enrichment never throws away a rendered SVG or a list's
 * expanded and collapsed levels.
 */
export function renderWorkItemTree(
  container: HTMLElement,
  spec: WorkItemTreeSpec,
  data: WorkItemTreeData,
  options: WorkItemTreeRenderOptions = {}
): void {
  const diagram = toWorkItemTreeDiagram(spec, data);
  if (!diagram.root) {
    renderWorkItemTreeMessage(
      container,
      `Work item tree: work item ${spec.rootId} does not exist, or you do not have permission to see it.`
    );
    return;
  }

  const view = chooseTreeView(spec, options, container.getAttribute(VIEW_CHOICE_ATTR));
  // The toggle is offered where the screen chose the view, not the author.
  const toggle = !options.forExport && spec.layout === undefined && (options.narrow || container.hasAttribute(VIEW_CHOICE_ATTR));
  const content =
    view === "diagram"
      ? diagram.source
      : JSON.stringify(diagram.tree.order.map(({ item, more }) => [item.id, item.type, item.title, item.state, item.color, item.typeColor, more]));
  const state = `tree:${view}:${toggle ? "toggle" : ""}:${options.forExport ? "export" : ""}:${options.query?.name ?? ""}|${options.query?.nativeUrl ?? ""}:${content}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.setAttribute("data-powerwiki-tree-view", view);
  container.replaceChildren();
  container.classList.remove("powerwiki-query-table-error");

  const header = document.createElement("div");
  header.className = "powerwiki-query-table-header";

  const title = document.createElement("strong");
  const root = diagram.root;
  const query = options.query;
  const titleText = query
    ? query.name || "Azure Boards query"
    : `${root.type ?? "Work item"} ${root.id}${root.title ? `: ${root.title}` : ""}`;
  title.textContent = titleText;
  header.appendChild(title);

  // The query's own box is not a work item.
  const uncounted = query?.queryRoot ? 1 : 0;
  const shown = diagram.shown - uncounted;
  const count = document.createElement("span");
  count.textContent = `${shown} item${shown === 1 ? "" : "s"}`;
  header.appendChild(count);

  if (query?.nativeUrl) {
    const nativeLink = document.createElement("a");
    nativeLink.href = query.nativeUrl;
    nativeLink.rel = "noopener noreferrer";
    nativeLink.target = "_blank";
    nativeLink.textContent = "Open in Azure DevOps";
    header.appendChild(nativeLink);
  }

  if (toggle) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "powerwiki-tree-view-toggle";
    const other: TreeLayout = view === "list" ? "diagram" : "list";
    button.setAttribute(TREE_VIEW_TOGGLE_ATTR, other);
    button.textContent = other === "list" ? "Show list" : "Show diagram";
    header.appendChild(button);
  }
  container.appendChild(header);

  if (view === "list") {
    container.appendChild(
      options.forExport
        ? createExportTreeList(diagram.tree, data.project)
        : createTreeList(diagram.tree, data.project, `Work item tree: ${titleText}`)
    );
  } else {
    const chart = document.createElement("pre");
    chart.className = "mermaid";
    chart.textContent = diagram.source;
    container.appendChild(chart);
  }

  const note = document.createElement("p");
  note.className = "powerwiki-query-chart-note";
  note.textContent = describeWorkItemTree(
    spec,
    { ...diagram, shown, matched: diagram.matched - uncounted },
    data,
    view,
    Boolean(query)
  );
  container.appendChild(note);
}

/**
 * The header's "Show list" / "Show diagram" button: records the reader's
 * choice on the tree (for this render of the page only) and returns the tree,
 * which the caller then repaints. Undefined when the target is not a toggle.
 */
export function switchWorkItemTreeView(target: EventTarget | null): HTMLElement | undefined {
  const button = target instanceof Element ? target.closest<HTMLElement>(TREE_VIEW_TOGGLE_SELECTOR) : null;
  const tree = button?.closest<HTMLElement>(ANY_TREE_SELECTOR);
  const view = parseTreeLayout(button?.getAttribute(TREE_VIEW_TOGGLE_ATTR) ?? "");
  if (!tree || !view) {
    return undefined;
  }
  tree.setAttribute(VIEW_CHOICE_ATTR, view);
  return tree;
}

/**
 * Makes each drawn work item in every rendered tree open its work item form:
 * the node gets the work item id, a tab stop and a link role, and
 * MarkdownPreview's click and key handlers do the rest. Run after each Mermaid
 * pass, since a theme change redraws the SVG.
 */
export function wireWorkItemTreeNodes(container: HTMLElement): void {
  const nodes = container.querySelectorAll<SVGGElement>(
    [WORK_ITEM_TREE_ATTR, QUERY_TREE_ATTR].map((attr) => `[${attr}] pre.mermaid-rendered svg g.node`).join(", ")
  );
  for (const node of Array.from(nodes)) {
    if (node.hasAttribute(TREE_ITEM_ATTR)) {
      continue;
    }
    const id = workItemIdFromNodeId(node.getAttribute("data-id")) ?? workItemIdFromNodeId(node.id);
    if (id === undefined) {
      continue;
    }
    const label = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    node.setAttribute(TREE_ITEM_ATTR, String(id));
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "link");
    node.setAttribute("aria-label", `Open work item ${id}${label ? `: ${label}` : ""}`);
  }
}

/** The work item a click or key press on a tree node should open, if any. */
export function treeItemIdFromEvent(target: EventTarget | null): number | undefined {
  // The nearest list item, so "+N more" (an item that is not a work item)
  // never opens the work item it is listed under.
  const element = target instanceof Element ? target.closest(`${TREE_ITEM_SELECTOR}, [role="treeitem"]`) : null;
  return element ? parseWorkItemId(element.getAttribute(TREE_ITEM_ATTR) ?? "") : undefined;
}

export type WorkItemTreeLoader = (rootId: number, depth: number) => Promise<WorkItemTreeData>;

export const WORK_ITEM_TREE_UNAVAILABLE = "Azure Boards work item trees are unavailable here.";
const INVALID_PLACEHOLDER = "Work item tree: the tree's parameters are not valid.";

export interface WorkItemTreeEnrichmentContext {
  readonly cache: Map<string, WorkItemTreeData>;
  readonly errorCache: Map<string, string>;
  readonly inFlight: Set<string>;
  readonly onLoadWorkItemTree?: WorkItemTreeLoader;
  readonly onSettled: () => void;
  /** The app is in its narrow (phone) layout. */
  readonly narrow?: boolean;
}

/**
 * The live preview's pass: paints cached results and starts one load per
 * root and depth. Safe to call repeatedly, like the query chart's pass.
 */
export function enrichWorkItemTrees(container: HTMLElement, ctx: WorkItemTreeEnrichmentContext): void {
  for (const element of placeholders(container)) {
    const spec = readWorkItemTreeSpec(element);
    if (!spec) {
      renderWorkItemTreeMessage(element, INVALID_PLACEHOLDER);
      continue;
    }

    setWidgetBusy(element, false);
    const key = workItemTreeKey(spec);
    const cached = ctx.cache.get(key);
    if (cached) {
      renderWorkItemTree(element, spec, cached, { narrow: ctx.narrow });
      continue;
    }
    const cachedError = ctx.errorCache.get(key);
    if (cachedError) {
      renderWorkItemTreeMessage(element, cachedError);
      continue;
    }

    const load = ctx.onLoadWorkItemTree;
    if (!load) {
      ctx.errorCache.set(key, WORK_ITEM_TREE_UNAVAILABLE);
      renderWorkItemTreeMessage(element, WORK_ITEM_TREE_UNAVAILABLE);
      continue;
    }

    renderWorkItemTreeMessage(element, `Loading work item ${spec.rootId}.`, false);
    setWidgetBusy(element, true);
    if (ctx.inFlight.has(key)) {
      continue;
    }
    ctx.inFlight.add(key);
    void load(spec.rootId, spec.depth)
      .then((data) => {
        ctx.cache.set(key, data);
        ctx.errorCache.delete(key);
      })
      .catch((error: unknown) => {
        ctx.errorCache.set(key, formatTreeError(error));
      })
      .finally(() => {
        ctx.inFlight.delete(key);
        ctx.onSettled();
      });
  }
}

/** The exporters' pass: loads each tree once and paints it before Mermaid runs. */
export async function loadWorkItemTreesForExport(
  container: HTMLElement,
  load: WorkItemTreeLoader | undefined
): Promise<void> {
  const loaded = new Map<string, Promise<WorkItemTreeData>>();
  for (const element of placeholders(container)) {
    const spec = readWorkItemTreeSpec(element);
    if (!spec) {
      renderWorkItemTreeMessage(element, INVALID_PLACEHOLDER);
      continue;
    }
    if (!load) {
      renderWorkItemTreeMessage(element, WORK_ITEM_TREE_UNAVAILABLE);
      continue;
    }
    const key = workItemTreeKey(spec);
    let data = loaded.get(key);
    if (!data) {
      data = load(spec.rootId, spec.depth);
      loaded.set(key, data);
    }
    try {
      renderWorkItemTree(element, spec, await data, { forExport: true });
    } catch (error: unknown) {
      renderWorkItemTreeMessage(element, formatTreeError(error));
    }
  }
}

function placeholders(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[${WORK_ITEM_TREE_ATTR}]`));
}

function formatTreeError(error: unknown): string {
  return error instanceof Error ? `Unable to load work item tree: ${error.message}` : "Unable to load work item tree.";
}
