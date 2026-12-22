import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { isFallbackMarker, parseFallbackMarker } from "./queryFallbackMarker";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";

const md = createMarkdownRenderer();
const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";
const TABLE = `:::query-table ${ID}\n:::`;

function render(markdown: string): HTMLElement {
  const element = document.createElement("div");
  element.innerHTML = sanitizeRenderedHtml(md.render(markdown));
  return element;
}

describe("query table fallback markers", () => {
  it("turns a query table under a chart comment into a chart, with the table held back", () => {
    const element = render(`<!-- powerwiki: chart type=bar groupBy=System.AssignedTo title="By owner" top=5 -->\n${TABLE}\n\nAfter`);
    const wrapper = element.querySelector('[data-powerwiki-fallback="chart"]')!;
    const chart = wrapper.querySelector<HTMLElement>("[data-powerwiki-query-chart]")!;
    expect(chart.getAttribute("data-powerwiki-query-chart")).toBe(ID);
    expect(chart.getAttribute("data-powerwiki-chart-type")).toBe("bar");
    expect(chart.getAttribute("data-powerwiki-chart-group-by")).toBe("System.AssignedTo");
    expect(chart.getAttribute("data-powerwiki-chart-title")).toBe("By owner");
    expect(chart.getAttribute("data-powerwiki-chart-top")).toBe("5");
    const slot = wrapper.querySelector<HTMLElement>("[data-powerwiki-fallback-table]")!;
    expect(slot.getAttribute("data-powerwiki-fallback-table")).toBe(ID);
    expect(slot.hidden).toBe(true);
    // The table is not loaded until it is asked for.
    expect(element.querySelector("[data-powerwiki-query-id]")).toBeNull();
    expect(element.textContent).not.toContain("powerwiki:");
    expect(element.querySelector("p")?.textContent).toBe("After");
  });

  it("turns a query table under a tree comment into a query tree with the marker's options", () => {
    const element = render(`<!-- powerwiki: tree types="Epic,User Story" hideDone direction=right layout=list -->\n${TABLE}`);
    const tree = element.querySelector<HTMLElement>('[data-powerwiki-fallback="tree"] [data-powerwiki-query-tree]')!;
    expect(tree.getAttribute("data-powerwiki-query-tree")).toBe(ID);
    expect(tree.getAttribute("data-powerwiki-tree-types")).toBe("Epic,User Story");
    expect(tree.getAttribute("data-powerwiki-tree-hide-done")).toBe("true");
    expect(tree.getAttribute("data-powerwiki-tree-direction")).toBe("right");
    expect(tree.getAttribute("data-powerwiki-tree-layout")).toBe("list");
    expect(tree.hasAttribute("data-powerwiki-workitem-tree")).toBe(false);
  });

  it("reads the one-line query table form too, and the marker in any case", () => {
    const element = render(`<!-- PowerWiki: CHART -->\n::: query-table ${ID} :::`);
    expect(element.querySelector('[data-powerwiki-fallback="chart"] [data-powerwiki-query-chart]')).not.toBeNull();
  });

  it("works inside a list item", () => {
    const element = render(`- Item\n\n  <!-- powerwiki: chart -->\n  ${TABLE.replace("\n", "\n  ")}`);
    expect(element.querySelector('li [data-powerwiki-fallback="chart"]')).not.toBeNull();
  });

  it("needs the comment on the line directly above: a blank line between leaves the table alone", () => {
    const element = render(`<!-- powerwiki: chart -->\n\n${TABLE}`);
    expect(element.querySelector("[data-powerwiki-fallback]")).toBeNull();
    expect(element.querySelector(`[data-powerwiki-query-id="${ID}"]`)).not.toBeNull();
  });

  it("leaves a marker that is not above a query table, or is in code, alone", () => {
    for (const markdown of [
      "<!-- powerwiki: chart -->\nSome text",
      "<!-- powerwiki: graph -->\n\nText",
      `\`\`\`\n<!-- powerwiki: chart -->\n${TABLE}\n\`\`\``,
      `    <!-- powerwiki: chart -->\n    ${TABLE.replace("\n", "\n    ")}`,
    ]) {
      const element = render(markdown);
      expect(element.querySelector("[data-powerwiki-fallback], .powerwiki-query-fallback-error, [data-powerwiki-query-chart]")).toBeNull();
    }
    // In code the text is shown as written.
    expect(render(`\`\`\`\n<!-- powerwiki: chart -->\n${TABLE}\n\`\`\``).querySelector("code")?.textContent).toContain("<!-- powerwiki: chart -->");
  });

  it("ignores ordinary comments and multi-line comments", () => {
    for (const comment of ["<!-- a note -->", "<!-- powerwiki: chart\n-->", "<!-- powerwiki chart -->"]) {
      const element = render(`${comment}\n${TABLE}`);
      expect(element.querySelector("[data-powerwiki-fallback], .powerwiki-query-fallback-error")).toBeNull();
      expect(element.querySelector(`[data-powerwiki-query-id="${ID}"]`)).not.toBeNull();
    }
  });

  it.each([
    ["<!-- powerwiki: graph -->", 'PowerWiki: Unknown kind "graph"'],
    ["<!-- powerwiki: -->", "PowerWiki: Add a kind"],
    ["<!-- powerwiki: chart type=donut -->", 'Query chart: Unknown chart type "donut"'],
    ["<!-- powerwiki: tree depth=3 -->", "Work item tree: depth comes from the tree query"],
  ])("shows an inline message above the table for %s", (comment, message) => {
    const element = render(`${comment}\n${TABLE}`);
    expect(element.querySelector(".powerwiki-query-fallback-error")?.textContent).toContain(message);
    expect(element.querySelector(`[data-powerwiki-query-id="${ID}"]`)).not.toBeNull();
  });

  it("reports a query table id that is not a saved query id", () => {
    const element = render("<!-- powerwiki: chart -->\n:::query-table not/an/id\n:::");
    expect(element.querySelector(".powerwiki-query-fallback-error")?.textContent).toContain("is not a saved query id");
  });

  it("cannot inject attributes or markup through the comment or the table id", () => {
    const element = render(
      `<!-- powerwiki: chart title='"><img src=x onerror=alert(1)>' groupBy=System.State -->\n${TABLE}\n\n` +
        `<!-- powerwiki: tree types="<b>" -->\n${TABLE}\n\n` +
        '<!-- powerwiki: tree -->\n:::query-table x"onmouseover="alert(1)\n:::'
    );
    expect(element.querySelector("img, b, [onerror], [onmouseover]")).toBeNull();
    const chart = element.querySelector("[data-powerwiki-query-chart]")!;
    expect(chart.getAttribute("data-powerwiki-chart-title")).toBe('"><img src=x onerror=alert(1)>');
    expect(element.querySelectorAll(".powerwiki-query-fallback-error")).toHaveLength(2);
  });
});

describe("parseFallbackMarker", () => {
  it("returns undefined for anything that is not a marker", () => {
    expect(isFallbackMarker("<!-- hello -->")).toBe(false);
    expect(parseFallbackMarker("<p>hi</p>", ID)).toBeUndefined();
    expect(isFallbackMarker("  <!--powerwiki:tree-->  ")).toBe(true);
  });
});
