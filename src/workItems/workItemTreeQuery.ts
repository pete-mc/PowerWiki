// The WIQL link query behind a work item tree, and the parent→child links it
// returns. Kept apart from the REST client so both are unit-tested.

import type { WorkItemTreeLink } from "../rendering/workItemTree";

export const HIERARCHY_FORWARD = "System.LinkTypes.Hierarchy-Forward";

/**
 * A recursive link query over parent–child links, starting at one work item.
 * `rootId` is a validated positive integer, never text from the page.
 */
export function workItemTreeWiql(rootId: number): string {
  if (!Number.isSafeInteger(rootId) || rootId <= 0) {
    throw new Error(`Not a work item id: ${rootId}`);
  }
  return (
    "SELECT [System.Id] FROM WorkItemLinks" +
    ` WHERE [Source].[System.Id] = ${rootId}` +
    ` AND [System.Links.LinkType] = '${HIERARCHY_FORWARD}'` +
    " MODE (Recursive)"
  );
}

interface RelationLike {
  readonly rel?: string | null;
  readonly source?: { readonly id: number } | null;
  readonly target?: { readonly id: number } | null;
}

/**
 * Parent→child links from a link query's `workItemRelations`, in the order
 * returned. The entry for the root itself (no source) and any other link type
 * are skipped, as is a repeated link.
 */
export function treeLinksFromRelations(relations: readonly RelationLike[]): WorkItemTreeLink[] {
  const links: WorkItemTreeLink[] = [];
  const seen = new Set<string>();
  for (const relation of relations) {
    const parent = relation.source?.id;
    const child = relation.target?.id;
    if (!parent || !child || parent === child || (relation.rel && relation.rel !== HIERARCHY_FORWARD)) {
      continue;
    }
    const key = `${parent}>${child}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push({ parent, child });
    }
  }
  return links;
}

/** A saved tree query's results as roots and parent→child links. */
export interface QueryTreeLinks {
  /** Top-level work items (a relation with no source), in query order. */
  readonly roots: number[];
  /** Parent→child links, in query order, each once. */
  readonly links: WorkItemTreeLink[];
  /** Every work item in the results, roots and children, in query (pre-)order. */
  readonly ids: number[];
  /** True when the tree is over a link type other than parent–child. */
  readonly otherLinkType: boolean;
}

/**
 * Reads a tree query's `workItemRelations`: an entry without a source is a
 * top-level item; one with a source is a link from parent to child. A link of
 * another type than parent–child marks the whole query as not a work item tree.
 */
export function queryTreeFromRelations(relations: readonly RelationLike[]): QueryTreeLinks {
  const roots: number[] = [];
  const ids: number[] = [];
  const seenIds = new Set<number>();
  const add = (id: number) => {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      ids.push(id);
    }
  };
  let otherLinkType = false;

  for (const relation of relations) {
    const parent = relation.source?.id;
    const child = relation.target?.id;
    if (!child) {
      continue;
    }
    if (!parent) {
      if (!roots.includes(child)) {
        roots.push(child);
      }
      add(child);
      continue;
    }
    if (relation.rel && relation.rel !== HIERARCHY_FORWARD) {
      otherLinkType = true;
    }
    add(parent);
    add(child);
  }

  return { roots, links: treeLinksFromRelations(relations), ids, otherLinkType };
}
