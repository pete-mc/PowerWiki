import { describe, expect, it } from "vitest";

import type { CommentAnchor } from "../../../wiki/commentAnchor";
import { fuzzyFind, headingAt, resolveAnchor, type PageBlock, type PageTextModel } from "./reanchor";

/**
 * A page model from sections written as `# slug` lines followed by text, so
 * fixtures read like the page they stand for. Blocks are not modelled here.
 */
function page(source: string, blocks: PageBlock[] = []): PageTextModel {
  let text = "";
  const headings: { slug: string; start: number }[] = [];
  for (const line of source.trim().split("\n")) {
    const heading = /^# (.+)$/.exec(line.trim());
    if (heading) {
      headings.push({ slug: heading[1], start: text.length });
      text += `${heading[1]} `;
    } else {
      text += `${line.trim()} `;
    }
  }
  return { text: text.trim(), headings, blocks };
}

function quoted(model: PageTextModel, resolution: ReturnType<typeof resolveAnchor>): string | undefined {
  return resolution.status === "anchored" ? model.text.slice(resolution.start, resolution.end) : undefined;
}

const ORIGINAL = page(`
  # overview
  PowerWiki renders Markdown with markdown-it and draws diagrams with Mermaid.
  # release-process
  In production, the deployment runs nightly at 02:00 UTC. The canary runs first.
  # rollback
  If the deployment runs nightly and fails, roll back by hand.
`);

const ANCHOR: CommentAnchor = {
  v: 1,
  exact: "the deployment runs nightly",
  prefix: "In production, ",
  suffix: " at 02:00 UTC.",
  heading: "release-process",
};

describe("resolveAnchor", () => {
  it("finds the quote by its context when the text is unchanged", () => {
    const resolution = resolveAnchor(ANCHOR, ORIGINAL);
    expect(resolution).toMatchObject({ status: "anchored", method: "context" });
    expect(quoted(ORIGINAL, resolution)).toBe("the deployment runs nightly");
    // The first occurrence of the words in the page is in this section, not in "rollback".
    expect(resolution.status === "anchored" && headingAt(resolution.start, ORIGINAL)).toBe("release-process");
  });

  it("uses the context to pick the right one of several identical passages", () => {
    const model = page(`
      # a
      Restart the service. Then check the log.
      # b
      Before you upgrade, restart the service. Then check the dashboard.
    `);
    const anchor: CommentAnchor = {
      v: 1,
      exact: "restart the service. Then check the",
      prefix: "Before you upgrade, ",
      suffix: " dashboard.",
      heading: "b",
    };
    const resolution = resolveAnchor(anchor, model);
    expect(resolution.status === "anchored" && headingAt(resolution.start, model)).toBe("b");
  });

  it("still finds a quote whose surroundings were edited, when it is unique", () => {
    const edited = page(`
      # overview
      PowerWiki renders Markdown.
      # release-process
      Since March the deployment runs nightly, starting 03:00 UTC.
    `);
    const resolution = resolveAnchor(ANCHOR, edited);
    expect(resolution).toMatchObject({ status: "anchored", method: "unique" });
    expect(quoted(edited, resolution)).toBe("the deployment runs nightly");
  });

  it("prefers the duplicate under the original heading when the context has changed", () => {
    const edited = page(`
      # overview
      Note: the deployment runs nightly.
      # release-process
      Today the deployment runs nightly, mostly.
    `);
    const resolution = resolveAnchor(ANCHOR, edited);
    expect(resolution).toMatchObject({ status: "anchored", method: "best" });
    expect(resolution.status === "anchored" && headingAt(resolution.start, edited)).toBe("release-process");
  });

  it("follows a light edit inside the quote with a fuzzy match in the same section", () => {
    const edited = page(`
      # overview
      PowerWiki renders Markdown.
      # release-process
      In production, the deployments run nightly at 02:00 UTC. The canary runs first.
    `);
    const resolution = resolveAnchor(ANCHOR, edited);
    expect(resolution).toMatchObject({ status: "anchored", method: "fuzzy" });
    expect(quoted(edited, resolution)).toMatch(/deployments run nightly/);
  });

  it("does not fuzzy-match across sections", () => {
    const edited = page(`
      # overview
      In production, the deployments run nightly at 02:00 UTC.
      # release-process
      Releases are manual now.
    `);
    expect(resolveAnchor(ANCHOR, edited)).toEqual({ status: "detached" });
  });

  it("detaches when the passage was rewritten beyond recognition", () => {
    const edited = page(`
      # release-process
      Releases go out whenever a maintainer approves them.
    `);
    expect(resolveAnchor(ANCHOR, edited)).toEqual({ status: "detached" });
  });

  it("detaches when the passage and its heading were deleted", () => {
    const edited = page(`
      # overview
      PowerWiki renders Markdown.
    `);
    expect(resolveAnchor(ANCHOR, edited)).toEqual({ status: "detached" });
  });

  it("searches the text before the first heading when the anchor has no heading", () => {
    const model = page(`
      Intro text that mentions a teh typo.
      # later
      More.
    `);
    const anchor: CommentAnchor = { v: 1, exact: "mentions a the typo" };
    expect(resolveAnchor(anchor, model)).toMatchObject({ status: "anchored", method: "fuzzy" });
  });

  describe("whole-block anchors", () => {
    const text = "Diagrams Flow below. Name Owner Alpha Ada Next section";
    const blocks: PageBlock[] = [
      { line: 3, start: 9, end: 20, whole: false },
      { line: 5, start: 21, end: 41, whole: true },
    ];
    const model: PageTextModel = {
      text,
      headings: [{ slug: "diagrams", start: 0 }],
      blocks,
    };

    it("matches a table by its leading text even when its line moved", () => {
      const anchor: CommentAnchor = { v: 1, exact: "Name Owner", heading: "diagrams", block: 9 };
      expect(resolveAnchor(anchor, model)).toMatchObject({ status: "anchored", method: "block", block: 5 });
    });

    it("matches a diagram, which has no text, by its line within the same section", () => {
      const diagram: PageTextModel = {
        text: "Diagrams Flow below.",
        headings: [{ slug: "diagrams", start: 0 }],
        blocks: [{ line: 5, start: 20, end: 20, whole: true }],
      };
      const anchor: CommentAnchor = { v: 1, exact: "", heading: "diagrams", block: 5 };
      expect(resolveAnchor(anchor, diagram)).toMatchObject({ status: "anchored", block: 5 });
      expect(resolveAnchor({ ...anchor, block: 7 }, diagram)).toEqual({ status: "detached" });
      expect(resolveAnchor({ ...anchor, heading: "gone" }, diagram)).toEqual({ status: "detached" });
    });
  });
});

describe("fuzzyFind", () => {
  it("finds a long passage by its two ends", () => {
    const passage = "alpha ".repeat(30) + "middle " + "omega ".repeat(30);
    const text = `Lead in. ${passage.replace("middle", "centre")} Trailing.`;
    const match = fuzzyFind(text, passage.trim());
    expect(match).toBeDefined();
    expect(text.slice(match!.start, match!.end).startsWith("alpha")).toBe(true);
    expect(text.slice(match!.start, match!.end).trimEnd().endsWith("omega")).toBe(true);
  });

  it("gives up outside the edit budget", () => {
    expect(fuzzyFind("completely different words", "the deployment runs nightly")).toBeUndefined();
  });
});
