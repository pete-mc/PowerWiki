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
