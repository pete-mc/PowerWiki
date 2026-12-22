import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "../../../rendering/createMarkdownRenderer";
import { resolveAnchor } from "./reanchor";
import {
  anchorFromRange,
  buildPreviewTextIndex,
  offsetForPoint,
  rangeForOffsets,
} from "./previewTextModel";

const MARKDOWN = `# Release process

In production, the deployment
runs **nightly** at 02:00 UTC.

| Name | Owner |
| --- | --- |
| Alpha | Ada |

\`\`\`mermaid
graph TD; A-->B
\`\`\`
`;

function preview(markdown = MARKDOWN): HTMLElement {
  const root = document.createElement("div");
  root.className = "markdown-preview";
  root.innerHTML = createMarkdownRenderer().render(markdown);
  document.body.replaceChildren(root);
  return root;
}

function selectText(root: HTMLElement, text: string): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(text);
    if (at >= 0) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      return range;
    }
  }
  throw new Error(`"${text}" is not in the preview`);
}

describe("buildPreviewTextIndex", () => {
  it("collapses whitespace and leaves out the heading permalink", () => {
    const index = buildPreviewTextIndex(preview());
    expect(index.text.startsWith("Release process In production, the deployment runs nightly at 02:00 UTC.")).toBe(true);
    expect(index.text).not.toContain("#");
    expect(index.headings).toEqual([{ slug: "release-process", start: 0 }]);
  });

  it("records top-level blocks by source line, marking tables and diagrams as whole", () => {
    const index = buildPreviewTextIndex(preview());
    expect(index.blocks.map((block) => [block.line, block.whole])).toEqual([
      [1, false],
      [3, false],
      [6, true],
      [10, true],
    ]);
  });

  it("maps page-text offsets back to a DOM range across inline elements", () => {
    const index = buildPreviewTextIndex(preview());
    const start = index.text.indexOf("deployment runs nightly");
    const range = rangeForOffsets(index, start, start + "deployment runs nightly".length)!;
    expect(range.toString().replace(/\s+/g, " ")).toBe("deployment runs nightly");
    expect(offsetForPoint(index, range.startContainer, range.startOffset)).toBe(start);
  });
});

describe("anchorFromRange", () => {
  it("builds a text anchor with context and the nearest heading", () => {
    const root = preview();
    const index = buildPreviewTextIndex(root);
    const selection = anchorFromRange(index, selectText(root, "the deployment"), "abc123")!;
    expect(selection.anchor).toEqual({
      v: 1,
      exact: "the deployment",
      prefix: "Release process In production, ".slice(-32),
      suffix: " runs nightly at 02:00 UTC. Name",
      heading: "release-process",
      commit: "abc123",
    });
    expect(resolveAnchor(selection.anchor, index)).toMatchObject({
      status: "anchored",
      start: selection.start,
      end: selection.end,
    });
  });

  it("anchors a selection inside a table to the whole table", () => {
    const root = preview();
    const index = buildPreviewTextIndex(root);
    const selection = anchorFromRange(index, selectText(root, "Ada"))!;
    expect(selection.label).toBe("Table");
    expect(selection.anchor.block).toBe(6);
    expect(selection.anchor.exact.startsWith("Name Owner")).toBe(true);
    expect(resolveAnchor(selection.anchor, index)).toMatchObject({ status: "anchored", block: 6 });
  });

  it("finds the passage again after the page is edited around it", () => {
    const root = preview();
    const selection = anchorFromRange(buildPreviewTextIndex(root), selectText(root, "the deployment"))!;

    const edited = preview(`# Intro\n\nNew paragraph first.\n\n${MARKDOWN}`);
    const index = buildPreviewTextIndex(edited);
    const resolution = resolveAnchor(selection.anchor, index);
    expect(resolution.status).toBe("anchored");
    if (resolution.status === "anchored") {
      expect(rangeForOffsets(index, resolution.start, resolution.end)?.toString()).toBe("the deployment");
    }
  });
});
