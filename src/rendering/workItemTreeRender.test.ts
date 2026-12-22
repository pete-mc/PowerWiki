import mermaid from "mermaid";
import { describe, expect, it, vi } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";
import type { WorkItemTreeData } from "./workItemTree";
import {
  enrichWorkItemTrees,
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
