import { describe, expect, it } from "vitest";

import {
  countQueryValues,
  describeQueryChart,
  mermaidString,
  parseQueryChartArgs,
  toChartSlices,
  toMermaidChart,
} from "./queryChart";

const QUERY_ID = "9a0fb95d-55b7-4fd3-af6b-30b8921ada61";

describe("parseQueryChartArgs", () => {
  it("defaults to a pie of System.State with 12 slices", () => {
    expect(parseQueryChartArgs(QUERY_ID)).toEqual({
      ok: true,
      spec: { queryId: QUERY_ID, type: "pie", groupBy: "System.State", title: undefined, top: 12 },
    });
  });

  it("reads type, groupBy, a quoted title and top, case-insensitively by name", () => {
    expect(parseQueryChartArgs(`${QUERY_ID} type=bar GROUPBY=System.AssignedTo title="Open bugs by owner" top=5`)).toEqual({
      ok: true,
      spec: { queryId: QUERY_ID, type: "bar", groupBy: "System.AssignedTo", title: "Open bugs by owner", top: 5 },
    });
  });

  it("accepts single quotes and custom fields", () => {
    const result = parseQueryChartArgs(`${QUERY_ID} groupBy=Custom.Team_Name title='Team split'`);
    expect(result).toMatchObject({ ok: true, spec: { groupBy: "Custom.Team_Name", title: "Team split" } });
  });

  it.each([
    ["", "Add the saved query's id"],
    ["type=pie", "Add the saved query's id"],
    [`${QUERY_ID} type=donut`, 'Unknown chart type "donut"'],
    [`${QUERY_ID} colour=red`, 'Unknown parameter "colour"'],
    [`${QUERY_ID} groupBy=State`, '"State" is not a field reference name'],
    [`${QUERY_ID} groupBy=System.State;drop`, "is not a field reference name"],
    [`${QUERY_ID} top=1`, "top must be a whole number from 2 to 50"],
    [`${QUERY_ID} top=51`, "top must be a whole number from 2 to 50"],
    [`${QUERY_ID} top=3.5`, "top must be a whole number"],
    [`${QUERY_ID} title="unterminated`, "missing its closing quote"],
    [`${QUERY_ID} type=pie type=bar`, "given twice"],
    [`${QUERY_ID} stray`, 'Unexpected "stray"'],
    [`${QUERY_ID} top=`, "has no value"],
  ])("reports %j clearly", (args, message) => {
    const result = parseQueryChartArgs(args);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toContain(message);
  });
});

describe("countQueryValues", () => {
  it("counts each value", () => {
    expect([...countQueryValues(["Active", "New", "Active", "Closed"], "System.State")]).toEqual([
      ["Active", 2],
      ["New", 1],
      ["Closed", 1],
    ]);
  });

  it("counts every tag once per item and buckets untagged items", () => {
    const counts = countQueryValues(["ui; api", "api", "", "api;api"], "System.Tags");
    expect(Object.fromEntries(counts)).toEqual({ ui: 1, api: 3, "(no tags)": 1 });
  });

  it("names empty values readably", () => {
    expect(Object.fromEntries(countQueryValues(["", "Ada Lovelace", " "], "System.AssignedTo"))).toEqual({
      Unassigned: 2,
      "Ada Lovelace": 1,
    });
    expect(Object.fromEntries(countQueryValues([""], "Microsoft.VSTS.Common.Priority"))).toEqual({ "(blank)": 1 });
  });
});

describe("toChartSlices", () => {
  it("orders by count, highest first, then by label", () => {
    const counts = new Map([["b", 2], ["c", 5], ["a", 2], ["d", 1]]);
    expect(toChartSlices(counts, 12)).toEqual([
      { label: "c", count: 5 },
      { label: "a", count: 2 },
      { label: "b", count: 2 },
      { label: "d", count: 1 },
    ]);
  });

  it("keeps at most `top` slices, summing the rest into Other", () => {
    const counts = new Map([["a", 9], ["b", 8], ["c", 3], ["d", 2], ["e", 1]]);
    expect(toChartSlices(counts, 3)).toEqual([
      { label: "a", count: 9 },
      { label: "b", count: 8 },
      { label: "Other", count: 6 },
    ]);
  });

  it("does not merge a real value called Other into the bucket", () => {
    const counts = new Map([["Other", 9], ["b", 8], ["c", 3]]);
    expect(toChartSlices(counts, 2)).toEqual([
      { label: "Other", count: 9 },
      { label: "Other values", count: 11 },
    ]);
  });

  it("is empty for no items", () => {
    expect(toChartSlices(new Map(), 12)).toEqual([]);
  });
});

describe("toMermaidChart", () => {
  const slices = [
    { label: "Active", count: 3 },
    { label: "New", count: 1 },
  ];

  it("writes a pie with values shown", () => {
    expect(toMermaidChart("pie", slices, "By state")).toBe(
      ['pie showData', "    title By state", '    "Active" : 3', '    "New" : 1'].join("\n")
    );
  });

  it("writes a bar chart scaled to the largest count", () => {
    expect(toMermaidChart("bar", slices)).toBe(
      [
        "xychart-beta",
        '    x-axis ["Active", "New"]',
        '    y-axis "Work items" 0 --> 3',
        "    bar [3, 1]",
      ].join("\n")
    );
  });

  it("keeps hostile labels inside their quotes and on one line", () => {
    const source = toMermaidChart("pie", [{ label: 'Evil" : 1\n    "x', count: 2 }], "a\ntitle\nb");
    expect(source.split("\n")).toHaveLength(3);
    expect(source).toContain(`"Evil' : 1 'x" : 2`);
    expect(source).toContain("title a title b");
  });
});

describe("mermaidString", () => {
  it("neutralises quotes, entity codes, comment markers, backticks and brackets", () => {
    expect(mermaidString('say "hi" #quot; %% `x` [y] {z}')).toBe("say 'hi' ＃quot; % % 'x' (y) (z)");
  });

  it("leaves an ordinary hash alone", () => {
    expect(mermaidString("Bug #12")).toBe("Bug #12");
  });

  it("clips long labels", () => {
    const label = mermaidString("x".repeat(100));
    expect(label).toHaveLength(60);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("describeQueryChart", () => {
  const spec = { queryId: QUERY_ID, type: "pie" as const, groupBy: "System.Tags", top: 12 };

  it("explains tags, tree queries and a truncated result", () => {
    const text = describeQueryChart(spec, { values: ["a", "b"], queryKind: "tree", truncated: true });
    expect(text).toContain("2 work items by System.Tags.");
    expect(text).toContain("counts once for each tag");
    expect(text).toContain("tree query");
    expect(text).toContain("only the first ones");
  });
});
