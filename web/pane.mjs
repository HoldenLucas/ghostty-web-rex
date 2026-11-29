// A pane on the page: one ghostty-web terminal drawing one Rex block, placed at
// the block's share of the window. follow.mjs decides which panes exist.

import { FitAddon, Terminal } from './vendor/ghostty-web.js';
import { keyOf } from './keys.mjs';

const PERCENT = 100;

/**
 * @param {object} deps
 * @param {object} deps.ghostty The loaded libghostty module.
 * @param {HTMLElement} deps.container Where panes go; they fill it by fractions.
 * @param {object} deps.rex A RexClient attached to the session.
 * @param {object} deps.terminalOptions ghostty-web Terminal options.
 * @param {(blockId: string) => void} deps.onFocus A person picked this pane.
 * @returns {(blockId: string) => import('./follow.mjs').Pane}
 */
export const paneFactory = ({ ghostty, container, rex, terminalOptions, onFocus }) => (blockId) => {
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
  terminal.onKey(({ domEvent }) => rex.key(keyOf(domEvent), blockId).catch(report('key')));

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
  element.addEventListener('pointerdown', () => {
    terminal.focus();
    onFocus(blockId);
  });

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
