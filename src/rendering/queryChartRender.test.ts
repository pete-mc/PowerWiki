import { describe, expect, it, vi } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import type { QueryChartData } from "./queryChart";
import {
  enrichQueryCharts,
  loadQueryChartsForExport,
  QUERY_CHART_UNAVAILABLE,
  readQueryChartSpec,
  renderQueryChart,
} from "./queryChartRender";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";

const ID = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";
const md = createMarkdownRenderer();

function render(markdown: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = sanitizeRenderedHtml(md.render(markdown));
  return container;
}

function placeholder(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".powerwiki-query-chart")!;
}

const DATA: QueryChartData = {
  name: "Open bugs",
  nativeUrl: "https://dev.azure.com/org/project/_queries/query/x/",
  queryKind: "flat",
  values: ["Active", "New", "Active"],
};

describe("readQueryChartSpec", () => {
  it("survives sanitising and reads back what the directive said", () => {
    const container = render(`::: query-chart ${ID} type=bar groupBy=System.Tags title="Tags" top=4 :::`);
    expect(readQueryChartSpec(placeholder(container))).toEqual({
      queryId: ID,
      type: "bar",
      groupBy: "System.Tags",
      title: "Tags",
      top: 4,
    });
  });

  it("rejects attributes planted by raw HTML that the directive would refuse", () => {
    const container = render(
      `<div class="powerwiki-query-chart" data-powerwiki-query-chart="${ID}" data-powerwiki-chart-type="pie" data-powerwiki-chart-group-by="x y" data-powerwiki-chart-top="12"></div>`
    );
    expect(readQueryChartSpec(placeholder(container))).toBeUndefined();
  });
});

describe("renderQueryChart", () => {
  it("writes the header and the Mermaid source as text", () => {
    const container = render(`::: query-chart ${ID} :::`);
    const element = placeholder(container);
    renderQueryChart(element, readQueryChartSpec(element)!, DATA);

    expect(element.querySelector("strong")?.textContent).toBe("Open bugs");
    expect(element.querySelector(".powerwiki-query-table-header span")?.textContent).toBe("3 items");
    expect(element.querySelector("a")?.getAttribute("target")).toBe("_blank");
    expect(element.querySelector("pre.mermaid")?.textContent).toBe('pie showData\n    "Active" : 2\n    "New" : 1');
    expect(element.querySelector(".powerwiki-query-chart-note")?.textContent).toBe("3 work items by System.State.");
  });

  it("keeps a drawn chart when painted again with the same data", () => {
    const container = render(`::: query-chart ${ID} :::`);
    const element = placeholder(container);
    const spec = readQueryChartSpec(element)!;
    renderQueryChart(element, spec, DATA);
    const pre = element.querySelector("pre")!;
    pre.innerHTML = "<svg></svg>";
    renderQueryChart(element, spec, DATA);
    expect(element.querySelector("pre")).toBe(pre);
    expect(pre.querySelector("svg")).not.toBeNull();
  });

  it("says so when the query matched nothing", () => {
    const container = render(`::: query-chart ${ID} :::`);
    const element = placeholder(container);
    renderQueryChart(element, readQueryChartSpec(element)!, { ...DATA, values: [] });
    expect(element.querySelector("pre")).toBeNull();
    expect(element.textContent).toContain("No work items matched this query.");
  });

  it("never turns a value into markup", () => {
    const container = render(`::: query-chart ${ID} :::`);
    const element = placeholder(container);
    renderQueryChart(element, readQueryChartSpec(element)!, { ...DATA, name: "<img src=x onerror=alert(1)>", values: ["<b>x</b>"] });
    expect(element.querySelector("img")).toBeNull();
    expect(element.querySelector("b")).toBeNull();
  });
});

describe("enrichQueryCharts", () => {
  function context(load?: (id: string, field: string) => Promise<QueryChartData>) {
    return {
      cache: new Map<string, QueryChartData>(),
      errorCache: new Map<string, string>(),
      inFlight: new Set<string>(),
      onLoadQueryChart: load,
      onSettled: vi.fn(),
    };
  }

  it("shows the query-table fallback when the host has no work items", () => {
    const container = render(`::: query-chart ${ID} :::`);
    enrichQueryCharts(container, context());
    expect(container.textContent?.trim()).toBe(QUERY_CHART_UNAVAILABLE);
  });

  it("loads once per query and field, then paints from the cache", async () => {
    const load = vi.fn(async () => DATA);
    const ctx = context(load);
    const container = render(`::: query-chart ${ID} :::\n\n::: query-chart ${ID} type=bar :::`);

    enrichQueryCharts(container, ctx);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(ID, "System.State");
    expect(container.textContent).toContain("Loading query");

    await vi.waitFor(() => expect(ctx.onSettled).toHaveBeenCalled());
    enrichQueryCharts(container, ctx);
    expect(container.querySelectorAll("pre.mermaid")).toHaveLength(2);
    expect(container.querySelectorAll("pre.mermaid")[1].textContent).toContain("xychart-beta");
  });

  // AB#1983: a chart waiting for its query keeps room on the page (styles.css).
  it("marks the chart busy while its query loads, and not once it is drawn or failed", async () => {
    const load = vi.fn(async () => DATA);
    const ctx = context(load);
    const container = render(`::: query-chart ${ID} :::`);

    enrichQueryCharts(container, ctx);
    expect(placeholder(container).getAttribute("aria-busy")).toBe("true");

    await vi.waitFor(() => expect(ctx.onSettled).toHaveBeenCalled());
    enrichQueryCharts(container, ctx);
    expect(placeholder(container).hasAttribute("aria-busy")).toBe(false);

    const failing = context(async () => {
      throw new Error("nope");
    });
    const failed = render(`::: query-chart ${ID} :::`);
    enrichQueryCharts(failed, failing);
    await vi.waitFor(() => expect(failing.onSettled).toHaveBeenCalled());
    enrichQueryCharts(failed, failing);
    expect(placeholder(failed).hasAttribute("aria-busy")).toBe(false);
  });

  it("shows a load failure as a message", async () => {
    const ctx = context(async () => {
      throw new Error("TF51535: Cannot find field Custom.Nope.");
    });
    const container = render(`::: query-chart ${ID} groupBy=Custom.Nope :::`);
    enrichQueryCharts(container, ctx);
    await vi.waitFor(() => expect(ctx.onSettled).toHaveBeenCalled());
    enrichQueryCharts(container, ctx);
    expect(container.textContent?.trim()).toBe("Unable to load query chart: TF51535: Cannot find field Custom.Nope.");
  });
});

describe("loadQueryChartsForExport", () => {
  it("paints every chart before Mermaid runs", async () => {
    const load = vi.fn(async () => DATA);
    const container = render(`::: query-chart ${ID} :::\n\n::: query-chart ${ID} :::`);
    await loadQueryChartsForExport(container, load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("pre.mermaid")).toHaveLength(2);
  });

  it("falls back without a loader", async () => {
    const container = render(`::: query-chart ${ID} :::`);
    await loadQueryChartsForExport(container, undefined);
    expect(container.textContent?.trim()).toBe(QUERY_CHART_UNAVAILABLE);
  });
});
