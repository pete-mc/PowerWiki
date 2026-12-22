import { describe, expect, it } from "vitest";

import { findConflictRegions, hasConflictMarkers, unresolvedConflicts } from "./conflictMarkers";
import { threeWayMerge } from "./threeWayMerge";

const lines = (...values: string[]) => values.map((value) => `${value}\n`).join("");

describe("threeWayMerge", () => {
  it("combines edits to different lines", () => {
    const base = lines("# Title", "one", "two", "three", "four");
    const ours = lines("# Title", "ONE", "two", "three", "four");
    const theirs = lines("# Title", "one", "two", "three", "FOUR");

    expect(threeWayMerge(base, ours, theirs)).toEqual({
      text: lines("# Title", "ONE", "two", "three", "FOUR"),
      conflicts: 0,
    });
  });

  it("treats the same edit on both sides as one change, not a conflict", () => {
    const base = lines("a", "b", "c");
    const both = lines("a", "B", "c");

    expect(threeWayMerge(base, both, both)).toEqual({ text: both, conflicts: 0 });
  });

  it("keeps their change when the edit left everything as it was", () => {
    const base = lines("a", "b");
    const theirs = lines("a", "b", "c");

    expect(threeWayMerge(base, base, theirs)).toEqual({ text: theirs, conflicts: 0 });
  });

  it("writes conflict markers when both sides changed the same line", () => {
    const base = lines("a", "b", "c");
    const ours = lines("a", "mine", "c");
    const theirs = lines("a", "theirs", "c");

    const result = threeWayMerge(base, ours, theirs);

    expect(result.conflicts).toBe(1);
    expect(result.text).toBe(
      lines("a", "<<<<<<< Your changes", "mine", "=======", "theirs", ">>>>>>> Saved by someone else", "c")
    );
  });

  it("keeps clean edits elsewhere alongside a conflict", () => {
    const base = lines("a", "b", "c", "d", "e");
    const ours = lines("A", "b", "mine", "d", "e");
    const theirs = lines("a", "b", "theirs", "d", "E");

    const result = threeWayMerge(base, ours, theirs);

    expect(result.conflicts).toBe(1);
    expect(result.text).toBe(
      lines("A", "b", "<<<<<<< Your changes", "mine", "=======", "theirs", ">>>>>>> Saved by someone else", "d", "E")
    );
  });

  it("treats edits to adjacent lines as a conflict, as Git does", () => {
    const result = threeWayMerge(lines("a", "b", "c"), lines("a", "B", "c"), lines("a", "b", "C"));
    expect(result.conflicts).toBe(1);
  });

  it("counts each conflicting block", () => {
    const base = lines("a", "b", "c", "d", "e");
    const ours = lines("A1", "b", "c", "d", "E1");
    const theirs = lines("A2", "b", "c", "d", "E2");

    const result = threeWayMerge(base, ours, theirs);

    expect(result.conflicts).toBe(2);
    expect(findConflictRegions(result.text)).toHaveLength(2);
  });

  it("merges insertions at the start and the end", () => {
    const base = lines("middle");
    const ours = lines("top", "middle");
    const theirs = lines("middle", "bottom");

    expect(threeWayMerge(base, ours, theirs)).toEqual({ text: lines("top", "middle", "bottom"), conflicts: 0 });
  });

  it("conflicts when both sides insert different text at the same place", () => {
    const base = lines("middle");
    const ours = lines("middle", "mine");
    const theirs = lines("middle", "theirs");

    expect(threeWayMerge(base, ours, theirs).conflicts).toBe(1);
  });

  it("does not conflict because one side uses CRLF and the other LF", () => {
    const base = "a\r\nb\r\nc\r\nd\r\n";
    const ours = "a\nB\nc\nd\n";
    const theirs = "a\r\nb\r\nc\r\nD\r\n";

    expect(threeWayMerge(base, ours, theirs)).toEqual({ text: "a\r\nB\r\nc\r\nD\r\n", conflicts: 0 });
  });

  it("writes the stored version's line ending", () => {
    const base = "a\nb\n";
    const ours = "A\nb\n";
    const theirs = "a\r\nb\r\n";

    expect(threeWayMerge(base, ours, theirs).text).toBe("A\r\nb\r\n");
  });

  it("merges a trailing newline added on one side with an edit to the last line", () => {
    const base = "a\nb";
    const ours = "a\nb\n";
    const theirs = "a\nB";

    expect(threeWayMerge(base, ours, theirs)).toEqual({ text: "a\nB\n", conflicts: 0 });
  });

  it("merges a trailing newline removed on one side with an edit elsewhere", () => {
    const base = "a\nb\n";
    const ours = "A\nb\n";
    const theirs = "a\nb";

    expect(threeWayMerge(base, ours, theirs)).toEqual({ text: "A\nb", conflicts: 0 });
  });

  it("ends the page with a newline after a final conflict block", () => {
    const result = threeWayMerge("a", "mine", "theirs");

    expect(result.text.endsWith(">>>>>>> Saved by someone else\n")).toBe(true);
  });

  it("merges from an empty base", () => {
    expect(threeWayMerge("", "same\n", "same\n")).toEqual({ text: "same\n", conflicts: 0 });
    expect(threeWayMerge("", "", "theirs\n")).toEqual({ text: "theirs\n", conflicts: 0 });
    expect(threeWayMerge("", "mine\n", "")).toEqual({ text: "mine\n", conflicts: 0 });

    const both = threeWayMerge("", "mine\n", "theirs\n");
    expect(both.conflicts).toBe(1);
    expect(both.text).toBe(lines("<<<<<<< Your changes", "mine", "=======", "theirs", ">>>>>>> Saved by someone else"));
  });

  it("keeps a deletion on one side and an edit elsewhere on the other", () => {
    const base = lines("a", "b", "c", "d");
    const ours = lines("a", "c", "d");
    const theirs = lines("a", "b", "c", "D");

    expect(threeWayMerge(base, ours, theirs)).toEqual({ text: lines("a", "c", "D"), conflicts: 0 });
  });

  it("conflicts when one side deletes a line the other edited", () => {
    const base = lines("a", "b", "c");
    const ours = lines("a", "c");
    const theirs = lines("a", "B", "c");

    const result = threeWayMerge(base, ours, theirs);
    expect(result.conflicts).toBe(1);
    expect(result.text).toBe(lines("a", "<<<<<<< Your changes", "=======", "B", ">>>>>>> Saved by someone else", "c"));
  });

  it("returns an empty page when everything was deleted on both sides", () => {
    expect(threeWayMerge("a\n", "", "")).toEqual({ text: "", conflicts: 0 });
  });
});

describe("conflict markers", () => {
  const conflicted = lines("a", "<<<<<<< Your changes", "mine", "=======", "theirs", ">>>>>>> Saved by someone else", "b");

  it("finds a complete block by line number", () => {
    expect(findConflictRegions(conflicted)).toEqual([{ startLine: 2, separatorLine: 4, endLine: 6 }]);
    expect(hasConflictMarkers(conflicted)).toBe(true);
  });

  it("finds blocks in CRLF text", () => {
    expect(findConflictRegions(conflicted.replace(/\n/g, "\r\n"))).toHaveLength(1);
  });

  it("still reports a leftover marker from a half-resolved block", () => {
    const halfResolved = lines("a", "mine", "=======", "theirs", ">>>>>>> Saved by someone else");
    expect(findConflictRegions(halfResolved)).toEqual([]);
    expect(hasConflictMarkers(halfResolved)).toBe(true);
  });

  it("ignores a setext heading underline and Git's own unlabelled markers", () => {
    const page = lines("Heading", "=======", "", "```", "<<<<<<< HEAD", "=======", ">>>>>>> main", "```");
    expect(findConflictRegions(page)).toEqual([]);
    expect(hasConflictMarkers(page)).toBe(false);
  });

  it("counts only the markers the saved page does not already have", () => {
    const documented = lines("```text", "<<<<<<< Your changes", "=======", ">>>>>>> Saved by someone else", "```");
    expect(unresolvedConflicts(documented, documented)).toBe(0);
    expect(unresolvedConflicts(`${documented}edited\n`, documented)).toBe(0);
    expect(unresolvedConflicts(`${documented}${conflicted}`, documented)).toBe(1);
    expect(unresolvedConflicts(conflicted, "a\nb\n")).toBe(1);
    expect(unresolvedConflicts("mine\n>>>>>>> Saved by someone else\n", "a\n")).toBe(1);
    expect(unresolvedConflicts("resolved\n", "a\n")).toBe(0);
  });
});
