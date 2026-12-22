// Work item trees drawn from a saved tree query: a query table with a
// `<!-- powerwiki: tree … -->` marker above it (see queryFallbackMarker.ts).
//
// Everything here is pure (no DOM, no host). The query's results arrive as
// roots and parent→child links; they are turned into the same model a
// `::: workitem-tree :::` uses, so the diagram, the list, the filters and the
// exports are shared. A query with several top-level items is drawn under one
// box standing for the query itself, which is not a work item and opens
// nothing.

import { tokenizeDirectiveArgs } from "./queryChart";
import {
  parseTreeDirection,
  parseTreeLayout,
  parseTypeList,
  QUERY_ROOT_ID,
  type TreeDirection,
  type TreeLayout,
  type WorkItemTreeData,
  type WorkItemTreeItem,
  type WorkItemTreeLink,
  type WorkItemTreeSpec,
} from "./workItemTree";

export { QUERY_ROOT_ID };

/** The options a tree marker takes: those of `::: workitem-tree :::` except the root and depth. */
export interface QueryTreeSpec {
  readonly queryId: string;
  readonly types: readonly string[];
  readonly hideDone: boolean;
  readonly direction?: TreeDirection;
  readonly layout?: TreeLayout;
}

/**
 * What the host returns for a tree query. `queryKind` other than "tree" means
 * the query is not a parent–child tree query, and the rest is empty.
 */
export interface QueryTreeData {
  readonly name?: string;
  readonly nativeUrl?: string;
  /**
   * "tree": a tree of work items over parent–child links. "otherTree": a tree
   * query over another link type. "flat" and "oneHop": not a tree query.
   */
  readonly queryKind: "tree" | "otherTree" | "flat" | "oneHop";
  /** Top-level work items, in query order. */
  readonly roots: readonly number[];
  /** Parent→child links, in query order. */
  readonly links: readonly WorkItemTreeLink[];
  /** Every work item the reader can see; an id in `roots` or `links` but not here is hidden. */
  readonly items: readonly WorkItemTreeItem[];
  /** The page's own project: items from other projects are labelled with theirs. */
  readonly project?: string;
  /** True when the query returned more work items than the host reads. */
  readonly truncated?: boolean;
}

export type QueryTreeParseResult =
  | { readonly ok: true; readonly spec: QueryTreeSpec }
  | { readonly ok: false; readonly error: string };

const KNOWN_PARAMETERS = new Set(["types", "hidedone", "direction", "layout"]);

/**
 * Parses a tree marker's parameters: `types=A,B`, the flag `hideDone`,
 * `direction=auto|down|right` and `layout=diagram|list`. The query (and so the
 * depth) comes from the query table under the marker.
 */
export function parseQueryTreeArgs(queryId: string, text: string): QueryTreeParseResult {
  const tokens = tokenizeDirectiveArgs(text.trim());
  if (!tokens.ok) {
    return tokens;
  }

  let types: string[] = [];
  let hideDone = false;
  let direction: TreeDirection | undefined;
  let layout: TreeLayout | undefined;
  const seen = new Set<string>();

  for (const token of tokens.values) {
    const key = (token.key ?? token.value).toLowerCase();
    if (key === "depth") {
      return { ok: false, error: "depth comes from the tree query itself: change the query in Boards instead." };
    }
    if (token.key === undefined && key !== "hidedone") {
      return { ok: false, error: `Unexpected "${token.value}". Use types=A,B, hideDone, direction=… or layout=….` };
    }
    if (!KNOWN_PARAMETERS.has(key)) {
      return { ok: false, error: `Unknown parameter "${token.key}". Use types, hideDone, direction or layout.` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `The parameter "${token.key ?? token.value}" is given twice.` };
    }
    seen.add(key);

    switch (key) {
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
      case "direction":
        direction = parseTreeDirection(token.value);
        if (!direction) {
          return { ok: false, error: "direction must be auto, down or right." };
        }
        break;
      case "layout":
        layout = parseTreeLayout(token.value);
        if (!layout) {
          return { ok: false, error: "layout must be diagram or list." };
        }
        break;
    }
  }

  return {
    ok: true,
    spec: { queryId, types, hideDone, ...(direction ? { direction } : {}), ...(layout ? { layout } : {}) },
  };
}

/** Why a query cannot be drawn as a work item tree, or undefined when it can. */
export function notATreeQueryMessage(kind: QueryTreeData["queryKind"]): string | undefined {
  switch (kind) {
    case "tree":
      return undefined;
    case "otherTree":
      return "This query isn't a tree query of parent and child work items: it uses another link type. The query's table is shown instead.";
    case "oneHop":
      return "This query isn't a tree query: it is a work items and direct links query. Make it a tree of work items in Boards to draw it as a tree. The query's table is shown instead.";
    default:
      return "This query isn't a tree query: it returns a flat list. Make it a tree of work items in Boards to draw it as a tree. The query's table is shown instead.";
  }
}

/** The work item tree for a tree query, with the root and depth worked out from the results. */
export interface QueryWorkItemTree {
  readonly spec: WorkItemTreeSpec;
  readonly data: WorkItemTreeData;
  /** True when the root is the box standing for the query, not a work item. */
  readonly queryRoot: boolean;
}

/**
 * Turns a tree query's results into a work item tree. One readable top-level
 * item becomes the root; otherwise a box for the query is the root and the
 * top-level items hang from it. Links are taken in order and a link to an item
 * already placed is dropped, so a cycle or a second parent cannot loop or
 * duplicate a branch. The depth is the deepest level the links reach.
 */
export function toQueryWorkItemTree(spec: QueryTreeSpec, data: QueryTreeData): QueryWorkItemTree {
  const readable = new Set(data.items.map((item) => item.id));
  const roots = [...new Set(data.roots.filter((id) => id !== QUERY_ROOT_ID))];
  const single = roots.length === 1 && readable.has(roots[0]) ? roots[0] : undefined;

  const links: WorkItemTreeLink[] = [];
  const items: WorkItemTreeItem[] = [...data.items.filter((item) => item.id !== QUERY_ROOT_ID)];
  let rootId: number;
  if (single !== undefined) {
    rootId = single;
  } else {
    rootId = QUERY_ROOT_ID;
    items.unshift({ id: QUERY_ROOT_ID, type: "Query", title: data.name || "Query results" });
    for (const root of roots) {
      links.push({ parent: QUERY_ROOT_ID, child: root });
    }
  }
  links.push(...data.links.filter((link) => link.parent !== QUERY_ROOT_ID && link.child !== QUERY_ROOT_ID));

  return {
    spec: {
      rootId,
      depth: Math.max(1, treeDepth(rootId, links)),
      types: spec.types,
      hideDone: spec.hideDone,
      ...(spec.direction ? { direction: spec.direction } : {}),
      ...(spec.layout ? { layout: spec.layout } : {}),
    },
    data: { rootId, links, items, project: data.project, truncated: data.truncated },
    queryRoot: rootId === QUERY_ROOT_ID,
  };
}

/** Levels below `rootId` the links reach, each item counted at its first (shallowest) place. */
function treeDepth(rootId: number, links: readonly WorkItemTreeLink[]): number {
  const children = new Map<number, number[]>();
  for (const { parent, child } of links) {
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const placed = new Set([rootId]);
  let level = [rootId];
  let depth = 0;
  while (level.length > 0) {
    const next: number[] = [];
    for (const parent of level) {
      for (const child of children.get(parent) ?? []) {
        if (!placed.has(child)) {
          placed.add(child);
          next.push(child);
        }
      }
    }
    if (next.length > 0) {
      depth += 1;
    }
    level = next;
  }
  return depth;
}
