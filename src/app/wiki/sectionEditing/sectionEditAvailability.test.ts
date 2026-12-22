import { describe, expect, it } from "vitest";

import { sectionEditingAvailable } from "./sectionEditAvailability";
import { keyboardInset } from "./useKeyboardInset";

describe("sectionEditingAvailable", () => {
  it("offers section editing on a phone, on a touch screen at medium width, and never wide", () => {
    expect(sectionEditingAvailable("narrow", false)).toBe(true);
    expect(sectionEditingAvailable("narrow", true)).toBe(true);
    expect(sectionEditingAvailable("medium", true)).toBe(true);
    expect(sectionEditingAvailable("medium", false)).toBe(false);
    expect(sectionEditingAvailable("wide", true)).toBe(false);
  });
});

describe("keyboardInset", () => {
  it("is the height the keyboard covers at the bottom of the layout viewport", () => {
    expect(keyboardInset(844, 500, 0)).toBe(344);
    // Scrolled within the visual viewport: only what is below it counts.
    expect(keyboardInset(844, 500, 100)).toBe(244);
  });

  it("is zero when nothing covers the bottom", () => {
    expect(keyboardInset(844, 844, 0)).toBe(0);
    expect(keyboardInset(844, 900, 0)).toBe(0);
  });
});
