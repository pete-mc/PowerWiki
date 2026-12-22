import { describe, expect, it } from "vitest";

import { pinchView } from "./ZoomPanOverlay";

const centre = { x: 200, y: 400 };

describe("pinchView", () => {
  it("scales with the distance between the fingers", () => {
    const start = { a: { x: 150, y: 400 }, b: { x: 250, y: 400 }, scale: 1, offset: { x: 0, y: 0 } };
    const view = pinchView(start, { x: 100, y: 400 }, { x: 300, y: 400 }, centre);
    expect(view.scale).toBe(2);
    // Pinched about the centre: nothing moves.
    expect(view.offset).toEqual({ x: 0, y: 0 });
  });

  it("keeps the point under the fingers under them", () => {
    const start = { a: { x: 290, y: 400 }, b: { x: 310, y: 400 }, scale: 1, offset: { x: 0, y: 0 } };
    const view = pinchView(start, { x: 280, y: 400 }, { x: 320, y: 400 }, centre);
    expect(view.scale).toBe(2);
    // The content point at x = 300 (100 right of centre) is drawn 200 right at
    // scale 2, so the view shifts 100 left to keep it at x = 300.
    expect(view.offset.x).toBeCloseTo(-100);
    expect(view.offset.y).toBeCloseTo(0);
  });

  it("pans when both fingers move together", () => {
    const start = { a: { x: 150, y: 400 }, b: { x: 250, y: 400 }, scale: 1.5, offset: { x: 10, y: 20 } };
    const view = pinchView(start, { x: 170, y: 430 }, { x: 270, y: 430 }, centre);
    expect(view.scale).toBe(1.5);
    expect(view.offset).toEqual({ x: 30, y: 50 });
  });

  it("stays within the zoom limits", () => {
    const start = { a: { x: 199, y: 400 }, b: { x: 201, y: 400 }, scale: 1, offset: { x: 0, y: 0 } };
    expect(pinchView(start, { x: 0, y: 400 }, { x: 400, y: 400 }, centre).scale).toBe(8);
  });
});
