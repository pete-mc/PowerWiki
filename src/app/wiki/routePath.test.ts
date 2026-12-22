// How page paths are written into and read out of a route hash.

import { describe, expect, it } from "vitest";

import { decodeRoutePath, encodeRoutePath } from "./routePath";
import { pagePathCandidates } from "./WikiBrowser";

describe("a page path in a route hash", () => {
  it.each([
    "/C++ tips",
    "/Guides/Getting Started",
    "/Q&A",
    "/C# notes",
    "/100% done",
    "/Ünïcödé/日本語",
    "/Well-known names",
    "/a?b=c",
    "/Home",
  ])("round-trips %s", (pagePath) => {
    const hash = encodeRoutePath(pagePath);

    expect(decodeRoutePath(hash)).toBe(pagePath);
  });

  it("escapes a plus, which the host would otherwise read as a space", () => {
    expect(encodeRoutePath("/C++ tips")).toBe("/C%2B%2B%20tips");
  });

  it("escapes what would end the route or start an anchor early", () => {
    expect(encodeRoutePath("/Q&A#1?x")).toBe("/Q%26A%231%3Fx");
  });

  it("keeps slashes and hyphens readable", () => {
    expect(encodeRoutePath("/Guides/Well-known")).toBe("/Guides/Well-known");
  });

  it("adds the leading slash", () => {
    expect(encodeRoutePath("Guides")).toBe("/Guides");
  });

  it("keeps a hand-written %2D escaped, so the file-name reading can still see it", () => {
    const decoded = decodeRoutePath("/List-%2D-Firewall-rules");

    expect(decoded).toBe("/List-%2D-Firewall-rules");
    expect(pagePathCandidates(decoded)).toContain("/List - Firewall rules");
  });

  it("still decodes an escaped escape once, as a preview link writes it", () => {
    expect(decodeRoutePath("/List-%252D-Firewall-rules")).toBe("/List-%2D-Firewall-rules");
  });

  it("leaves a malformed escape as it is", () => {
    expect(decodeRoutePath("/50%")).toBe("/50%");
  });
});
