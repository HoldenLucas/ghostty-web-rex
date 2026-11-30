// Check that the page draws a window's panes: each in its own terminal, sized to
// its share of the window, and only the focused one on a narrow screen.
//
//   REX_ENDPOINT=https://rex-yourhost.ts.net node checks/panes.mjs
//
// Makes its own session and removes it, pass or fail.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createFollower } from '../web/follow.mjs';
import { PaneFocus, PaneMode, PaneStep } from '../web/layout.mjs';
import { RexClient } from '../web/rex-client.mjs';

const ENDPOINT = process.env.REX_ENDPOINT;
if (!ENDPOINT) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');
const SETTLE_MS = 2000;
const VENDOR = fileURLToPath(new URL('../web/vendor/', import.meta.url));
const SHELL = { block: { flavor: 'com.superlogical.terminal.shell' } };

// The whole window, in cells. A pane gets its rect's share of it.
const WINDOW_COLUMNS = 160;
const WINDOW_ROWS = 48;

for (const file of ['ghostty-web.js', 'ghostty-vt.wasm']) {
  if (!existsSync(VENDOR + file)) throw new Error(`missing ${VENDOR}${file}`);
}

const { Ghostty } = await import(VENDOR + 'ghostty-web.js');
const wasm = await WebAssembly.compile(readFileSync(VENDOR + 'ghostty-vt.wasm'));
const ghostty = new Ghostty(await WebAssembly.instantiate(wasm, { env: { log: () => {} } }));

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

const ENTER_KEY = {
  key: 'enter',
  mods: '',
  consumed_mods: '',
  composing: false,
  text: '\r',
  unshifted_codepoint: 0,
  action: 'press',
};

// A pane with no DOM: a headless terminal sized as the page's FitAddon would.
const createPane = (blockId) => {
  const terminal = ghostty.createTerminal(WINDOW_COLUMNS, WINDOW_ROWS);
  let fitted;
  return {
    blockId,
    terminal,
    focus: undefined,
    place([, , width, height]) {
      fitted = { cols: Math.floor(WINDOW_COLUMNS * width), rows: Math.floor(WINDOW_ROWS * height) };
      terminal.resize(fitted.cols, fitted.rows);
    },
    fitted: () => fitted,
    setFocus(focus) {
      this.focus = focus;
    },
    takeKeyboard() {},
    // Freed as the page frees it: libghostty hands the memory to the next
    // terminal, which is how one pane's screen could leak into another.
    dispose() {
      terminal.free();
    },
  };
};

const screenText = (terminal) =>
  Array.from({ length: terminal.rows }, (_, row) =>
    (terminal.getLine(row) ?? []).map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' ')).join(''),
  ).join('\n');

const rex = new RexClient(ENDPOINT, { onVt: () => {}, onResize: () => {} });
await rex.connect();
const { session_id: sessionId } = await rex.call('session.create', { label: 'check-panes', initial_windows: [{ layout: SHELL }] });

try {
  const { blockId: left } = await rex.attach(sessionId);
  const {
    block_ids: [right],
  } = await rex.call('session.new_split', {
    session_id: sessionId,
    anchor_id: left,
    direction: 'horizontal',
    side: 'after',
    layout: SHELL,
  });

  let mode = PaneMode.TILED;
  const { follow, panes } = createFollower({ rex, createPane, drawTabs: () => {}, mode: () => mode });

  // Tiled: both panes, side by side, each half the window wide.
  await follow();
  assert.deepEqual([...panes().keys()].sort(), [left, right].sort(), 'tiled draws both panes');

  for (const blockId of [left, right]) {
    const { columns, rows } = await rex.terminal('size', {}, blockId);
    assert.equal(columns, WINDOW_COLUMNS / 2, `${blockId} is sized to its half of the window`);
    assert.equal(rows, WINDOW_ROWS, `${blockId} keeps the window's height`);
  }

  // Each pane shows its own block's output and nothing from the other. Both
  // blocks were just resized, so let the shells redraw first.
  await settle();
  await rex.paste('echo left-pane', left);
  await rex.key(ENTER_KEY, left);
  await rex.paste('echo right-pane', right);
  await rex.key(ENTER_KEY, right);
  await settle();

  const leftText = screenText(panes().get(left).terminal);
  const rightText = screenText(panes().get(right).terminal);
  assert.ok(leftText.includes('left-pane') && !leftText.includes('right-pane'), 'the left pane shows its own output');
  assert.ok(rightText.includes('right-pane') && !rightText.includes('left-pane'), 'the right pane shows its own output');

  // Single: only the focused pane, filling the window.
  mode = PaneMode.SINGLE;
  await rex.focusBlock(left);
  await follow();
  assert.deepEqual([...panes().keys()], [left], 'single draws the focused pane alone');
  assert.ok(!screenText(panes().get(left).terminal).includes('right-pane'), "a new pane starts without another pane's screen");
  assert.equal(panes().get(left).terminal.cols, WINDOW_COLUMNS, 'the single pane fills the window');

  // Stepping focus shows the other pane.
  await rex.focusPane(PaneStep.NEXT);
  await follow();
  assert.deepEqual([...panes().keys()], [right], 'stepping focus shows the next pane');
  assert.equal(panes().get(right).focus, PaneFocus.FOCUSED, 'the shown pane is marked focused');
  assert.ok(!screenText(panes().get(right).terminal).includes('left-pane'), "a new pane starts without another pane's screen");

  // A pane drawn again gets a live stream of its own. The step resized its
  // block, so let the shell finish redrawing before typing into it.
  await settle();
  await rex.paste('echo shown-again', right);
  await rex.key(ENTER_KEY, right);
  await settle();
  assert.ok(screenText(panes().get(right).terminal).includes('shown-again'), 'a pane drawn again streams');

  console.log(`panes ok in ${sessionId}`);
} finally {
  await rex.call('session.destroy', { session_id: sessionId }).catch(() => {});
  rex.close();
}
