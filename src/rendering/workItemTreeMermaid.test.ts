import mermaid from "mermaid";
import { beforeAll, describe, expect, it } from "vitest";

import { toWorkItemTreeDiagram, type WorkItemTreeData } from "./workItemTree";

// The generated source goes through the real Mermaid parser and renderer, so a
// Mermaid upgrade that changes the flowchart grammar, the label escaping or
// the node markup the click wiring relies on fails here rather than on a page.
const HOSTILE: WorkItemTreeData = {
  rootId: 1,
  project: "PowerWiki",
  links: [
    { parent: 1, child: 2 },
    { parent: 1, child: 3 },
    { parent: 2, child: 4 },
  ],
  items: [
    { id: 1, type: "Epic", title: 'Quote " : 9 --> x; end', state: "Active", category: "InProgress", color: "007acc" },
    { id: 2, type: 'Feature"]', title: "New\nline <b>bold</b> <script>x</script>", state: "New", category: "Proposed" },
    { id: 3, type: "Bug", title: "#quot; entity %% comment `tick` {brace} [bracket] class wi1 x", state: "Done", category: "Completed", color: "339933", project: "Other; project" },
    { id: 4, type: "Task", title: "Ünïcode ✓ & ampersand", state: "Removed", category: "Removed", color: "ffffff" },
  ],
};

describe("generated work item tree source", () => {
  beforeAll(() => {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", flowchart: { layout: "dagre" } });
  });

  it("parses with hostile titles", async () => {
    const { source } = toWorkItemTreeDiagram({ rootId: 1, depth: 2, types: [], hideDone: false }, HOSTILE);
    await expect(mermaid.parse(source)).resolves.toBeTruthy();
  });

  it("renders one node per work item, with the work item in data-id and titles shown as written", async () => {
    const { source } = toWorkItemTreeDiagram({ rootId: 1, depth: 2, types: [], hideDone: false }, HOSTILE);
    const { svg } = await mermaid.render("tree-test", source);
    const host = document.createElement("div");
    host.innerHTML = svg;

    const nodes = Array.from(host.querySelectorAll("g.node"));
    expect(nodes.map((node) => node.getAttribute("data-id"))).toEqual(["wi1", "wi2", "wi3", "wi4"]);
    expect(host.querySelector("script, b")).toBeNull();
    expect(host.querySelector('g[data-id="wi2"]')?.textContent).toContain("<b>bold</b>");
    // Wrapped lines are separate <tspan>s, so compare without spaces.
    expect(host.querySelector('g[data-id="wi3"]')?.textContent?.replace(/\s/g, "")).toContain("Bug#3·Other;project");
    expect(host.querySelector('g[data-id="wi1"]')?.getAttribute("class")).toContain("pwInProgress");
  });

  it("renders the '+N more' node", async () => {
    const data: WorkItemTreeData = {
      rootId: 1,
      links: Array.from({ length: 30 }, (_, index) => ({ parent: 1, child: index + 2 })),
      items: Array.from({ length: 31 }, (_, index) => ({ id: index + 1, type: "Issue", title: `Item ${index + 1}` })),
    };
    const { source } = toWorkItemTreeDiagram({ rootId: 1, depth: 1, types: [], hideDone: false }, data);
    const { svg } = await mermaid.render("tree-more", source);
    expect(svg).toContain('data-id="more1"');
    expect(svg).toContain("+5 more");
  });

  it("would catch an unescaped label", async () => {
    await expect(mermaid.parse('flowchart TB\n    wi1["a"b"]')).rejects.toThrow();
  });
});
