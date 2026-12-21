import MarkdownItFactory, { type MarkdownIt } from "markdown-it";
import { namedFootnotes } from "../../rendering/namedFootnotes";
import { footnoteNumbers } from "./footnoteAuthoring";

export const FOOTNOTE_SOURCE_ATTR = "data-powerwiki-footnote-source";
export const FOOTNOTE_PENDING_DEFINITION_ATTR = "data-powerwiki-footnote-definition";

/**
 * Whether `source` is exactly one footnote reference, `[^label]`.
 *
 * The rich text editor writes a reference's source attribute back to the page
 * verbatim, and the attribute can come from pasted HTML, so it is checked
 * before it is trusted.
 */
export function isFootnoteReferenceSource(source: string): boolean {
  return /^\[\^[^\]\s]+\]$/.test(source);
}

let definitionParser: MarkdownIt | undefined;

/**
 * Whether `source` is exactly one footnote definition, `[^label]: …`, and
 * nothing after it.
 *
 * Checked by parsing it with the same block rule that produced the editor's
 * definitions, so continuation lines (indented or lazy) pass while a source
 * that would end the footnote and carry on as page content does not. Like a
 * reference's, a definition's source attribute may come from pasted HTML.
 */
export function isFootnoteDefinitionSource(source: string): boolean {
  if (!/^\[\^[^\]\s]+\]:/.test(source)) return false;
  definitionParser ??= new MarkdownItFactory({ html: false }).use(editableFootnotes);
  const tokens = definitionParser.parse(source, {});
  const lines = source.replace(/\n+$/, "").split("\n").length;
  return (
    tokens.length === 1 &&
    tokens[0].type === "editable_footnote_definition" &&
    tokens[0].map?.[0] === 0 &&
    tokens[0].map?.[1] === lines
  );
}

/** Refresh visible numbers without changing the stored Markdown. */
export function updateEditableFootnoteNumbers(editor: HTMLElement, markdown: string): void {
  const references = Array.from(editor.querySelectorAll<HTMLElement>(`.wiki-richtext-footnote-ref[${FOOTNOTE_SOURCE_ATTR}]`));
  const definitions = Array.from(editor.querySelectorAll<HTMLElement>(`.wiki-richtext-footnote[${FOOTNOTE_SOURCE_ATTR}]`));
  definitions.forEach((definition, index) => definition.classList.toggle("wiki-richtext-footnote-first", index === 0));
  if (references.length === 0 && definitions.length === 0) return;
  const numbers = footnoteNumbers(markdown);
  const occurrences = new Map<string, number>();
  for (const node of references) {
    let source: string;
    try { source = decodeURIComponent(node.getAttribute(FOOTNOTE_SOURCE_ATTR) ?? ""); }
    catch { continue; }
    const label = /^\[\^([^\]\s]+)\]$/.exec(source)?.[1];
    if (!label) continue;
    const number = numbers.get(label);
    const occurrence = occurrences.get(label) ?? 0;
    occurrences.set(label, occurrence + 1);
    const display = number === undefined ? source : `[${number}${occurrence ? `:${occurrence}` : ""}]`;
    if (node.textContent !== display) node.textContent = display;
  }
  for (const node of definitions) {
    let source: string;
    try { source = decodeURIComponent(node.getAttribute(FOOTNOTE_SOURCE_ATTR) ?? ""); }
    catch { continue; }
    const label = /^\[\^([^\]\s]+)\]:/.exec(source)?.[1];
    const target = node.querySelector(".wiki-richtext-footnote-label");
    if (!label || !target) continue;
    const display = `[${numbers.get(label) ?? label}]`;
    if (target.textContent !== display) target.textContent = display;
  }
}

/** Keep footnote source atomic in the visual editor so Turndown can restore it. */
export function editableFootnotes(md: MarkdownIt): void {
  const existingBlockRules = new Set(md.block.ruler.getRules(""));
  md.use(namedFootnotes);
  // The footnote plugin adds one block rule. Reuse it for definition boundaries.
  const parseDefinition = md.block.ruler.getRules("").find((rule) => !existingBlockRules.has(rule));
  if (!parseDefinition) throw new Error("Missing Markdown footnote definition rule");
  md.inline.ruler.disable("footnote_ref");
  md.core.ruler.disable("footnoteTail");
  md.core.ruler.push("editable_footnote_numbers", (state) => {
    state.env.powerwikiFootnoteNumbers = state.src.includes("[^") ? footnoteNumbers(state.src) : new Map<string, number>();
    state.env.powerwikiFootnoteOccurrences = new Map<string, number>();
    state.env.powerwikiFootnoteDefinitionSeen = false;
  });
  md.block.ruler.at("footnoteDef", (state, start, end, silent) => {
    // Rendering a definition's body must not recursively render nested definitions.
    if (state.env.powerwikiInsideFootnote) return false;
    const line = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]);
    if (!/^\[\^[^\]\s]+\]:/.test(line)) return false;
    const firstToken = state.tokens.length;
    if (!parseDefinition(state, start, end, silent)) return false;
    if (silent) return true;
    let next = state.line;
    while (next > start + 1 && state.isEmpty(next - 1)) next--;
    state.tokens.length = firstToken;
    const token = state.push("editable_footnote_definition", "", 0);
    // Strip the definition line's own indent, not just the block's: inside a
    // list item it can sit deeper than the item's content column, and a source
    // that kept those spaces would not start with `[^` (nor round-trip).
    token.content = state.getLines(start, next, Math.max(state.blkIndent, state.sCount[start]), false);
    token.map = [start, next];
    token.block = true;
    return true;
  }, { alt: ["paragraph", "reference"] });

  md.inline.ruler.after("link", "editable_footnote_reference", (state, silent) => {
    const source = state.src.slice(state.pos);
    const raw = /^\[\^[^\]\s]+\]/.exec(source)?.[0];
    if (!raw) return false;
    if (!silent) {
      const token = state.push("editable_footnote_reference", "", 0);
      token.content = raw;
    }
    state.pos += raw.length;
    return true;
  });

  md.renderer.rules.editable_footnote_reference = (tokens, index, _options, env) => {
    const source = tokens[index].content;
    const label = source.slice(2, -1);
    const number = (env?.powerwikiFootnoteNumbers as Map<string, number> | undefined)?.get(label);
    const occurrences = env?.powerwikiFootnoteOccurrences as Map<string, number> | undefined;
    const occurrence = occurrences?.get(label) ?? 0;
    if (number !== undefined) occurrences?.set(label, occurrence + 1);
    const display = number === undefined ? source : `[${number}${occurrence ? `:${occurrence}` : ""}]`;
    return `<sup class="wiki-richtext-footnote-ref" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent(source)}" contenteditable="false">${md.utils.escapeHtml(display)}</sup>`;
  };
  md.renderer.rules.editable_footnote_definition = (tokens, index, _options, env) => {
    const source = tokens[index].content;
    const match = /^\[\^([^\]\s]+)\]:[ \t]?/.exec(source);
    if (!match) return "";
    const body = source.slice(match[0].length).replace(/^ {4}/gm, "");
    const content = md.render(body, { powerwikiInsideFootnote: true });
    const number = (env?.powerwikiFootnoteNumbers as Map<string, number> | undefined)?.get(match[1]);
    const first = !env?.powerwikiFootnoteDefinitionSeen;
    if (env) env.powerwikiFootnoteDefinitionSeen = true;
    return `<div class="wiki-richtext-footnote${first ? " wiki-richtext-footnote-first" : ""}" ${FOOTNOTE_SOURCE_ATTR}="${encodeURIComponent(source)}" contenteditable="false"><span class="wiki-richtext-footnote-label">[${md.utils.escapeHtml(String(number ?? match[1]))}]</span><div>${content}</div><button type="button" class="wiki-richtext-footnote-edit" aria-label="Edit footnote ${md.utils.escapeHtml(match[1])}">Edit</button></div>\n`;
  };
}
