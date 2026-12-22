import { describe, expect, it } from "vitest";

import { applyTextEdit, insertAtCursor, toolbarEdit, type TextSelection, type ToolbarAction } from "./markdownToolbarEdits";

/**
 * Runs a toolbar action on text with the selection marked by `[` and `]` (or a
 * lone `|` for a cursor), and gives back the result marked the same way.
 */
function run(action: ToolbarAction, marked: string): string {
  return mark(applyAction(action, parse(marked)));
}

function parse(marked: string): TextSelection {
  const caret = marked.indexOf("|");
  if (caret >= 0) {
    return { value: marked.slice(0, caret) + marked.slice(caret + 1), selectionStart: caret, selectionEnd: caret };
  }
  const start = marked.indexOf("[");
  const end = marked.indexOf("]") - 1;
  const value = marked.slice(0, start) + marked.slice(start + 1, end + 1) + marked.slice(end + 2);
  return { value, selectionStart: start, selectionEnd: end };
}

function applyAction(action: ToolbarAction, state: TextSelection): TextSelection {
  const edit = toolbarEdit(action, state);
  return { value: applyTextEdit(state.value, edit), selectionStart: edit.selectionStart, selectionEnd: edit.selectionEnd };
}

function mark(state: TextSelection): string {
  const { value, selectionStart, selectionEnd } = state;
  if (selectionStart === selectionEnd) {
    return `${value.slice(0, selectionStart)}|${value.slice(selectionStart)}`;
  }
  return `${value.slice(0, selectionStart)}[${value.slice(selectionStart, selectionEnd)}]${value.slice(selectionEnd)}`;
}

describe("bold and italic", () => {
  it("wraps the selection and keeps it selected", () => {
    expect(run("bold", "say [hello] there")).toBe("say **[hello]** there");
    expect(run("italic", "say [hello] there")).toBe("say _[hello]_ there");
  });

  it("puts the cursor between a new pair when nothing is selected", () => {
    expect(run("bold", "a |b")).toBe("a **|**b");
  });

  it("unwraps text that is already wrapped, from inside or outside the markers", () => {
    expect(run("bold", "say **[hello]** there")).toBe("say [hello] there");
    expect(run("bold", "say [**hello**] there")).toBe("say [hello] there");
    expect(run("italic", "say _[hello]_ there")).toBe("say [hello] there");
  });

  it("keeps spaces a selection picked up outside the markers", () => {
    expect(run("bold", "say[ hello ]there")).toBe("say **[hello]** there");
  });
});

describe("link", () => {
  it("uses the selection as the label and selects the url to type over", () => {
    expect(run("link", "see [the guide] now")).toBe("see [the guide]([url]) now");
  });

  it("inserts a placeholder label with nothing selected", () => {
    expect(run("link", "see | now")).toBe("see [link text]([url]) now");
  });
});

describe("list and task", () => {
  it("makes the cursor's line a bullet, keeping the cursor in the text", () => {
    expect(run("list", "one\ntw|o\nthree")).toBe("one\n- tw|o\nthree");
  });

  it("makes each selected line a bullet, skipping blank lines in between", () => {
    expect(run("list", "[a\n\nb]")).toBe("[- a\n\n- b]");
  });

  it("removes bullets when every selected line already has one", () => {
    expect(run("list", "[- a\n- b]")).toBe("[a\nb]");
  });

  it("turns a bullet into a task, and a task back into plain text", () => {
    expect(run("task", "- buy |milk")).toBe("- [ ] buy |milk");
    expect(run("task", "- [x] done|")).toBe("done|");
    expect(run("list", "- [ ] buy |milk")).toBe("- buy |milk");
  });

  it("keeps indentation and CRLF line breaks", () => {
    expect(run("task", "[  a\r\n  b]")).toBe("[  - [ ] a\r\n  - [ ] b]");
  });

  it("does not pull in the line after a selection that ends at its start", () => {
    expect(run("list", "[a\n]b")).toBe("[- a]\nb");
  });

  it("works on the first line when the text starts with a blank line", () => {
    expect(run("list", "|\nx")).toBe("- |\nx");
  });
});

describe("heading", () => {
  it("cycles the cursor's line through heading levels and back to plain", () => {
    let text = "intro\nTit|le\nmore";
    const seen: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      text = run("heading", text);
      seen.push(text.split("\n")[1]);
    }
    expect(seen).toEqual(["## Title|", "### Title|", "#### Title|", "##### Title|", "###### Title|", "Title|"]);
  });

  it("steps a top-level heading down", () => {
    expect(run("heading", "# Ti|tle")).toBe("## Title|");
  });
});

describe("insertAtCursor", () => {
  it("replaces the selection and leaves the cursor after the inserted text", () => {
    const state = parse("a [b] c");
    const edit = insertAtCursor(state, "![p](/x.png)");
    expect(mark({ value: applyTextEdit(state.value, edit), selectionStart: edit.selectionStart, selectionEnd: edit.selectionEnd })).toBe(
      "a ![p](/x.png)| c"
    );
  });
});
