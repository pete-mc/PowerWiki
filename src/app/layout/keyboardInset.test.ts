import { describe, expect, it } from "vitest";

import { keyboardInset } from "./keyboardInset";

describe("keyboardInset", () => {
  it("is the height a keyboard laid over the page hides", () => {
    expect(keyboardInset(844, { height: 508, offsetTop: 0 })).toBe(336);
  });

  it("takes away how far the visual viewport has scrolled down", () => {
    expect(keyboardInset(844, { height: 508, offsetTop: 100 })).toBe(236);
  });

  it("is 0 with no keyboard, or one that resized the frame instead", () => {
    expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(508, { height: 508, offsetTop: 0 })).toBe(0);
  });

  it("is never negative, and 0 where there is nothing to measure", () => {
    expect(keyboardInset(500, { height: 600, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(844, undefined)).toBe(0);
    expect(keyboardInset(0, { height: 0, offsetTop: 0 })).toBe(0);
  });

  it("rounds away a fraction of a pixel", () => {
    expect(keyboardInset(844, { height: 843.6, offsetTop: 0 })).toBe(0);
  });

  it("counts only what lies below a scrolled visual viewport, and nothing when it is taller", () => {
    expect(keyboardInset(844, { height: 500, offsetTop: 0 })).toBe(344);
    expect(keyboardInset(844, { height: 500, offsetTop: 100 })).toBe(244);
    expect(keyboardInset(844, { height: 900, offsetTop: 0 })).toBe(0);
  });
});
