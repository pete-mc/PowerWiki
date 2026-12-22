import { describe, expect, it } from "vitest";

import { matchSlashTrigger, SLASH_COMMANDS } from "./slashCommands";

describe("matchSlashTrigger", () => {
  it("triggers on a slash at the start of a line", () => {
    expect(matchSlashTrigger("/")).toEqual({ filter: "", slashIndex: 0 });
    expect(matchSlashTrigger("/tab")).toEqual({ filter: "tab", slashIndex: 0 });
  });

  it("triggers on a slash after whitespace", () => {
    expect(matchSlashTrigger("some text /code")).toEqual({ filter: "code", slashIndex: 10 });
  });

  it("does not trigger inside a word or path", () => {
    expect(matchSlashTrigger("a/b")).toBeNull();
    expect(matchSlashTrigger("path/to/file")).toBeNull();
  });

  it("does not trigger inside a URL", () => {
    expect(matchSlashTrigger("see http://example.com/")).toBeNull();
  });

  it("stops matching once the filter would contain a space", () => {
    expect(matchSlashTrigger("/table then more")).toBeNull();
  });
});

describe("SLASH_COMMANDS", () => {
  it("includes the core Markdown elements", () => {
    const labels = SLASH_COMMANDS.map((c) => c.label);
    for (const expected of ["Table", "Link", "Code block", "Work item reference", "Query table"]) {
      expect(labels).toContain(expected);
    }
  });

  it("offers a dashboard and its widgets in the forms the built-in wiki falls back from", () => {
    const dashboard = SLASH_COMMANDS.find((c) => c.label === "Insert dashboard")?.insertText ?? "";
    expect(dashboard).toMatch(/^<!-- powerwiki: dashboard columns=\$\{1:3\} -->\n/);
    expect(dashboard).toContain(":::query-table ${5:query-id}\n:::");
    expect(dashboard).toMatch(/<!-- powerwiki: end dashboard -->$/);
    const tile = SLASH_COMMANDS.find((c) => c.label === "Query tile (shows a table in the built-in wiki)");
    expect(tile?.insertText).toBe(
      '<!-- powerwiki: tile title="${2:Title}" warn=${3:5} alert=${4:10} -->\n:::query-table ${1:query-id}\n:::'
    );
    const pullRequests = SLASH_COMMANDS.find((c) => c.label === "Pull requests (shows a link in the built-in wiki)");
    expect(pullRequests?.insertText).toMatch(/^<!-- powerwiki: pullrequests repo="\$\{1:Repository\}" .*-->\n\[Pull requests in \$\{1:Repository\}\]\(/);
  });

  it("offers charts and trees that fall back to a query table, and labels the directive forms PowerWiki only", () => {
    const chart = SLASH_COMMANDS.find((c) => c.label === "Query chart (shows a table in the built-in wiki)");
    expect(chart?.insertText).toBe(
      "<!-- powerwiki: chart type=${2:pie} groupBy=${3:System.State} -->\n:::query-table ${1:query-id}\n:::"
    );
    const tree = SLASH_COMMANDS.find((c) => c.label === "Work item tree from a tree query (shows a tree grid in the built-in wiki)");
    expect(tree?.insertText).toBe("<!-- powerwiki: tree -->\n:::query-table ${1:tree-query-id}\n:::");
    expect(tree?.detail).toContain("Tree of work items");
    expect(SLASH_COMMANDS.find((c) => c.label === "Query chart (PowerWiki only)")?.insertText).toContain("::: query-chart");
    expect(SLASH_COMMANDS.find((c) => c.label === "Work item tree (PowerWiki only)")?.insertText).toContain("::: workitem-tree");
  });

  it("inserts a query table in the two-line form the built-in wiki reads", () => {
    const query = SLASH_COMMANDS.find((c) => c.label === "Query table");
    expect(query?.insertText).toBe(":::query-table ${1:query-id}\n:::");
  });

  it("includes mermaid diagram commands that insert plain fenced blocks", () => {
    const mermaid = SLASH_COMMANDS.filter((c) => c.label.startsWith("Mermaid: "));
    expect(mermaid.length).toBeGreaterThan(5);
    for (const command of mermaid) {
      expect(command.asSnippet).toBe(false);
      expect(command.insertText.startsWith("```mermaid\n")).toBe(true);
    }
  });

  it("marks placeholder-bearing commands as snippets", () => {
    const table = SLASH_COMMANDS.find((c) => c.label === "Table");
    expect(table?.asSnippet).toBe(true);
    expect(table?.insertText).toContain("${1:");
  });
});
