import { describe, expect, it } from "vitest";

import { HIERARCHY_FORWARD, queryTreeFromRelations, treeLinksFromRelations, workItemTreeWiql } from "./workItemTreeQuery";

describe("workItemTreeWiql", () => {
  it("is a recursive parent–child link query from the root", () => {
    expect(workItemTreeWiql(5)).toBe(
      "SELECT [System.Id] FROM WorkItemLinks WHERE [Source].[System.Id] = 5" +
        " AND [System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward' MODE (Recursive)"
    );
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses %s", (id) => {
    expect(() => workItemTreeWiql(id)).toThrow();
  });
});

describe("treeLinksFromRelations", () => {
  it("keeps parent→child links in order and skips the root entry, other link types and repeats", () => {
    expect(
      treeLinksFromRelations([
        { rel: null, source: null, target: { id: 5 } },
        { rel: HIERARCHY_FORWARD, source: { id: 5 }, target: { id: 6 } },
        { rel: HIERARCHY_FORWARD, source: { id: 6 }, target: { id: 8 } },
        { rel: "System.LinkTypes.Related", source: { id: 5 }, target: { id: 9 } },
        { rel: HIERARCHY_FORWARD, source: { id: 5 }, target: { id: 6 } },
        { rel: HIERARCHY_FORWARD, source: { id: 5 }, target: { id: 7 } },
      ])
    ).toEqual([
      { parent: 5, child: 6 },
      { parent: 6, child: 8 },
      { parent: 5, child: 7 },
    ]);
  });
});

describe("queryTreeFromRelations", () => {
  it("reads top-level items, parent→child links and every id in query order", () => {
    expect(
      queryTreeFromRelations([
        { rel: null, source: null, target: { id: 5 } },
        { rel: HIERARCHY_FORWARD, source: { id: 5 }, target: { id: 6 } },
        { rel: HIERARCHY_FORWARD, source: { id: 6 }, target: { id: 8 } },
        { rel: null, source: null, target: { id: 9 } },
        { rel: null, source: null, target: { id: 9 } },
        { rel: HIERARCHY_FORWARD, source: { id: 9 }, target: { id: 10 } },
      ])
    ).toEqual({
      roots: [5, 9],
      links: [
        { parent: 5, child: 6 },
        { parent: 6, child: 8 },
        { parent: 9, child: 10 },
      ],
      ids: [5, 6, 8, 9, 10],
      otherLinkType: false,
    });
  });

  it("marks a tree over another link type", () => {
    const tree = queryTreeFromRelations([
      { rel: null, source: null, target: { id: 5 } },
      { rel: "System.LinkTypes.Dependency-Forward", source: { id: 5 }, target: { id: 6 } },
    ]);
    expect(tree.otherLinkType).toBe(true);
    expect(tree.links).toEqual([]);
  });

  it("is empty for no relations", () => {
    expect(queryTreeFromRelations([])).toEqual({ roots: [], links: [], ids: [], otherLinkType: false });
  });
});
