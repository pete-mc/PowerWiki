import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";

const md = createMarkdownRenderer();

describe("adoWorkItemsPlugin", () => {
  it("renders #1234 as an inline work-item badge", () => {
    const html = md.render("See #1234 for details.");
    expect(html).toContain('data-powerwiki-work-item-id="1234"');
    expect(html).toContain("powerwiki-work-item-badge");
  });

  it("does not convert #123 inside a link's text", () => {
    const html = md.render("[#123](https://example.com)");
    expect(html).not.toContain("data-powerwiki-work-item-id");
  });

  it("ignores hashes that are not work-item references", () => {
    const html = md.render("hex color #fff and #0 are not work items");
    expect(html).not.toContain("data-powerwiki-work-item-id");
  });

  it("renders an inline ::: query-table ::: placeholder", () => {
    const html = md.render("::: query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 :::");
    expect(html).toContain('data-powerwiki-query-id="9a0fb95d-55b7-4fd3-af6b-30b8921ada61"');
    expect(html).toContain("powerwiki-query-table");
  });

  it("renders the two-line query table the built-in wiki writes", () => {
    const html = md.render("Intro\n\n:::query-table abc123\n:::\n\nAfter the table.");
    expect(html).toContain('data-powerwiki-query-id="abc123"');
    expect(html).toContain("After the table.");
    expect(html).not.toContain(":::");
  });

  it("renders a block query-table opener without a closing fence", () => {
    const html = md.render("::: query-table abc123");
    expect(html).toContain('data-powerwiki-query-id="abc123"');
  });
});

describe("query-chart directive", () => {
  const id = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";

  it("renders an inline placeholder carrying the validated parameters", () => {
    const html = md.render(`::: query-chart ${id} type=bar groupBy=System.AssignedTo title="Who <b>owns</b> it" top=5 :::`);
    expect(html).toContain(`data-powerwiki-query-chart="${id}"`);
    expect(html).toContain('data-powerwiki-chart-type="bar"');
    expect(html).toContain('data-powerwiki-chart-group-by="System.AssignedTo"');
    expect(html).toContain('data-powerwiki-chart-title="Who &lt;b&gt;owns&lt;/b&gt; it"');
    expect(html).toContain('data-powerwiki-chart-top="5"');
    expect(html).not.toContain("data-powerwiki-query-id");
  });

  it("consumes a block form up to its closing :::", () => {
    const html = md.render(`::: query-chart ${id}\n:::\n\nAfter`);
    expect(html).toContain('data-powerwiki-chart-type="pie"');
    expect(html).not.toContain(":::");
    expect(html).toMatch(/<p[^>]*>After<\/p>/);
  });

  it("shows an invalid directive as an inline error, escaped", () => {
    const html = md.render(`::: query-chart ${id} type=<img> :::`);
    expect(html).toContain("powerwiki-query-table-error");
    expect(html).toContain("Unknown chart type &quot;&lt;img&gt;&quot;");
    expect(html).not.toContain("data-powerwiki-query-chart");
  });

  it("reports a missing query id", () => {
    expect(md.render("::: query-chart :::")).toContain("Add the saved query");
  });

  it("leaves query-table alone", () => {
    expect(md.render(`::: query-table ${id} :::`)).not.toContain("data-powerwiki-query-chart");
  });
});

describe("workitem-tree directive", () => {
  it("renders an inline placeholder carrying the validated parameters", () => {
    const ok = md.render('::: workitem-tree #5 depth=3 types="User Story,Bug" hideDone :::');
    expect(ok).toContain('data-powerwiki-workitem-tree="5"');
    expect(ok).toContain('data-powerwiki-tree-depth="3"');
    expect(ok).toContain('data-powerwiki-tree-types="User Story,Bug"');
    expect(ok).toContain('data-powerwiki-tree-hide-done="true"');
  });

  it("uses the defaults and omits absent parameters", () => {
    const html = md.render("::: workitem-tree 5 :::");
    expect(html).toContain('data-powerwiki-tree-depth="2"');
    expect(html).not.toContain("data-powerwiki-tree-types");
    expect(html).not.toContain("data-powerwiki-tree-hide-done");
    expect(html).not.toContain("data-powerwiki-tree-direction");
    expect(html).not.toContain("data-powerwiki-tree-layout");
    // The placeholder for a directive without the new parameters is unchanged.
    expect(html).toBe(
      '<div class="powerwiki-workitem-tree" data-powerwiki-workitem-tree="5" data-powerwiki-tree-depth="2">Loading work item tree.</div>\n'
    );
  });

  it("carries direction and layout when given", () => {
    const html = md.render("::: workitem-tree 5 direction=Right layout=LIST :::");
    expect(html).toContain('data-powerwiki-tree-direction="right"');
    expect(html).toContain('data-powerwiki-tree-layout="list"');
  });

  it.each([
    ["direction=sideways", "direction must be auto, down or right."],
    ["layout=table", "layout must be diagram or list."],
  ])("shows an inline error for %s", (parameter, message) => {
    const html = md.render(`::: workitem-tree 5 ${parameter} :::`);
    expect(html).toContain(`Work item tree: ${message}`);
    expect(html).not.toContain("data-powerwiki-workitem-tree");
  });

  it("consumes a block form up to its closing :::", () => {
    const html = md.render("::: workitem-tree 5 depth=1\n:::\n\nAfter");
    expect(html).toContain('data-powerwiki-tree-depth="1"');
    expect(html).not.toContain(":::");
    expect(html).toMatch(/<p[^>]*>After<\/p>/);
  });

  it("shows an invalid directive as an inline error, escaped", () => {
    const html = md.render("::: workitem-tree 5 depth=<img> :::");
    expect(html).toContain("Work item tree: depth must be a whole number from 1 to 5.");
    expect(html).not.toContain("<img>");
    expect(html).not.toContain("data-powerwiki-workitem-tree");
  });

  it("refuses a type name with markup in it, escaped", () => {
    const html = md.render('::: workitem-tree 5 types="User Story,<b>" :::');
    expect(html).toContain("powerwiki-query-table-error");
    expect(html).toContain("&quot;&lt;b&gt;&quot; is not a work item type name");
  });

  it("reports a missing id", () => {
    expect(md.render("::: workitem-tree :::")).toContain("Add the work item");
  });
});
