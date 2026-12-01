// Check that a new tab shows its shell's first prompt over a slow link, where
// the prompt can be printed between reading the screen and opening the stream.
//
//   REX_ENDPOINT=https://rex-yourhost.ts.net node checks/latency.mjs
//
// Makes its own session and removes it, pass or fail.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createFollower } from '../web/follow.mjs';
import { PaneMode } from '../web/layout.mjs';
import { RexClient } from '../web/rex-client.mjs';

const ENDPOINT = process.env.REX_ENDPOINT;
if (!ENDPOINT) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');
const VENDOR = fileURLToPath(new URL('../web/vendor/', import.meta.url));
const SHELL = { block: { flavor: 'com.superlogical.terminal.shell' } };
const COLUMNS = 80;
const ROWS = 24;

// Every call waits this long before it is sent, as over a tailnet. Around 20ms
// the prompt landed between reading the screen and opening the stream in five
// runs of eight before the stream opened first; much more or less hides it.
const LATENCY_MS = Number(process.env.LATENCY_MS ?? 20);
const SETTLE_MS = 4000;

for (const file of ['ghostty-web.js', 'ghostty-vt.wasm']) {
  if (!existsSync(VENDOR + file)) throw new Error(`missing ${VENDOR}${file}`);
}

const { Ghostty } = await import(VENDOR + 'ghostty-web.js');
const wasm = await WebAssembly.compile(readFileSync(VENDOR + 'ghostty-vt.wasm'));
const ghostty = new Ghostty(await WebAssembly.instantiate(wasm, { env: { log: () => {} } }));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class SlowRexClient extends RexClient {
  async call(method, payload) {
    await wait(LATENCY_MS);
    return super.call(method, payload);
  }
}

const createPane = () => {
  const terminal = ghostty.createTerminal(COLUMNS, ROWS);
  return {
    terminal,
    place: () => {},
    fitted: () => ({ cols: COLUMNS, rows: ROWS }),
    setFocus: () => {},
    takeKeyboard: () => {},
    dispose: () => terminal.free(),
  };
};

const screenText = (terminal) =>
  Array.from({ length: terminal.rows }, (_, row) =>
    (terminal.getLine(row) ?? []).map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' ')).join(''),
  )
    .join('\n')
    .trim();

const rex = new SlowRexClient(ENDPOINT, { onVt: () => {}, onResize: () => {} });
await rex.connect();
const { session_id: sessionId } = await rex.call('session.create', { label: 'check-latency', initial_windows: [{ layout: SHELL }] });

try {
  await rex.attach(sessionId);
  const { follow, panes } = createFollower({ rex, createPane, drawTabs: () => {}, mode: () => PaneMode.SINGLE });
  await follow();

  // The page's + button: a new window, then the follow it runs after.
  await rex.newWindow();
  await follow();
  await wait(SETTLE_MS);

  const [pane] = panes().values();
  assert.notEqual(screenText(pane.terminal), '', "the new tab shows its shell's prompt");
  console.log(`latency ok in ${sessionId}`);
} finally {
  await rex.call('session.destroy', { session_id: sessionId }).catch(() => {});
  rex.close();
}
