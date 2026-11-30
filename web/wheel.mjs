// Where the mouse wheel goes, and how many steps it moves. No DOM, so a check
// can drive it.
//
// A program that asked for mouse reports gets the wheel as Rex wheel events,
// which the server turns into one report each. A full-screen program without
// them gets arrow keys, as terminals do with alternate scroll (mode 1007): Rex
// itself sends such a program nothing. Anything else is scrollback, which
// ghostty-web scrolls on the page.

export const WheelRoute = Object.freeze({
  REPORT: 'report', // block.event wheel, one per step
  ARROWS: 'arrows', // client.key arrow_up / arrow_down, one per step
  SCROLL: 'scroll', // leave it to ghostty-web's own scrollback
});

// WheelEvent.deltaMode, and the names Rex's wheel payload takes.
export const DeltaMode = Object.freeze({ PIXEL: 'pixel', LINE: 'line', PAGE: 'page' });
const DOM_DELTA_MODES = [DeltaMode.PIXEL, DeltaMode.LINE, DeltaMode.PAGE];
export const deltaModeOf = (event) => DOM_DELTA_MODES[event.deltaMode] ?? DeltaMode.PIXEL;

// A flick of a fast wheel can report a page or more; a program flooded with
// that many reports lags behind the wheel.
export const MAX_STEPS_PER_EVENT = 5;

// Pixel deltas summed in floating point fall a hair short of whole lines (ten
// 0.1s make 0.9999999999999999); count those as reached.
const WHOLE_LINE_TOLERANCE = 1e-9;

// DEC private modes the route depends on.
export const MOUSE_REPORTING_MODES = [9, 1000, 1002, 1003];
export const ALTERNATE_SCREEN_MODES = [47, 1047, 1049];
export const ALTERNATE_SCROLL_MODE = 1007;

export const wheelRoute = ({ mouseReporting, alternateScreen, alternateScroll }) => {
  if (mouseReporting) return WheelRoute.REPORT;
  if (alternateScreen && alternateScroll) return WheelRoute.ARROWS;
  return WheelRoute.SCROLL;
};

/**
 * Turns wheel deltas into whole steps of one line each. Pixels carry over
 * between events, so a trackpad's small deltas add up; turning back drops what
 * was left over the other way.
 *
 * @returns {(delta: number, mode: string, cellHeightPx: number, rows: number) => number}
 *   Signed steps: negative is up.
 */
export const createWheelStepper = () => {
  let carried = 0;

  return (delta, mode, cellHeightPx, rows) => {
    const lines = mode === DeltaMode.LINE ? delta : mode === DeltaMode.PAGE ? delta * rows : delta / cellHeightPx;
    // A sideways trackpad scroll reports no vertical delta; it must not drop
    // what the vertical scroll carried so far.
    if (lines === 0) return 0;
    if (Math.sign(lines) !== Math.sign(carried)) carried = 0;

    const total = carried + lines;
    const steps = Math.trunc(total + Math.sign(total) * WHOLE_LINE_TOLERANCE) || 0; // no -0
    carried = total - steps;

    if (Math.abs(steps) <= MAX_STEPS_PER_EVENT) return steps;
    carried = 0;
    return Math.sign(steps) * MAX_STEPS_PER_EVENT;
  };
};

// The cell under the pointer, counted from 0 at the top left. The padding past
// the last column or row counts as that column or row.
export const cellAt = (offsetX, offsetY, cellWidthPx, cellHeightPx, cols, rows) => ({
  x: Math.min(cols - 1, Math.max(0, Math.floor(offsetX / cellWidthPx))),
  y: Math.min(rows - 1, Math.max(0, Math.floor(offsetY / cellHeightPx))),
});

// One step of a block.event wheel payload. Shape from Rex's input.WheelEvent;
// llms.txt does not document it.
export const wheelPayload = ({ x, y }, direction, mods) => ({
  x,
  y,
  delta_x: 0,
  delta_y: direction,
  delta_mode: DeltaMode.LINE,
  mods,
});

// One step as the arrow key a client.key carries.
export const arrowKey = (direction) => ({
  key: direction < 0 ? 'arrow_up' : 'arrow_down',
  mods: '',
  consumed_mods: '',
  composing: false,
  text: '',
  unshifted_codepoint: 0,
  action: 'press',
});
