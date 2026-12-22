import { describe, expect, it } from "vitest";

import { sectionEditingAvailable } from "./sectionEditAvailability";

describe("sectionEditingAvailable", () => {
  it("offers section editing on a phone, on a touch screen at medium width, and never wide", () => {
    expect(sectionEditingAvailable("narrow", false)).toBe(true);
    expect(sectionEditingAvailable("narrow", true)).toBe(true);
    expect(sectionEditingAvailable("medium", true)).toBe(true);
    expect(sectionEditingAvailable("medium", false)).toBe(false);
    expect(sectionEditingAvailable("wide", true)).toBe(false);
  });
});
