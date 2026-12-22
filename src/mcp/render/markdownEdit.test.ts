// @vitest-environment node
import { describe, expect, it } from "vitest";

import { findDrawioDiagrams, findMermaidDiagrams, insertBlock, isClassicMermaidType, mermaidDiagramType } from "./markdownEdit";

const PAGE = "# Title\n\n## Flow\n\nIntro.\n\n```md\n## Not a heading\n```\n\n## Later\n\nEnd.\n";

describe("insertBlock", () => {
  it("adds the block at the end of a heading's section", () => {
    expect(insertBlock(PAGE, "BLOCK", "Flow")).toBe(
      "# Title\n\n## Flow\n\nIntro.\n\n```md\n## Not a heading\n```\n\nBLOCK\n\n## Later\n\nEnd.\n"
    );
  });

  it("matches headings with or without their #s, ignoring case", () => {
    expect(insertBlock(PAGE, "BLOCK", "## later")).toBe(`${PAGE.trimEnd()}\n\nBLOCK\n`);
  });

  it("adds the block at the end of the page by default", () => {
    expect(insertBlock("# A\n\ntext\n\n\n", "BLOCK")).toBe("# A\n\ntext\n\nBLOCK\n");
    expect(insertBlock("", "BLOCK")).toBe("BLOCK\n");
  });

  it("keeps Windows line endings", () => {
    expect(insertBlock("# A\r\n\r\n## B\r\n\r\nx\r\n", "1\n2", "A")).toBe("# A\r\n\r\n## B\r\n\r\nx\r\n\r\n1\r\n2\r\n");
  });

  it("names the headings it has when one is not found, and ignores headings in code", () => {
    expect(() => insertBlock(PAGE, "BLOCK", "Not a heading")).toThrow(/# Title \| ## Flow \| ## Later/);
  });
});

describe("diagram discovery", () => {
  it("finds draw.io diagrams, decoding their paths", () => {
    const markdown = "![One](/.attachments/one-abc.drawio.png)\n![photo](/.attachments/a.png)\n![Two](.attachments/my%20two-def.drawio.png =300x)";
    expect(findDrawioDiagrams(markdown)).toEqual([
      { index: 1, title: "One", path: "/.attachments/one-abc.drawio.png" },
      { index: 2, title: "Two", path: "/.attachments/my two-def.drawio.png" }
    ]);
  });

  it("finds Mermaid in both fence styles", () => {
    expect(findMermaidDiagrams("::: mermaid\ngraph TD\n A-->B\n:::\n\n```mermaid\npie\n```\n")).toEqual(["graph TD\n A-->B", "pie"]);
  });

  it("tells classic diagram types from newer ones", () => {
    expect(mermaidDiagramType("---\ntitle: x\n---\n%% note\nflowchart LR")).toBe("flowchart");
    expect(isClassicMermaidType("sequenceDiagram\n A->>B: hi")).toBe(true);
    expect(isClassicMermaidType("architecture-beta\n group api")).toBe(false);
  });
});
