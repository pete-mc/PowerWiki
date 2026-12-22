import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";

import { parseCommentText } from "./commentAnchor";
import {
  MAX_SUGGESTION_TEXT,
  SuggestionError,
  composeSuggestionText,
  createSuggestionDiff,
  firstChangedPassage,
  parseSuggestion,
  parseSuggestionDiff,
  renderedText,
  stripSuggestionLine,
  suggestionExcerpts,
} from "./suggestedEdit";

const BASE = [
  "# Install",
  "",
  "Run the installer from the **project root**.",
  "",
  "```sh",
  "npm install powerwiki",
  "```",
  "",
  "## Configure",
  "",
  "Set the organisation in settings.",
  "Restart the service.",
  "",
].join("\n");

const PROPOSED = BASE.replace("npm install powerwiki", "npm install --save-dev powerwiki");

describe("suggestion diff", () => {
  it("is a unified diff with two lines of context and no file headers", () => {
    const diff = createSuggestionDiff(BASE, PROPOSED);
    expect(diff).toBe(
      ["@@ -4,5 +4,5 @@", " ", " ```sh", "-npm install powerwiki", "+npm install --save-dev powerwiki", " ```", " ", ""].join(
        "\n"
      )
    );
  });

  it("ignores line-ending differences", () => {
    expect(createSuggestionDiff(BASE.replace(/\n/g, "\r\n"), BASE)).toBe("");
  });
});

describe("suggestion comment text", () => {
  const anchor = { v: 1 as const, exact: "npm install powerwiki" };

  it("round-trips summary, diff and metadata", () => {
    const text = composeSuggestionText({ summary: "Install as a dev dependency", base: BASE, baseVersion: "abc123", proposed: PROPOSED, anchor });
    expect(text.startsWith("**Suggested edit:** Install as a dev dependency\n\n````diff\n")).toBe(true);
    const parsed = parseSuggestion(text);
    expect(parsed?.summary).toBe("Install as a dev dependency");
    expect(parsed?.diff).toBe(createSuggestionDiff(BASE, PROPOSED));
    expect(parsed?.meta).toEqual({ v: 1, base: "abc123", proposed: PROPOSED });
    expect(parsed?.patch.hunks).toHaveLength(1);
    // The anchored-comments parser still finds the anchor.
    expect(parseCommentText(text).anchor).toEqual(anchor);
  });

  it("uses a fence longer than any backtick fence inside the diff", () => {
    const text = composeSuggestionText({ summary: "x", base: BASE, proposed: PROPOSED });
    // A context line " ```sh" would close a ``` fence (indented one space).
    expect(text).toContain("````diff\n");
    expect(parseSuggestion(text)?.diff).toContain(" ```sh");
  });

  it("renders as a summary and a diff block in a plain Markdown renderer, hiding both reference lines", () => {
    const text = composeSuggestionText({ summary: "Fix", base: BASE, proposed: PROPOSED, anchor });
    const html = new MarkdownIt().render(text);
    expect(html).toContain("<strong>Suggested edit:</strong> Fix");
    expect(html).toContain('<code class="language-diff">');
    expect(html).not.toContain("pw-anchor");
    expect(html).not.toContain("pw-suggestion");
  });

  it("refuses a suggestion that changes nothing", () => {
    expect(() => composeSuggestionText({ summary: "x", base: BASE, proposed: BASE })).toThrow(SuggestionError);
  });

  it("drops the stored proposal when it would not fit, keeping the diff", () => {
    const filler = Array.from({ length: 600 }, (_, i) => `Line ${i} of a long page with enough words to fill it.`).join("\n");
    const base = `${filler}\nThe end.\n`;
    const proposed = `${filler}\nThe very end.\n`;
    const text = composeSuggestionText({ summary: "x", base, baseVersion: "v9", proposed });
    expect(text.length).toBeLessThanOrEqual(MAX_SUGGESTION_TEXT);
    const parsed = parseSuggestion(text);
    expect(parsed?.meta).toEqual({ v: 1, base: "v9" });
    expect(parsed?.diff).toContain("+The very end.");
  });

  it("refuses a change whose diff alone is too large", () => {
    const base = "start\n";
    const proposed = `start\n${"x".repeat(MAX_SUGGESTION_TEXT)}\n`;
    expect(() => composeSuggestionText({ summary: "x", base, proposed })).toThrow(/too large to suggest/);
  });

  it("keeps the summary to one line", () => {
    const text = composeSuggestionText({ summary: "first\nsecond", base: BASE, proposed: PROPOSED });
    expect(parseSuggestion(text)?.summary).toBe("first second");
  });

  it("is not read from an ordinary comment, nor from one whose metadata or diff is missing", () => {
    expect(parseSuggestion("Just a comment")).toBeUndefined();
    const text = composeSuggestionText({ summary: "x", base: BASE, proposed: PROPOSED });
    expect(parseSuggestion(stripSuggestionLine(text))).toBeUndefined();
    expect(parseSuggestion(text.replace(/````diff[\s\S]*````/, "no diff"))).toBeUndefined();
  });

  it("survives the service storing the comment with CRLF line endings", () => {
    const text = composeSuggestionText({ summary: "x", base: BASE, proposed: PROPOSED });
    expect(parseSuggestion(text.replace(/\n/g, "\r\n"))?.patch.hunks).toHaveLength(1);
  });

  it("strips only the suggestion line", () => {
    const text = composeSuggestionText({ summary: "x", base: BASE, proposed: PROPOSED });
    const stripped = stripSuggestionLine(text);
    expect(stripped).not.toContain("[pw-suggestion]");
    expect(stripped).toContain("````diff");
  });
});

describe("suggestion excerpts", () => {
  it("splits hunks into before and after text, separated between hunks", () => {
    const proposed = PROPOSED.replace("Restart the service.", "Restart the PowerWiki service.");
    const patch = parseSuggestionDiff(createSuggestionDiff(BASE, proposed))!;
    const { after, before } = suggestionExcerpts(patch);
    expect(before).toContain("npm install powerwiki");
    expect(after).toContain("npm install --save-dev powerwiki");
    expect(after).toContain("Restart the PowerWiki service.");
    expect(before.split("\n")).toHaveLength(after.split("\n").length);
  });
});

describe("first changed passage", () => {
  it("is the first removed line, as rendered text", () => {
    const proposed = BASE.replace("Run the installer from the **project root**.", "Run the installer anywhere.");
    const patch = parseSuggestionDiff(createSuggestionDiff(BASE, proposed))!;
    expect(firstChangedPassage(patch)).toBe("Run the installer from the project root.");
  });

  it("is the line before a pure insertion", () => {
    const proposed = BASE.replace("Restart the service.\n", "Restart the service.\nCheck the logs.\n");
    const patch = parseSuggestionDiff(createSuggestionDiff(BASE, proposed))!;
    expect(firstChangedPassage(patch)).toBe("Restart the service.");
  });

  it("strips Markdown syntax", () => {
    expect(renderedText("## A [linked](./page) `code` *term*")).toBe("A linked code term");
    expect(renderedText("- [x] Done item")).toBe("Done item");
    expect(renderedText("| a | b |")).toBe("a b");
  });
});
