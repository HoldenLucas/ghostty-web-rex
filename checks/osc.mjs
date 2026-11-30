// Check what ghostty-vt says about the OSC messages a full-screen program makes.
//
//   node checks/osc.mjs
//
// Runs on the module in web/vendor, no server needed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadGhostty } from '../web/ghostty.mjs';

const WASM = new URL('../web/vendor/ghostty-vt.wasm', import.meta.url);

// What a prompt asks before drawing: the foreground and background colours, one
// palette entry, and a state message this build has no use for.
const PROMPT_QUERIES = [
  '\x1b]10;?\x07', // foreground
  '\x1b]11;?\x07', // background
  '\x1b]4;0;?\x07', // palette entry 0
  '\x1b]7501;state=idle:app=pi\x07', // state, no reply needed
].join('');

// A command the terminal does not know either. Whatever the filter does, this
// one has to stay in the log: it is how a real problem shows itself.
const UNKNOWN_OSC = '\x1b]424242;x\x07';

const ghostty = await loadGhostty(readFileSync(WASM));
const terminal = ghostty.createTerminal(80, 24);

const said = [];
const original = console.log;
console.log = (...args) => said.push(args.join(' '));
try {
  terminal.write(PROMPT_QUERIES);
  terminal.write(UNKNOWN_OSC);
} finally {
  console.log = original;
}

const unanswerable = said.filter((line) =>
  /requires an allocator|invalid OSC command: (?:10|11|4|7501)\b/.test(line),
);
assert.deepEqual(unanswerable, [], 'the queries this build cannot answer stay out of the log');
assert.ok(
  said.some((line) => line.includes('424242')),
  'a command it does not know is still reported',
);

terminal.free();
console.log(`osc ok: ${PROMPT_QUERIES.length} bytes of queries silenced, unknown ones kept`);
