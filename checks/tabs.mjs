// Check the tab operations the page performs: make a window, switch to another
// one, and close it, following each tab's terminal as the page does.
//
//   node checks/tabs.mjs              # the server's only session, or a new one
//   node checks/tabs.mjs 'session:x'  # a specific one
//
// The window it makes is the one it closes, so the session is left as it was.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

const rex = new RexClient(ENDPOINT, {
  onVt: (vt) => terminal.write(vt),
  onResize: ({ cols, rows }) => terminal.resize(cols, rows),
  onError: (error) => console.error('stream:', error.message),
});

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

const view = () => rex.view();
const windowIds = async () => (await view()).windows.map((window) => window.window_id);

// What the page does on a tab switch: clear, restore the tab's screen, follow it.
const show = async (blockId) => {
  rex.stopStream(); // nothing from the tab that is leaving may land on this one
  const ticket = await rex.select(blockId);
  terminal.write('\x1b[3J\x1b[2J\x1b[H');
  terminal.write((await rex.screen()).content);
  rex.openStream(ticket).catch(() => {});
  await settle();
};

// Type at the tab that is showing, then read the screen back as text. The text
// arrives as a paste, which a shell inserts without running, so Enter is a key
// event of its own.
const ENTER_KEY = {
  key: 'enter',
  mods: '',
  consumed_mods: '',
  composing: false,
  text: '\r',
  unshifted_codepoint: 0,
  action: 'press',
};

const run = async (command) => {
  await rex.paste(command);
  await rex.key(ENTER_KEY);
  await settle();
  const lines = [];
  for (let row = 0; row < ROWS; row += 1) {
    const cells = terminal.getLine(row) ?? [];
    lines.push(cells.map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' ')).join(''));
  }
  return lines.join('\n');
};

const said = (text, marker) => assert.ok(text.includes(marker), `the screen shows ${marker}`);

// Everything above the viewport, as text. `seq 1 60` pushes early lines here.
const scrollbackText = () => {
  const lines = [];
  for (let index = 0; index < terminal.getScrollbackLength(); index += 1) {
    const cells = terminal.getScrollbackLine(index) ?? [];
    lines.push(cells.map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' ')).join(''));
  }
  return lines.join('\n');
};

await rex.connect();
// Never drive a session someone else is using: make one for this check, unless
// the caller names one. Either way the check removes the one it made.
// the caller names one.
const ownSessionId =
  process.argv[2] ??
  (
    await rex.call("session.create", {
      label: "check",
      initial_windows: [{ layout: { block: { flavor: "com.superlogical.terminal.shell" } } }],
    })
  ).session_id;
const { sessionId, blockId } = await rex.attach(ownSessionId);
console.log('session', sessionId, 'starts with', (await windowIds()).length, 'window(s)');

await show(blockId);
said(await run('echo tab-one'), 'tab-one');

// Enough output to push lines into this tab's own scrollback.
await run('seq 1 60');
const ownScrollback = terminal.getScrollbackLength();
assert.ok(ownScrollback > 0, 'the tab keeps its scrollback');

// A new tab becomes the active window, and it starts empty: its own shell.
const created = await rex.newWindow();
const newBlockId = created.block_ids[0];
assert.notEqual(newBlockId, blockId, 'the new tab has its own block');
{
  const current = await view();
  assert.equal(current.windows.length, 2, 'two tabs now');
  assert.equal(current.active_window_id, created.window_id, 'the new tab is active');
}
await show(newBlockId);
{
  // The scrollback belongs to the tab, not to the page: a new tab must not show
  // what the tab before it printed.
  assert.deepEqual(terminal.getScrollbackLength(), 0, 'the new tab has no scrollback');
  const text = await run('echo tab-two');
  said(text, 'tab-two');
  assert.ok(!text.includes('tab-one'), 'the new tab does not show the other tab');
}

// Switching back finds the first tab as it was left, because the server kept it.
await rex.focusWindow(blockId ? (await windowIds()).find((id) => id !== created.window_id) : null);
await show(blockId);
{
  assert.equal(
    terminal.getScrollbackLength(),
    ownScrollback,
    'the returning tab gets its own scrollback back',
  );
  const text = await run('echo back-again');
  said(text, 'back-again');
  // Its earlier output scrolled above the viewport, so look for it there.
  said(scrollbackText(), 'tab-one');
}

// Closing the tab this check made leaves the session as it was.
await rex.closeWindow(created.window_id);
assert.deepEqual((await view()).windows.length, 1, 'one tab again');

// A session this check made is its to remove; one it was given is not.
if (!process.argv[2]) await rex.call("session.destroy", { session_id: ownSessionId }).catch(() => {});
rex.close();
console.log(`tabs ok: made, switched and closed a window in ${sessionId}`);
