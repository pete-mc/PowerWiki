// Anchored comments: where on a page a comment points, stored inside the
// comment's own text.
//
// A comment on a passage is an ordinary Azure DevOps wiki page comment. Its
// text stays readable Markdown in any client: the quoted passage as a
// blockquote, then what the reader wrote, then one line that is a Markdown
// *link reference definition* carrying the anchor:
//
//     > the passage that was selected
//
//     What the reader wrote.
//
//     [pw-anchor]: # "eyJ2IjoxLCJleGFjdCI6Li4ufQ"
//
// CommonMark renders an unused reference definition as nothing at all, so the
// line is invisible wherever the comment is rendered as Markdown; PowerWiki
// strips it before showing the body. The anchor itself follows the W3C Web
// Annotation TextQuoteSelector idea - the exact text plus a little context on
// either side - so it can be found again after the page has been edited (see
// `src/app/wiki/anchoredComments/reanchor.ts`).

/** Where a comment points on its page. Version 1. */
export interface CommentAnchor {
  readonly v: 1;
  /** The selected text, whitespace-collapsed. Empty for a whole-block anchor on a diagram. */
  readonly exact: string;
  /** Up to {@link MAX_CONTEXT} characters immediately before the selection. */
  readonly prefix?: string;
  /** Up to {@link MAX_CONTEXT} characters immediately after the selection. */
  readonly suffix?: string;
  /** Slug of the nearest heading above the selection, if any. */
  readonly heading?: string;
  /** The page version (commit) the comment was made against, if known. */
  readonly commit?: string;
  /**
   * 1-based source line of the top-level block the selection sits in, when it
   * is a table, code block or diagram: the comment then anchors to the whole
   * block rather than to a fragment of its text.
   */
  readonly block?: number;
}

/** Characters of context kept on either side of the selection. */
export const MAX_CONTEXT = 32;
/**
 * Longest selection stored. Azure DevOps does not document a limit for wiki
 * comment text; this keeps the anchor line short (about 1.4 KB encoded at
 * worst) whatever the limit turns out to be.
 */
export const MAX_EXACT = 1000;
/** Longest quote shown in the comment's readable blockquote. */
export const MAX_QUOTE = 280;

const REFERENCE_LABEL = "pw-anchor";
// The whole line, alone. Matching is deliberately strict: a reader who writes
// "[pw-anchor]" in the body of a comment does not lose text to it.
const ANCHOR_LINE = /^[ \t]{0,3}\[pw-anchor\]:[ \t]+#[ \t]+"([A-Za-z0-9_-]+)"[ \t]*$/gm;

/** Encodes an anchor as base64url JSON, small enough for a link title. */
export function encodeCommentAnchor(anchor: CommentAnchor): string {
  const json = JSON.stringify(compact(anchor));
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes an encoded anchor, or undefined when it is not a valid version-1 anchor. */
export function decodeCommentAnchor(encoded: string): CommentAnchor | undefined {
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return toAnchor(value);
  } catch {
    return undefined;
  }
}

/**
 * The stored text of a new anchored comment: quote, body, anchor line.
 * `quoteLabel` replaces the quote when the anchor has no text of its own (a
 * diagram).
 */
export function composeAnchoredCommentText(anchor: CommentAnchor, body: string, quoteLabel?: string): string {
  const quoteSource = anchor.exact || quoteLabel || "";
  const quote = truncate(quoteSource.replace(/\s+/g, " ").trim(), MAX_QUOTE);
  const parts: string[] = [];
  if (quote) {
    parts.push(`> ${quote}`);
  }
  parts.push(body.trim());
  // A reference definition cannot interrupt a paragraph, so it needs the blank
  // line before it or it would render as text.
  parts.push(`[${REFERENCE_LABEL}]: # "${encodeCommentAnchor(anchor)}"`);
  return parts.join("\n\n");
}

/** A stored comment's text, split into what PowerWiki shows and where it points. */
export interface ParsedCommentText {
  /** The text to display: the anchor line removed, and the quote too when anchored. */
  readonly body: string;
  readonly anchor?: CommentAnchor;
}

/**
 * Splits a stored comment into its displayable body and its anchor. When the
 * comment is anchored, the leading blockquote is the quote PowerWiki shows from
 * the anchor itself, so it is removed from the body as well.
 */
export function parseCommentText(text: string): ParsedCommentText {
  let anchor: CommentAnchor | undefined;
  for (const match of text.matchAll(ANCHOR_LINE)) {
    anchor = decodeCommentAnchor(match[1]) ?? anchor;
  }

  let body = stripCommentAnchorLine(text);
  if (anchor) {
    body = body.replace(/^(?:[ \t]{0,3}>[^\n]*(?:\n|$))+/, "");
  }
  return { anchor, body: body.trim() };
}

/** Removes the `[pw-anchor]` line(s) from a comment's text, leaving the rest as written. */
export function stripCommentAnchorLine(text: string): string {
  return text.replace(ANCHOR_LINE, "").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function compact(anchor: CommentAnchor): CommentAnchor {
  const result: Record<string, unknown> = { v: 1, exact: anchor.exact.slice(0, MAX_EXACT) };
  if (anchor.prefix) result.prefix = anchor.prefix.slice(-MAX_CONTEXT);
  if (anchor.suffix) result.suffix = anchor.suffix.slice(0, MAX_CONTEXT);
  if (anchor.heading) result.heading = anchor.heading.slice(0, 120);
  if (anchor.commit) result.commit = anchor.commit.slice(0, 64);
  if (typeof anchor.block === "number" && Number.isInteger(anchor.block) && anchor.block > 0) {
    result.block = anchor.block;
  }
  return result as unknown as CommentAnchor;
}

function toAnchor(value: unknown): CommentAnchor | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || typeof record.exact !== "string") {
    return undefined;
  }
  const optionalString = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  const block = typeof record.block === "number" && Number.isInteger(record.block) && record.block > 0
    ? record.block
    : undefined;
  if (!record.exact && block === undefined) {
    return undefined;
  }
  return compact({
    v: 1,
    exact: record.exact,
    prefix: optionalString("prefix"),
    suffix: optionalString("suffix"),
    heading: optionalString("heading"),
    commit: optionalString("commit"),
    block,
  });
}
