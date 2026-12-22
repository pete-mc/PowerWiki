import { describe, expect, it } from "vitest";

import { breadcrumbForPath, collapseBreadcrumb } from "./breadcrumb";

describe("breadcrumbForPath", () => {
  it("walks from the top of the wiki down to the page", () => {
    expect(breadcrumbForPath("/Guides/Diagrams/Flow charts")).toEqual([
      { path: "/Guides", title: "Guides" },
      { path: "/Guides/Diagrams", title: "Diagrams" },
      { path: "/Guides/Diagrams/Flow charts", title: "Flow charts" }
    ]);
  });

  it("is empty for the root and tolerant of slashes", () => {
    expect(breadcrumbForPath("/")).toEqual([]);
    expect(breadcrumbForPath("Home/")).toEqual([{ path: "/Home", title: "Home" }]);
  });
});

describe("collapseBreadcrumb", () => {
  const titles = (path: string) =>
    collapseBreadcrumb(breadcrumbForPath(path)).map((item) => (item.kind === "crumb" ? item.title : "…"));

  it("keeps a short trail whole", () => {
    expect(titles("/A/B")).toEqual(["A", "B"]);
    expect(titles("/Guides/Diagrams/Flow")).toEqual(["Guides", "Diagrams", "Flow"]);
  });

  it("collapses a deep trail to … / parent / page", () => {
    expect(titles("/A/B/C/D/E")).toEqual(["…", "D", "E"]);
  });

  it("collapses three steps whose titles are too long for one line", () => {
    expect(titles("/Engineering handbook/Architecture decisions/Messaging and queues")).toEqual([
      "…",
      "Architecture decisions",
      "Messaging and queues"
    ]);
  });

  it("keeps what it hid, in order, for the … to show", () => {
    const [first] = collapseBreadcrumb(breadcrumbForPath("/A/B/C/D"));
    expect(first).toEqual({
      hidden: [
        { path: "/A", title: "A" },
        { path: "/A/B", title: "B" }
      ],
      kind: "ellipsis"
    });
  });
});
