import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "../rendering/createMarkdownRenderer";
import { formatQueryTable, normalizeQueryTables } from "./queryTableSyntax";

const ID = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";

describe("formatQueryTable", () => {
  it("writes the two-line form the built-in wiki reads", () => {
    expect(formatQueryTable(ID)).toBe(`:::query-table ${ID}\n:::`);
  });
});

describe("normalizeQueryTables", () => {
  it("rewrites the one-line form to the two-line form", () => {
    expect(normalizeQueryTables(`# Title\n\n::: query-table ${ID} :::\n\nAfter.\n`)).toBe(
      `# Title\n\n:::query-table ${ID}\n:::\n\nAfter.\n`
    );
  });

  it("accepts any spacing and case", () => {
    expect(normalizeQueryTables(`:::query-table ${ID}:::\n`)).toBe(`:::query-table ${ID}\n:::\n`);
    expect(normalizeQueryTables(`:::  QUERY-TABLE\t${ID}   :::  \n`)).toBe(`:::query-table ${ID}\n:::\n`);
  });

  it("converts a one-line table on the last line without a trailing break", () => {
    expect(normalizeQueryTables(`Intro\n\n::: query-table ${ID} :::`)).toBe(`Intro\n\n:::query-table ${ID}\n:::`);
    expect(normalizeQueryTables(`::: query-table ${ID} :::`)).toBe(`:::query-table ${ID}\n:::`);
  });

  it("keeps CRLF line endings, and uses the page's own break on a last line", () => {
    expect(normalizeQueryTables(`A\r\n\r\n::: query-table ${ID} :::\r\n\r\nB\r\n`)).toBe(
      `A\r\n\r\n:::query-table ${ID}\r\n:::\r\n\r\nB\r\n`
    );
    expect(normalizeQueryTables(`A\r\n\r\n::: query-table ${ID} :::`)).toBe(`A\r\n\r\n:::query-table ${ID}\r\n:::`);
  });

  it("converts every occurrence", () => {
    expect(normalizeQueryTables(`::: query-table a :::\n\ntext\n\n::: query-table b :::\n`)).toBe(
      ":::query-table a\n:::\n\ntext\n\n:::query-table b\n:::\n"
    );
  });

  it("returns an already-correct page unchanged, identity included", () => {
    const page = `:::query-table ${ID}\n:::\n\n::: query-table ${ID}\n:::\n`;
    expect(normalizeQueryTables(page)).toBe(page);
    const plain = "# Nothing here\r\n\r\nJust text.";
    expect(normalizeQueryTables(plain)).toBe(plain);
  });

  it("leaves backtick and tilde fences alone", () => {
    const page = [
      "```markdown",
      `::: query-table ${ID} :::`,
      "```",
      "",
      "~~~",
      `::: query-table ${ID} :::`,
      "~~~",
      "",
      "````",
      "```",
      `::: query-table ${ID} :::`,
      "```",
      "````",
      "",
    ].join("\n");
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("leaves an unclosed fence alone to the end of the page", () => {
    const page = `Text\n\n\`\`\`\n::: query-table ${ID} :::\n`;
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("converts after a fence closes", () => {
    expect(normalizeQueryTables(`\`\`\`\ncode\n\`\`\`\n\n::: query-table ${ID} :::\n`)).toBe(
      `\`\`\`\ncode\n\`\`\`\n\n:::query-table ${ID}\n:::\n`
    );
  });

  it("leaves indented code blocks alone", () => {
    const page = `Intro\n\n    ::: query-table ${ID} :::\n\n\t::: query-table ${ID} :::\n`;
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("keeps the indentation of a table inside a list item, on both lines", () => {
    expect(normalizeQueryTables(`- Item\n\n  ::: query-table ${ID} :::\n`)).toBe(
      `- Item\n\n  :::query-table ${ID}\n  :::\n`
    );
    expect(normalizeQueryTables(`- Outer\n  - Inner\n\n    ::: query-table ${ID} :::\n`)).toBe(
      `- Outer\n  - Inner\n\n    :::query-table ${ID}\n    :::\n`
    );
  });

  it("leaves a fence inside a list item alone", () => {
    const page = `- Item\n\n  \`\`\`\n  ::: query-table ${ID} :::\n  \`\`\`\n`;
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("leaves indented code inside a list item alone", () => {
    const page = `- Item\n\n      ::: query-table ${ID} :::\n`;
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("leaves inline code and lines with other text alone", () => {
    const page = [
      `Write \`::: query-table ${ID} :::\` on its own line.`,
      "",
      `Before ::: query-table ${ID} :::`,
      "",
      `::: query-table ${ID} ::: after`,
      "",
      `> ::: query-table ${ID} :::`,
      "",
      "::: query-table one two :::",
      "",
      "::: query-chart abc :::",
      "",
      "::: workitem-tree abc :::",
      "",
    ].join("\n");
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("leaves raw HTML blocks alone", () => {
    const page = `<div>\n::: query-table ${ID} :::\n</div>\n`;
    expect(normalizeQueryTables(page)).toBe(page);
  });

  it("changes nothing else on a mixed page", () => {
    const before = `# T\r\n\r\n* a  \r\n* b\t\r\n\r\n::: query-table ${ID} :::\r\n\r\n| x |\r\n|---|\r\n\r\n`;
    const after = normalizeQueryTables(before);
    expect(after).toBe(before.replace(`::: query-table ${ID} :::`, `:::query-table ${ID}\r\n:::`));
  });

  it("renders the same query table before and after", () => {
    const md = createMarkdownRenderer();
    const page = `Intro\n\n::: query-table ${ID} :::\n\nAfter the table.\n`;
    // Only the source line numbers differ: the table now takes two lines.
    const withoutLines = (html: string) => html.replace(/ data-powerwiki-line="\d+"/g, "");
    expect(withoutLines(md.render(normalizeQueryTables(page)))).toBe(withoutLines(md.render(page)));
  });
});
