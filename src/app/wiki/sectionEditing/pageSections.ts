// Splits a page into the sections a phone can edit one at a time (AB#1982).
//
// A section runs from a heading to the next heading of the same or a higher
// level, or to the end of the page. Headings are found by parsing the page with
// the same markdown-it pipeline that draws it, so whatever the reader sees as a
// heading is one here and nothing else is: a `#` in a code fence (``` or ~~~,
// indented or not), in an HTML block or in an indented code block is text, and
// a setext heading (`Title` over `===`) counts.
//
// Only top-level headings start a section. A heading inside a list item or a
// blockquote belongs to the text around it: splitting a list in two would hand
// the editor half a list, and saving it would be the first time anyone noticed.
// A YAML front matter block at the very top is never part of a section either.
//
// The split is by character offset into the page exactly as stored, never by
// re-joining lines, so every byte outside the edited section - CRLF, a lone CR,
// a missing final newline, trailing spaces - survives a save untouched.

import type { MarkdownIt } from "markdown-it";

import { createMarkdownRenderer } from "../../../rendering/createMarkdownRenderer";

export interface PageSection {
  /** 1-based source line of the heading; what the preview stamps on it. */
  readonly line: number;
  /** Heading level, 1 to 6. */
  readonly level: number;
  /** The heading's text as written, without the `#` marks. */
  readonly title: string;
  /** Offset of the first character of the heading line. */
  readonly start: number;
  /** Offset just past the section's last character (the next heading's start, or the page's end). */
  readonly end: number;
}

let parser: MarkdownIt | undefined;

function markdownParser(): MarkdownIt {
  parser ??= createMarkdownRenderer();
  return parser;
}

/**
 * The offset each line starts at, splitting the way markdown-it does: it
 * normalises `\r\n`, `\r` and `\n` alike to one line break before parsing, so
 * its line numbers count exactly these breaks.
 */
export function lineStartOffsets(content: string): number[] {
  const starts = [0];
  const breaks = /\r\n?|\n/g;
  for (let match = breaks.exec(content); match; match = breaks.exec(content)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
}

/**
 * The number of lines a YAML front matter block takes at the top of the page:
 * a first line of `---` and a closing `---` or `...` line. Zero without one.
 */
export function frontMatterLineCount(content: string): number {
  const lines = content.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  if (lines[0]?.trimEnd() !== "---") {
    return 0;
  }
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index].trimEnd();
    if (line === "---" || line === "...") {
      return index + 1;
    }
  }
  return 0;
}

/** Every editable section of the page, in document order. Sections nest: an H2's range covers its H3s. */
export function findPageSections(content: string): PageSection[] {
  const tokens = markdownParser().parse(content, {});
  const skipLines = frontMatterLineCount(content);
  const starts = lineStartOffsets(content);

  const headings: { line: number; level: number; title: string }[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "heading_open" || token.level !== 0 || !token.map || token.map[0] < skipLines) {
      continue;
    }
    const inline = tokens[index + 1];
    headings.push({
      line: token.map[0] + 1,
      level: Number(token.tag.slice(1)) || 1,
      title: inline?.type === "inline" ? inline.content.trim() : "",
    });
  }

  return headings.map((heading, index) => {
    const next = headings.slice(index + 1).find((candidate) => candidate.level <= heading.level);
    return {
      ...heading,
      start: starts[heading.line - 1] ?? content.length,
      end: next ? (starts[next.line - 1] ?? content.length) : content.length,
    };
  });
}

/** The section whose heading is on this 1-based line, if there is one. */
export function findSectionAtLine(content: string, line: number): PageSection | undefined {
  return findPageSections(content).find((section) => section.line === line);
}

/** The section's text exactly as stored, from its heading to its end. */
export function sectionText(content: string, section: Pick<PageSection, "end" | "start">): string {
  return content.slice(section.start, section.end);
}

/**
 * The page with one section replaced. Everything before and after it is the
 * stored text, byte for byte.
 *
 * One repair, and only to the edited text: when a section that is followed by
 * another no longer ends in a line break, one is added - in the style the
 * section ended with - so the next heading stays on a line of its own instead
 * of becoming part of the last paragraph.
 */
export function spliceSection(content: string, section: Pick<PageSection, "end" | "start">, replacement: string): string {
  const before = content.slice(0, section.start);
  const after = content.slice(section.end);
  let text = replacement;
  if (after.length > 0 && text.length > 0 && !/[\r\n]$/.test(text)) {
    text += lineBreakAtEnd(content.slice(section.start, section.end)) ?? lineBreakOf(content);
  }
  return before + text + after;
}

function lineBreakAtEnd(text: string): string | undefined {
  return /(\r\n|\r|\n)$/.exec(text)?.[1];
}

function lineBreakOf(content: string): string {
  return /\r\n|\r|\n/.exec(content)?.[0] ?? "\n";
}

/**
 * Puts a section's own line breaks back on text that came out of a textarea.
 *
 * A textarea reports every line break as `\n`, whatever it was given, so a
 * page stored with CRLF would come back with LF in the edited section. When the
 * section used CRLF throughout, the edited text does too; anything else (LF, or
 * a mixture the textarea has already flattened) stays as the textarea gave it.
 */
export function matchLineEndings(text: string, original: string): string {
  const breaks = original.match(/\r\n|\r|\n/g) ?? [];
  if (breaks.length > 0 && breaks.every((lineBreak) => lineBreak === "\r\n")) {
    return text.replace(/\r\n|\r|\n/g, "\r\n");
  }
  return text;
}
