// Word and PDF print a query table with a chart or tree comment as the chart
// or tree, without its table, as they do for the directive forms.

import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueryChartData } from "../rendering/queryChart";
import type { QueryTreeData } from "../rendering/queryTree";
import type { QueryTableResult } from "../rendering/MarkdownPreview";

vi.mock("../rendering/renderMermaidDiagrams", () => ({
  MERMAID_SOURCE_ATTR: "data-mermaid-source",
  renderMermaidDiagrams: async (container: HTMLElement) => {
    for (const pre of Array.from(container.querySelectorAll<HTMLElement>("pre.mermaid"))) {
      pre.className = "mermaid-rendered";
      pre.innerHTML = "<svg data-drawn></svg>";
    }
  },
}));

const { renderPageToElement } = await import("./renderPageHtml");

const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const TABLE: QueryTableResult = {
  name: "PW fallback",
  columns: [{ name: "Title", referenceName: "System.Title" }],
  rows: [{ id: 5, values: new Map([["System.Title", "Power Wiki"]]) }],
};
const CHART: QueryChartData = { name: "PW fallback", queryKind: "flat", values: ["Active", "New"] };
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

let element: HTMLElement | undefined;
afterEach(() => element?.remove());

describe("exporting a query table drawn as a chart or tree", () => {
  it("prints the chart and the tree, without the tables", async () => {
    const loadQueryTable = vi.fn(async () => TABLE);
    element = await renderPageToElement(
      `<!-- powerwiki: chart -->\n:::query-table ${ID}\n:::\n\n<!-- powerwiki: tree layout=list -->\n:::query-table ${ID}\n:::\n`,
      {
        currentPath: "/Page",
        themeMode: "light",
        loadQueryTable,
        loadQueryChart: async () => CHART,
        loadQueryTree: async () => TREE,
      }
    );
    expect(element.querySelector(".powerwiki-query-chart svg[data-drawn]")).not.toBeNull();
    expect(element.querySelector(".powerwiki-query-tree ul.powerwiki-tree-export-list")?.textContent).toContain("Issue #6 Child");
    expect(element.querySelector("[data-powerwiki-fallback-table]")).toBeNull();
    expect(element.querySelector("[data-powerwiki-fallback-toggle]")).toBeNull();
    expect(loadQueryTable).not.toHaveBeenCalled();
  });

  it("prints the message and the table for a tree comment on a flat query", async () => {
    element = await renderPageToElement(`<!-- powerwiki: tree -->\n:::query-table ${ID}\n:::\n`, {
      currentPath: "/Page",
      themeMode: "light",
      loadQueryTable: async () => TABLE,
      loadQueryTree: async () => ({ queryKind: "flat", roots: [], links: [], items: [] }),
    });
    expect(element.querySelector(".powerwiki-query-tree")?.textContent).toMatch(/^This query isn't a tree query/);
    expect(element.querySelector("[data-powerwiki-fallback-table] table")).not.toBeNull();
  });
});
