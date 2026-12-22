// A query table with a `<!-- powerwiki: chart|tree -->` comment above it is
// drawn as a chart or tree in the preview, with a switch to the table; a tree
// comment on a query that is not a tree query shows a message and the table.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueryChartData } from "./queryChart";
import type { QueryTreeData } from "./queryTree";
import type { QueryTableResult } from "./MarkdownPreview";

// Stand-in for Mermaid, as in MarkdownPreview.workItemTree.test.tsx.
vi.mock("./renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async (container: HTMLElement) => {
    for (const pre of Array.from(container.querySelectorAll<HTMLElement>("pre.mermaid"))) {
      const ids = [...(pre.textContent ?? "").matchAll(/^ {4}(\w+)[[(]/gm)].map((match) => match[1]);
      pre.className = "mermaid-rendered";
      pre.innerHTML = "<svg>" + ids.map((id) => `<g class="node" data-id="${id}"><text>${id}</text></g>`).join("") + "</svg>";
    }
  },
}));

const { MarkdownPreview } = await import("./MarkdownPreview");

const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const TABLE: QueryTableResult = {
  name: "PW fallback",
  columns: [{ name: "Title", referenceName: "System.Title" }],
  rows: [{ id: 5, values: new Map([["System.Title", "Power Wiki"]]) }],
};
const CHART: QueryChartData = { name: "PW fallback", queryKind: "flat", values: ["Active", "Active", "New"] };
const TREE: QueryTreeData = {
  name: "PW fallback tree",
  queryKind: "tree",
  roots: [5],
  links: [{ parent: 5, child: 6 }],
  items: [
    { id: 5, type: "Epic", title: "Power Wiki" },
    { id: 6, type: "Issue", title: "Child" },
  ],
};

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

interface Loaders {
  readonly onLoadQueryTable?: (id: string) => Promise<QueryTableResult>;
  readonly onLoadQueryChart?: (id: string, field: string) => Promise<QueryChartData>;
  readonly onLoadQueryTree?: (id: string) => Promise<QueryTreeData>;
  readonly onOpenWorkItem?: (id: number) => void;
}

function renderPreview(markdown: string, loaders: Loaders): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(<MarkdownPreview markdown={markdown} {...loaders} />);
  });
  return container;
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("a query table drawn as a chart", () => {
  it("draws the chart, and Show table loads and shows the table, then Show chart goes back", async () => {
    const onLoadQueryTable = vi.fn(async () => TABLE);
    const onLoadQueryChart = vi.fn(async () => CHART);
    const view = renderPreview(`<!-- powerwiki: chart groupBy=System.State -->\n:::query-table ${ID}\n:::`, {
      onLoadQueryTable,
      onLoadQueryChart,
    });
    const wrapper = view.querySelector<HTMLElement>('[data-powerwiki-fallback="chart"]')!;
    await vi.waitFor(() => expect(wrapper.querySelector(".powerwiki-query-chart svg")).not.toBeNull());
    expect(onLoadQueryChart).toHaveBeenCalledWith(ID, "System.State");
    expect(onLoadQueryTable).not.toHaveBeenCalled();

    const showTable = wrapper.querySelector<HTMLButtonElement>(".powerwiki-query-chart [data-powerwiki-fallback-toggle]")!;
    expect(showTable.textContent).toBe("Show table");
    click(showTable);
    await vi.waitFor(() => expect(wrapper.querySelector("[data-powerwiki-fallback-table] table")).not.toBeNull());
    expect(onLoadQueryTable).toHaveBeenCalledWith(ID);
    expect(wrapper.querySelector<HTMLElement>(".powerwiki-query-chart")!.hidden).toBe(true);

    const showChart = wrapper.querySelector<HTMLButtonElement>("[data-powerwiki-fallback-table] [data-powerwiki-fallback-toggle]")!;
    expect(showChart.textContent).toBe("Show chart");
    click(showChart);
    await vi.waitFor(() => expect(wrapper.querySelector<HTMLElement>("[data-powerwiki-fallback-table]")!.hidden).toBe(true));
    expect(wrapper.querySelector<HTMLElement>(".powerwiki-query-chart")!.hidden).toBe(false);
    expect(wrapper.querySelector(".powerwiki-query-chart svg")).not.toBeNull();
  });
});

describe("a query table drawn as a tree", () => {
  it("draws the query's tree, opens a work item from it, and offers Show table", async () => {
    const onOpenWorkItem = vi.fn();
    const onLoadQueryTree = vi.fn(async () => TREE);
    const view = renderPreview(`<!-- powerwiki: tree -->\n:::query-table ${ID}\n:::`, {
      onLoadQueryTable: async () => TABLE,
      onLoadQueryTree,
      onOpenWorkItem,
    });
    const tree = view.querySelector<HTMLElement>("[data-powerwiki-query-tree]")!;
    await vi.waitFor(() => expect(tree.querySelector('[data-powerwiki-tree-item="6"]')).not.toBeNull());
    expect(onLoadQueryTree).toHaveBeenCalledWith(ID);
    expect(tree.querySelector(".powerwiki-query-table-header strong")?.textContent).toBe("PW fallback tree");
    expect(tree.querySelector(".powerwiki-query-table-header span")?.textContent).toBe("2 items");

    click(tree.querySelector('[data-powerwiki-tree-item="6"] text')!);
    expect(onOpenWorkItem).toHaveBeenCalledWith(6);

    const toggle = tree.querySelector<HTMLButtonElement>("[data-powerwiki-fallback-toggle]")!;
    expect(toggle.textContent).toBe("Show table");
    click(toggle);
    await vi.waitFor(() => expect(view.querySelector("[data-powerwiki-fallback-table] table")).not.toBeNull());
    expect(view.querySelector("[data-powerwiki-fallback-table] [data-powerwiki-fallback-toggle]")?.textContent).toBe("Show tree");
  });

  it("draws a list for layout=list, with a box for the query when it has several top-level items", async () => {
    const view = renderPreview(`<!-- powerwiki: tree layout=list -->\n:::query-table ${ID}\n:::`, {
      onLoadQueryTree: async () => ({ ...TREE, roots: [5, 7], items: [...TREE.items, { id: 7, type: "Epic", title: "Other" }] }),
    });
    await vi.waitFor(() => expect(view.querySelector('[role="treeitem"][data-powerwiki-tree-item="7"]')).not.toBeNull());
    const top = view.querySelector<HTMLElement>('[role="treeitem"][aria-level="1"]')!;
    expect(top.getAttribute("data-powerwiki-tree-item")).toBe("0");
    expect(top.querySelector(":scope > .powerwiki-tree-list-row > .powerwiki-tree-list-id")).toBeNull();
    expect(top.querySelector(":scope > .powerwiki-tree-list-row > .powerwiki-tree-list-title")?.textContent).toBe("PW fallback tree");
    expect(view.querySelector(".powerwiki-query-table-header span")?.textContent).toBe("3 items");
  });

  it("shows a message and the table when the query is not a tree query", async () => {
    const view = renderPreview(`<!-- powerwiki: tree -->\n:::query-table ${ID}\n:::`, {
      onLoadQueryTable: async () => TABLE,
      onLoadQueryTree: async () => ({ name: "Flat", queryKind: "flat", roots: [], links: [], items: [] }),
    });
    await vi.waitFor(() => expect(view.querySelector("[data-powerwiki-fallback-table] table")).not.toBeNull());
    const tree = view.querySelector<HTMLElement>("[data-powerwiki-query-tree]")!;
    expect(tree.hidden).toBe(false);
    expect(tree.textContent).toMatch(/^This query isn't a tree query: /);
    expect(view.querySelector("[data-powerwiki-fallback-toggle]")).toBeNull();
  });

  it("says trees are unavailable in a host without Azure Boards, as for query tables", () => {
    const view = renderPreview(`<!-- powerwiki: tree -->\n:::query-table ${ID}\n:::\n\n<!-- powerwiki: chart -->\n:::query-table ${ID}\n:::`, {});
    expect(view.querySelector("[data-powerwiki-query-tree]")?.textContent).toBe("Azure Boards work item trees are unavailable here.");
    expect(view.querySelector("[data-powerwiki-query-chart]")?.textContent).toBe("Azure Boards query charts are unavailable here.");
  });
});
