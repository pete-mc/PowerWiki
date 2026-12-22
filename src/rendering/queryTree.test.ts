import { describe, expect, it } from "vitest";

import { notATreeQueryMessage, parseQueryTreeArgs, QUERY_ROOT_ID, toQueryWorkItemTree, type QueryTreeData } from "./queryTree";
import { buildDrawnTree, toWorkItemTreeDiagram, treeHeading, workItemIdFromNodeId } from "./workItemTree";

const QUERY = "be2a3b00-0fde-4d56-a66e-cc39ecd9d68f";

function data(overrides: Partial<QueryTreeData>): QueryTreeData {
  return { name: "PW fallback tree", queryKind: "tree", roots: [], links: [], items: [], project: "PowerWiki", ...overrides };
}

describe("parseQueryTreeArgs", () => {
  it("takes no parameters", () => {
    expect(parseQueryTreeArgs(QUERY, "")).toEqual({ ok: true, spec: { queryId: QUERY, types: [], hideDone: false } });
  });

  it("takes types, hideDone, direction and layout", () => {
    expect(parseQueryTreeArgs(QUERY, 'types="Epic,User Story" hideDone direction=right layout=list')).toEqual({
      ok: true,
      spec: { queryId: QUERY, types: ["Epic", "User Story"], hideDone: true, direction: "right", layout: "list" },
    });
    expect(parseQueryTreeArgs(QUERY, "hideDone=false")).toMatchObject({ ok: true, spec: { hideDone: false } });
  });

  it.each([
    ["depth=2", /depth comes from the tree query/],
    ["colour=red", /Unknown parameter "colour"/],
    ["layout=grid", /layout must be diagram or list/],
    ["direction=up", /direction must be auto, down or right/],
    ["hideDone hideDone", /given twice/],
    ["stray", /Unexpected "stray"/],
    ['types="Epic', /closing quote/],
    ["types=<b>", /not a work item type name/],
  ])("reports %s", (text, error) => {
    const parsed = parseQueryTreeArgs(QUERY, text);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? "" : parsed.error).toMatch(error);
  });
});

describe("notATreeQueryMessage", () => {
  it("says why a query is not drawn as a tree", () => {
    expect(notATreeQueryMessage("tree")).toBeUndefined();
    expect(notATreeQueryMessage("flat")).toMatch(/^This query isn't a tree query: it returns a flat list/);
    expect(notATreeQueryMessage("oneHop")).toMatch(/^This query isn't a tree query: it is a work items and direct links query/);
    expect(notATreeQueryMessage("otherTree")).toMatch(/another link type/);
  });
});

describe("toQueryWorkItemTree", () => {
  const spec = { queryId: QUERY, types: [], hideDone: false };

  it("roots a query with one top-level item at that item, as deep as the links go", () => {
    const tree = toQueryWorkItemTree(
      spec,
      data({
        roots: [5],
        links: [
          { parent: 5, child: 6 },
          { parent: 6, child: 7 },
          { parent: 7, child: 8 },
        ],
        items: [5, 6, 7, 8].map((id) => ({ id, type: "Issue", title: `Item ${id}` })),
      })
    );
    expect(tree.queryRoot).toBe(false);
    expect(tree.spec).toMatchObject({ rootId: 5, depth: 3 });
    expect(buildDrawnTree(tree.spec, tree.data).shown).toBe(4);
  });

  it("hangs several top-level items from a box for the query, which opens nothing", () => {
    const tree = toQueryWorkItemTree(
      spec,
      data({
        roots: [5, 9],
        links: [{ parent: 5, child: 6 }],
        items: [5, 6, 9].map((id) => ({ id, type: "Epic", title: `Item ${id}` })),
      })
    );
    expect(tree.queryRoot).toBe(true);
    expect(tree.spec).toMatchObject({ rootId: QUERY_ROOT_ID, depth: 2 });
    const diagram = toWorkItemTreeDiagram(tree.spec, tree.data);
    expect(diagram.shown).toBe(4);
    expect(diagram.source).toContain('wi0["Query<br>PW fallback tree"]');
    expect(diagram.source).toContain("wi0 --> wi5");
    expect(diagram.source).toContain("wi0 --> wi9");
    expect(workItemIdFromNodeId("wi0")).toBeUndefined();
    expect(treeHeading(tree.data.items[0], "PowerWiki")).toBe("Query");
  });

  it("uses the query's box when the only top-level item cannot be read, hiding it and its children", () => {
    const tree = toQueryWorkItemTree(
      spec,
      data({ roots: [5], links: [{ parent: 5, child: 6 }], items: [{ id: 6, type: "Issue" }] })
    );
    expect(tree.queryRoot).toBe(true);
    const drawn = buildDrawnTree(tree.spec, tree.data);
    expect(drawn.shown).toBe(1);
    expect(drawn.hidden).toBe(2);
  });

  it("guards against cycles and second parents", () => {
    const tree = toQueryWorkItemTree(
      spec,
      data({
        roots: [5],
        links: [
          { parent: 5, child: 6 },
          { parent: 6, child: 5 },
          { parent: 6, child: 7 },
          { parent: 5, child: 7 },
        ],
        items: [5, 6, 7].map((id) => ({ id, type: "Issue" })),
      })
    );
    expect(tree.spec.depth).toBe(1);
    const drawn = buildDrawnTree(tree.spec, tree.data);
    expect(drawn.order.map((node) => node.item.id)).toEqual([5, 6, 7]);
  });

  it("labels work items from other projects and applies the marker's filters", () => {
    const tree = toQueryWorkItemTree(
      { ...spec, types: ["Issue"], hideDone: true },
      data({
        roots: [5],
        links: [
          { parent: 5, child: 6 },
          { parent: 5, child: 7 },
          { parent: 5, child: 8 },
        ],
        items: [
          { id: 5, type: "Epic", project: "PowerWiki" },
          { id: 6, type: "Issue", project: "Other" },
          { id: 7, type: "Task", project: "PowerWiki" },
          { id: 8, type: "Issue", category: "Completed", project: "PowerWiki" },
        ],
      })
    );
    const diagram = toWorkItemTreeDiagram(tree.spec, tree.data);
    expect(diagram.source).toContain("Issue #6 · Other");
    expect(diagram.tree.order.map((node) => node.item.id)).toEqual([5, 6]);
    expect(diagram.filtered).toBe(2);
  });
});
