import { describe, expect, it } from "vitest";

import {
  findPageSections,
  findSectionAtLine,
  frontMatterLineCount,
  lineStartOffsets,
  matchLineEndings,
  sectionText,
  spliceSection,
  type PageSection,
} from "./pageSections";

function titles(content: string): string[] {
  return findPageSections(content).map((section) => `${section.level}:${section.title}@${section.line}`);
}

function sectionAt(content: string, line: number): PageSection {
  const section = findSectionAtLine(content, line);
  if (!section) {
    throw new Error(`no section at line ${line}`);
  }
  return section;
}

/** Replaces one section and checks that only that span of the page changed. */
function expectOnlySectionChanged(content: string, line: number, replacement: string): string {
  const section = sectionAt(content, line);
  const result = spliceSection(content, section, replacement);
  expect(result.slice(0, section.start)).toBe(content.slice(0, section.start));
  const tail = content.slice(section.end);
  expect(result.endsWith(tail)).toBe(true);
  return result;
}

describe("findPageSections", () => {
  it("runs a section to the next heading of the same or a higher level", () => {
    const page = "# Title\n\nIntro\n\n## One\n\nA\n\n### One.1\n\nB\n\n## Two\n\nC\n";

    const one = sectionAt(page, 5);
    expect(sectionText(page, one)).toBe("## One\n\nA\n\n### One.1\n\nB\n\n");
    expect(sectionText(page, sectionAt(page, 9))).toBe("### One.1\n\nB\n\n");
    expect(sectionText(page, sectionAt(page, 1))).toBe(page);
  });

  it("runs the last section to the end of the page, with or without a final newline", () => {
    expect(sectionText("# A\n\nx\n\n## Last\n\ny", sectionAt("# A\n\nx\n\n## Last\n\ny", 5))).toBe("## Last\n\ny");
    expect(sectionText("## Last\n\ny\n", sectionAt("## Last\n\ny\n", 1))).toBe("## Last\n\ny\n");
  });

  it("ignores a # inside fenced code, backtick or tilde, indented or not", () => {
    const page = [
      "# Real",
      "",
      "```bash",
      "# a shell comment",
      "```",
      "",
      "~~~",
      "## not a heading",
      "~~~",
      "",
      "  ```",
      "  # indented fence",
      "  ```",
      "",
      "    # indented code block",
      "",
      "## Also real",
      "",
    ].join("\n");

    expect(titles(page)).toEqual(["1:Real@1", "2:Also real@17"]);
  });

  it("counts setext headings, starting the section at the text line", () => {
    const page = "Intro\n\nOverview\n========\n\nText\n\nDetails\n--------\n\nMore\n";

    expect(titles(page)).toEqual(["1:Overview@3", "2:Details@8"]);
    expect(sectionText(page, sectionAt(page, 8))).toBe("Details\n--------\n\nMore\n");
  });

  it("never treats YAML front matter as a section", () => {
    const page = "---\ntitle: Front\n# a yaml comment\n---\n\n# Body\n\nText\n";

    expect(frontMatterLineCount(page)).toBe(4);
    expect(titles(page)).toEqual(["1:Body@6"]);
    // A page that merely starts with a rule has none.
    expect(frontMatterLineCount("---\n\n# Heading\n")).toBe(0);
  });

  it("ignores headings written as HTML", () => {
    const page = "<div>\n<h2>Inside HTML</h2>\n# not a heading either\n</div>\n\n## Real\n";

    expect(titles(page).map((title) => title.split("@")[0])).toEqual(["2:Real"]);
    // A blank line ends an HTML block (CommonMark), so this one is drawn - and
    // edited - as a heading, exactly as the preview shows it.
    expect(titles("<div>\n\n# Drawn as a heading\n</div>\n").map((title) => title.split("@")[0])).toEqual([
      "1:Drawn as a heading",
    ]);
  });

  it("leaves headings inside lists and blockquotes to the section around them", () => {
    const page = "## Outer\n\n- item\n\n  ## In a list\n\n> ## In a quote\n\n## Next\n";

    expect(titles(page)).toEqual(["2:Outer@1", "2:Next@9"]);
    expect(sectionText(page, sectionAt(page, 1))).toContain("## In a quote");
  });

  it("tells duplicate headings apart by where they are, not by their text", () => {
    const page = "## Notes\n\nfirst\n\n## Notes\n\nsecond\n";
    const sections = findPageSections(page);

    expect(sections.map((section) => section.line)).toEqual([1, 5]);
    const result = expectOnlySectionChanged(page, 5, "## Notes\n\nchanged\n");
    expect(result).toBe("## Notes\n\nfirst\n\n## Notes\n\nchanged\n");
  });

  it("reads the loose `#Heading` form the preview draws as a heading, but not `#123`", () => {
    expect(titles("#Loose\n\n#123 is a work item\n")).toEqual(["1:Loose@1"]);
  });
});

describe("line endings", () => {
  it("counts lines the way markdown-it does: CRLF, CR and LF are each one break", () => {
    expect(lineStartOffsets("a\r\nb\rc\nd")).toEqual([0, 3, 5, 7]);
  });

  it("finds CRLF sections at the right offsets and keeps every other byte", () => {
    const page = "# Top\r\n\r\nIntro\r\n\r\n## Mid\r\n\r\nOld\r\n\r\n## End\r\n\r\nTail\r\n";
    const mid = sectionAt(page, 5);

    expect(sectionText(page, mid)).toBe("## Mid\r\n\r\nOld\r\n\r\n");
    const result = expectOnlySectionChanged(page, 5, "## Mid\r\n\r\nNew\r\n\r\n");
    expect(result).toBe(page.replace("Old", "New"));
  });

  it("copes with mixed line endings", () => {
    const page = "# Top\n\r\n## Mid\rbody\r\n## End\nx";

    expect(titles(page)).toEqual(["1:Top@1", "2:Mid@3", "2:End@5"]);
    expect(sectionText(page, sectionAt(page, 3))).toBe("## Mid\rbody\r\n");
  });
});

describe("spliceSection", () => {
  it("gives back identical bytes when the section is saved unchanged", () => {
    const pages = [
      "---\ntitle: x\n---\n# A\n\n```\n# code\n```\n\n## B\r\n\r\ntext  \r\n\n## C\rlast",
      "Intro only, then\n\nSetext\n===\n\n> ## quoted\n\n## Notes\n## Notes\n",
      "# No final newline",
    ];
    for (const page of pages) {
      for (const section of findPageSections(page)) {
        expect(spliceSection(page, section, sectionText(page, section))).toBe(page);
      }
    }
  });

  it("keeps the next heading on its own line when the edit drops the final line break", () => {
    const page = "## One\r\n\r\nA\r\n## Two\r\n";
    const result = spliceSection(page, sectionAt(page, 1), "## One\r\n\r\nB");

    expect(result).toBe("## One\r\n\r\nB\r\n## Two\r\n");
  });

  it("adds nothing at the end of the page", () => {
    const page = "# A\n\n## Last\n\ny\n";

    expect(spliceSection(page, sectionAt(page, 3), "## Last\n\nz")).toBe("# A\n\n## Last\n\nz");
  });

  it("deletes a section when given nothing", () => {
    const page = "# A\n\n## Gone\n\nx\n\n## Kept\n";

    expect(spliceSection(page, sectionAt(page, 3), "")).toBe("# A\n\n## Kept\n");
  });
});

describe("matchLineEndings", () => {
  it("gives text from a textarea back the section's CRLF line breaks", () => {
    expect(matchLineEndings("## A\n\nnew\n", "## A\r\n\r\nold\r\n")).toBe("## A\r\n\r\nnew\r\n");
  });

  it("leaves LF and mixed sections as the textarea gave them", () => {
    expect(matchLineEndings("a\nb", "a\nb")).toBe("a\nb");
    expect(matchLineEndings("a\nb\nc", "a\r\nb\nc")).toBe("a\nb\nc");
    expect(matchLineEndings("a\nb", "one line")).toBe("a\nb");
  });

  it("round-trips a CRLF section the textarea flattened, byte for byte", () => {
    const page = "# Top\r\n\r\n## Mid\r\n\r\nText\r\n\r\n## End\r\n";
    const mid = sectionAt(page, 3);
    const fromTextarea = sectionText(page, mid).replace(/\r\n/g, "\n");

    expect(spliceSection(page, mid, matchLineEndings(fromTextarea, sectionText(page, mid)))).toBe(page);
  });
});
