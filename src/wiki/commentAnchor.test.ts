import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";

import {
  MAX_CONTEXT,
  MAX_EXACT,
  composeAnchoredCommentText,
  decodeCommentAnchor,
  encodeCommentAnchor,
  parseCommentText,
  stripCommentAnchorLine,
  type CommentAnchor,
} from "./commentAnchor";

const ANCHOR: CommentAnchor = {
  v: 1,
  exact: "the deployment runs nightly",
  prefix: "In production, ",
  suffix: " at 02:00 UTC.",
  heading: "release-process",
  commit: "3f2a9c1e",
};

describe("comment anchor encoding", () => {
  it("round-trips through base64url without padding or unsafe characters", () => {
    const encoded = encodeCommentAnchor(ANCHOR);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCommentAnchor(encoded)).toEqual(ANCHOR);
  });

  it("keeps non-ASCII text intact", () => {
    const anchor: CommentAnchor = { v: 1, exact: "Grüße — naïve café 🚀", heading: "überblick" };
    expect(decodeCommentAnchor(encodeCommentAnchor(anchor))).toEqual(anchor);
  });

  it("caps the quote and the context so the anchor stays small", () => {
    const long = "x".repeat(MAX_EXACT + 500);
    const decoded = decodeCommentAnchor(
      encodeCommentAnchor({ v: 1, exact: long, prefix: "p".repeat(100), suffix: "s".repeat(100) })
    );
    expect(decoded?.exact).toHaveLength(MAX_EXACT);
    expect(decoded?.prefix).toHaveLength(MAX_CONTEXT);
    expect(decoded?.suffix).toHaveLength(MAX_CONTEXT);
  });

  it("rejects what is not a version-1 anchor", () => {
    const encode = (value: unknown) =>
      btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(decodeCommentAnchor("not base64 at all!")).toBeUndefined();
    expect(decodeCommentAnchor(encode({ v: 2, exact: "x" }))).toBeUndefined();
    expect(decodeCommentAnchor(encode({ v: 1 }))).toBeUndefined();
    expect(decodeCommentAnchor(encode({ v: 1, exact: "" }))).toBeUndefined();
    expect(decodeCommentAnchor(encode({ v: 1, exact: "", block: 12 }))).toEqual({ v: 1, exact: "", block: 12 });
  });
});

describe("anchored comment text", () => {
  const stored = composeAnchoredCommentText(ANCHOR, "Is this still true?");

  it("is quote, body and a reference definition, separated by blank lines", () => {
    const lines = stored.split("\n");
    expect(lines[0]).toBe("> the deployment runs nightly");
    expect(lines[2]).toBe("Is this still true?");
    expect(lines[4]).toMatch(/^\[pw-anchor\]: # "[A-Za-z0-9_-]+"$/);
  });

  it("renders as Markdown with the anchor line invisible", () => {
    const html = new MarkdownIt().render(stored);
    expect(html).toContain("<blockquote>");
    expect(html).toContain("Is this still true?");
    expect(html).not.toContain("pw-anchor");
    expect(html).not.toMatch(/<a /);
  });

  it("parses back into the anchor and the body alone", () => {
    expect(parseCommentText(stored)).toEqual({ anchor: ANCHOR, body: "Is this still true?" });
  });

  it("labels a diagram anchor, which has no text of its own", () => {
    const text = composeAnchoredCommentText({ v: 1, exact: "", block: 14 }, "Arrow is backwards", "Diagram");
    expect(text.startsWith("> Diagram\n\n")).toBe(true);
    expect(parseCommentText(text).anchor?.block).toBe(14);
  });

  it("truncates a long quote in the readable part only", () => {
    const anchor: CommentAnchor = { v: 1, exact: "word ".repeat(200).trim() };
    const text = composeAnchoredCommentText(anchor, "Long");
    expect(text.split("\n")[0].length).toBeLessThan(300);
    expect(parseCommentText(text).anchor?.exact).toBe(anchor.exact);
  });

  it("leaves an ordinary comment alone, blockquotes included", () => {
    const plain = "> quoting someone\n\nI agree.";
    expect(parseCommentText(plain)).toEqual({ anchor: undefined, body: plain });
  });

  it("does not take a mention of [pw-anchor] in the body for the anchor line", () => {
    const text = "The [pw-anchor] line is how this works.";
    expect(stripCommentAnchorLine(text)).toBe(text);
  });

  it("strips an anchor line even when its payload does not decode", () => {
    expect(parseCommentText('Body\n\n[pw-anchor]: # "AAAA"')).toEqual({ anchor: undefined, body: "Body" });
  });
});
