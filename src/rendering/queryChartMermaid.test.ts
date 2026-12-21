import mermaid from "mermaid";
import { describe, expect, it } from "vitest";

import { toChartSlices, toMermaidChart } from "./queryChart";

// The generated source goes through the real Mermaid parser, so a Mermaid
// upgrade that changes the pie or xychart grammar fails here rather than on a
// reader's page.
describe("generated query chart source parses in Mermaid", () => {
  const hostile = new Map([
    ['Quote " : 9', 3],
    ["New\nline", 2],
    ["#quot; entity", 2],
    ["%% comment", 1],
    ["[bracket] {brace}", 1],
    ["`tick`; semi", 1],
    ["Ünïcode ✓", 1],
    ["Bug #12", 1],
  ]);
  const slices = toChartSlices(hostile, 12);

  it.each(["pie", "bar"] as const)("%s", async (type) => {
    const source = toMermaidChart(type, slices, 'A "title"; with #35; %% oddities');
    await expect(mermaid.parse(source)).resolves.toBeTruthy();
  });

  it("would catch an unescaped label", async () => {
    await expect(mermaid.parse('pie showData\n    "a"b" : 1')).rejects.toThrow();
  });
});
