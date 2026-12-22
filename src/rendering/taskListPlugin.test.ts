import { describe, expect, it } from "vitest";

import { createMarkdownRenderer } from "./createMarkdownRenderer";
import { sanitizeRenderedHtml } from "./sanitizeRenderedHtml";
import { TASK_LINE_ATTR, setTaskListItemChecked } from "./taskListPlugin";

const md = createMarkdownRenderer();

function renderToDom(markdown: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = sanitizeRenderedHtml(md.render(markdown));
  return container;
}

function checkboxes(container: HTMLElement): HTMLInputElement[] {
  return [...container.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox")];
}

describe("taskListPlugin", () => {
  it("renders GFM task items as read-only checkboxes and strips the marker", () => {
    const container = renderToDom("- [x] Done\n- [ ] Not yet\n- [X] Also done");
    const boxes = checkboxes(container);

    expect(boxes.map((box) => box.checked)).toEqual([true, false, true]);
    expect(boxes.every((box) => box.disabled && box.type === "checkbox")).toBe(true);
    expect([...container.querySelectorAll("li")].map((item) => item.textContent?.trim())).toEqual([
      "Done",
      "Not yet",
      "Also done"
    ]);
    expect(container.querySelector("ul")?.classList.contains("contains-task-list")).toBe(true);
    expect(container.querySelectorAll("li.task-list-item")).toHaveLength(3);
  });

  it("carries the 1-based source line of each marker, through sanitisation", () => {
    const container = renderToDom("# Tasks\n\n- [ ] one\n- [x] two\n  - [ ] nested\n\n1. [ ] ordered");

    expect(checkboxes(container).map((box) => box.getAttribute(TASK_LINE_ATTR))).toEqual(["3", "4", "5", "7"]);
  });

  it("finds the marker in loose lists and blockquotes", () => {
    const container = renderToDom("> - [ ] quoted\n\nText\n\n- [x] loose\n\n- [ ] list");

    expect(checkboxes(container).map((box) => [box.getAttribute(TASK_LINE_ATTR), box.checked])).toEqual([
      ["1", false],
      ["5", true],
      ["7", false]
    ]);
  });

  it("keeps inline formatting after the marker", () => {
    const container = renderToDom("- [ ] **bold** and `code`");

    expect(container.querySelector("li strong")?.textContent).toBe("bold");
    expect(container.querySelector("li code")?.textContent).toBe("code");
  });

  it("leaves brackets alone where they are not a task marker", () => {
    for (const markdown of ["- [ ]", "- [y] nope", "[ ] not a list", "- text [ ] later", "- [ ]no-space"]) {
      expect(checkboxes(renderToDom(markdown)), markdown).toHaveLength(0);
    }
  });

  it("does not add a list class twice for a list of several tasks", () => {
    const html = md.render("- [ ] a\n- [ ] b");

    expect(html.match(/contains-task-list/g)).toHaveLength(1);
  });
});

describe("setTaskListItemChecked", () => {
  it("ticks and unticks the item on the given line only", () => {
    const markdown = "# T\n\n- [ ] one\n- [x] two\n";

    expect(setTaskListItemChecked(markdown, 3, true)).toBe("# T\n\n- [x] one\n- [x] two\n");
    expect(setTaskListItemChecked(markdown, 4, false)).toBe("# T\n\n- [ ] one\n- [ ] two\n");
  });

  it("returns the same text when the item is already in that state", () => {
    const markdown = "- [X] done";

    expect(setTaskListItemChecked(markdown, 1, true)).toBe(markdown);
  });

  it("handles nesting, ordered lists, blockquotes and CRLF line endings", () => {
    expect(setTaskListItemChecked("- a\n    - [ ] nested", 2, true)).toBe("- a\n    - [x] nested");
    expect(setTaskListItemChecked("12) [ ] ordered", 1, true)).toBe("12) [x] ordered");
    expect(setTaskListItemChecked("> > * [x] quoted", 1, false)).toBe("> > * [ ] quoted");
    expect(setTaskListItemChecked("- [ ] a\r\n- [ ] b\r\n", 2, true)).toBe("- [ ] a\r\n- [x] b\r\n");
  });

  it("refuses a line that holds no task marker, or one out of range", () => {
    const markdown = "# Heading\n\n- [ ] task";

    expect(setTaskListItemChecked(markdown, 1, true)).toBeUndefined();
    expect(setTaskListItemChecked(markdown, 0, true)).toBeUndefined();
    expect(setTaskListItemChecked(markdown, 9, true)).toBeUndefined();
    expect(setTaskListItemChecked("- text [ ] later", 1, true)).toBeUndefined();
  });

  it("round-trips with the rendered line numbers", () => {
    const markdown = "Intro\n\n- [ ] first\n  continued\n- [ ] second\n";
    const container = renderToDom(markdown);
    const second = checkboxes(container)[1];

    const updated = setTaskListItemChecked(markdown, Number(second.getAttribute(TASK_LINE_ATTR)), true);

    expect(updated).toBe("Intro\n\n- [ ] first\n  continued\n- [x] second\n");
    expect(checkboxes(renderToDom(updated!)).map((box) => box.checked)).toEqual([false, true]);
  });
});
