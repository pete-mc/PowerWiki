import MarkdownIt from "markdown-it";
import type { FootNoteEnv } from "@mdit/plugin-footnote";
import { namedFootnotes } from "../../rendering/namedFootnotes";

const parser = new MarkdownIt().use(namedFootnotes);

/** Display numbers in the same order as the rendered preview. */
export function footnoteNumbers(markdown: string): Map<string, number> {
  const env: FootNoteEnv = {};
  parser.parse(markdown, env);
  const numbers = new Map<string, number>();
  env.footnotes?.list?.forEach((note, index) => {
    if (note.label) numbers.set(note.label, index + 1);
  });
  return numbers;
}

/** Labels already used by references or definitions, including unfinished ones. */
export function nextFootnoteLabel(markdown: string): string {
  const used = new Set(Array.from(markdown.matchAll(/\[\^([^\]\s]+)\]/g), (match) => match[1].toLowerCase()));
  let number = 1;
  while (used.has(String(number))) number++;
  return String(number);
}

/** Add enough line breaks to separate a new definition from the inserted reference. */
export function footnoteDefinitionSeparator(markdown: string, referenceOffset: number, eol: string): string {
  const blankLine = eol.repeat(2);
  const tail = markdown.slice(Math.max(referenceOffset, markdown.length - blankLine.length));
  if (tail.endsWith(blankLine)) return "";
  return tail.endsWith(eol) ? eol : blankLine;
}

/** Existing definitions offered for reuse, in document order. */
export function footnoteLabels(markdown: string): string[] {
  const env: FootNoteEnv = {};
  parser.parse(markdown, env);
  return Object.keys(env.footnotes?.refs ?? {}).map((key) => key.slice(1));
}
