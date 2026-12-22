// What the section editor's Markdown toolbar does to the text (AB#1982).
//
// Each button is a pure function from the text and its selection to one edit:
// a range to replace, the text to put there, and where the selection lands
// afterwards. Returning an edit rather than a whole new value is what lets the
// textarea apply it with `insertText`, which keeps the browser's own undo.

export interface TextSelection {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface TextEdit {
  /** Start of the replaced range. */
  readonly from: number;
  /** End of the replaced range. */
  readonly to: number;
  readonly insert: string;
  /** The selection after the edit, as offsets into the new text. */
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export type ToolbarAction = "bold" | "heading" | "italic" | "link" | "list" | "task";

/** Applies an edit to the text; what the textarea does natively, for tests and fallbacks. */
export function applyTextEdit(value: string, edit: TextEdit): string {
  return value.slice(0, edit.from) + edit.insert + value.slice(edit.to);
}

export function toolbarEdit(action: ToolbarAction, state: TextSelection): TextEdit {
  switch (action) {
    case "bold":
      return toggleWrap(state, "**");
    case "italic":
      return toggleWrap(state, "_");
    case "link":
      return insertLink(state);
    case "list":
      return toggleLinePrefix(state, "list");
    case "task":
      return toggleLinePrefix(state, "task");
    case "heading":
      return cycleHeading(state);
  }
}

/** Inserts text at the cursor (replacing any selection), leaving the cursor after it. */
export function insertAtCursor(state: TextSelection, text: string): TextEdit {
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  return { from, to, insert: text, selectionStart: from + text.length, selectionEnd: from + text.length };
}

/**
 * Wraps the selection in `marker`, or unwraps it when it is already wrapped
 * (inside or just outside the selection). With nothing selected it inserts a
 * pair and puts the cursor between them, ready to type.
 */
function toggleWrap(state: TextSelection, marker: string): TextEdit {
  const { value } = state;
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  const selected = value.slice(from, to);
  const size = marker.length;

  if (selected.length >= size * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(size, -size);
    return { from, to, insert: inner, selectionStart: from, selectionEnd: from + inner.length };
  }
  if (from >= size && value.slice(from - size, from) === marker && value.slice(to, to + size) === marker) {
    return { from: from - size, to: to + size, insert: selected, selectionStart: from - size, selectionEnd: to - size };
  }

  // Keep spaces a sloppy selection picked up outside the markers: `** bold**`
  // is not bold in CommonMark.
  const leading = /^\s*/.exec(selected)?.[0] ?? "";
  const trailing = selected.length > leading.length ? (/\s*$/.exec(selected)?.[0] ?? "") : "";
  const core = selected.slice(leading.length, selected.length - trailing.length);
  const insert = `${leading}${marker}${core}${marker}${trailing}`;
  const coreStart = from + leading.length + size;
  return { from, to, insert, selectionStart: coreStart, selectionEnd: coreStart + core.length };
}

/** `[selection](url)`, with `url` selected so typing replaces it. */
function insertLink(state: TextSelection): TextEdit {
  const from = Math.min(state.selectionStart, state.selectionEnd);
  const to = Math.max(state.selectionStart, state.selectionEnd);
  const label = state.value.slice(from, to) || "link text";
  const insert = `[${label}](url)`;
  const urlStart = from + label.length + 3;
  return { from, to, insert, selectionStart: urlStart, selectionEnd: urlStart + 3 };
}

interface LineRange {
  readonly from: number;
  readonly to: number;
  readonly lines: string[];
  readonly breaks: string[];
}

/** The whole lines the selection touches, with the line breaks between them kept as they were. */
function selectedLines(state: TextSelection): LineRange {
  const { value } = state;
  const start = Math.min(state.selectionStart, state.selectionEnd);
  let end = Math.max(state.selectionStart, state.selectionEnd);
  // A selection ending at the very start of a line does not include that line.
  if (end > start && (value[end - 1] === "\n" || value[end - 1] === "\r")) {
    end -= value[end - 1] === "\n" && value[end - 2] === "\r" ? 2 : 1;
  }
  let from = start;
  while (from > 0 && value[from - 1] !== "\n" && value[from - 1] !== "\r") {
    from -= 1;
  }
  const nextBreak = /\r\n?|\n/g;
  nextBreak.lastIndex = end;
  const match = nextBreak.exec(value);
  const to = match ? match.index : value.length;
  const block = value.slice(from, to);
  const breaks = block.match(/\r\n?|\n/g) ?? [];
  return { from, to, lines: block.split(/\r\n?|\n/), breaks };
}

function joinLines(lines: readonly string[], breaks: readonly string[]): string {
  return lines.map((line, index) => line + (breaks[index] ?? "")).join("");
}

const LIST_PREFIX = /^(\s*)([-*+]|\d+[.)])\s+/;
const TASK_PREFIX = /^(\s*)([-*+]|\d+[.)])\s+\[[ xX]\]\s+/;

/**
 * Turns the touched lines into a bulleted list or a task list, or back to
 * plain lines when every one of them already is one. A bullet becomes a task
 * (and a task a bullet) rather than gaining a second marker.
 */
function toggleLinePrefix(state: TextSelection, kind: "list" | "task"): TextEdit {
  const range = selectedLines(state);
  const isKind = (line: string) => (kind === "task" ? TASK_PREFIX.test(line) : LIST_PREFIX.test(line) && !TASK_PREFIX.test(line));
  const content = range.lines.filter((line) => line.trim().length > 0);
  const removing = content.length > 0 && content.every(isKind);

  const lines = range.lines.map((line) => {
    if (line.trim().length === 0 && range.lines.length > 1) {
      return line;
    }
    if (removing) {
      return line.replace(kind === "task" ? TASK_PREFIX : LIST_PREFIX, "$1");
    }
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    const text = line.replace(TASK_PREFIX, indent).replace(LIST_PREFIX, indent).slice(indent.length);
    return `${indent}${kind === "task" ? "- [ ] " : "- "}${text}`;
  });

  const insert = joinLines(lines, range.breaks);
  if (range.lines.length === 1 && state.selectionStart === state.selectionEnd) {
    // A cursor: keep it where it was in the text, shifted by the prefix.
    const shift = lines[0].length - range.lines[0].length;
    const caret = Math.max(range.from, Math.max(state.selectionStart, state.selectionEnd) + shift);
    return { from: range.from, to: range.to, insert, selectionStart: caret, selectionEnd: caret };
  }
  return { from: range.from, to: range.to, insert, selectionStart: range.from, selectionEnd: range.from + insert.length };
}

const HEADING_PREFIX = /^(#{1,6})[ \t]+/;

/**
 * Cycles the current line's heading: plain → `##` → `###` … → `######` → plain.
 * Starting at level two because a section is already under the page's title;
 * an existing `#` heading steps to `##` like any other.
 */
function cycleHeading(state: TextSelection): TextEdit {
  const range = selectedLines({ ...state, selectionEnd: state.selectionStart });
  const line = range.lines[0];
  const match = HEADING_PREFIX.exec(line);
  const level = match ? match[1].length : 0;
  const body = match ? line.slice(match[0].length) : line.trimStart();
  const next = level === 0 ? 2 : level >= 6 ? 0 : level + 1;
  const insert = next === 0 ? body : `${"#".repeat(next)} ${body}`;
  const caret = range.from + insert.length;
  return { from: range.from, to: range.to, insert, selectionStart: caret, selectionEnd: caret };
}
