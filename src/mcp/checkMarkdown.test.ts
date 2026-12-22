// @vitest-environment node
import { describe, expect, it } from "vitest";

import { checkMarkdown } from "./checkMarkdown";

const context = { pagePaths: ["/Team", "/Team/On boarding", "/Home"], attachmentNames: ["diagram.png"] };

function messages(markdown: string): string[] {
  return checkMarkdown(markdown, context).map((finding) => `${finding.line}:${finding.severity}:${finding.message}`);
}

describe("checkMarkdown", () => {
  it("accepts links to pages that exist, in encoded and dashed forms", () => {
    expect(messages("[a](/Team/On%20boarding) [b](/Team/On-boarding#x) [c](/Home?anchor=y) [d](#local) [e](../Team)")).toEqual([]);
  });

  it("reports links to missing pages", () => {
    expect(messages("text\n[gone](/Team/Gone)")).toEqual(["2:error:Link to a page that does not exist: /Team/Gone."]);
  });

  it("reports destinations with raw spaces, which do not render as links", () => {
    const [finding] = messages("[x](/Team/On boarding)");
    expect(finding).toMatch(/^1:error:.*Write each space as %20/);
  });

  it("allows titles and image sizes after a destination", () => {
    expect(messages('[a](/Home "Home page") ![d](/.attachments/diagram.png =400x)')).toEqual([]);
  });

  it("reports missing attachments and data: images", () => {
    expect(messages("![x](/.attachments/missing.png)\n![y](data:image/png;base64,AAAA)")).toEqual([
      "1:error:Attachment not found: /.attachments/missing.png.",
      expect.stringMatching(/^2:warning:An image is embedded as a data: URI/)
    ]);
  });

  it("warns about ```mermaid fences and ignores links inside code", () => {
    expect(messages("```mermaid\nflowchart LR\n```\n```\n[x](/Nope)\n```")).toEqual([
      expect.stringMatching(/^1:warning:.*::: mermaid/)
    ]);
  });

  it("reports unclosed ::: blocks and fences", () => {
    expect(messages("::: mermaid\nflowchart LR")).toEqual([expect.stringMatching(/^1:error:`::: mermaid` is never closed/)]);
    expect(messages("```\ncode")).toEqual(["2:error:A code fence is never closed."]);
  });

  it("accepts charts and trees that fall back to a query table, and checks their comment", () => {
    const id = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";
    expect(messages(`<!-- powerwiki: chart type=bar groupBy=System.State -->\n:::query-table ${id}\n:::`)).toEqual([]);
    expect(messages(`<!-- powerwiki: tree layout=list hideDone -->\n:::query-table ${id}\n:::`)).toEqual([]);
    expect(messages(`<!-- powerwiki: chart type=donut -->\n:::query-table ${id}\n:::`)).toEqual([
      expect.stringMatching(/^1:error:Query chart: Unknown chart type "donut"/)
    ]);
    expect(messages(`<!-- powerwiki: graph -->\n:::query-table ${id}\n:::`)).toEqual([expect.stringMatching(/^1:error:.*Unknown kind "graph"/)]);
    expect(messages(`<!-- powerwiki: chart -->\n\n:::query-table ${id}\n:::`)).toEqual([expect.stringMatching(/^1:warning:.*directly above/)]);
    expect(messages("<!-- an ordinary comment -->\nText")).toEqual([]);
    expect(messages("```\n<!-- powerwiki: graph -->\n```")).toEqual([]);
  });

  it("accepts a dashboard with its widgets, and checks each comment", () => {
    const id = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";
    const link = "[Pull requests](https://dev.azure.com/org/project/_git/Repo/pullrequests)";
    expect(
      messages(
        [
          "<!-- powerwiki: dashboard columns=3 -->",
          '<!-- powerwiki: tile title="Open bugs" warn=5 alert=10 span=2 -->',
          `:::query-table ${id}`,
          ":::",
          "<!-- powerwiki: table -->",
          `:::query-table ${id}`,
          ":::",
          '<!-- powerwiki: pullrequests repo="Repo" status=active top=5 -->',
          link,
          "<!-- powerwiki: end dashboard -->",
          "",
          "https://dev.azure.com/org/project/_dashboards/dashboard/6c1b5f3a-2d4e-4f7a-9b8c-0d1e2f3a4b5c",
        ].join("\n")
      )
    ).toEqual([]);
    expect(messages(`<!-- powerwiki: dashboard columns=6 -->\n<!-- powerwiki: end dashboard -->`)).toEqual([
      "1:error:Dashboard: columns must be a whole number from 1 to 4."
    ]);
    expect(messages("<!-- powerwiki: end dashboard -->")).toEqual([expect.stringMatching(/^1:warning:This ends a dashboard, but no/)]);
    expect(messages("<!-- powerwiki: dashboard -->\n<!-- powerwiki: end grid -->")).toEqual([
      "2:error:Write the end of a dashboard as `<!-- powerwiki: end dashboard -->`."
    ]);
    expect(messages("- item\n  <!-- powerwiki: dashboard -->")).toEqual([expect.stringMatching(/^2:warning:A dashboard comment starts a grid only at the top level/)]);
    expect(messages(`<!-- powerwiki: tile warn=9 alert=1 -->\n:::query-table ${id}\n:::`)).toEqual([
      expect.stringMatching(/^1:error:Query tile: alert must be at least warn/)
    ]);
    expect(messages(`<!-- powerwiki: chart span=7 -->\n:::query-table ${id}\n:::`)).toEqual([
      expect.stringMatching(/^1:error:Query chart: span must be a whole number from 1 to 4/)
    ]);
  });

  it("checks a pull requests comment and the link below it", () => {
    expect(messages("<!-- powerwiki: pullrequests status=open -->\n[PRs](https://example.com)")).toEqual([
      expect.stringMatching(/^1:error:Pull requests: Unknown status "open"/)
    ]);
    expect(messages('<!-- powerwiki: pullrequests repo="Repo" -->\n\nText')).toEqual([
      expect.stringMatching(/^1:warning:Put a link to the repository's pull requests page on the line directly below/)
    ]);
  });

  it("warns that a relative dashboard link only works in PowerWiki", () => {
    expect(messages("[Board](/_dashboards/dashboard/6c1b5f3a-2d4e-4f7a-9b8c-0d1e2f3a4b5c)")).toEqual([
      expect.stringMatching(/^1:warning:A relative dashboard link works only in PowerWiki/)
    ]);
  });

  it("accepts closed ::: blocks and single-line query tables", () => {
    expect(messages("::: mermaid\nflowchart LR\n:::\n::: query-table 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 :::")).toEqual([]);
    expect(messages('::: query-chart 9a0fb95d-55b7-4fd3-af6b-30b8921ada61 type=bar title="By state" :::')).toEqual([]);
    expect(messages('::: workitem-tree 5 depth=3 types="Epic,User Story" hideDone :::')).toEqual([]);
  });
});
