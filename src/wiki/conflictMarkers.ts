// The conflict markers PowerWiki writes into a page when a save collides with
// someone else's and the two edits touch the same lines.
//
// They follow Git's shape (`<<<<<<<` / `=======` / `>>>>>>>`) so anyone who has
// resolved a merge conflict recognises them, but with labels that say whose
// text is whose in a wiki, not in a branch. Only these labelled markers count:
// a bare `=======` line is a Markdown setext heading underline, and a page may
// legitimately quote Git's own markers in a code block.

export const OURS_MARKER = "<<<<<<< Your changes";
export const SEPARATOR_MARKER = "=======";
export const THEIRS_MARKER = ">>>>>>> Saved by someone else";

/** One conflict block, as 1-based line numbers in the text it was found in. */
export interface ConflictRegion {
  /** The `<<<<<<< Your changes` line. */
  readonly startLine: number;
  /** The `=======` line between the two versions. */
  readonly separatorLine: number;
  /** The `>>>>>>> Saved by someone else` line. */
  readonly endLine: number;
}

function lineIs(line: string, marker: string): boolean {
  return line.replace(/\r$/, "").trimEnd() === marker;
}

/**
 * Finds the complete conflict blocks in a page's text, in order.
 *
 * A block the user has half-resolved (deleted one marker but not the others)
 * is not a complete region and is not reported here; `hasConflictMarkers`
 * still catches the leftover marker so it cannot be saved by accident.
 */
export function findConflictRegions(text: string): ConflictRegion[] {
  const lines = text.split("\n");
  const regions: ConflictRegion[] = [];
  let start: number | undefined;
  let separator: number | undefined;

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (lineIs(line, OURS_MARKER)) {
      start = lineNumber;
      separator = undefined;
    } else if (start !== undefined && separator === undefined && lineIs(line, SEPARATOR_MARKER)) {
      separator = lineNumber;
    } else if (start !== undefined && separator !== undefined && lineIs(line, THEIRS_MARKER)) {
      regions.push({ startLine: start, separatorLine: separator, endLine: lineNumber });
      start = undefined;
      separator = undefined;
    }
  });

  return regions;
}

function countMarkerLines(text: string): number {
  return text.split("\n").filter((line) => lineIs(line, OURS_MARKER) || lineIs(line, THEIRS_MARKER)).length;
}

/** Whether any of PowerWiki's labelled conflict markers is in the text. */
export function hasConflictMarkers(text: string): boolean {
  return countMarkerLines(text) > 0;
}

/**
 * How many unresolved conflicts an edit has, compared with the saved page.
 *
 * Markers the saved page already contains are not conflicts: a page that
 * documents this feature shows them in a code block, and it must stay
 * editable. Anything beyond those is, and blocks saving. A leftover marker
 * from a half-resolved block counts as one.
 */
export function unresolvedConflicts(draft: string, saved: string): number {
  if (countMarkerLines(draft) <= countMarkerLines(saved)) {
    return 0;
  }
  return Math.max(1, findConflictRegions(draft).length - findConflictRegions(saved).length);
}
