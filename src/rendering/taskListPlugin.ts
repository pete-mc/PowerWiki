// GFM task lists: `- [ ]` and `- [x]` list items render as checkboxes, as they
// do in the built-in Azure DevOps Wiki and on GitHub. No new syntax — the
// Markdown stays exactly what the built-in wiki stores and renders.
//
// Each checkbox carries the 1-based source line its `[ ]` marker sits on, taken
// from the same markdown-it `map` that `sourceLinePlugin` stamps blocks with.
// That is what lets the page view tick an item by flipping one character in the
// stored Markdown (`setTaskListItemChecked`) instead of re-serialising the page.
//
// Checkboxes are rendered `disabled`. The preview only enables them where the
// page can be saved from it; everywhere else (the editor's own preview, export)
// they stay read-only.

import type { MarkdownIt, Token } from "markdown-it";

/** Carries the 1-based source line of a task item's `[ ]` / `[x]` marker. */
export const TASK_LINE_ATTR = "data-powerwiki-task-line";

export const TASK_CHECKBOX_CLASS = "task-list-item-checkbox";

/** A task item's leading marker, as GFM defines it: `[ ]`, `[x]` or `[X]` then whitespace. */
const INLINE_MARKER = /^\[([ xX])\](?=\s)/;

/**
 * The marker at the start of a source line, after any blockquote and list
 * prefixes (`> - 1. `). Used only on a line the parser has already identified
 * as a task item, so it does not need to re-validate list syntax.
 */
const SOURCE_MARKER = /^((?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))*[ \t]*)\[([ xX])\](?=\s|$)/;

export function taskListPlugin(md: MarkdownIt): void {
  md.core.ruler.after("inline", "powerwiki_task_lists", (state) => {
    const tokens = state.tokens;
    for (let index = 2; index < tokens.length; index++) {
      const inline = tokens[index];
      const paragraph = tokens[index - 1];
      const item = tokens[index - 2];
      if (
        inline.type !== "inline" ||
        paragraph.type !== "paragraph_open" ||
        item.type !== "list_item_open" ||
        !paragraph.map
      ) {
        continue;
      }

      const first = inline.children?.[0];
      const match = first?.type === "text" ? INLINE_MARKER.exec(first.content) : null;
      if (!first || !match) {
        continue;
      }

      const checked = match[1] !== " ";
      first.content = first.content.slice(match[0].length).replace(/^[ \t]/, "");

      const checkbox = new state.Token("html_inline", "", 0);
      checkbox.content =
        `<input class="${TASK_CHECKBOX_CLASS}" type="checkbox" disabled` +
        `${checked ? " checked" : ""} ${TASK_LINE_ATTR}="${paragraph.map[0] + 1}">`;
      inline.children!.unshift(checkbox);

      item.attrJoin("class", "task-list-item");
      markContainingList(tokens, index - 2);
    }
    return true;
  });
}

/** Adds `contains-task-list` to the list that owns the item at `itemIndex`. */
function markContainingList(tokens: Token[], itemIndex: number): void {
  const level = tokens[itemIndex].level - 1;
  for (let index = itemIndex - 1; index >= 0; index--) {
    const token = tokens[index];
    if (token.level === level && (token.type === "bullet_list_open" || token.type === "ordered_list_open")) {
      const existing = String(token.attrGet("class") ?? "");
      if (!existing.split(" ").includes("contains-task-list")) {
        token.attrJoin("class", "contains-task-list");
      }
      return;
    }
  }
}

/**
 * Sets the task item whose marker is on `line` (1-based) to `checked`.
 *
 * Returns the updated Markdown — the same string when the item is already in
 * that state — or undefined when that line holds no task marker, which means
 * the Markdown is not the text the checkbox was rendered from.
 *
 * Only the one character inside the brackets changes, so line endings, list
 * markers and everything else on the page are left byte-for-byte as they were.
 */
export function setTaskListItemChecked(markdown: string, line: number, checked: boolean): string | undefined {
  const lines = markdown.split("\n");
  if (!Number.isInteger(line) || line < 1 || line > lines.length) {
    return undefined;
  }

  const source = lines[line - 1];
  const match = SOURCE_MARKER.exec(source);
  if (!match) {
    return undefined;
  }

  const isChecked = match[2] !== " ";
  if (isChecked === checked) {
    return markdown;
  }

  const offset = match[1].length + 1;
  lines[line - 1] = `${source.slice(0, offset)}${checked ? "x" : " "}${source.slice(offset + 1)}`;
  return lines.join("\n");
}
