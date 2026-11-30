// Mouse buttons and motion for programs that asked for mouse reports, such as
// vim or htop. Rex encodes the reports from block.event mouse events. No DOM,
// so a check can drive it.
//
// A program that didn't ask gets nothing: ghostty-web selects and copies on
// the page, from its own copy of the screen. That also keeps left clicks away
// from Rex, which after one stops reporting left presses for good (SESSION.md).

export const MouseAction = Object.freeze({ PRESS: 'press', RELEASE: 'release', MOTION: 'motion' });

export const MouseRoute = Object.freeze({
  REPORT: 'report', // block.event mouse, for the program
  SELECT: 'select', // leave it to ghostty-web, which selects on the page
});

// Shift selects even when a program asked for the mouse, as in Ghostty and xterm.
export const mouseRoute = ({ reporting, shift }) => (reporting && !shift ? MouseRoute.REPORT : MouseRoute.SELECT);

// PointerEvent.button by Rex's names. Back and forward are X11's buttons 8 and
// 9, which Rex spells as words.
const BUTTON_NAMES = ['left', 'middle', 'right', 'eight', 'nine'];

// PointerEvent.buttons bits, in the same names.
const BUTTON_BITS = [
  [1, 'left'],
  [2, 'right'],
  [4, 'middle'],
  [8, 'eight'],
  [16, 'nine'],
];

export const buttonOf = (button) => BUTTON_NAMES[button];

export const buttonsOf = (bits) => Object.fromEntries(BUTTON_BITS.filter(([bit]) => bits & bit).map(([, name]) => [name, true]));

/**
 * One block.event mouse payload. Shape from Rex's input.MouseEvent; llms.txt
 * does not document it.
 *
 * @param {{action: string, button: number, buttons: number, cell: {x: number, y: number}, mods: string}} event
 *   button and buttons as a PointerEvent has them.
 */
export const mousePayload = ({ action, button, buttons, cell, mods }) => ({
  action,
  ...(action === MouseAction.MOTION ? {} : { button: buttonOf(button) }),
  buttons: buttonsOf(buttons),
  x: cell.x,
  y: cell.y,
  mods,
});

/**
 * Motion only when it means something to a program: a new cell, or other
 * buttons held. reset() after a press or release, so the next move goes on.
 *
 * @returns {((cell: {x: number, y: number}, buttons: number) => boolean) & {reset: () => void}}
 */
export const createMotionFilter = () => {
  let last = null;
  const filter = (cell, buttons) => {
    if (last && last.x === cell.x && last.y === cell.y && last.buttons === buttons) return false;
    last = { x: cell.x, y: cell.y, buttons };
    return true;
  };
  filter.reset = () => {
    last = null;
  };
  return filter;
};
