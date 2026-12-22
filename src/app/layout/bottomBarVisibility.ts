/**
 * Whether the phone's bottom bar is showing, from how the page is scrolled
 * (AB#1979): it gets out of the way while someone reads down the page, and
 * comes back as soon as they scroll up, reach the end, or are near the top.
 *
 * `anchorY` is where the scroll last turned: the bar changes only once the page
 * has moved a clear distance from there, so the small jitters of a finger
 * resting on the glass do not make it flicker.
 */
export interface BottomBarState {
  readonly visible: boolean;
  readonly anchorY: number;
}

export interface ScrollPosition {
  readonly scrollTop: number;
  /** `scrollHeight - clientHeight`: how far the page can scroll at all. */
  readonly maxScrollTop: number;
}

/** Within this distance of the top the bar always shows. */
export const BAR_TOP_ZONE = 48;
/** Scrolling down this far hides it. */
export const BAR_HIDE_DISTANCE = 24;
/** Scrolling up this far brings it back: less than hiding, so it answers quickly. */
export const BAR_SHOW_DISTANCE = 12;

export const INITIAL_BOTTOM_BAR_STATE: BottomBarState = { anchorY: 0, visible: true };

export function nextBottomBarState(state: BottomBarState, { maxScrollTop, scrollTop }: ScrollPosition): BottomBarState {
  if (scrollTop <= BAR_TOP_ZONE || scrollTop >= maxScrollTop - 2) {
    return state.visible && state.anchorY === scrollTop ? state : { anchorY: scrollTop, visible: true };
  }
  if (state.visible) {
    if (scrollTop - state.anchorY > BAR_HIDE_DISTANCE) {
      return { anchorY: scrollTop, visible: false };
    }
    // Moving up while shown: the turn point follows, so the next scroll down
    // is measured from where it started.
    return scrollTop < state.anchorY ? { anchorY: scrollTop, visible: true } : state;
  }
  if (state.anchorY - scrollTop > BAR_SHOW_DISTANCE) {
    return { anchorY: scrollTop, visible: true };
  }
  return scrollTop > state.anchorY ? { anchorY: scrollTop, visible: false } : state;
}
