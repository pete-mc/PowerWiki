// Turns the HTML another application put on the clipboard into a small, safe
// HTML subset that both editors can use: the Markdown editor converts it with
// Turndown, the rich text editor inserts it as it is.
//
// Clipboard HTML is mostly presentation. Word and Outlook wrap every run of text
// in `mso-*` styled spans, encode lists as indented paragraphs with a typed-out
// bullet, and leave conditional comments and `<o:p>` elements everywhere; Google
// Docs marks bold with a style rather than an element and wraps the whole
// selection in a `<b style="font-weight:normal">`. What survives here is
// structure - headings, paragraphs, lists, tables, links, emphasis, code and
// images - and nothing that carries a font, colour, class or script.
//
// The parse happens in a document created by DOMParser, which is inert: images
// are not fetched and scripts do not run while the HTML is examined.

/** Attribute on a placeholder <img> standing in for an embedded (data:) image. */
export const PASTE_IMAGE_ATTR = "data-pw-paste-image";
/** Attribute on a table that must stay HTML because a cell holds block content. */
export const PASTE_HTML_TABLE_ATTR = "data-pw-html-table";

/** An image embedded in the clipboard HTML, to be uploaded as an attachment. */
export interface PastedImage {
  readonly id: string;
  readonly file: File;
}

export interface CleanedPaste {
  /** The cleaned content; a <div> in an inert document. */
  readonly root: HTMLElement;
  /** Embedded images, each referenced by a placeholder <img PASTE_IMAGE_ATTR>. */
  readonly images: readonly PastedImage[];
  /**
   * Images that could not come along: a Word or Outlook image is a `file:///`
   * or `cid:` reference to a file only the source application can read.
   */
  readonly droppedImages: number;
}

const DROP_WITH_CONTENT = new Set([
  "SCRIPT", "STYLE", "META", "LINK", "TITLE", "HEAD", "TEMPLATE", "IFRAME", "OBJECT", "EMBED",
  "NOSCRIPT", "SVG", "MATH", "CANVAS", "VIDEO", "AUDIO", "BUTTON", "SELECT", "TEXTAREA", "COLGROUP", "COL", "XML"
]);

// Elements kept as themselves. Anything else is unwrapped (its content kept),
// except the block-level wrappers below, which become a <div> so the line
// breaks they imply survive.
const KEEP = new Set([
  "P", "BR", "H1", "H2", "H3", "H4", "H5", "H6", "STRONG", "B", "EM", "I", "S", "DEL", "STRIKE", "CODE", "PRE",
  "BLOCKQUOTE", "UL", "OL", "LI", "A", "IMG", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD", "HR",
  "SUP", "SUB", "DIV", "INPUT"
]);
const BLOCK_WRAPPERS = new Set([
  "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "ASIDE", "NAV", "FIGURE", "FIGCAPTION", "ADDRESS",
  "CENTER", "DL", "DT", "DD", "CAPTION", "DETAILS", "SUMMARY"
]);
const BLOCK_CONTENT = "p,div,ul,ol,table,pre,blockquote,h1,h2,h3,h4,h5,h6,hr";
const HEADINGS = "h1,h2,h3,h4,h5,h6";

const MONOSPACE_FONT = /courier|consolas|menlo|monaco|monospace|lucida console|source code|cascadia|fira code|jetbrains mono/i;
const IMAGE_DATA_URI = /^data:(image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml));base64,([a-z0-9+/=\s]+)$/i;
const WORD_LIST = /mso-list:\s*(l\d+)\s+level(\d+)/i;
const ORDERED_MARKER = /^\(?(?:\d+|[a-z]|[ivxlcdm]+)[.)]$/i;
// Word's typed-out markers include the numbering, so it is read back as `start`.
const NUMERIC_MARKER = /^\(?(\d+)[.)]$/;

/** True when the HTML came from Word, Outlook or another Office application, or from Google Docs. */
export function isOfficeHtml(html: string): boolean {
  return /urn:schemas-microsoft-com:office|class="?Mso|mso-[a-z-]+:|<o:p|docs-internal-guid/i.test(html);
}

/**
 * True when the clipboard holds a copy from a code editor - Monaco itself (which
 * adds its own type), VS Code, or another editor that copies with syntax
 * colouring. That HTML is the plain text in coloured spans; converting it would
 * escape the very Markdown the author copied.
 */
export function isCodeEditorClipboard(types: readonly string[], html: string): boolean {
  if (types.includes("vscode-editor-data")) return true;
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const first = body.firstElementChild as HTMLElement | null;
  return Boolean(first && /white-space:\s*pre/i.test(first.getAttribute("style") ?? "") && body.children.length === 1);
}

/** Cleans clipboard HTML. See the file comment for what survives. */
export function cleanPastedHtml(html: string): CleanedPaste {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.createElement("div");
  root.append(...Array.from(doc.body.childNodes));

  removeComments(root);
  removeHiddenAndMarkup(root);
  convertWordLists(root);
  convertMonospaceParagraphs(root);
  normalisePreformatted(root);
  convertStyledRuns(root);
  for (const title of Array.from(root.querySelectorAll("p.MsoTitle"))) rename(title, "h1");
  const { images, droppedImages } = cleanImages(root);
  cleanLinks(root);
  for (const element of Array.from(root.querySelectorAll("*")).reverse()) cleanElement(element as HTMLElement);
  normaliseText(root);
  fixListNesting(root);
  removeEmpty(root);
  for (const table of Array.from(root.querySelectorAll("table")).reverse()) normaliseTable(table);
  // A heading or header cell is bold already; Word and Google Docs say so twice.
  for (const bold of Array.from(root.querySelectorAll(`${HEADINGS},th`.split(",").map((h) => `${h} strong, ${h} b`).join(",")))) unwrap(bold);

  return { root, images, droppedImages };
}

/**
 * True when the cleaned content carries something plain text cannot - a
 * heading, emphasis, a link, a list, a table, code or an image. Anything less
 * is better pasted as the plain text the clipboard also holds, untouched.
 */
export function hasRichContent(cleaned: CleanedPaste): boolean {
  if (cleaned.images.length > 0 || cleaned.droppedImages > 0) return true;
  return Boolean(
    cleaned.root.querySelector("h1,h2,h3,h4,h5,h6,strong,b,em,i,s,del,strike,a,ul,ol,table,pre,code,img,blockquote,hr")
  );
}

function removeComments(root: Node): void {
  const doc = root.ownerDocument!;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  const found: Node[] = [];
  while (walker.nextNode()) found.push(walker.currentNode);
  for (const node of found) node.parentNode?.removeChild(node);
}

function styleOf(element: Element): string {
  return element.getAttribute("style") ?? "";
}

function removeHiddenAndMarkup(root: HTMLElement): void {
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (!root.contains(element)) continue;
    const name = element.nodeName.toUpperCase();
    const style = styleOf(element);
    if (DROP_WITH_CONTENT.has(name) || /display:\s*none|mso-hide:\s*all/i.test(style)) {
      element.remove();
    } else if (name.includes(":")) {
      // Office namespaces: VML drawings (`v:shape`, `v:imagedata`) only duplicate
      // an <img> fallback; `o:p` is an empty paragraph mark. Keep any text.
      if (name.startsWith("V:")) element.remove();
      else unwrap(element);
    }
  }
}

// ---------------------------------------------------------------------------
// Word lists: paragraphs with `mso-list: l<list> level<n>` and a typed marker.

interface WordListItem {
  readonly level: number;
  readonly tag: "ol" | "ul";
  readonly start?: number;
}

function wordListItem(element: Element): WordListItem | undefined {
  if (element.nodeName !== "P") return undefined;
  const match = WORD_LIST.exec(styleOf(element));
  if (!match) return undefined;
  const marker = Array.from(element.querySelectorAll("[style]")).find((candidate) => /mso-list:\s*ignore/i.test(styleOf(candidate)));
  const text = (marker?.textContent ?? "").replace(/[\s\u00a0]+/g, "");
  marker?.remove();
  const ordered = ORDERED_MARKER.test(text);
  const start = ordered ? Number(NUMERIC_MARKER.exec(text)?.[1] ?? NaN) : NaN;
  return { level: Math.max(1, Number(match[2])), tag: ordered ? "ol" : "ul", start: Number.isFinite(start) ? start : undefined };
}

function convertWordLists(root: HTMLElement): void {
  // Marker spans sit in conditional comments in some exports and bare in
  // others; either way the paragraph's mso-list style is what identifies it.
  const parents = new Set<Element>();
  for (const paragraph of Array.from(root.querySelectorAll("p"))) {
    if (WORD_LIST.test(styleOf(paragraph)) && paragraph.parentElement) parents.add(paragraph.parentElement);
  }
  for (const parent of parents) convertWordListsIn(parent);
  // Headings numbered by Word carry a marker too; it is not part of the title.
  for (const marker of Array.from(root.querySelectorAll("[style*='mso-list']"))) {
    if (/mso-list:\s*ignore/i.test(styleOf(marker))) marker.remove();
  }
}

function convertWordListsIn(parent: Element): void {
  const doc = parent.ownerDocument;
  let stack: { list: HTMLElement; level: number }[] = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && !(child.textContent ?? "").trim()) {
      if (stack.length > 0) child.remove();
      continue;
    }
    const item = child.nodeType === Node.ELEMENT_NODE ? wordListItem(child as Element) : undefined;
    if (!item) {
      stack = [];
      continue;
    }
    while (stack.length > 0 && stack[stack.length - 1].level > item.level) stack.pop();
    let top = stack[stack.length - 1];
    if (top && top.level === item.level && top.list.nodeName.toLowerCase() !== item.tag) {
      // Same depth, different kind of list: a new list beside the old one.
      const replaced = top.list;
      stack.pop();
      const list = doc.createElement(item.tag);
      if (item.start !== undefined && item.start !== 1) list.setAttribute("start", String(item.start));
      replaced.after(list);
      stack.push({ list, level: item.level });
      top = stack[stack.length - 1];
    } else if (!top || top.level < item.level) {
      const list = doc.createElement(item.tag);
      if (item.start !== undefined && item.start !== 1) list.setAttribute("start", String(item.start));
      const parentItem = top?.list.lastElementChild;
      if (parentItem) parentItem.append(list);
      else parent.insertBefore(list, child);
      stack.push({ list, level: item.level });
      top = stack[stack.length - 1];
    }
    const li = doc.createElement("li");
    li.append(...Array.from(child.childNodes));
    top.list.append(li);
    child.remove();
  }
}

// ---------------------------------------------------------------------------
// Code

function isMonospace(element: Element | null, stop: Element): boolean {
  for (let node = element; node; node = node.parentElement) {
    if (node.nodeName === "CODE" || node.nodeName === "PRE" || node.nodeName === "KBD" || node.nodeName === "SAMP" || node.nodeName === "TT") return true;
    const family = /font-family:\s*([^;]+)/i.exec(styleOf(node))?.[1];
    if (family) return MONOSPACE_FONT.test(family);
    if (node === stop) break;
  }
  return false;
}

/** True when every visible character of the paragraph is set in a monospace font. */
function isCodeParagraph(paragraph: Element): boolean {
  if (paragraph.classList.contains("MsoPlainText")) return Boolean((paragraph.textContent ?? "").trim());
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let any = false;
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent ?? "";
    if (!text.replace(/[\s\u00a0]/g, "")) continue;
    if (!isMonospace(walker.currentNode.parentElement, paragraph)) return false;
    any = true;
  }
  return any;
}

function codeLineText(paragraph: Element): string {
  const clone = paragraph.cloneNode(true) as Element;
  for (const br of Array.from(clone.querySelectorAll("br"))) br.replaceWith("\n");
  // Word wraps its HTML source mid-paragraph; that line break is a space.
  return (clone.textContent ?? "").replace(/[ \t]*\r?\n[ \t]*/g, " ").replace(/ {2,}/g, " ").replace(/\u00a0/g, " ");
}

/** Runs of whole monospace paragraphs (Word's way of showing code) become one code block. */
function convertMonospaceParagraphs(root: HTMLElement): void {
  const doc = root.ownerDocument;
  for (const paragraph of Array.from(root.querySelectorAll("p"))) {
    if (!root.contains(paragraph) || !isCodeParagraph(paragraph)) continue;
    const lines = [codeLineText(paragraph)];
    let next = paragraph.nextSibling;
    while (next) {
      if (next.nodeType === Node.TEXT_NODE && !(next.textContent ?? "").trim()) {
        next = next.nextSibling;
        continue;
      }
      if (next.nodeName !== "P" || !isCodeParagraph(next as Element)) break;
      lines.push(codeLineText(next as Element));
      const done = next;
      next = next.nextSibling;
      done.remove();
    }
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    code.textContent = lines.join("\n");
    pre.append(code);
    paragraph.replaceWith(pre);
  }
}

/** Gives every <pre> a single <code> child carrying the language, as Turndown expects. */
function normalisePreformatted(root: HTMLElement): void {
  const doc = root.ownerDocument;
  for (const pre of Array.from(root.querySelectorAll("pre"))) {
    const code = pre.querySelector("code");
    const language = codeLanguage(code) ?? codeLanguage(pre) ?? codeLanguage(pre.parentElement) ?? codeLanguage(pre.parentElement?.parentElement ?? null);
    const clone = pre.cloneNode(true) as HTMLElement;
    for (const br of Array.from(clone.querySelectorAll("br"))) br.replaceWith("\n");
    const replacement = doc.createElement("code");
    replacement.textContent = (clone.textContent ?? "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/\n$/, "");
    if (language) replacement.setAttribute("class", `language-${language}`);
    pre.replaceChildren(replacement);
  }
}

function codeLanguage(element: Element | null): string | undefined {
  if (!element) return undefined;
  const fromClass = /(?:^|\s)(?:language|lang|highlight-source|highlight)-([a-z0-9_+#-]+)/i.exec(element.getAttribute("class") ?? "")?.[1];
  const fromBrush = /brush:\s*([a-z0-9_+#-]+)/i.exec(
    `${element.getAttribute("data-syntaxhighlighter-params") ?? ""} ${element.getAttribute("class") ?? ""}`
  )?.[1];
  const fromAttr = element.getAttribute("data-language") ?? element.getAttribute("data-lang") ?? undefined;
  const language = (fromClass ?? fromBrush ?? fromAttr)?.toLowerCase();
  return language && /^[a-z0-9_+#-]{1,30}$/.test(language) ? language : undefined;
}

// ---------------------------------------------------------------------------
// Emphasis expressed as style (Google Docs, Word) becomes elements, before the
// styles themselves are dropped.

function convertStyledRuns(root: HTMLElement): void {
  const doc = root.ownerDocument;
  // Google Docs wraps the whole selection in this.
  for (const b of Array.from(root.querySelectorAll("b, strong"))) {
    if (/font-weight:\s*(normal|[1-4]00)\b/i.test(styleOf(b))) unwrap(b);
  }
  for (const span of Array.from(root.querySelectorAll("span, font"))) {
    const style = styleOf(span);
    const insideCode = span.closest("code, pre");
    const wrappers: string[] = [];
    if (/font-weight:\s*(bold|bolder|[6-9]00)\b/i.test(style)) wrappers.push("strong");
    if (/font-style:\s*italic/i.test(style)) wrappers.push("em");
    if (/text-decoration[^;]*line-through/i.test(style)) wrappers.push("del");
    if (!insideCode && isMonospace(span, span) && (span.textContent ?? "").trim()) wrappers.push("code");
    for (const tag of wrappers.reverse()) {
      if (span.closest(tag === "strong" ? "strong, b" : tag === "em" ? "em, i" : tag === "del" ? "del, s, strike" : "code")) continue;
      const wrapper = doc.createElement(tag);
      wrapper.append(...Array.from(span.childNodes));
      span.append(wrapper);
    }
  }
}

// ---------------------------------------------------------------------------
// Images and links

function cleanImages(root: HTMLElement): { images: PastedImage[]; droppedImages: number } {
  const images: PastedImage[] = [];
  let droppedImages = 0;
  for (const img of Array.from(root.querySelectorAll("img"))) {
    const wikiSrc = img.getAttribute("data-wiki-src") ?? "";
    const src = (/^\/[^/]/.test(wikiSrc) ? wikiSrc : img.getAttribute("src") ?? "").trim();
    const alt = (img.getAttribute("alt") ?? "").replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim();
    for (const name of img.getAttributeNames()) img.removeAttribute(name);
    if (alt) img.setAttribute("alt", alt);

    const data = IMAGE_DATA_URI.exec(src);
    if (data) {
      const file = fileFromBase64(data[2], data[1].toLowerCase());
      if (file) {
        const id = String(images.length);
        images.push({ id, file });
        img.setAttribute(PASTE_IMAGE_ATTR, id);
        continue;
      }
    }
    if (/^https?:\/\//i.test(src) || /^\/[^/]/.test(src)) {
      img.setAttribute("src", src);
      continue;
    }
    // file:///, cid:, blob:, a relative path into someone else's site: there is
    // nothing this page could fetch. Dropped and counted, never left broken.
    img.remove();
    droppedImages += 1;
  }
  return { images, droppedImages };
}

function fileFromBase64(base64: string, type: string): File | undefined {
  try {
    const binary = atob(base64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const extension = type === "image/jpeg" || type === "image/jpg" ? "jpg" : type === "image/svg+xml" ? "svg" : type.slice("image/".length);
    return new File([bytes], `pasted-image.${extension}`, { type: type === "image/jpg" ? "image/jpeg" : type });
  } catch {
    return undefined;
  }
}

function safeHref(href: string): string | undefined {
  const trimmed = href.trim();
  if (!trimmed || /^#_/.test(trimmed)) return undefined; // Word's internal bookmarks (_Toc, _Ref)
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) return undefined;
  return trimmed;
}

function cleanLinks(root: HTMLElement): void {
  for (const link of Array.from(root.querySelectorAll("a"))) {
    const href = safeHref(link.getAttribute("href") ?? "");
    for (const name of link.getAttributeNames()) link.removeAttribute(name);
    if (href) link.setAttribute("href", href);
    else unwrap(link);
  }
}

// ---------------------------------------------------------------------------
// Elements and attributes

function cleanElement(element: HTMLElement): void {
  const name = element.nodeName.toUpperCase();
  if (name === "INPUT") {
    if ((element.getAttribute("type") ?? "").toLowerCase() !== "checkbox") {
      element.remove();
      return;
    }
    const checked = element.hasAttribute("checked");
    for (const attribute of element.getAttributeNames()) element.removeAttribute(attribute);
    element.setAttribute("type", "checkbox");
    if (checked) element.setAttribute("checked", "");
    // Turndown writes `[x] ` itself; a space after the box would double it.
    const next = element.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE) next.textContent = (next.textContent ?? "").replace(/^[\s\u00a0]+/, "");
    return;
  }
  if (!KEEP.has(name)) {
    if (BLOCK_WRAPPERS.has(name)) rename(element, "div");
    else unwrap(element);
    return;
  }
  for (const attribute of element.getAttributeNames()) {
    if (!keepsAttribute(name, attribute, element.getAttribute(attribute) ?? "")) element.removeAttribute(attribute);
  }
}

function keepsAttribute(element: string, attribute: string, value: string): boolean {
  switch (attribute) {
    case "href":
      return element === "A";
    case "src":
    case "alt":
    case PASTE_IMAGE_ATTR:
      return element === "IMG";
    case "class":
      return element === "CODE" && /^language-[a-z0-9_+#-]+$/.test(value);
    case "start":
      return element === "OL" && /^\d+$/.test(value);
    case "colspan":
    case "rowspan":
      return (element === "TD" || element === "TH") && /^\d+$/.test(value) && value !== "1";
    case "align":
      return (element === "TD" || element === "TH") && /^(left|right|center)$/i.test(value);
    default:
      return false;
  }
}

/** Collapses Word's source line wrapping and non-breaking spaces outside code. */
function normaliseText(root: HTMLElement): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (node.parentElement?.closest("pre, code")) continue;
    node.data = node.data.replace(/\u00a0/g, " ").replace(/[\r\n]+/g, " ");
  }
}

/** Google Docs nests a sub-list directly in the list; Markdown needs it inside the item. */
function fixListNesting(root: HTMLElement): void {
  for (const list of Array.from(root.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol"))) {
    const previous = list.previousElementSibling;
    if (previous?.nodeName === "LI") previous.append(list);
  }
  // A list item that is one paragraph is a tight list item.
  for (const item of Array.from(root.querySelectorAll("li"))) {
    const paragraphs = Array.from(item.children).filter((child) => child.nodeName === "P");
    if (paragraphs.length === 1) unwrap(paragraphs[0]);
  }
}

function removeEmpty(root: HTMLElement): void {
  for (const element of Array.from(root.querySelectorAll("p, div, span, strong, b, em, i, s, del, strike, code, a, sup, sub, h1, h2, h3, h4, h5, h6, li, blockquote")).reverse()) {
    if ((element.textContent ?? "").trim()) continue;
    if (element.querySelector("img, input, table, hr")) continue;
    if (element.nodeName === "LI" && element.parentElement?.children.length === 1) continue;
    element.remove();
  }
}

// ---------------------------------------------------------------------------
// Tables

/** A cell GFM cannot hold: a list, code block, heading, quote or nested table. */
function cellIsComplex(cell: Element): boolean {
  return Array.from(cell.querySelectorAll(BLOCK_CONTENT)).some((block) => block.nodeName !== "P" && block.nodeName !== "DIV");
}

function normaliseTable(table: HTMLTableElement): void {
  const doc = table.ownerDocument;
  for (const node of Array.from(table.querySelectorAll("*")).concat(table)) {
    if (!["TABLE", "THEAD", "TBODY", "TFOOT", "TR"].includes(node.nodeName)) continue;
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) child.remove();
    }
  }
  const rows = Array.from(table.rows);
  if (rows.length === 0) {
    table.remove();
    return;
  }
  const cells = rows.flatMap((row) => Array.from(row.cells));
  const complex =
    cells.some(cellIsComplex) ||
    cells.some((cell) => cell.hasAttribute("colspan") || cell.hasAttribute("rowspan")) ||
    rows.some((row) => row.cells.length !== rows[0].cells.length);
  if (complex) {
    table.setAttribute(PASTE_HTML_TABLE_ATTR, "");
    return;
  }
  // Paragraphs in a cell become line breaks: a GFM cell is a single line.
  for (const cell of cells) {
    const blocks = Array.from(cell.querySelectorAll("p, div"));
    const leaves = blocks.filter((block) => !block.querySelector("p, div"));
    leaves.slice(0, -1).forEach((block) => block.after(doc.createElement("br")));
    for (const block of blocks) unwrap(block);
  }
  // GFM needs a header row. Word, Google Docs and most web tables mark none,
  // and their first row is the header in all but name.
  const first = rows[0];
  if (Array.from(first.cells).every((cell) => cell.nodeName === "TD")) {
    for (const cell of Array.from(first.cells)) rename(cell, "th");
  }
  if (first.parentElement?.nodeName !== "THEAD") {
    const head = doc.createElement("thead");
    table.insertBefore(head, table.firstChild);
    head.append(first);
  }
  for (const section of Array.from(table.querySelectorAll("tbody, tfoot"))) {
    if (section.children.length === 0) section.remove();
  }
}

// ---------------------------------------------------------------------------

function unwrap(element: Element): void {
  element.replaceWith(...Array.from(element.childNodes));
}

function rename(element: Element, tag: string): Element {
  const replacement = element.ownerDocument.createElement(tag);
  for (const attribute of element.getAttributeNames()) replacement.setAttribute(attribute, element.getAttribute(attribute) ?? "");
  replacement.append(...Array.from(element.childNodes));
  element.replaceWith(replacement);
  return replacement;
}
