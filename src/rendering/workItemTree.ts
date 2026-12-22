// Work item trees: `::: workitem-tree <id> depth=2 types=Epic,Feature hideDone :::`.
//
// Everything here is pure (no DOM, no host): parsing the directive, trimming
// the parent–child links to the requested depth, filtering, and generating the
// Mermaid flowchart that draws the tree. The diagram then goes through the
// same Mermaid pipeline as any other, so theming, the zoom overlay and the
// Word/PDF export apply to it unchanged.

import { mermaidString, tokenizeDirectiveArgs } from "./queryChart";

export interface WorkItemTreeSpec {
  readonly rootId: number;
  /** Levels of children below the root, 1–5. */
  readonly depth: number;
  /** Work item type names to show (case-insensitive); empty shows every type. */
  readonly types: readonly string[];
  /** Leaves out Completed and Removed items, unless they lead to items still open. */
  readonly hideDone: boolean;
  /** Which way the diagram grows; undefined means `auto`. */
  readonly direction?: TreeDirection;
  /** Diagram or indented list; undefined lets the reader's screen decide (a list on a phone). */
  readonly layout?: TreeLayout;
}

/** `down` draws children under their parent, `right` beside it (siblings stack vertically). */
export type TreeDirection = "auto" | "down" | "right";
export type TreeLayout = "diagram" | "list";
const DIRECTIONS: readonly TreeDirection[] = ["auto", "down", "right"];
const LAYOUTS: readonly TreeLayout[] = ["diagram", "list"];

/** The Azure Boards state categories. */
export type StateCategory = "Proposed" | "InProgress" | "Resolved" | "Completed" | "Removed";

export interface WorkItemTreeItem {
  readonly id: number;
  readonly type?: string;
  readonly title?: string;
  readonly state?: string;
  /** The state's category, as the work item type defines it. */
  readonly category?: string;
  /** The state's colour as Azure Boards gives it ("RRGGBB" or "#RRGGBB"). */
  readonly color?: string;
  /** The work item type's colour, as Azure Boards gives it. */
  readonly typeColor?: string;
  readonly project?: string;
}

export interface WorkItemTreeLink {
  readonly parent: number;
  readonly child: number;
}

/** What the host returns for a tree. */
export interface WorkItemTreeData {
  readonly rootId: number;
  /** Parent→child links, in the order Azure Boards returned them. */
  readonly links: readonly WorkItemTreeLink[];
  /** Every work item the reader can see; an id in `links` but not here is hidden. */
  readonly items: readonly WorkItemTreeItem[];
  /** The page's own project: items from other projects are labelled with theirs. */
  readonly project?: string;
  /** True when the tree had more work items than the host reads, so it is cut short. */
  readonly truncated?: boolean;
}

export type WorkItemTreeParseResult =
  | { readonly ok: true; readonly spec: WorkItemTreeSpec }
  | { readonly ok: false; readonly error: string };

export const DEFAULT_TREE_DEPTH = 2;
export const MIN_TREE_DEPTH = 1;
export const MAX_TREE_DEPTH = 5;
/** Children drawn under one item; the rest become one "+N more" node. */
export const MAX_TREE_CHILDREN = 25;
/** Work items drawn in one diagram. */
export const MAX_TREE_NODES = 150;

const KNOWN_PARAMETERS = new Set(["depth", "types", "hidedone", "direction", "layout"]);
const MAX_TYPE_NAME_LENGTH = 64;
const MAX_TITLE_LENGTH = 48;
/** Left-to-right boxes wrap the title instead: this many characters a line, at most three lines. */
const LR_TITLE_LINE = 30;
const LR_MAX_TITLE_LENGTH = 84;
const MAX_HEADING_LENGTH = 40;
const DONE_CATEGORIES = new Set(["completed", "removed"]);
const MAX_WORK_ITEM_ID = 2_147_483_647;

/**
 * Parses everything after `workitem-tree` on the directive line: the work item
 * id, then `depth=N`, `types=A,B` (quote names with spaces) and the bare flag
 * `hideDone`, `direction=auto|down|right` and `layout=diagram|list`. Unknown
 * or invalid parameters are reported, not ignored.
 */
export function parseWorkItemTreeArgs(text: string): WorkItemTreeParseResult {
  const tokens = tokenizeDirectiveArgs(text.trim());
  if (!tokens.ok) {
    return tokens;
  }

  const [first, ...rest] = tokens.values;
  const rootId = first && first.key === undefined ? parseWorkItemId(first.value) : undefined;
  if (rootId === undefined) {
    return { ok: false, error: "Add the work item's id: ::: workitem-tree <id> :::" };
  }

  let depth = DEFAULT_TREE_DEPTH;
  let types: string[] = [];
  let hideDone = false;
  let direction: TreeDirection | undefined;
  let layout: TreeLayout | undefined;
  const seen = new Set<string>();

  for (const token of rest) {
    let key: string;
    if (token.key === undefined) {
      key = token.value.toLowerCase();
      if (key !== "hidedone") {
        return { ok: false, error: `Unexpected "${token.value}". Use depth=N, types=A,B, hideDone, direction=… or layout=….` };
      }
    } else {
      key = token.key.toLowerCase();
      if (!KNOWN_PARAMETERS.has(key)) {
        return { ok: false, error: `Unknown parameter "${token.key}". Use depth, types, hideDone, direction or layout.` };
      }
    }
    if (seen.has(key)) {
      return { ok: false, error: `The parameter "${token.key ?? token.value}" is given twice.` };
    }
    seen.add(key);

    switch (key) {
      case "depth": {
        const value = Number(token.value);
        if (!/^\d+$/.test(token.value) || value < MIN_TREE_DEPTH || value > MAX_TREE_DEPTH) {
          return { ok: false, error: `depth must be a whole number from ${MIN_TREE_DEPTH} to ${MAX_TREE_DEPTH}.` };
        }
        depth = value;
        break;
      }
      case "types": {
        const parsed = parseTypeList(token.value);
        if (!parsed.ok) {
          return parsed;
        }
        types = parsed.types;
        break;
      }
      case "hidedone": {
        if (token.key === undefined) {
          hideDone = true;
          break;
        }
        const value = token.value.toLowerCase();
        if (value !== "true" && value !== "false") {
          return { ok: false, error: "hideDone is a flag: write hideDone (or hideDone=false)." };
        }
        hideDone = value === "true";
        break;
      }
      case "direction": {
        direction = parseTreeDirection(token.value);
        if (!direction) {
          return { ok: false, error: "direction must be auto, down or right." };
        }
        break;
      }
      case "layout": {
        layout = parseTreeLayout(token.value);
        if (!layout) {
          return { ok: false, error: "layout must be diagram or list." };
        }
        break;
      }
    }
  }

  return {
    ok: true,
    spec: { rootId, depth, types, hideDone, ...(direction ? { direction } : {}), ...(layout ? { layout } : {}) },
  };
}

export function parseTreeDirection(value: string): TreeDirection | undefined {
  const lower = value.trim().toLowerCase();
  return DIRECTIONS.find((direction) => direction === lower);
}

export function parseTreeLayout(value: string): TreeLayout | undefined {
  const lower = value.trim().toLowerCase();
  return LAYOUTS.find((layout) => layout === lower);
}

/** A positive work item id, written as `123` or `#123`. */
export function parseWorkItemId(value: string): number | undefined {
  const match = /^#?(\d{1,10})$/.exec(value.trim());
  const id = match ? Number(match[1]) : NaN;
  return Number.isInteger(id) && id > 0 && id <= MAX_WORK_ITEM_ID ? id : undefined;
}

/** Comma-separated type names; each must be printable and of a sane length. */
export function parseTypeList(value: string): { ok: true; types: string[] } | { ok: false; error: string } {
  const types = value.split(",").map((name) => name.trim()).filter(Boolean);
  if (types.length === 0) {
    return { ok: false, error: "types needs at least one work item type, such as types=Epic,Feature." };
  }
  for (const name of types) {
    // eslint-disable-next-line no-control-regex
    if (name.length > MAX_TYPE_NAME_LENGTH || /[\u0000-\u001f\u007f<>"]/.test(name)) {
      return { ok: false, error: `"${name}" is not a work item type name.` };
    }
  }
  return { ok: true, types: [...new Set(types)] };
}

/**
 * The work item ids within `depth` levels of the root, root first and then
 * level by level (each level in link order), and the links between them.
 * A link to an id already placed is dropped, so a malformed or cyclic link set
 * still yields a tree.
 */
export function trimTreeToDepth(
  rootId: number,
  links: readonly WorkItemTreeLink[],
  depth: number
): { ids: number[]; links: WorkItemTreeLink[] } {
  const children = childrenByParent(links);
  const ids = [rootId];
  const placed = new Set(ids);
  const kept: WorkItemTreeLink[] = [];
  let level = [rootId];

  for (let current = 0; current < depth && level.length > 0; current += 1) {
    const next: number[] = [];
    for (const parent of level) {
      for (const child of children.get(parent) ?? []) {
        if (placed.has(child)) {
          continue;
        }
        placed.add(child);
        ids.push(child);
        next.push(child);
        kept.push({ parent, child });
      }
    }
    level = next;
  }

  return { ids, links: kept };
}

function childrenByParent(links: readonly WorkItemTreeLink[]): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const { parent, child } of links) {
    const list = children.get(parent);
    if (list) {
      list.push(child);
    } else {
      children.set(parent, [child]);
    }
  }
  return children;
}

/** One work item as drawn or listed, with the children drawn under it. */
export interface DrawnTreeNode {
  readonly item: WorkItemTreeItem;
  readonly children: readonly DrawnTreeNode[];
  /** Kept children left out by the per-item cap, shown as one "+N more". */
  readonly more: number;
}

/** The part of a tree that is shown, as a diagram or a list. */
export interface DrawnWorkItemTree {
  /** Undefined when the root itself cannot be read. */
  readonly root?: DrawnTreeNode;
  /** Every drawn node, breadth first (root first). */
  readonly order: readonly DrawnTreeNode[];
  /** Work items drawn. */
  readonly shown: number;
  /** Work items that matched (after filtering) within the depth, drawn or not. */
  readonly matched: number;
  /** Ids in the tree the reader cannot see (no permission, or deleted), plus their subtrees. */
  readonly hidden: number;
  /** Work items left out by `types` or `hideDone`. */
  readonly filtered: number;
}

/**
 * Trims, filters and caps a tree to what is shown. Both the diagram and the
 * list are built from this, so they always show the same work items.
 */
export function buildDrawnTree(spec: WorkItemTreeSpec, data: WorkItemTreeData): DrawnWorkItemTree {
  const { ids, links } = trimTreeToDepth(spec.rootId, data.links, spec.depth);
  const items = new Map(data.items.map((item) => [item.id, item]));
  const children = childrenByParent(links);
  const rootItem = items.get(spec.rootId);

  // An id the reader cannot read hides its whole subtree: its children could
  // not be drawn in the right place.
  const visible = new Set<number>();
  const visit = (id: number) => {
    if (!items.has(id)) {
      return;
    }
    visible.add(id);
    for (const child of children.get(id) ?? []) {
      visit(child);
    }
  };
  visit(spec.rootId);
  const hidden = ids.length - visible.size;

  if (!rootItem) {
    return { order: [], shown: 0, matched: 0, hidden, filtered: 0 };
  }

  const wanted = new Set(spec.types.map((type) => type.toLowerCase()));
  const passes = (item: WorkItemTreeItem) =>
    (wanted.size === 0 || wanted.has((item.type ?? "").toLowerCase())) &&
    !(spec.hideDone && DONE_CATEGORIES.has((item.category ?? "").toLowerCase()));

  // Keep an item that passes the filters, or one that leads to such an item,
  // so a closed Feature with open Stories under it still connects them.
  const kept = new Set<number>();
  const keep = (id: number): boolean => {
    let any = false;
    for (const child of children.get(id) ?? []) {
      if (visible.has(child) && keep(child)) {
        any = true;
      }
    }
    if (any || id === spec.rootId || passes(items.get(id)!)) {
      kept.add(id);
      return true;
    }
    return false;
  };
  keep(spec.rootId);
  const filtered = visible.size - kept.size;

  // Breadth first, so a cap cuts the deepest levels rather than one branch.
  type MutableNode = { item: WorkItemTreeItem; children: MutableNode[]; more: number };
  const root: MutableNode = { item: rootItem, children: [], more: 0 };
  const order: MutableNode[] = [root];
  const queue: MutableNode[] = [root];

  while (queue.length > 0) {
    const parent = queue.shift()!;
    const keptChildren = (children.get(parent.item.id) ?? []).filter((child) => kept.has(child));
    for (const child of keptChildren) {
      if (parent.children.length >= MAX_TREE_CHILDREN || order.length >= MAX_TREE_NODES) {
        break;
      }
      const node: MutableNode = { item: items.get(child)!, children: [], more: 0 };
      parent.children.push(node);
      order.push(node);
      queue.push(node);
    }
    parent.more = keptChildren.length - parent.children.length;
  }

  return { root, order, shown: order.length, matched: kept.size, hidden, filtered };
}

/** Boxes a top-down level can hold before `auto` turns the tree on its side. */
export const AUTO_MAX_CHILDREN = 6;
/** Rough width of one top-down box and its gap, in CSS pixels at full size. */
export const TOP_DOWN_BOX_WIDTH = 180;
/**
 * Widest top-down diagram `auto` keeps: 1.5 times a 900 px page column, the
 * most a diagram can shrink to fit before its labels stop being readable.
 */
export const AUTO_MAX_TOP_DOWN_WIDTH = 1350;

export interface TreeShape {
  /** Most boxes in one level (a "+N more" box counts as one). */
  readonly widestLevel: number;
  /** Most boxes under one parent (a "+N more" box counts as one). */
  readonly mostChildren: number;
}

/** How wide and bushy a drawn tree is, for choosing its direction. */
export function treeShape(tree: DrawnWorkItemTree): TreeShape {
  let widestLevel = tree.root ? 1 : 0;
  let mostChildren = 0;
  let level: readonly DrawnTreeNode[] = tree.root ? [tree.root] : [];
  while (level.length > 0) {
    let width = 0;
    const next: DrawnTreeNode[] = [];
    for (const node of level) {
      const boxes = node.children.length + (node.more > 0 ? 1 : 0);
      mostChildren = Math.max(mostChildren, boxes);
      width += boxes;
      next.push(...node.children);
    }
    widestLevel = Math.max(widestLevel, width);
    level = next;
  }
  return { widestLevel, mostChildren };
}

/**
 * The direction `auto` draws in: on its side (`right`) when one parent has
 * more than {@link AUTO_MAX_CHILDREN} children, or when the widest level drawn
 * top-down would be wider than {@link AUTO_MAX_TOP_DOWN_WIDTH}; otherwise
 * `down`. An explicit `down` or `right` is kept.
 */
export function chooseTreeDirection(requested: TreeDirection | undefined, shape: TreeShape): "down" | "right" {
  if (requested === "down" || requested === "right") {
    return requested;
  }
  return shape.mostChildren > AUTO_MAX_CHILDREN || shape.widestLevel * TOP_DOWN_BOX_WIDTH > AUTO_MAX_TOP_DOWN_WIDTH
    ? "right"
    : "down";
}

export interface WorkItemTreeDiagram {
  /** Mermaid source, or "" when the root itself cannot be shown. */
  readonly source: string;
  /** The direction drawn. */
  readonly direction: "down" | "right";
  /** Work items drawn. */
  readonly shown: number;
  /** Work items that matched (after filtering) within the depth, drawn or not. */
  readonly matched: number;
  /** Ids in the tree the reader cannot see (no permission, or deleted), plus their subtrees. */
  readonly hidden: number;
  /** Work items left out by `types` or `hideDone`. */
  readonly filtered: number;
  /** The root item, when it could be read. */
  readonly root?: WorkItemTreeItem;
  /** What the diagram draws, for the list view. */
  readonly tree: DrawnWorkItemTree;
}

/** Mermaid node id for a work item; MarkdownPreview maps it back to the id for clicks. */
export function treeNodeId(id: number): string {
  return `wi${id}`;
}

/** The work item id a drawn node's Mermaid id stands for, or undefined for any other node. */
export function workItemIdFromNodeId(value: string | null | undefined): number | undefined {
  const match = /(?:^|[-_])wi(\d{1,10})(?:[-_]\d+)?$/.exec(value ?? "");
  return match ? parseWorkItemId(match[1]) : undefined;
}

const CATEGORY_CLASSES: Readonly<Record<StateCategory, string>> = {
  Proposed: "pwProposed",
  InProgress: "pwInProgress",
  Resolved: "pwResolved",
  Completed: "pwCompleted",
  Removed: "pwRemoved",
};

/** Azure Boards' own default colours, for a category whose states carry none. */
const DEFAULT_CATEGORY_COLORS: Readonly<Record<StateCategory, string>> = {
  Proposed: "b2b2b2",
  InProgress: "007acc",
  Resolved: "ff9d00",
  Completed: "339933",
  Removed: "7a7a7a",
};

/**
 * Builds the Mermaid flowchart for a tree. Pure and deterministic: the same
 * spec and data always give the same source, so a re-render is a no-op.
 */
export function toWorkItemTreeDiagram(spec: WorkItemTreeSpec, data: WorkItemTreeData): WorkItemTreeDiagram {
  const tree = buildDrawnTree(spec, data);
  const direction = chooseTreeDirection(spec.direction, treeShape(tree));
  const counts = { shown: tree.shown, matched: tree.matched, hidden: tree.hidden, filtered: tree.filtered };
  if (!tree.root) {
    return { source: "", direction, ...counts, tree };
  }

  const nodeLines = [nodeLine(tree.root.item, data.project, direction)];
  const edgeLines: string[] = [];
  const moreNodes: string[] = [];
  for (const parent of tree.order) {
    const parentId = treeNodeId(parent.item.id);
    for (const child of parent.children) {
      nodeLines.push(nodeLine(child.item, data.project, direction));
      edgeLines.push(`    ${parentId} --> ${treeNodeId(child.item.id)}`);
    }
    if (parent.more > 0) {
      const moreId = `more${parent.item.id}`;
      moreNodes.push(moreId);
      nodeLines.push(`    ${moreId}(["+${parent.more} more"])`);
      edgeLines.push(`    ${parentId} -.-> ${moreId}`);
    }
  }

  const header = direction === "right" ? "flowchart LR" : "flowchart TB";
  const lines = [header, ...nodeLines, ...edgeLines, ...classLines(tree.order.map((node) => node.item))];
  if (moreNodes.length > 0) {
    lines.push("    classDef pwMore stroke-dasharray:4 3");
    lines.push(`    class ${moreNodes.join(",")} pwMore`);
  }

  return { source: lines.join("\n"), direction, ...counts, root: tree.root.item, tree };
}

function nodeLine(item: WorkItemTreeItem, project: string | undefined, direction: "down" | "right"): string {
  return `    ${treeNodeId(item.id)}["${nodeLabel(item, project, direction)}"]`;
}

/**
 * `Type #id` (with the project when it is not the page's), then the title:
 * clipped to one line top-down, wrapped onto up to three lines left-to-right,
 * where boxes stack and width is what is scarce.
 */
function nodeLabel(item: WorkItemTreeItem, project: string | undefined, direction: "down" | "right"): string {
  const heading = treeText(treeHeading(item, project), MAX_HEADING_LENGTH);
  if (!item.title) {
    return heading;
  }
  if (direction === "down") {
    return `${heading}<br>${treeText(item.title, MAX_TITLE_LENGTH)}`;
  }
  const lines = wrapText(mermaidString(item.title, LR_MAX_TITLE_LENGTH), LR_TITLE_LINE);
  return [heading, ...lines.map((line) => line.replace(/</g, "#lt;").replace(/>/g, "#gt;"))].join("<br>");
}

/**
 * The id of the box that stands for a saved query when a tree drawn from it
 * has several top-level items (see queryTree.ts). Never a work item id, so the
 * box opens nothing.
 */
export const QUERY_ROOT_ID = 0;

/** `Type #id`, with ` · Project` for a work item from another project; just `Query` for a query's box. */
export function treeHeading(item: WorkItemTreeItem, project: string | undefined): string {
  if (item.id === QUERY_ROOT_ID) {
    return item.type || "Query";
  }
  const other = otherProjectName(item, project);
  return `${item.type || "Work item"} #${item.id}${other ? ` · ${other}` : ""}`;
}

/** The work item's project when it is not the page's own, otherwise undefined. */
export function otherProjectName(item: WorkItemTreeItem, project: string | undefined): string | undefined {
  return item.project && project && item.project.toLowerCase() !== project.toLowerCase() ? item.project : undefined;
}

/** Word-wraps text at `width` characters; a word longer than a line is split. */
export function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (rest.length > width) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    if (!rest) {
      continue;
    }
    if (line && line.length + 1 + rest.length > width) {
      lines.push(line);
      line = rest;
    } else {
      line = line ? `${line} ${rest}` : rest;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

/**
 * A work item value made safe inside a quoted flowchart label. On top of the
 * query chart's escaping, angle brackets become Mermaid entity codes so a
 * title such as `<b>` is shown as written rather than formatting the label.
 */
export function treeText(value: string, maxLength: number): string {
  return mermaidString(value, maxLength).replace(/</g, "#lt;").replace(/>/g, "#gt;");
}

/**
 * One class per state category. The fill is the state colour at low opacity
 * over the theme's own background and the border is the full colour, so the
 * theme's text colour stays readable in light and dark mode.
 */
function classLines(drawn: readonly WorkItemTreeItem[]): string[] {
  const byCategory = new Map<StateCategory, { color: string; ids: number[] }>();
  for (const item of drawn) {
    const category = toStateCategory(item.category);
    if (!category) {
      continue;
    }
    const entry = byCategory.get(category);
    if (entry) {
      entry.ids.push(item.id);
    } else {
      byCategory.set(category, { color: normalizeColor(item.color) ?? DEFAULT_CATEGORY_COLORS[category], ids: [item.id] });
    }
  }

  const lines: string[] = [];
  for (const category of Object.keys(CATEGORY_CLASSES) as StateCategory[]) {
    const entry = byCategory.get(category);
    if (!entry) {
      continue;
    }
    const className = CATEGORY_CLASSES[category];
    const dashed = category === "Removed" ? ",stroke-dasharray:4 3" : "";
    lines.push(`    classDef ${className} fill:#${entry.color}33,stroke:#${entry.color},stroke-width:2px${dashed}`);
    lines.push(`    class ${entry.ids.map(treeNodeId).join(",")} ${className}`);
  }
  return lines;
}

export function toStateCategory(value: string | undefined): StateCategory | undefined {
  const lower = (value ?? "").toLowerCase();
  return (Object.keys(CATEGORY_CLASSES) as StateCategory[]).find((category) => category.toLowerCase() === lower);
}

/**
 * The colour a work item's state is shown in ("rrggbb"): the state's own, or
 * Azure Boards' default for its category; undefined when neither is known.
 */
export function stateColor(item: WorkItemTreeItem): string | undefined {
  const category = toStateCategory(item.category);
  return normalizeColor(item.color) ?? (category ? DEFAULT_CATEGORY_COLORS[category] : undefined);
}

/** "RRGGBB" in lower case, or undefined for anything that is not a plain hex colour. */
export function normalizeColor(value: string | undefined): string | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec((value ?? "").trim());
  return match ? match[1].toLowerCase() : undefined;
}

/** Plain summary of what the diagram shows, shown under it. */
export function describeWorkItemTree(
  spec: WorkItemTreeSpec,
  diagram: Pick<WorkItemTreeDiagram, "shown" | "matched" | "filtered" | "hidden">,
  data: WorkItemTreeData,
  view: TreeLayout = "diagram",
  fromQuery = false
): string {
  const parts = [
    fromQuery
      ? `${diagram.shown} work item${diagram.shown === 1 ? "" : "s"} from the tree query.`
      : `${diagram.shown} work item${diagram.shown === 1 ? "" : "s"}, ${spec.depth} level${spec.depth === 1 ? "" : "s"} of children.`,
  ];
  if (diagram.matched > diagram.shown) {
    parts.push(
      view === "list"
        ? `The tree is larger than one list shows: ${diagram.shown} of ${diagram.matched} work items are listed, at most ${MAX_TREE_CHILDREN} under each item.`
        : `The tree is larger than one diagram shows: ${diagram.shown} of ${diagram.matched} work items are drawn, at most ${MAX_TREE_CHILDREN} under each item.`
    );
  }
  if (diagram.filtered > 0) {
    parts.push(`${diagram.filtered} item${diagram.filtered === 1 ? " is" : "s are"} left out by ${filterNames(spec)}.`);
  }
  if (diagram.hidden > 0) {
    parts.push(`${diagram.hidden} item${diagram.hidden === 1 ? "" : "s"} hidden: you cannot see ${diagram.hidden === 1 ? "it" : "them"}, or ${diagram.hidden === 1 ? "it was" : "they were"} deleted.`);
  }
  if (data.truncated) {
    parts.push("The tree has more work items than PowerWiki reads, so only the first ones are included.");
  }
  return parts.join(" ");
}

function filterNames(spec: WorkItemTreeSpec): string {
  const names = [spec.types.length > 0 ? "types" : "", spec.hideDone ? "hideDone" : ""].filter(Boolean);
  return names.join(" and ");
}
