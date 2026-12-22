// The Markdown-out half of the rich text editor.
//
// Extracted from the component because it is pure - no props, no refs, no
// hooks - and because what it does is the part with teeth: every rule here
// decides what gets *written back to the wiki file* when someone saves from
// WYSIWYG mode. A rule that silently drops an attribute turns a save into data
// loss, which is exactly the kind of thing that should be covered by tests
// rather than noticed by a reader.

import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

import { MENTION_ATTR } from "../../rendering/adoMentionsPlugin";
import { EMOJI_ATTR, emojiForShortcode } from "../../rendering/emojiPlugin";
import { mentionMarkdown } from "./mentionTrigger";
import {
  FOOTNOTE_PENDING_DEFINITION_ATTR,
  FOOTNOTE_SOURCE_ATTR,
  isFootnoteDefinitionSource,
  isFootnoteReferenceSource
} from "./editableFootnotes";
import { footnoteLabels } from "./footnoteAuthoring";

// The elements the editor itself creates for footnotes. Their source attributes
// are written back to the page verbatim, so only these carry them: the same
// attributes on anything else (pasted from another page, say) are ignored and
// that element is converted like any other.
const REFERENCE_SELECTOR = "sup.wiki-richtext-footnote-ref";
const DEFINITION_SELECTOR = "div.wiki-richtext-footnote";

function decodedAttribute(element: Element, name: string): string | undefined {
  try {
    return decodeURIComponent(element.getAttribute(name) ?? "");
  } catch {
    return undefined;
  }
}

/** The Markdown a footnote element stands for, or undefined if it is not a genuine one. */
function footnoteSource(element: Element): string | undefined {
  if (!element.hasAttribute(FOOTNOTE_SOURCE_ATTR)) return undefined;
  const source = decodedAttribute(element, FOOTNOTE_SOURCE_ATTR);
  if (source === undefined) return undefined;
  if (element.matches(REFERENCE_SELECTOR)) return isFootnoteReferenceSource(source) ? source : undefined;
  if (element.matches(DEFINITION_SELECTOR)) return isFootnoteDefinitionSource(source) ? source : undefined;
  return undefined;
}

export function pendingFootnoteDefinitions(editor: HTMLElement): string[] {
  const definitions = new Map<string, string>();
  for (const element of Array.from(editor.querySelectorAll<HTMLElement>(`${REFERENCE_SELECTOR}[${FOOTNOTE_PENDING_DEFINITION_ATTR}]`))) {
    const definition = decodedAttribute(element, FOOTNOTE_PENDING_DEFINITION_ATTR);
    if (definition === undefined || !isFootnoteDefinitionSource(definition)) continue;
    const label = /^\[\^([^\]\s]+)\]:/.exec(definition)?.[1];
    if (label && !definitions.has(label)) definitions.set(label, definition);
  }
  return [...definitions.values()];
}

/** Include definitions attached to newly inserted references in the same undoable edit. */
export function richTextMarkdown(editor: HTMLElement, service: TurndownService): string {
  let markdown = service.turndown(editor.innerHTML);
  const pending = pendingFootnoteDefinitions(editor);
  if (pending.length === 0) return markdown;
  const existing = new Set(footnoteLabels(markdown));
  for (const definition of pending) {
    const label = /^\[\^([^\]\s]+)\]:/.exec(definition)![1];
    if (existing.has(label)) continue;
    markdown += `${markdown.endsWith("\n") ? "\n" : "\n\n"}${definition}`;
    existing.add(label);
  }
  return markdown;
}

/** Builds the Turndown service the rich text editor converts its DOM with. */
export function createRichTextTurndown(): TurndownService {
  const service = new TurndownService({
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "_",
    headingStyle: "atx",
    hr: "---",
    linkStyle: "inlined"
  });

  // GFM support so HTML tables, strikethrough, and task lists round-trip to
  // Markdown table/`~~`/`- [ ]` syntax instead of being flattened to text.
  service.use(gfm);

  // turndown-plugin-gfm writes strike-through with single tildes (`~gone~`),
  // which markdown-it - here and in the built-in wiki - does not render as
  // strike-through: the saved page shows the tildes. Write the GFM double form.
  service.addRule("strikethrough", {
    filter: ["del", "s", "strike" as keyof HTMLElementTagNameMap],
    replacement: (content) => (content.trim() ? `~~${content}~~` : content)
  });

  service.addRule("wikiFootnoteSource", {
    filter: (node) => footnoteSource(node) !== undefined,
    replacement: (_content, node) => {
      const source = footnoteSource(node)!;
      return node.matches(DEFINITION_SELECTOR) ? `\n\n${source}\n\n` : source;
    }
  });

  // Keep line-break intentions when users hit Enter+Shift in rich text mode.
  service.addRule("lineBreak", {
    filter: "br",
    replacement: () => "  \n"
  });

  // Emit the portable wiki path (stashed in data-wiki-src when an image was
  // resolved for display) instead of the resolved CDN URL, so stored Markdown
  // stays readable in the built-in Azure DevOps Wiki.
  service.addRule("wikiImage", {
    filter: "img",
    replacement: (_content, node) => {
      const element = node as HTMLElement;
      const src = element.getAttribute("data-wiki-src") || element.getAttribute("src") || "";
      if (!src) {
        return "";
      }
      const alt = element.getAttribute("alt") ?? "";
      const url = src.replace(/ /g, "%20");
      // Preserve an authored `=WxH` size across the round trip.
      const width = element.getAttribute("width") ?? "";
      const height = element.getAttribute("height") ?? "";
      const size = width || height ? ` =${width}x${height}` : "";
      return `![${alt}](${url}${size})`;
    }
  });

  // A mention chip carries the identity in a data attribute and shows the
  // person's name. Without this rule Turndown would write the *name* back to
  // the file and the mention would be gone - the visible text is a display
  // convenience, the attribute is the data.
  service.addRule("wikiMention", {
    filter: (node) => node.nodeName === "SPAN" && node.hasAttribute(MENTION_ATTR),
    replacement: (_content, node) => mentionMarkdown((node as HTMLElement).getAttribute(MENTION_ATTR) ?? "")
  });

  // An emoji rendered from a shortcode carries that shortcode, so a save from
  // rich text mode leaves `:tada:` in the file rather than rewriting every
  // emoji on the page to its character. If the user has typed inside the
  // element its text is no longer just the emoji, and what they typed wins.
  service.addRule("wikiEmoji", {
    filter: (node) => node.nodeName === "SPAN" && node.hasAttribute(EMOJI_ATTR),
    replacement: (content, node) => {
      const shortcode = (node as HTMLElement).getAttribute(EMOJI_ATTR) ?? "";
      return content === emojiForShortcode(shortcode) ? shortcode : content;
    }
  });

  return service;
}
