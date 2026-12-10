import { describe, expect, it } from "vitest";
import { footnoteDefinitionSeparator, footnoteLabels, nextFootnoteLabel } from "./footnoteAuthoring";

describe("footnote authoring", () => {
  it.each(["", "Page text", "Page text\n", "Page text\n\n"])(
    "separates the definition when the reference is inserted at EOF in %j",
    (source) => {
      expect(footnoteDefinitionSeparator(source, source.length, "\n")).toBe("\n\n");
    },
  );

  it("counts only line breaks after the reference and preserves CRLF", () => {
    const source = "Page text\r\n\r\n";
    expect(footnoteDefinitionSeparator(source, "Page text".length, "\r\n")).toBe("");
    expect(footnoteDefinitionSeparator(source, source.length - 2, "\r\n")).toBe("\r\n");
    expect(footnoteDefinitionSeparator(source, source.length, "\r\n")).toBe("\r\n\r\n");
  });

  it("avoids labels already used by references and definitions", () => {
    expect(nextFootnoteLabel("First[^1].\n\n[^3]: Note\n\nUnfinished[^2]" )).toBe("4");
  });

  it("offers each existing definition once in document order", () => {
    expect(footnoteLabels("[^ref]: First\n[^other]: Second\n[^ref]: Duplicate"))
      .toEqual(["ref", "other"]);
  });

  it("does not offer examples inside fenced or indented code blocks", () => {
    expect(footnoteLabels("```md\n[^fake]: example\n```\n\n    [^also-fake]: code\n\n[^real]: Note"))
      .toEqual(["real"]);
  });

});
