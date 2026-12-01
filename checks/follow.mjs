// Check what the page does when the last tab closes: its pane must go with it,
// not stay behind showing a shell that no longer exists.
//
//   node checks/follow.mjs              # a session this check makes and removes
//   node checks/follow.mjs 'session:x'  # a specific one, left as it was

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createFollower } from '../web/follow.mjs';
import { PaneMode } from '../web/layout.mjs';
import { RexClient } from '../web/rex-client.mjs';

const ENDPOINT = process.env.REX_ENDPOINT;
if (!ENDPOINT) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');
const SETTLE_MS = 2000;
const COLUMNS = 80;
const ROWS = 24;
const VENDOR = fileURLToPath(new URL('../web/vendor/', import.meta.url));

for (const file of ['ghostty-web.js', 'ghostty-vt.wasm']) {
  if (!existsSync(VENDOR + file)) throw new Error(`missing ${VENDOR}${file}`);
}

const { Ghostty } = await import(VENDOR + 'ghostty-web.js');
const wasm = await WebAssembly.compile(readFileSync(VENDOR + 'ghostty-vt.wasm'));
const instance = await WebAssembly.instantiate(wasm, { env: { log: () => {} } });
const terminal = new Ghostty(instance).createTerminal(COLUMNS, ROWS);

const rex = new RexClient(ENDPOINT, { onVt: () => {}, onResize: () => {} });

// The page's one pane, with no DOM.
let disposed = false;
const createPane = () => ({
  terminal,
  place: () => {},
  fitted: () => ({ cols: COLUMNS, rows: ROWS }),
  setFocus: () => {},
  takeKeyboard: () => {},
  dispose: () => {
    disposed = true;
  },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

// What is on the screen, as text: every row of the viewport.
const screenText = () =>
  Array.from({ length: ROWS }, (_, row) =>
    (terminal.getLine(row) ?? [])
      .map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' '))
      .join(''),
  ).join('\n');

const ENTER_KEY = {
  key: 'enter',
  mods: '',
  consumed_mods: '',
  composing: false,
  text: '\r',
  unshifted_codepoint: 0,
  action: 'press',
};

// Run a command at the tab that is showing and wait for its output.
const run = async (command) => {
  await rex.paste(command);
  await rex.key(ENTER_KEY);
  await settle();
  return screenText();
};

await rex.connect();
const ownSessionId =
  process.argv[2] ??
  (
    await rex.call('session.create', {
      label: 'check-follow',
      initial_windows: [{ layout: { block: { flavor: 'com.superlogical.terminal.shell' } } }],
    })
  ).session_id;
await rex.attach(ownSessionId);

const { follow, panes } = createFollower({ rex, createPane, drawTabs: () => {}, mode: () => PaneMode.TILED });

await follow();
const MARKER = 'closing-the-last-tab';
assert.ok((await run(`echo ${MARKER}`)).includes(MARKER), 'the tab shows its output');

// The page's own close call, then the same follow the page runs after it.
const only = (await rex.view()).windows[0].window_id;
await rex.closeWindow(only);
await follow();

assert.deepEqual((await rex.view()).windows ?? [], [], 'the session has no tabs left');
assert.equal(panes().size, 0, 'no pane is left drawing');
assert.ok(disposed, "the closed tab's pane is disposed");

// A session this check made is its to remove; one it was given is not.
if (!process.argv[2]) await rex.call('session.destroy', { session_id: ownSessionId }).catch(() => {});
rex.close();
console.log(`follow ok: closing the last tab disposed its pane in ${ownSessionId}`);
