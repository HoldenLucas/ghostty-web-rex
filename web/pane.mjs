// A pane on the page: one ghostty-web terminal drawing one Rex block, placed at
// the block's share of the window. follow.mjs decides which panes exist.

import { FitAddon, Terminal } from './vendor/ghostty-web.js';
import { BACKSPACE_KEY, ENTER_KEY } from './keybar.mjs';
import { heldModsOf, keyOf, leftToBrowser } from './keys.mjs';
import {
  ALTERNATE_SCREEN_MODES,
  ALTERNATE_SCROLL_MODE,
  MOUSE_REPORTING_MODES,
  WheelRoute,
  arrowKey,
  cellAt,
  createWheelStepper,
  deltaModeOf,
  wheelPayload,
  wheelRoute,
} from './wheel.mjs';
import { TouchGesture, createTouchScroller } from './touch.mjs';
import { MouseAction, MouseRoute, createMotionFilter, mousePayload, mouseRoute } from './mouse.mjs';

const PERCENT = 100;

// InputEvent.inputType values an input method sends.
const TEXT_INPUTS = new Set(['insertText', 'insertReplacementText']);
const LINE_BREAKS = new Set(['insertLineBreak', 'insertParagraph']);
const DELETE_BACKWARD = 'deleteContentBackward';
const POINTER_TOUCH = 'touch'; // PointerEvent.pointerType

/**
 * @param {object} deps
 * @param {object} deps.ghostty The loaded libghostty module.
 * @param {HTMLElement} deps.container Where panes go; they fill it by fractions.
 * @param {object} deps.rex A RexClient attached to the session.
 * @param {object} deps.terminalOptions ghostty-web Terminal options.
 * @param {(blockId: string) => void} deps.onFocus A person picked this pane.
 * @param {(key: object, blockId: string) => void} deps.onKey A key pressed in
 *   this pane, as client.key carries it.
 * @param {(text: string, blockId: string) => void} deps.onText Text an input
 *   method committed, such as a phone keyboard's, which names no keys.
 * @returns {(blockId: string) => import('./follow.mjs').Pane}
 */
export const paneFactory = ({ ghostty, container, rex, terminalOptions, onFocus, onKey, onText }) => (blockId) => {
  const element = document.createElement('div');
  element.className = 'pane';
  container.append(element);

  const terminal = new Terminal({ ghostty, ...terminalOptions });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(element);
  fitRowsToInk(terminal, terminalOptions);
  fit.observeResize();

  const report = (what) => (error) => console.error(`${what} ${blockId}:`, error.message);

  // The browser decides how many cells fit; Rex applies the size once this page
  // owns the block (follow.mjs claims it).
  terminal.onResize(({ cols, rows }) => rex.resize(cols, rows, blockId).catch(report('resize')));
  // ghostty-web asks this before it handles a keydown itself; true cancels the
  // key. Every key this page sends is cancelled, so none also arrives as input
  // text below; the clipboard's keys go on, so the browser pastes and copies.
  terminal.attachCustomKeyEventHandler((event) => {
    onKey(keyOf(event), blockId);
    return !leftToBrowser(event);
  });

  // An input method sends no key for what it types: a phone keyboard reports
  // keyCode 229, which ghostty-web ignores, then commits text or edits.
  element.addEventListener(
    'beforeinput',
    (event) => {
      if (TEXT_INPUTS.has(event.inputType) && event.data) onText(event.data, blockId);
      if (LINE_BREAKS.has(event.inputType)) onKey(ENTER_KEY, blockId);
      if (event.inputType === DELETE_BACKWARD) onKey(BACKSPACE_KEY, blockId);
    },
    true,
  );
  // A composition, such as a word with suggestions on, arrives whole at its end.
  // TODO: send it as it is composed, as Termux does with suggestions off.
  element.addEventListener('compositionend', (event) => event.data && onText(event.data, blockId), true);

  // Bracketed paste is the server's call: it knows whether the program asked for
  // it, so the text travels as one paste event and never as keystrokes.
  element.addEventListener(
    'paste',
    (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text') ?? '';
      if (text) rex.paste(text, blockId).catch(report('paste'));
    },
    true,
  );

  // A click means this pane, even when the server already has it focused and
  // the follower has no reason to move the keyboard.
  // The wheel goes to the program when it is full screen or asked for mouse
  // reports; otherwise ghostty-web scrolls the page's scrollback (wheel.mjs).
  const stepWheel = createWheelStepper();
  terminal.attachCustomWheelEventHandler((event) => {
    const anyMode = (modes) => modes.some((mode) => terminal.getMode(mode));
    const route = wheelRoute({
      mouseReporting: anyMode(MOUSE_REPORTING_MODES),
      alternateScreen: anyMode(ALTERNATE_SCREEN_MODES),
      alternateScroll: terminal.getMode(ALTERNATE_SCROLL_MODE),
    });
    if (route === WheelRoute.SCROLL) return false;

    const { width, height } = terminal.renderer.getMetrics();
    const steps = stepWheel(event.deltaY, deltaModeOf(event), height, terminal.rows);
    const direction = Math.sign(steps);
    const bounds = element.getBoundingClientRect();
    const cell = cellAt(event.clientX - bounds.left, event.clientY - bounds.top, width, height, terminal.cols, terminal.rows);
    const mods = heldModsOf(event);

    for (let step = 0; step < Math.abs(steps); step++) {
      const sent =
        route === WheelRoute.REPORT
          ? rex.wheel(wheelPayload(cell, direction, mods), blockId)
          : rex.key(arrowKey(direction), blockId);
      sent.catch(report('wheel'));
    }
    return true;
  });

  const pick = () => {
    terminal.focus();
    onFocus(blockId);
  };

  // A touch picks the pane only once it ends as a tap (below): picking raises
  // the phone's keyboard, which a scroll must not.
  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType === POINTER_TOUCH) return;
    pick();
  });

  // Mouse buttons and motion go to a program that asked for them (mouse.mjs);
  // otherwise ghostty-web selects on the page. Touch is handled below.
  // TODO: a tap as a click, for a program on a phone.
  const reportsMouse = (event) =>
    event.pointerType !== POINTER_TOUCH &&
    mouseRoute({ reporting: MOUSE_REPORTING_MODES.some((mode) => terminal.getMode(mode)), shift: event.shiftKey }) ===
      MouseRoute.REPORT;
  const cellOf = (event) => {
    const { width, height } = terminal.renderer.getMetrics();
    const bounds = element.getBoundingClientRect();
    return cellAt(event.clientX - bounds.left, event.clientY - bounds.top, width, height, terminal.cols, terminal.rows);
  };
  const sendMouse = (action, event, cell = cellOf(event)) =>
    rex
      .mouse(mousePayload({ action, button: event.button, buttons: event.buttons, cell, mods: heldModsOf(event) }), blockId)
      .catch(report('mouse'));
  const motion = createMotionFilter();
  // A press the program saw gets its release, even if shift or its modes changed.
  let reportedPress = false;

  element.addEventListener('pointerdown', (event) => {
    if (!reportsMouse(event)) return;
    reportedPress = true;
    // No mousedown follows, so ghostty-web starts no selection; capture keeps a
    // drag that leaves the pane coming here.
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    motion.reset();
    sendMouse(MouseAction.PRESS, event);
  });
  element.addEventListener('pointermove', (event) => {
    if (!reportsMouse(event)) return;
    const cell = cellOf(event);
    if (motion(cell, event.buttons)) sendMouse(MouseAction.MOTION, event, cell);
  });
  element.addEventListener('pointerup', (event) => {
    if (!reportedPress && !reportsMouse(event)) return;
    reportedPress = false;
    motion.reset();
    sendMouse(MouseAction.RELEASE, event);
  });
  // The right button is the program's, not the browser's menu.
  element.addEventListener('contextmenu', (event) => reportsMouse(event) && event.preventDefault());

  // A one-finger drag scrolls as the wheel would, so it takes the wheel's route
  // above; a pinch is left to the browser.
  const scroller = createTouchScroller();
  element.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 1) return;
      scroller.start(event.touches[0].clientY);
    },
    { capture: true, passive: true },
  );
  element.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length !== 1) return;
      event.preventDefault();
      const { clientX, clientY } = event.touches[0];
      const deltaY = scroller.move(clientY);
      if (deltaY === 0) return;
      element.dispatchEvent(
        new WheelEvent('wheel', { deltaY, deltaMode: WheelEvent.DOM_DELTA_PIXEL, clientX, clientY, cancelable: true }),
      );
    },
    { capture: true, passive: false },
  );
  // Captured, so a scroll's end never reaches ghostty-web's own touchend, which
  // would focus the keyboard.
  element.addEventListener(
    'touchend',
    (event) => {
      if (event.touches.length > 0) return;
      if (scroller.end() === TouchGesture.SCROLL) {
        event.stopPropagation();
        return;
      }
      pick();
    },
    { capture: true },
  );

  return {
    terminal,

    place([x, y, width, height], layer) {
      Object.assign(element.style, {
        left: `${x * PERCENT}%`,
        top: `${y * PERCENT}%`,
        width: `${width * PERCENT}%`,
        height: `${height * PERCENT}%`,
        zIndex: String(layer),
      });
      fit.fit();
    },

    // What the box fits, even after a stream resized the terminal to another
    // client's size.
    fitted() {
      return fit.proposeDimensions() ?? { cols: terminal.cols, rows: terminal.rows };
    },

    setFocus(focus) {
      element.dataset.focus = focus;
    },

    takeKeyboard() {
      terminal.focus();
    },

    dispose() {
      fit.dispose();
      terminal.dispose();
      element.remove();
    },
  };
};

// ghostty-web sizes a row from the ink of a single "M": 0.72 em above the
// baseline and nothing below it. Comic Code's own ink is taller — brackets and
// bars reach 0.83 em, a "g" 0.22 em below the baseline — so tall letters lost
// their tops to the row above and descenders were painted over by the row
// below. Take the box from the glyphs themselves, in the renderer's shape: two
// pixels of padding, baseline one below the tallest ink.
const fitRowsToInk = (terminal, { fontSize, fontFamily }) => {
  const renderer = terminal.renderer;
  if (!renderer) return;

  const probe = document.createElement('canvas').getContext('2d');
  probe.font = `${fontSize}px ${fontFamily}`;
  const ink = probe.measureText('Mgy|()[]'); // caps, descenders, brackets
  renderer.metrics = {
    ...renderer.metrics,
    height: Math.ceil(ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) + 2,
    baseline: Math.ceil(ink.actualBoundingBoxAscent) + 1,
  };
};
