import { describe, expect, it } from "vitest";

import {
  BAR_HIDE_DISTANCE,
  BAR_SHOW_DISTANCE,
  BAR_TOP_ZONE,
  INITIAL_BOTTOM_BAR_STATE,
  nextBottomBarState,
  type BottomBarState
} from "./bottomBarVisibility";

const MAX = 5000;

function scrollThrough(positions: readonly number[], start: BottomBarState = INITIAL_BOTTOM_BAR_STATE): BottomBarState {
  return positions.reduce((state, scrollTop) => nextBottomBarState(state, { maxScrollTop: MAX, scrollTop }), start);
}

describe("the bottom bar's show and hide", () => {
  it("hides once the page has scrolled down clearly", () => {
    const shown = { anchorY: 100, visible: true };
    expect(scrollThrough([110], shown).visible).toBe(true);
    expect(scrollThrough([100 + BAR_HIDE_DISTANCE + 1], shown).visible).toBe(false);
  });

  it("ignores small jitters in either direction", () => {
    const hidden = scrollThrough([100, 400]);
    expect(hidden.visible).toBe(false);
    expect(scrollThrough([400 - BAR_SHOW_DISTANCE + 2, 402, 395], hidden).visible).toBe(false);
  });

  it("comes back on a scroll up, measured from where the scroll turned", () => {
    const hidden = scrollThrough([100, 400, 900]);
    expect(hidden).toEqual({ anchorY: 900, visible: false });
    expect(scrollThrough([900 - BAR_SHOW_DISTANCE - 1], hidden).visible).toBe(true);
  });

  it("always shows near the top and at the end of the page", () => {
    const hidden = scrollThrough([100, 400]);
    expect(scrollThrough([BAR_TOP_ZONE], hidden).visible).toBe(true);
    expect(nextBottomBarState(hidden, { maxScrollTop: 600, scrollTop: 599 }).visible).toBe(true);
  });

  it("a page too short to scroll keeps the bar", () => {
    expect(nextBottomBarState(INITIAL_BOTTOM_BAR_STATE, { maxScrollTop: 0, scrollTop: 0 }).visible).toBe(true);
  });

  it("hides again after coming back, from the new turning point", () => {
    const shown = scrollThrough([100, 400, 380, 300]);
    expect(shown.visible).toBe(true);
    expect(scrollThrough([300 + BAR_HIDE_DISTANCE + 1], shown).visible).toBe(false);
  });
});
