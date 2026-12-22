// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { SECTION_EDIT_SELECTOR, sectionEditLineFromEvent, syncSectionEditButtons } from "./sectionEditButtons";

const md = createMarkdownRenderer();

function render(markdown: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = md.render(markdown);
  return container;
}

function buttonLines(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll(SECTION_EDIT_SELECTOR)).map((button) => sectionEditLineFromEvent(button) ?? -1);
}

describe("syncSectionEditButtons", () => {
  it("adds one button to each listed top-level heading, named for the heading", () => {
    const container = render("# Title\n\nText\n\n## Part\n\n- item\n\n  ## In a list\n");
    syncSectionEditButtons(container, new Set([1, 5]));

    expect(buttonLines(container)).toEqual([1, 5]);
    expect(container.querySelector(SECTION_EDIT_SELECTOR)?.getAttribute("aria-label")).toBe("Edit section: Title");
  });

  it("skips headings that are not listed, and is idempotent", () => {
    const container = render("# Title\n\n## Part\n");
    syncSectionEditButtons(container, new Set([3]));
    syncSectionEditButtons(container, new Set([3]));

    expect(buttonLines(container)).toEqual([3]);
  });

  it("removes every button when section editing is off", () => {
    const container = render("# Title\n\n## Part\n");
    syncSectionEditButtons(container, new Set([1, 3]));
    syncSectionEditButtons(container, undefined);

    expect(buttonLines(container)).toEqual([]);
  });

  it("finds the line from a click inside the button's icon, and nothing elsewhere", () => {
    const container = render("## Part\n");
    syncSectionEditButtons(container, new Set([1]));

    expect(sectionEditLineFromEvent(container.querySelector(`${SECTION_EDIT_SELECTOR} path`))).toBe(1);
    expect(sectionEditLineFromEvent(container.querySelector("h2"))).toBeUndefined();
  });
});
