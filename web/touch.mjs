// Touch scrolling. ghostty-web 0.4.0 scrolls only on the wheel, and focuses
// its keyboard on every touch, so a finger dragged over a pane does nothing but
// raise the phone's keyboard. A drag becomes wheel deltas instead; a tap still
// focuses. No DOM, so a check can drive it.
//
// TODO: momentum after a flick, as native scrolling has.

export const TouchGesture = Object.freeze({ TAP: 'tap', SCROLL: 'scroll' });

// How far a finger may wander and still be tapping, as browsers allow for.
export const TAP_SLOP_PX = 10;

/**
 * Follows one finger's vertical position through a touch.
 *
 * @returns {{
 *   start: (y: number) => void,
 *   move: (y: number) => number,
 *   end: () => string,
 * }} move returns a wheel deltaY in pixels (positive scrolls down), 0 while
 *   the touch is still a tap; end returns the TouchGesture it was.
 */
export const createTouchScroller = () => {
  let lastY = 0;
  let startY = 0;
  let gesture = TouchGesture.TAP;

  return {
    start(y) {
      startY = lastY = y;
      gesture = TouchGesture.TAP;
    },

    move(y) {
      if (gesture === TouchGesture.TAP && Math.abs(y - startY) <= TAP_SLOP_PX) return 0;

      gesture = TouchGesture.SCROLL;
      // The page follows the finger: a finger moving down shows what is above.
      const delta = lastY - y;
      lastY = y;
      return delta;
    },

    end: () => gesture,
  };
};
