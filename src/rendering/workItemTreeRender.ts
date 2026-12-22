// Paints a `::: workitem-tree :::` placeholder: a header like the query
// table's, then a <pre class="mermaid"> holding the generated flowchart. The
// live preview and the exporters run their usual Mermaid pass afterwards, and
// the preview then makes each drawn work item clickable and focusable
// (Mermaid's own `click` directives are off under securityLevel "strict").

import {
  WORK_ITEM_TREE_ATTR,
  WORK_ITEM_TREE_DEPTH_ATTR,
  WORK_ITEM_TREE_HIDE_DONE_ATTR,
  WORK_ITEM_TREE_TYPES_ATTR,
} from "./adoWorkItemsPlugin";
import {
  describeWorkItemTree,
  MAX_TREE_DEPTH,
  MIN_TREE_DEPTH,
  parseTypeList,
  parseWorkItemId,
  toWorkItemTreeDiagram,
  workItemIdFromNodeId,
  type WorkItemTreeData,
  type WorkItemTreeSpec,
} from "./workItemTree";

/** What the container currently shows, so a repeat enrichment pass leaves a drawn tree alone. */
const RENDERED_ATTR = "data-powerwiki-tree-rendered";
/** Set on each drawn work item node once it opens the work item form. */
export const TREE_ITEM_ATTR = "data-powerwiki-tree-item";
export const TREE_ITEM_SELECTOR = `[${TREE_ITEM_ATTR}]`;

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

  if (rootId === undefined || !/^\d$/.test(depthText) || depth < MIN_TREE_DEPTH || depth > MAX_TREE_DEPTH || !types.ok) {
    return undefined;
  }

  return { rootId, depth, types: types.types, hideDone: element.getAttribute(WORK_ITEM_TREE_HIDE_DONE_ATTR) === "true" };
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

/**
 * Draws the tree for loaded data. Idempotent: when the container already shows
 * this exact tree (drawn or still waiting for Mermaid) it is left as is, so
 * re-running enrichment never throws away a rendered SVG.
 */
export function renderWorkItemTree(container: HTMLElement, spec: WorkItemTreeSpec, data: WorkItemTreeData): void {
  const diagram = toWorkItemTreeDiagram(spec, data);
  if (!diagram.root) {
    renderWorkItemTreeMessage(
      container,
      `Work item tree: work item ${spec.rootId} does not exist, or you do not have permission to see it.`
    );
    return;
  }

  const state = `tree:${diagram.source}`;
  if (container.getAttribute(RENDERED_ATTR) === state) {
    return;
  }
  container.setAttribute(RENDERED_ATTR, state);
  container.replaceChildren();
  container.classList.remove("powerwiki-query-table-error");

  const header = document.createElement("div");
  header.className = "powerwiki-query-table-header";

  const title = document.createElement("strong");
  const root = diagram.root;
  title.textContent = `${root.type ?? "Work item"} ${root.id}${root.title ? `: ${root.title}` : ""}`;
  header.appendChild(title);

  const count = document.createElement("span");
  count.textContent = `${diagram.shown} item${diagram.shown === 1 ? "" : "s"}`;
  header.appendChild(count);
  container.appendChild(header);

  const chart = document.createElement("pre");
  chart.className = "mermaid";
  chart.textContent = diagram.source;
  container.appendChild(chart);

  const note = document.createElement("p");
  note.className = "powerwiki-query-chart-note";
  note.textContent = describeWorkItemTree(spec, diagram, data);
  container.appendChild(note);
}

/**
 * Makes each drawn work item in every rendered tree open its work item form:
 * the node gets the work item id, a tab stop and a link role, and
 * MarkdownPreview's click and key handlers do the rest. Run after each Mermaid
 * pass, since a theme change redraws the SVG.
 */
export function wireWorkItemTreeNodes(container: HTMLElement): void {
  const nodes = container.querySelectorAll<SVGGElement>(
    `[${WORK_ITEM_TREE_ATTR}] pre.mermaid-rendered svg g.node`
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
  const element = target instanceof Element ? target.closest(TREE_ITEM_SELECTOR) : null;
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

    const key = workItemTreeKey(spec);
    const cached = ctx.cache.get(key);
    if (cached) {
      renderWorkItemTree(element, spec, cached);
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
      renderWorkItemTree(element, spec, await data);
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
