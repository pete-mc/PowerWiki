// Suggested edits: a proposed change to a page, stored as a page comment.
//
// Anyone who can comment can suggest a change; anyone who can edit applies or
// dismisses it. There is no extra storage and no extra permission: a suggestion
// is an ordinary Azure DevOps wiki comment whose text reads sensibly in the
// built-in wiki too -
//
//     **Suggested edit:** Fix the install command
//
//     ```diff
//     @@ -12,4 +12,4 @@
//      ## Install
//
//     -npm install powerwiki
//     +npm install --save-dev powerwiki
//
//     ```
//
//     [pw-anchor]: # "eyJ2IjoxLC..."
//     [pw-suggestion]: # "eyJ2IjoxLC..."
//
// - the summary the author wrote, the change as a unified diff (two lines of
// context), the `[pw-anchor]` line of anchored comments (#1950) pointing at the
// first changed passage, and a second hidden reference definition carrying what
// PowerWiki needs to apply it: the page version the suggestion was made
// against and, when it fits, the full proposed text.
//
// The proposed text is what makes applying it reliable: the diff reversed onto
// the proposed text gives back exactly the page the suggestion was made
// against, which is the base a three-way merge needs (see
// `suggestionApply.ts`). It is left out when the comment would grow past
// MAX_SUGGESTION_TEXT, and a change whose diff alone is too big is refused.
//
// Pure text in, text out; pinned by `suggestedEdit.test.ts`.

import { OMIT_HEADERS, formatPatch, parsePatch, structuredPatch, type StructuredPatch } from "diff";

import { decodeBase64UrlJson, encodeBase64UrlJson } from "./base64UrlJson";
import { encodeCommentAnchor, type CommentAnchor } from "./commentAnchor";

/**
 * Longest comment a suggestion is stored as, in characters. Azure DevOps does
 * not document a limit for wiki comment text; 20,000 keeps a suggestion well
 * inside what the service accepts for other comment text and small enough to
 * read. A larger change belongs in an edit, not a comment.
 */
export const MAX_SUGGESTION_TEXT = 20_000;
/** Lines of unchanged context kept around each change in the diff. */
export const SUGGESTION_CONTEXT = 2;
/** Longest summary line stored. */
export const MAX_SUMMARY = 200;

const SUMMARY_PREFIX = "**Suggested edit:**";
const SUGGESTION_LINE = /^[ \t]{0,3}\[pw-suggestion\]:[ \t]+#[ \t]+"([A-Za-z0-9_-]+)"[ \t]*$/gm;

/** What a suggestion records about itself, beyond its diff. Version 1. */
export interface SuggestionMeta {
  readonly v: 1;
  /** The page version (ETag or commit) the suggestion was made against, if known. */
  readonly base?: string;
  /** The whole page as suggested, LF line endings, when it fitted in the comment. */
  readonly proposed?: string;
}

/** A suggestion read back from a comment. */
export interface ParsedSuggestion {
  readonly summary: string;
  /** The unified diff, exactly as stored. */
  readonly diff: string;
  readonly patch: StructuredPatch;
  readonly meta: SuggestionMeta;
}

/** Why a suggestion could not be made. */
export class SuggestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SuggestionError";
  }
}

/** Normalises line endings, so a CRLF page and an LF edit diff by content only. */
export function toLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** The unified diff from `base` to `proposed`, hunks only, or "" when nothing changed. */
export function createSuggestionDiff(base: string, proposed: string): string {
  const before = toLf(base);
  const after = toLf(proposed);
  if (before === after) {
    return "";
  }
  const patch = structuredPatch("page", "page", before, after, undefined, undefined, { context: SUGGESTION_CONTEXT });
  return formatPatch(patch, OMIT_HEADERS);
}

/** Parses a stored diff, or undefined when it holds no hunks. */
export function parseSuggestionDiff(diff: string): StructuredPatch | undefined {
  try {
    const [patch] = parsePatch(diff);
    return patch && patch.hunks.length > 0 ? patch : undefined;
  } catch {
    return undefined;
  }
}

export interface ComposeSuggestionInput {
  readonly summary: string;
  /** The page as it was when the suggestion was started. */
  readonly base: string;
  /** The version of `base`, if the host reports one. */
  readonly baseVersion?: string;
  readonly proposed: string;
  /** Where the suggestion points: the selection it started from, or the first changed passage. */
  readonly anchor?: CommentAnchor;
}

/**
 * The stored text of a new suggestion. Throws a SuggestionError when nothing
 * changed or the change is too large for a comment.
 */
export function composeSuggestionText(input: ComposeSuggestionInput): string {
  const diff = createSuggestionDiff(input.base, input.proposed);
  if (!diff) {
    throw new SuggestionError("The suggestion makes no change to the page.");
  }
  const summary = oneLine(input.summary) || "Suggested change";
  const compose = (meta: SuggestionMeta) => {
    const fence = fenceFor(diff);
    const parts = [
      `${SUMMARY_PREFIX} ${summary}`,
      `${fence}diff\n${diff.endsWith("\n") ? diff : `${diff}\n`}${fence}`,
    ];
    // Reference definitions cannot interrupt a paragraph, so each needs the
    // blank line before it, and the second follows the first directly.
    const references = [];
    if (input.anchor) {
      references.push(`[pw-anchor]: # "${encodeCommentAnchor(input.anchor)}"`);
    }
    references.push(`[pw-suggestion]: # "${encodeBase64UrlJson(meta)}"`);
    parts.push(references.join("\n"));
    return parts.join("\n\n");
  };

  const base = input.baseVersion ? { base: input.baseVersion.slice(0, 200) } : {};
  const withProposed = compose({ v: 1, ...base, proposed: toLf(input.proposed) });
  if (withProposed.length <= MAX_SUGGESTION_TEXT) {
    return withProposed;
  }
  const withoutProposed = compose({ v: 1, ...base });
  if (withoutProposed.length <= MAX_SUGGESTION_TEXT) {
    return withoutProposed;
  }
  throw new SuggestionError(
    `This change is too large to suggest in a comment (${Math.ceil(withoutProposed.length / 1000)} KB; the limit is ` +
      `${MAX_SUGGESTION_TEXT / 1000} KB). Suggest a smaller change, or edit the page.`
  );
}

/** Reads a suggestion from a comment's text, or undefined when it is not one. */
export function parseSuggestion(text: string): ParsedSuggestion | undefined {
  let meta: SuggestionMeta | undefined;
  for (const match of text.matchAll(SUGGESTION_LINE)) {
    meta = toMeta(decodeBase64UrlJson(match[1])) ?? meta;
  }
  if (!meta) {
    return undefined;
  }
  const normalized = toLf(text);
  const fence = /^(`{3,})diff[ \t]*\n([\s\S]*?)\n\1[ \t]*$/m.exec(normalized);
  if (!fence) {
    return undefined;
  }
  const diff = `${fence[2]}\n`;
  const patch = parseSuggestionDiff(diff);
  if (!patch) {
    return undefined;
  }
  const summaryLine = normalized.split("\n").find((line) => line.trim().length > 0) ?? "";
  const summary = summaryLine.startsWith(SUMMARY_PREFIX) ? summaryLine.slice(SUMMARY_PREFIX.length).trim() : "";
  return { diff, meta, patch, summary };
}

/** Removes the `[pw-suggestion]` line(s) from a comment's text. */
export function stripSuggestionLine(text: string): string {
  return text.replace(SUGGESTION_LINE, "").replace(/\n{3,}/g, "\n\n").trimEnd();
}

/**
 * The changed stretches of a suggestion, before and after, for a side-by-side
 * view: each hunk's old and new lines, hunks separated by a "⋯" line.
 */
export function suggestionExcerpts(patch: StructuredPatch): { readonly before: string; readonly after: string } {
  const before: string[] = [];
  const after: string[] = [];
  patch.hunks.forEach((hunk, index) => {
    if (index > 0) {
      before.push("⋯");
      after.push("⋯");
    }
    for (const line of hunk.lines) {
      const marker = line[0];
      const content = line.slice(1);
      if (marker === " ") {
        before.push(content);
        after.push(content);
      } else if (marker === "-") {
        before.push(content);
      } else if (marker === "+") {
        after.push(content);
      }
    }
  });
  return { before: before.join("\n"), after: after.join("\n") };
}

/**
 * The text of the first passage a change touches, as it reads on the rendered
 * page (Markdown syntax removed), for the suggestion's anchor: the first
 * removed line, or for a pure insertion the line before it (else after it).
 * Undefined when no nearby line has any text.
 */
export function firstChangedPassage(patch: StructuredPatch): string | undefined {
  for (const hunk of patch.hunks) {
    const lines = hunk.lines.filter((line) => !line.startsWith("\\"));
    const firstChange = lines.findIndex((line) => line[0] === "-" || line[0] === "+");
    if (firstChange < 0) {
      continue;
    }
    const candidates: string[] = [];
    for (let i = firstChange; i < lines.length && lines[i][0] !== " "; i += 1) {
      if (lines[i][0] === "-") candidates.push(lines[i].slice(1));
    }
    for (let i = firstChange - 1; i >= 0; i -= 1) {
      if (lines[i][0] === " ") candidates.push(lines[i].slice(1));
    }
    for (let i = firstChange; i < lines.length; i += 1) {
      if (lines[i][0] === " ") candidates.push(lines[i].slice(1));
    }
    for (const candidate of candidates) {
      const text = renderedText(candidate);
      if (text.length >= 3) {
        return text.length > 200 ? text.slice(0, 200).trimEnd() : text;
      }
    }
  }
  return undefined;
}

/** A line of Markdown as roughly the text it renders to. */
export function renderedText(line: string): string {
  return line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+(?:\[[ xX]\]\s+)?)/, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]|[*_](?=[\s).,;:!?]|$)/g, "$1")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1).trimEnd()}…` : line;
}

/** A backtick fence longer than any run of backticks starting a line of the diff. */
function fenceFor(diff: string): string {
  let longest = 0;
  for (const match of diff.matchAll(/^.?(`{3,})/gm)) {
    longest = Math.max(longest, match[1].length);
  }
  return "`".repeat(Math.max(3, longest + 1));
}

function toMeta(value: unknown): SuggestionMeta | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1) {
    return undefined;
  }
  return {
    v: 1,
    ...(typeof record.base === "string" && record.base ? { base: record.base } : {}),
    ...(typeof record.proposed === "string" ? { proposed: record.proposed } : {}),
  };
}
