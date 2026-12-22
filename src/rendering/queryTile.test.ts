import { describe, expect, it } from "vitest";

import { describeQueryTile, formatTileCount, parseQueryTileArgs, queryTileLevel } from "./queryTile";

const ID = "23e3e0e7-ce7f-4999-b313-2009a368c463";

describe("query tile parameters", () => {
  it("reads title, warn and alert", () => {
    expect(parseQueryTileArgs(ID, 'title="Open bugs" warn=5 alert=10')).toEqual({
      ok: true,
      spec: { queryId: ID, title: "Open bugs", warn: 5, alert: 10 },
    });
  });

  it("needs none of them", () => {
    expect(parseQueryTileArgs(ID, "")).toEqual({ ok: true, spec: { queryId: ID } });
  });

  it.each([
    ["warn=-1", "warn must be a whole number"],
    ["alert=1.5", "alert must be a whole number"],
    ["warn=2000000", "warn must be a whole number from 0 to 1000000"],
    ["warn=3 alert=2", "alert must be at least warn"],
    ["warn=1 warn=2", "given twice"],
    ["size=big", 'Unknown parameter "size"'],
    ["big", 'Unexpected "big"'],
    ['title="open', "missing its closing quote"],
  ])("rejects %s", (text, message) => {
    const result = parseQueryTileArgs(ID, text);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(message);
  });

  it("cleans a title of control characters and long runs", () => {
    const result = parseQueryTileArgs(ID, `title="a\tb   c${"x".repeat(100)}"`);
    expect(result.ok && result.spec.title).toMatch(/^a b cx+…$/);
    expect(result.ok && result.spec.title?.length).toBe(80);
  });
});

describe("query tile thresholds", () => {
  it.each([
    [0, {}, "normal"],
    [4, { warn: 5, alert: 10 }, "normal"],
    [5, { warn: 5, alert: 10 }, "warn"],
    [9, { warn: 5, alert: 10 }, "warn"],
    [10, { warn: 5, alert: 10 }, "alert"],
    [50, { warn: 5 }, "warn"],
    [3, { alert: 3 }, "alert"],
    [0, { warn: 0 }, "warn"],
    [5, { warn: 5, alert: 5 }, "alert"],
  ] as const)("%i with %o is %s", (count, spec, level) => {
    expect(queryTileLevel(count, spec)).toBe(level);
  });

  it("formats the figure and says what it means", () => {
    expect(formatTileCount({ count: 1234 })).toBe("1,234");
    expect(formatTileCount({ count: 20000, truncated: true })).toBe("20,000+");
    expect(describeQueryTile("Open bugs", { count: 1 }, "normal")).toBe("Open bugs: 1 work item. Opens the query in Azure Boards.");
    expect(describeQueryTile("Open bugs", { count: 12 }, "alert")).toBe(
      "Open bugs: 12 work items, at or above the alert threshold. Opens the query in Azure Boards."
    );
  });
});
