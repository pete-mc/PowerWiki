import mermaid from "mermaid";
import { describe, expect, it, vi } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";
import type { WorkItemTreeData } from "./workItemTree";
import {
  chooseTreeView,
  enrichWorkItemTrees,
  switchWorkItemTreeView,
  loadWorkItemTreesForExport,
  readWorkItemTreeSpec,
  renderWorkItemTree,
  TREE_ITEM_ATTR,
  treeItemIdFromEvent,
  WORK_ITEM_TREE_UNAVAILABLE,
  wireWorkItemTreeNodes,
} from "./workItemTreeRender";

const md = createMarkdownRenderer();

function render(markdown: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = sanitizeRenderedHtml(md.render(markdown));
  return container;
}

function placeholder(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".powerwiki-workitem-tree")!;
}

const DATA: WorkItemTreeData = {
  rootId: 5,
  project: "PowerWiki",
  links: [
    { parent: 5, child: 6 },
    { parent: 5, child: 7 },
  ],
  items: [
    { id: 5, type: "Epic", title: "Power <Wiki>", state: "Active", category: "InProgress", color: "007acc" },
    { id: 6, type: "Issue", title: "Child one", state: "To Do", category: "Proposed", color: "b2b2b2" },
    { id: 7, type: "Issue", title: "Child two", state: "Done", category: "Completed", color: "339933" },
  ],
};

describe("readWorkItemTreeSpec", () => {
  it("survives sanitising and reads back what the directive said", () => {
    const container = render('::: workitem-tree 5 depth=3 types="User Story,Bug" hideDone :::');
    expect(readWorkItemTreeSpec(placeholder(container))).toEqual({
      rootId: 5,
      depth: 3,
      types: ["User Story", "Bug"],
      hideDone: true,
    });
  });

  it("rejects attributes planted by raw HTML that the directive would refuse", () => {
    const container = render(
      '<div class="powerwiki-workitem-tree" data-powerwiki-workitem-tree="5" data-powerwiki-tree-depth="9"></div>'
    );
    expect(readWorkItemTreeSpec(placeholder(container))).toBeUndefined();
  });
});

describe("readWorkItemTreeSpec: direction and layout", () => {
  it("reads them back, and leaves them out when the directive did", () => {
    const element = placeholder(render("::: workitem-tree 5 direction=right layout=list :::"));
    expect(readWorkItemTreeSpec(element)).toMatchObject({ direction: "right", layout: "list" });
    const plain = readWorkItemTreeSpec(placeholder(render("::: workitem-tree 5 :::")))!;
    expect("direction" in plain || "layout" in plain).toBe(false);
  });

  it("rejects planted values the directive would refuse", () => {
    for (const attribute of ['data-powerwiki-tree-direction="up"', 'data-powerwiki-tree-layout="grid"']) {
      const container = render(
        `<div class="powerwiki-workitem-tree" data-powerwiki-workitem-tree="5" data-powerwiki-tree-depth="2" ${attribute}></div>`
      );
      expect(readWorkItemTreeSpec(placeholder(container))).toBeUndefined();
    }
  });
});

describe("chooseTreeView", () => {
  const spec = { rootId: 5, depth: 2, types: [], hideDone: false };
  it.each([
    [{}, {}, null, "diagram"],
    [{}, { narrow: true }, null, "list"],
    [{ layout: "diagram" as const }, { narrow: true }, null, "diagram"],
    [{ layout: "list" as const }, {}, null, "list"],
    [{}, { narrow: true }, "diagram", "diagram"],
    [{}, {}, "list", "list"],
    [{}, { narrow: true }, "nonsense", "list"],
    // Exports print what the author chose, never what a phone would.
    [{}, { narrow: true, forExport: true }, "list", "diagram"],
    [{ layout: "list" as const }, { forExport: true }, null, "list"],
  ])("spec %j, options %j, choice %j → %s", (extra, options, choice, expected) => {
    expect(chooseTreeView({ ...spec, ...extra }, options, choice)).toBe(expected);
  });
});

describe("renderWorkItemTree views", () => {
  it("draws layout=list as a tree list with no Mermaid and no toggle", () => {
    const element = placeholder(render("::: workitem-tree 5 layout=list :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, DATA, { narrow: true });
    expect(element.querySelector("pre")).toBeNull();
    expect(element.querySelector('[role="tree"]')).not.toBeNull();
    expect(element.querySelectorAll('[role="treeitem"]')).toHaveLength(3);
    expect(element.querySelector("button")).toBeNull();
    expect(element.getAttribute("data-powerwiki-tree-view")).toBe("list");
  });

  it("shows a phone a list with 'Show diagram', and switches for this render only", () => {
    const element = placeholder(render("::: workitem-tree 5 :::"));
    const spec = readWorkItemTreeSpec(element)!;
    renderWorkItemTree(element, spec, DATA, { narrow: true });
    const toggle = element.querySelector<HTMLButtonElement>("button.powerwiki-tree-view-toggle")!;
    expect(toggle.textContent).toBe("Show diagram");
    expect(element.querySelector('[role="tree"]')).not.toBeNull();

    expect(switchWorkItemTreeView(toggle)).toBe(element);
    renderWorkItemTree(element, spec, DATA, { narrow: true });
    expect(element.querySelector("pre.mermaid")).not.toBeNull();
    expect(element.querySelector('[role="tree"]')).toBeNull();
    expect(element.querySelector("button")?.textContent).toBe("Show list");

    switchWorkItemTreeView(element.querySelector("button"));
    renderWorkItemTree(element, spec, DATA, { narrow: true });
    expect(element.querySelector('[role="tree"]')).not.toBeNull();
    expect(switchWorkItemTreeView(element.querySelector("strong"))).toBeUndefined();
  });

  it("offers no toggle on a wide screen, nor when the author chose the layout", () => {
    const element = placeholder(render("::: workitem-tree 5 :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, DATA);
    expect(element.querySelector("button")).toBeNull();
    const chosen = placeholder(render("::: workitem-tree 5 layout=diagram :::"));
    renderWorkItemTree(chosen, readWorkItemTreeSpec(chosen)!, DATA, { narrow: true });
    expect(chosen.querySelector("button")).toBeNull();
    expect(chosen.querySelector("pre.mermaid")).not.toBeNull();
  });

  it("keeps a list's collapsed levels on a repeat pass", () => {
    const element = placeholder(render("::: workitem-tree 5 layout=list :::"));
    const spec = readWorkItemTreeSpec(element)!;
    renderWorkItemTree(element, spec, DATA);
    const tree = element.querySelector('[role="tree"]');
    renderWorkItemTree(element, spec, DATA);
    expect(element.querySelector('[role="tree"]')).toBe(tree);
  });

  it("says 'listed' in the note of a capped list", () => {
    const children = Array.from({ length: 30 }, (_, index) => index + 10);
    const data: WorkItemTreeData = {
      rootId: 5,
      links: children.map((child) => ({ parent: 5, child })),
      items: [{ id: 5, type: "Epic" }, ...children.map((id) => ({ id, type: "Issue" }))],
    };
    const element = placeholder(render("::: workitem-tree 5 layout=list :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, data);
    expect(element.querySelector(".powerwiki-query-chart-note")?.textContent).toContain("26 of 31 work items are listed");
    expect(element.querySelector(".powerwiki-tree-list-more")?.textContent).toBe("+5 more");
  });

  it("notes hidden items in the list as in the diagram", () => {
    const element = placeholder(render("::: workitem-tree 5 layout=list :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, { ...DATA, items: DATA.items.filter((entry) => entry.id !== 7) });
    expect(element.querySelector(".powerwiki-query-chart-note")?.textContent).toContain("1 item hidden");
    expect(element.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
  });
});

describe("treeItemIdFromEvent in a list", () => {
  it("opens the item clicked, and nothing for '+N more'", () => {
    const children = Array.from({ length: 27 }, (_, index) => index + 10);
    const data: WorkItemTreeData = {
      rootId: 5,
      links: children.map((child) => ({ parent: 5, child })),
      items: [{ id: 5, type: "Epic" }, ...children.map((id) => ({ id, type: "Issue", title: `Issue ${id}` }))],
    };
    const element = placeholder(render("::: workitem-tree 5 layout=list :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, data);
    expect(treeItemIdFromEvent(element.querySelector('[data-powerwiki-tree-item="12"] .powerwiki-tree-list-title'))).toBe(12);
    expect(treeItemIdFromEvent(element.querySelector(".powerwiki-tree-list-more .powerwiki-tree-list-row"))).toBeUndefined();
  });
});

describe("renderWorkItemTree", () => {
  it("writes the header, the Mermaid source as text, and the note", () => {
    const element = placeholder(render("::: workitem-tree 5 :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, DATA);

    expect(element.querySelector("strong")?.textContent).toBe("Epic 5: Power <Wiki>");
    expect(element.querySelector(".powerwiki-query-table-header span")?.textContent).toBe("3 items");
    const pre = element.querySelector("pre.mermaid")!;
    expect(pre.textContent).toMatch(/^flowchart TB\n/);
    expect(pre.textContent).toContain("Power #lt;Wiki#gt;");
    expect(pre.children).toHaveLength(0);
    expect(element.querySelector(".powerwiki-query-chart-note")?.textContent).toBe("3 work items, 2 levels of children.");
  });

  it("is idempotent, so a drawn SVG is kept on a repeat pass", () => {
    const element = placeholder(render("::: workitem-tree 5 :::"));
    const spec = readWorkItemTreeSpec(element)!;
    renderWorkItemTree(element, spec, DATA);
    const pre = element.querySelector("pre")!;
    pre.innerHTML = "<svg></svg>";
    renderWorkItemTree(element, spec, DATA);
    expect(element.querySelector("pre")).toBe(pre);
    expect(pre.querySelector("svg")).not.toBeNull();
  });

  it("applies hideDone from the directive to cached data", () => {
    const element = placeholder(render("::: workitem-tree 5 hideDone :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, DATA);
    expect(element.querySelector("pre")?.textContent).not.toContain("wi7");
    expect(element.querySelector(".powerwiki-query-chart-note")?.textContent).toContain("1 item is left out by hideDone.");
  });

  it("says when the root cannot be read", () => {
    const element = placeholder(render("::: workitem-tree 5 :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, { ...DATA, items: [] });
    expect(element.textContent).toContain("work item 5 does not exist, or you do not have permission to see it");
    expect(element.classList.contains("powerwiki-query-table-error")).toBe(true);
  });
});

describe("enrichWorkItemTrees", () => {
  function context(load?: (rootId: number, depth: number) => Promise<WorkItemTreeData>) {
    return {
      cache: new Map<string, WorkItemTreeData>(),
      errorCache: new Map<string, string>(),
      inFlight: new Set<string>(),
      onLoadWorkItemTree: load,
      onSettled: vi.fn(),
    };
  }

  it("loads once per root and depth, then paints from the cache", async () => {
    const container = render("::: workitem-tree 5 :::\n\n::: workitem-tree 5 hideDone :::\n\n::: workitem-tree 5 depth=1 :::");
    const load = vi.fn(async () => DATA);
    const ctx = context(load);

    enrichWorkItemTrees(container, ctx);
    expect(load.mock.calls).toEqual([
      [5, 2],
      [5, 1],
    ]);
    expect(container.textContent).toContain("Loading work item 5.");

    await vi.waitFor(() => expect(ctx.onSettled).toHaveBeenCalledTimes(2));
    enrichWorkItemTrees(container, ctx);
    expect(container.querySelectorAll("pre.mermaid")).toHaveLength(3);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows the unavailable message when the host has no Azure Boards", () => {
    const container = render("::: workitem-tree 5 :::");
    enrichWorkItemTrees(container, context());
    expect(container.textContent?.trim()).toBe(WORK_ITEM_TREE_UNAVAILABLE);
  });

  it("shows a load failure", async () => {
    const container = render("::: workitem-tree 5 :::");
    const ctx = context(async () => {
      throw new Error("TF401232: nope");
    });
    enrichWorkItemTrees(container, ctx);
    await vi.waitFor(() => expect(ctx.onSettled).toHaveBeenCalled());
    enrichWorkItemTrees(container, ctx);
    expect(container.textContent?.trim()).toBe("Unable to load work item tree: TF401232: nope");
  });
});

describe("loadWorkItemTreesForExport", () => {
  it("paints each tree as Mermaid source before the Mermaid pass", async () => {
    const container = render("::: workitem-tree 5 :::\n\n::: workitem-tree 5 types=Issue :::");
    const load = vi.fn(async () => DATA);
    await loadWorkItemTreesForExport(container, load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("pre.mermaid")).toHaveLength(2);
  });

  it("prints layout=list as a plain nested bullet list, and the default as the diagram even on a phone", async () => {
    const container = render("::: workitem-tree 5 layout=list :::\n\n::: workitem-tree 5 :::");
    await loadWorkItemTreesForExport(container, async () => DATA);
    const [list, diagram] = Array.from(container.querySelectorAll<HTMLElement>(".powerwiki-workitem-tree"));
    expect(list.querySelector("ul.powerwiki-tree-export-list > li > ul > li")?.textContent).toBe("Issue #6 Child one (To Do)");
    expect(list.querySelector("[role], [tabindex], button, pre")).toBeNull();
    expect(diagram.querySelector("pre.mermaid")).not.toBeNull();
    expect(diagram.querySelector("button")).toBeNull();
  });

  it("says when there is no loader", async () => {
    const container = render("::: workitem-tree 5 :::");
    await loadWorkItemTreesForExport(container, undefined);
    expect(container.textContent?.trim()).toBe(WORK_ITEM_TREE_UNAVAILABLE);
  });
});

describe("wireWorkItemTreeNodes", () => {
  it("makes each drawn work item of a real Mermaid render focusable and clickable", async () => {
    const element = placeholder(render("::: workitem-tree 5 depth=1 :::"));
    renderWorkItemTree(element, readWorkItemTreeSpec(element)!, {
      ...DATA,
      links: [...DATA.links, ...Array.from({ length: 30 }, (_, index) => ({ parent: 5, child: 100 + index }))],
      items: [...DATA.items, ...Array.from({ length: 30 }, (_, index) => ({ id: 100 + index, type: "Issue", title: "More" }))],
    });
    const pre = element.querySelector<HTMLElement>("pre.mermaid")!;
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { layout: "dagre" } });
    const { svg } = await mermaid.render("wire-test", pre.textContent ?? "");
    pre.className = "mermaid-rendered";
    pre.innerHTML = svg;

    wireWorkItemTreeNodes(element);

    const wired = Array.from(element.querySelectorAll(`[${TREE_ITEM_ATTR}]`));
    expect(wired).toHaveLength(26); // the root and 25 children
    const root = element.querySelector(`[${TREE_ITEM_ATTR}="5"]`)!;
    expect(root.getAttribute("tabindex")).toBe("0");
    expect(root.getAttribute("role")).toBe("link");
    expect(root.getAttribute("aria-label")).toMatch(/^Open work item 5: Epic #5/);
    // The "+N more" node opens nothing.
    expect(element.querySelector('g[data-id="more5"]')?.hasAttribute(TREE_ITEM_ATTR)).toBe(false);
    // A click on the label text inside the node resolves to the work item.
    expect(treeItemIdFromEvent(root.querySelector("text"))).toBe(5);
    expect(treeItemIdFromEvent(element.querySelector('g[data-id="more5"] text'))).toBeUndefined();
  });

  it("leaves other Mermaid diagrams alone", () => {
    const container = document.createElement("div");
    container.innerHTML = '<pre class="mermaid-rendered"><svg><g class="node" data-id="wi5"><text>x</text></g></svg></pre>';
    wireWorkItemTreeNodes(container);
    expect(container.querySelector(`[${TREE_ITEM_ATTR}]`)).toBeNull();
  });
});
