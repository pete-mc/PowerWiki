import { describe, expect, it } from "vitest";

import {
  describeWorkItemTree,
  MAX_TREE_CHILDREN,
  MAX_TREE_NODES,
  parseWorkItemTreeArgs,
  toWorkItemTreeDiagram,
  treeText,
  trimTreeToDepth,
  workItemIdFromNodeId,
  type WorkItemTreeData,
  type WorkItemTreeItem,
  type WorkItemTreeSpec,
} from "./workItemTree";

const spec = (overrides: Partial<WorkItemTreeSpec> = {}): WorkItemTreeSpec => ({
  rootId: 1,
  depth: 2,
  types: [],
  hideDone: false,
  ...overrides,
});

function item(id: number, type: string, category: string, extra: Partial<WorkItemTreeItem> = {}): WorkItemTreeItem {
  return { id, type, title: `${type} ${id}`, state: category, category, project: "PowerWiki", ...extra };
}

// 1 Epic ─┬─ 2 Feature (InProgress) ─┬─ 4 Story (Completed)
//         │                          └─ 5 Story (Proposed)
//         └─ 3 Feature (Completed) ─── 6 Story (Completed) ─── 7 Task (Proposed)
const DATA: WorkItemTreeData = {
  rootId: 1,
  project: "PowerWiki",
  links: [
    { parent: 1, child: 2 },
    { parent: 1, child: 3 },
    { parent: 2, child: 4 },
    { parent: 2, child: 5 },
    { parent: 3, child: 6 },
    { parent: 6, child: 7 },
  ],
  items: [
    item(1, "Epic", "InProgress", { color: "007ACC" }),
    item(2, "Feature", "InProgress", { color: "#007acc" }),
    item(3, "Feature", "Completed", { color: "339933" }),
    item(4, "User Story", "Completed", { color: "339933" }),
    item(5, "User Story", "Proposed", { color: "b2b2b2" }),
    item(6, "User Story", "Completed", { color: "339933" }),
    item(7, "Task", "Proposed", { color: "b2b2b2" }),
  ],
};

describe("parseWorkItemTreeArgs", () => {
  it("applies the defaults", () => {
    expect(parseWorkItemTreeArgs("5")).toEqual({ ok: true, spec: { rootId: 5, depth: 2, types: [], hideDone: false } });
    expect(parseWorkItemTreeArgs("#5")).toMatchObject({ ok: true, spec: { rootId: 5 } });
  });

  it("reads every parameter, case-insensitively, with quoted type names", () => {
    expect(parseWorkItemTreeArgs('12 DEPTH=5 types="User Story, Bug,Bug" HideDone')).toEqual({
      ok: true,
      spec: { rootId: 12, depth: 5, types: ["User Story", "Bug"], hideDone: true },
    });
    expect(parseWorkItemTreeArgs("12 hideDone=false")).toMatchObject({ ok: true, spec: { hideDone: false } });
  });

  it.each([
    ["", "Add the work item's id"],
    ["abc", "Add the work item's id"],
    ["0", "Add the work item's id"],
    ["depth=2", "Add the work item's id"],
    ["5 depth=0", "depth must be a whole number from 1 to 5"],
    ["5 depth=6", "depth must be a whole number from 1 to 5"],
    ["5 depth=2.5", "depth must be a whole number from 1 to 5"],
    ["5 colour=red", 'Unknown parameter "colour"'],
    ["5 depth", 'Unexpected "depth"'],
    ["5 hideDone hideDone", "is given twice"],
    ["5 hideDone=yes", "hideDone is a flag"],
    ["5 types=", "has no value"],
    ['5 types=","', "at least one work item type"],
    ['5 types="<img>"', "is not a work item type name"],
    ['5 types="Bug', "missing its closing quote"],
  ])("rejects %j", (text, message) => {
    const result = parseWorkItemTreeArgs(text);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain(message);
  });
});

describe("trimTreeToDepth", () => {
  it("keeps the levels asked for, breadth first", () => {
    expect(trimTreeToDepth(1, DATA.links, 1)).toEqual({
      ids: [1, 2, 3],
      links: [
        { parent: 1, child: 2 },
        { parent: 1, child: 3 },
      ],
    });
    expect(trimTreeToDepth(1, DATA.links, 2).ids).toEqual([1, 2, 3, 4, 5, 6]);
    expect(trimTreeToDepth(1, DATA.links, 5).ids).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("survives cycles and repeated children", () => {
    const links = [
      { parent: 1, child: 2 },
      { parent: 2, child: 1 },
      { parent: 2, child: 3 },
      { parent: 1, child: 3 },
    ];
    expect(trimTreeToDepth(1, links, 5)).toEqual({
      ids: [1, 2, 3],
      links: [
        { parent: 1, child: 2 },
        { parent: 1, child: 3 },
      ],
    });
  });
});

describe("toWorkItemTreeDiagram", () => {
  it("generates the flowchart (fixture)", () => {
    const diagram = toWorkItemTreeDiagram(spec(), DATA);
    expect(diagram.source).toBe(
      [
        "flowchart TB",
        '    wi1["Epic #1<br>Epic 1"]',
        '    wi2["Feature #2<br>Feature 2"]',
        '    wi3["Feature #3<br>Feature 3"]',
        '    wi4["User Story #4<br>User Story 4"]',
        '    wi5["User Story #5<br>User Story 5"]',
        '    wi6["User Story #6<br>User Story 6"]',
        "    wi1 --> wi2",
        "    wi1 --> wi3",
        "    wi2 --> wi4",
        "    wi2 --> wi5",
        "    wi3 --> wi6",
        "    classDef pwProposed fill:#b2b2b233,stroke:#b2b2b2,stroke-width:2px",
        "    class wi5 pwProposed",
        "    classDef pwInProgress fill:#007acc33,stroke:#007acc,stroke-width:2px",
        "    class wi1,wi2 pwInProgress",
        "    classDef pwCompleted fill:#33993333,stroke:#339933,stroke-width:2px",
        "    class wi3,wi4,wi6 pwCompleted",
      ].join("\n")
    );
    expect(diagram).toMatchObject({ shown: 6, matched: 6, hidden: 0, filtered: 0 });
    expect(describeWorkItemTree(spec(), diagram, DATA)).toBe("6 work items, 2 levels of children.");
  });

  it("hideDone drops finished items but keeps a done parent of open work", () => {
    const diagram = toWorkItemTreeDiagram(spec({ depth: 3, hideDone: true }), DATA);
    // 4 is done with nothing open below it; 3 and 6 are done but lead to Task 7.
    expect(diagram.source).not.toContain("wi4");
    expect(diagram.source).toContain("wi3 --> wi6");
    expect(diagram.source).toContain("wi6 --> wi7");
    expect(diagram).toMatchObject({ shown: 6, filtered: 1 });
    expect(describeWorkItemTree(spec({ depth: 3, hideDone: true }), diagram, DATA)).toContain("1 item is left out by hideDone.");
  });

  it("hideDone drops a whole finished branch", () => {
    const diagram = toWorkItemTreeDiagram(spec({ depth: 2, hideDone: true }), DATA);
    // At depth 2, Task 7 is out of reach, so 3 and 6 lead to nothing open.
    expect(diagram.source).not.toMatch(/wi3|wi4|wi6/);
    expect(diagram.filtered).toBe(3);
  });

  it("filters by type, case-insensitively, keeping the path to a match and the root", () => {
    const diagram = toWorkItemTreeDiagram(spec({ depth: 3, types: ["task"] }), DATA);
    expect(diagram.source.match(/^ {4}wi\d+\[/gm)).toEqual(["    wi1[", "    wi3[", "    wi6[", "    wi7["]);
  });

  it("counts ids the reader cannot see, and their subtrees, as hidden", () => {
    const data = { ...DATA, items: DATA.items.filter((entry) => entry.id !== 3) };
    const diagram = toWorkItemTreeDiagram(spec({ depth: 3 }), data);
    expect(diagram.source).not.toMatch(/wi3|wi6|wi7/);
    expect(diagram.hidden).toBe(3);
    expect(describeWorkItemTree(spec({ depth: 3 }), diagram, data)).toContain("3 items hidden");
  });

  it("returns no source when the root cannot be read", () => {
    const diagram = toWorkItemTreeDiagram(spec(), { ...DATA, items: DATA.items.slice(1) });
    expect(diagram.source).toBe("");
    expect(diagram.root).toBeUndefined();
  });

  it("labels work items from another project with that project", () => {
    const data: WorkItemTreeData = {
      rootId: 1,
      project: "PowerWiki",
      links: [{ parent: 1, child: 2 }],
      items: [item(1, "Epic", "Proposed"), item(2, "Issue", "Proposed", { project: "Other Team" })],
    };
    const source = toWorkItemTreeDiagram(spec(), data).source;
    expect(source).toContain('wi1["Epic #1<br>Epic 1"]');
    expect(source).toContain('wi2["Issue #2 · Other Team<br>Issue 2"]');
  });

  it("falls back to the category's default colour and ignores colours that are not hex", () => {
    const data: WorkItemTreeData = {
      rootId: 1,
      links: [],
      items: [item(1, "Epic", "Resolved", { color: "red;stroke:url(x)" })],
    };
    expect(toWorkItemTreeDiagram(spec(), data).source).toContain(
      "classDef pwResolved fill:#ff9d0033,stroke:#ff9d00,stroke-width:2px"
    );
  });

  it("caps children per item with a '+N more' node", () => {
    const children = Array.from({ length: MAX_TREE_CHILDREN + 7 }, (_, index) => index + 2);
    const data: WorkItemTreeData = {
      rootId: 1,
      links: children.map((child) => ({ parent: 1, child })),
      items: [item(1, "Epic", "Proposed"), ...children.map((id) => item(id, "Issue", "Proposed"))],
    };
    const diagram = toWorkItemTreeDiagram(spec(), data);
    expect(diagram.shown).toBe(MAX_TREE_CHILDREN + 1);
    expect(diagram.source).toContain('    more1(["+7 more"])');
    expect(diagram.source).toContain("    wi1 -.-> more1");
    expect(diagram.source).toContain("    class more1 pwMore");
    expect(describeWorkItemTree(spec(), diagram, data)).toContain(`${MAX_TREE_CHILDREN + 1} of ${MAX_TREE_CHILDREN + 8} work items are drawn`);
  });

  it(`draws at most ${MAX_TREE_NODES} work items`, () => {
    // 10 features with 20 stories each: 211 items.
    const links = [];
    const items = [item(1, "Epic", "Proposed")];
    for (let feature = 0; feature < 10; feature += 1) {
      const featureId = 100 + feature;
      links.push({ parent: 1, child: featureId });
      items.push(item(featureId, "Feature", "Proposed"));
      for (let story = 0; story < 20; story += 1) {
        const storyId = 1000 + feature * 100 + story;
        links.push({ parent: featureId, child: storyId });
        items.push(item(storyId, "User Story", "Proposed"));
      }
    }
    const diagram = toWorkItemTreeDiagram(spec(), { rootId: 1, links, items });
    expect(diagram.shown).toBe(MAX_TREE_NODES);
    expect(diagram.matched).toBe(211);
    expect(diagram.source.match(/^ {4}wi\d+\[/gm)).toHaveLength(MAX_TREE_NODES);
    // Every feature is drawn (breadth first); the last ones lose their stories to "+N more".
    expect(diagram.source).toContain("wi109[");
    expect(diagram.source).toMatch(/more10\d\(\["\+\d+ more"\]\)/);
  });

  it("escapes hostile titles and type names", () => {
    const data: WorkItemTreeData = {
      rootId: 1,
      links: [],
      items: [
        item(1, 'Bug"]:::x', "Proposed", {
          title: 'Close "quote"] --> evil\nnewline <b>bold</b> #quot; %% `tick` {x}',
        }),
      ],
    };
    const source = toWorkItemTreeDiagram(spec(), data).source;
    const label = /wi1\["(.*)"\]$/m.exec(source)?.[1] ?? "";
    const parts = label.split("<br>");
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part).not.toMatch(/["\n`{}[\]<>]|%%/);
    }
    expect(parts[1]).toContain("#lt;b#gt;bold#lt;/b#gt;");
  });

  it("clips long titles", () => {
    expect(treeText("x".repeat(100), 48)).toBe(`${"x".repeat(47)}…`);
  });
});

describe("workItemIdFromNodeId", () => {
  it.each([
    ["wi42", 42],
    ["flowchart-wi42-3", 42],
    ["powerwiki-mermaid-1-flowchart-wi42-0", 42],
    ["more42", undefined],
    ["wi", undefined],
    ["xwi42", undefined],
    [null, undefined],
  ])("%j → %j", (value, expected) => {
    expect(workItemIdFromNodeId(value)).toBe(expected);
  });
});
