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
}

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

const KNOWN_PARAMETERS = new Set(["depth", "types", "hidedone"]);
const MAX_TYPE_NAME_LENGTH = 64;
const MAX_TITLE_LENGTH = 48;
const MAX_HEADING_LENGTH = 40;
const DONE_CATEGORIES = new Set(["completed", "removed"]);
const MAX_WORK_ITEM_ID = 2_147_483_647;

/**
 * Parses everything after `workitem-tree` on the directive line: the work item
 * id, then `depth=N`, `types=A,B` (quote names with spaces) and the bare flag
 * `hideDone`. Unknown or invalid parameters are reported, not ignored.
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
  const seen = new Set<string>();

  for (const token of rest) {
    let key: string;
    if (token.key === undefined) {
      key = token.value.toLowerCase();
      if (key !== "hidedone") {
        return { ok: false, error: `Unexpected "${token.value}". Use depth=N, types=A,B or hideDone.` };
      }
    } else {
      key = token.key.toLowerCase();
      if (!KNOWN_PARAMETERS.has(key)) {
        return { ok: false, error: `Unknown parameter "${token.key}". Use depth, types or hideDone.` };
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
    }
  }

  return { ok: true, spec: { rootId, depth, types, hideDone } };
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

export interface WorkItemTreeDiagram {
  /** Mermaid source, or "" when the root itself cannot be shown. */
  readonly source: string;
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
  const { ids, links } = trimTreeToDepth(spec.rootId, data.links, spec.depth);
  const items = new Map(data.items.map((item) => [item.id, item]));
  const children = childrenByParent(links);
  const root = items.get(spec.rootId);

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

  if (!root) {
    return { source: "", shown: 0, matched: 0, hidden, filtered: 0 };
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
  const nodeLines: string[] = [];
  const edgeLines: string[] = [];
  const drawn: WorkItemTreeItem[] = [];
  const moreNodes: string[] = [];
  const queue = [spec.rootId];
  drawn.push(root);
  nodeLines.push(nodeLine(root, data.project));

  while (queue.length > 0) {
    const parent = queue.shift()!;
    const keptChildren = (children.get(parent) ?? []).filter((child) => kept.has(child));
    let drawnChildren = 0;
    for (const child of keptChildren) {
      if (drawnChildren >= MAX_TREE_CHILDREN || drawn.length >= MAX_TREE_NODES) {
        break;
      }
      const item = items.get(child)!;
      drawn.push(item);
      nodeLines.push(nodeLine(item, data.project));
      edgeLines.push(`    ${treeNodeId(parent)} --> ${treeNodeId(child)}`);
      queue.push(child);
      drawnChildren += 1;
    }
    const rest = keptChildren.length - drawnChildren;
    if (rest > 0) {
      const moreId = `more${parent}`;
      moreNodes.push(moreId);
      nodeLines.push(`    ${moreId}(["+${rest} more"])`);
      edgeLines.push(`    ${treeNodeId(parent)} -.-> ${moreId}`);
    }
  }

  const lines = ["flowchart TB", ...nodeLines, ...edgeLines, ...classLines(drawn)];
  if (moreNodes.length > 0) {
    lines.push("    classDef pwMore stroke-dasharray:4 3");
    lines.push(`    class ${moreNodes.join(",")} pwMore`);
  }

  return { source: lines.join("\n"), shown: drawn.length, matched: kept.size, hidden, filtered, root };
}

function nodeLine(item: WorkItemTreeItem, project: string | undefined): string {
  return `    ${treeNodeId(item.id)}["${nodeLabel(item, project)}"]`;
}

/** `Type #id` (with the project when it is not the page's), then the clipped title. */
function nodeLabel(item: WorkItemTreeItem, project: string | undefined): string {
  const otherProject = item.project && project && item.project.toLowerCase() !== project.toLowerCase()
    ? ` · ${item.project}`
    : "";
  const heading = treeText(`${item.type || "Work item"} #${item.id}${otherProject}`, MAX_HEADING_LENGTH);
  const title = item.title ? treeText(item.title, MAX_TITLE_LENGTH) : "";
  return title ? `${heading}<br>${title}` : heading;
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

/** "RRGGBB" in lower case, or undefined for anything that is not a plain hex colour. */
export function normalizeColor(value: string | undefined): string | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec((value ?? "").trim());
  return match ? match[1].toLowerCase() : undefined;
}

/** Plain summary of what the diagram shows, shown under it. */
export function describeWorkItemTree(spec: WorkItemTreeSpec, diagram: WorkItemTreeDiagram, data: WorkItemTreeData): string {
  const parts = [
    `${diagram.shown} work item${diagram.shown === 1 ? "" : "s"}, ${spec.depth} level${spec.depth === 1 ? "" : "s"} of children.`,
  ];
  if (diagram.matched > diagram.shown) {
    parts.push(
      `The tree is larger than one diagram shows: ${diagram.shown} of ${diagram.matched} work items are drawn, at most ${MAX_TREE_CHILDREN} under each item.`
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
