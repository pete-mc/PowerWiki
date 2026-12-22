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
