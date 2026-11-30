// End-to-end check without a browser: attach to a Rex session, render it with
// ghostty-web, and compare what the page would show with what Rex reports.
//
//   node checks/stream.mjs              # the only session on the server
//   node checks/stream.mjs 'session:x'  # a specific one
//
// Needs ghostty-web's files in web/vendor (the Nix package installs them):
//   npm pack ghostty-web && tar xzf ghostty-web-*.tgz
//   cp package/dist/ghostty-web.js package/ghostty-vt.wasm web/vendor/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RexClient } from '../web/rex-client.mjs';

const ENDPOINT = process.env.REX_ENDPOINT;
if (!ENDPOINT) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');
const SETTLE_MS = 2500;
const VENDOR = fileURLToPath(new URL('../web/vendor/', import.meta.url));

for (const file of ['ghostty-web.js', 'ghostty-vt.wasm']) {
  if (!existsSync(VENDOR + file)) {
    throw new Error(`missing ${VENDOR}${file}; see the header of this file`);
  }
}

const ghosttyWeb = await import(VENDOR + 'ghostty-web.js');
const wasm = await WebAssembly.compile(readFileSync(VENDOR + 'ghostty-vt.wasm'));
// The module imports one debug sink, which the page also supplies as a no-op.
const instance = await WebAssembly.instantiate(wasm, { env: { log: () => {} } });

const ghostty = new ghosttyWeb.Ghostty(instance);
const terminal = ghostty.createTerminal(80, 24);

const rex = new RexClient(ENDPOINT, {
  onVt: (vt) => terminal.write(vt),
  onResize: ({ cols, rows }) => terminal.resize(cols, rows),
  onExit: () => {},
  onError: (error) => console.error('stream:', error.message),
});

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
const { sessionId, blockId, ticket } = await rex.attach(ownSessionId);

const { content } = await rex.screen({ extra_palette: true, extra_keyboard: true });
terminal.write(content);

// Read the stream for a moment, then stop: the check is about what a page would
// have on screen at that point, not about waiting for the program to exit.
const streaming = rex.openStream(ticket);
await Promise.race([streaming, new Promise((resolve) => setTimeout(resolve, SETTLE_MS))]);
const lines = [];
for (let row = 0; row < terminal.rows; row += 1) {
  const cells = terminal.getLine(row) ?? [];
  lines.push(
    cells
      .map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : ' '))
      .join('')
      .replace(/\s+$/, ''),
  );
}

console.log(lines.filter(Boolean).join('\n'));

// Rex's own reading of the same terminal is the reference. Compare the last few
// lines, because the screen and the capture may disagree about blank ones.
const captured = execFileSync('rex', ['capture', '-b', blockId, '--trim'], {
  encoding: 'utf8',
  env: process.env,
})
  .split('\n')
  .filter(Boolean);

const shown = lines.filter(Boolean);
assert.deepEqual(shown.slice(-5), captured.slice(-5));
assert.ok(!shown.join('\n').includes('rex1;'), 'no Rex message leaked into the screen');

// The capture above needs the session alive, so it goes last.
if (!process.argv[2]) await rex.call("session.destroy", { session_id: ownSessionId }).catch(() => {});
rex.close();

console.log(`\nmatch: ${sessionId} ${blockId}`);
