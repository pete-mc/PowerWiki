// Paste of rich content (Word, Outlook, Google Docs, Confluence, web pages)
// into either editor. The cleaning rules live in pastedHtmlCleanup.ts; this
// module decides *whether* to convert, converts to Markdown with the rich text
// editor's own Turndown setup, and uploads embedded images through the same
// attachment path an image paste uses.

import type TurndownService from "turndown";

import type { AttachmentUploadResult, UploadAttachment } from "../../wiki/attachmentUpload";
import { createRichTextTurndown } from "./richTextTurndown";
import {
  cleanPastedHtml,
  hasRichContent,
  isCodeEditorClipboard,
  isOfficeHtml,
  PASTE_HTML_TABLE_ATTR,
  PASTE_IMAGE_ATTR,
  type CleanedPaste
} from "./pastedHtmlCleanup";

/** The clipboard as the paste handlers see it, so tests need no ClipboardEvent. */
export interface PasteClipboard {
  readonly types: readonly string[];
  getData(type: string): string;
}

/**
 * Returns the cleaned clipboard content when a paste should be converted, or
 * undefined when the editor should do what it does today: plain text only,
 * text copied from a code editor (including this one), or HTML with nothing
 * plain text would lose.
 *
 * `requireOffice` limits conversion to Office and Google Docs HTML; the rich
 * text editor uses it, since it already takes other HTML as it is.
 * `hasImageFiles` says the clipboard also holds image files. Copying a lone
 * picture in Word puts the picture there and a `file:///` reference in the
 * HTML; the picture is the part worth pasting, through the image paste path.
 */
export function richPasteContent(
  clipboard: PasteClipboard | null,
  options: { requireOffice?: boolean; hasImageFiles?: boolean } = {}
): CleanedPaste | undefined {
  if (!clipboard || !Array.from(clipboard.types).includes("text/html")) return undefined;
  const html = clipboard.getData("text/html");
  if (!html.trim() || isCodeEditorClipboard(Array.from(clipboard.types), html)) return undefined;
  if (options.requireOffice && !isOfficeHtml(html)) return undefined;
  const cleaned = cleanPastedHtml(html);
  if (options.hasImageFiles && cleaned.images.length === 0 && !(cleaned.root.textContent ?? "").trim()) return undefined;
  return hasRichContent(cleaned) ? cleaned : undefined;
}

export interface PastedImageUploads {
  readonly uploaded: ReadonlyMap<string, AttachmentUploadResult>;
  readonly failed: number;
}

/** Uploads the paste's embedded images one at a time, so their order is predictable. */
export async function uploadPastedImages(cleaned: CleanedPaste, upload: UploadAttachment | undefined): Promise<PastedImageUploads> {
  const uploaded = new Map<string, AttachmentUploadResult>();
  let failed = 0;
  for (const image of cleaned.images) {
    if (!upload) {
      failed += 1;
      continue;
    }
    try {
      uploaded.set(image.id, await upload(image.file));
    } catch {
      failed += 1;
    }
  }
  return { uploaded, failed };
}

/** Points each placeholder at its upload, or removes it when there is none. */
export function resolvePastedImages(
  cleaned: CleanedPaste,
  uploaded: ReadonlyMap<string, AttachmentUploadResult>,
  apply: (img: HTMLImageElement, result: AttachmentUploadResult) => void
): void {
  for (const img of Array.from(cleaned.root.querySelectorAll<HTMLImageElement>(`img[${PASTE_IMAGE_ATTR}]`))) {
    const result = uploaded.get(img.getAttribute(PASTE_IMAGE_ATTR) ?? "");
    img.removeAttribute(PASTE_IMAGE_ATTR);
    if (result) apply(img, result);
    else img.remove();
  }
}

/** What the author is told about images that did not come along, if any. */
export function pastedImageNotice(dropped: number, failed: number): string | undefined {
  const parts: string[] = [];
  if (dropped > 0) {
    parts.push(
      `${dropped === 1 ? "1 image was" : `${dropped} images were`} left out: ${dropped === 1 ? "it is a file" : "they are files"} only the source application can read. Copy and paste ${dropped === 1 ? "it" : "them"} on ${dropped === 1 ? "its" : "their"} own.`
    );
  }
  if (failed > 0) parts.push(`${failed === 1 ? "1 image" : `${failed} images`} could not be uploaded.`);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/**
 * The cleaned HTML for the rich text editor, with each uploaded image shown
 * from `displaySrc` and its portable wiki path in data-wiki-src, as an
 * uploaded image is inserted there.
 */
export function pastedRichTextHtml(
  cleaned: CleanedPaste,
  uploaded: ReadonlyMap<string, AttachmentUploadResult>,
  displaySrc: (path: string) => string
): string {
  resolvePastedImages(cleaned, uploaded, (img, result) => {
    img.setAttribute("src", displaySrc(result.path));
    img.setAttribute("data-wiki-src", result.path);
    img.setAttribute("data-powerwiki-authed", "1");
    if (!img.getAttribute("alt")) img.setAttribute("alt", result.name);
  });
  for (const table of Array.from(cleaned.root.querySelectorAll(`[${PASTE_HTML_TABLE_ATTR}]`))) table.removeAttribute(PASTE_HTML_TABLE_ATTR);
  return cleaned.root.innerHTML;
}

let pasteTurndown: TurndownService | undefined;

/**
 * The rich text editor's Turndown service plus the rules a paste needs:
 * compact list markers, `~~` strike-through, and two for tables:
 * cells are kept to one line (escaping `|`, breaks as `<br>`), and a table
 * whose cells hold lists or code stays HTML, since a GFM cell cannot hold them.
 */
export function createPasteTurndown(): TurndownService {
  const service = createRichTextTurndown();
  // The GFM plugin writes a single `~`, which markdown-it (and the built-in
  // wiki) do not read as strike-through; `~~` is what both understand.
  service.addRule("pasteStrikethrough", {
    filter: (node) => node.nodeName === "DEL" || node.nodeName === "S" || node.nodeName === "STRIKE",
    replacement: (content) => (content.trim() ? `~~${content}~~` : content)
  });
  // Turndown pads every marker to four columns (`-   item`). A paste is new
  // text, so it gets the compact form people write by hand; nested content is
  // indented by the marker's own width, which CommonMark requires.
  service.addRule("pasteListItem", {
    filter: "li",
    replacement: (content, node, options) => {
      const parent = node.parentNode as HTMLElement | null;
      let prefix = `${options.bulletListMarker} `;
      if (parent?.nodeName === "OL") {
        const start = Number(parent.getAttribute("start") ?? "1") || 1;
        prefix = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      const body = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "\n")
        .replace(/\n/gm, `\n${" ".repeat(prefix.length)}`);
      return prefix + body + (node.nextSibling && !/\n$/.test(body) ? "\n" : "");
    }
  });
  service.addRule("pasteTableCell", {
    filter: ["th", "td"],
    replacement: (content, node) => {
      const cell = content
        .trim()
        .replace(/ {2}\n/g, "<br>")
        .replace(/\n+/g, " ")
        .replace(/(^|[^\\])\|/g, "$1\\|");
      const first = node.parentNode?.firstChild === node;
      return `${first ? "| " : " "}${cell} |`;
    }
  });
  service.addRule("pasteHtmlTable", {
    filter: (node) => node.nodeName === "TABLE" && node.hasAttribute(PASTE_HTML_TABLE_ATTR),
    replacement: (_content, node) => {
      const table = node.cloneNode(true) as HTMLElement;
      table.removeAttribute(PASTE_HTML_TABLE_ATTR);
      for (const nested of Array.from(table.querySelectorAll(`[${PASTE_HTML_TABLE_ATTR}]`))) nested.removeAttribute(PASTE_HTML_TABLE_ATTR);
      // One line: a blank line would end the HTML block in Markdown.
      const html = table.outerHTML.replace(/>\s+</g, "><").replace(/\s*\n\s*/g, " ");
      return `\n\n${html}\n\n`;
    }
  });
  return service;
}

/** Converts a cleaned paste to Markdown, with uploaded images as attachment paths. */
export function pastedMarkdown(cleaned: CleanedPaste, uploaded: ReadonlyMap<string, AttachmentUploadResult>): string {
  resolvePastedImages(cleaned, uploaded, (img, result) => {
    img.setAttribute("src", result.path);
    if (!img.getAttribute("alt")) img.setAttribute("alt", result.name.replace(/[[\]]/g, ""));
  });
  pasteTurndown ??= createPasteTurndown();
  return pasteTurndown
    .turndown(cleaned.root.innerHTML)
    .replace(/^[ \t]+$/gm, "")
    .replace(/[ \t]+$/gm, (spaces) => (spaces === "  " ? spaces : ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * True when `textBefore` (the document up to the cursor) leaves the cursor
 * inside a fenced code block, where a paste must stay the plain text.
 */
export function isInsideFencedCode(textBefore: string): boolean {
  let open: { char: string; length: number } | undefined;
  for (const line of textBefore.split(/\r?\n/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) continue;
    const char = fence[1][0];
    if (!open) {
      if (char === "`" && fence[2].includes("`")) continue;
      open = { char, length: fence[1].length };
    } else if (char === open.char && fence[1].length >= open.length && !fence[2].trim()) {
      open = undefined;
    }
  }
  return open !== undefined;
}

/** True when the Markdown begins with a block that needs its own line. */
export function startsWithBlock(markdown: string): boolean {
  return /^(#{1,6} |[-*+] |\d+[.)] |> |\||```|~~~|---|<table)/.test(markdown) || markdown.includes("\n\n");
}
