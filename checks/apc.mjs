// Self-check for web/rex-apc.mjs: node checks/apc.mjs
//
// The cases that break a stream filter are a message split across chunks, a
// program printing a look-alike APC, and an APC that never ends.

import assert from 'node:assert/strict';
import { createRexStream } from '../web/rex-apc.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NONCE = '1234567890';
const apc = (json, nonce = NONCE) => `\x1b_rex1;${nonce};${JSON.stringify(json)}\x1b\\`;
const bytes = (text) => encoder.encode(text);

// Feed a stream in fixed-size chunks and collect what reaches the terminal.
const run = (stream, size, options = {}) => {
  const messages = [];
  const filter = createRexStream({ nonce: NONCE, onMessage: (m) => messages.push(m), ...options });
  const chunks = [];
  for (let index = 0; index < stream.length; index += size) {
    chunks.push(filter.push(stream.subarray(index, index + size)));
  }
  return { messages, output: decoder.decode(concat(chunks)) };
};

const concat = (parts) => {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

const resize = { type: 'resize', cols: 80, rows: 24, cell_width_px: 8, cell_height_px: 16 };

// Every chunk size must give the same result: the framing cannot depend on how
// the server happened to slice the stream.
{
  const stream = bytes(`hello${apc(resize)}world${apc({ type: 'theme', background: '#000000' })}`);
  for (const size of [1, 2, 3, 7, 64, stream.length]) {
    const { messages, output } = run(stream, size);
    assert.deepEqual(
      messages.map((m) => m.type),
      ['resize', 'theme'],
      `chunk size ${size}`,
    );
    assert.equal(output, 'helloworld', `chunk size ${size}`);
  }
}

// A program's look-alike, and another channel's, stay in the output.
{
  const printed = apc({ type: 'resize', cols: 1, rows: 1 }, '999');
  const { messages, output } = run(bytes(`${printed}text`), 3);
  assert.deepEqual(messages, []);
  assert.equal(output, `${printed}text`);
}

// Callbacks fire per message type, and unknown types are still reported.
{
  const seen = [];
  const stream = bytes(
    apc({ type: 'child_exited', exit_code: 3 }) +
      apc({ type: 'from_a_newer_server' }) +
      apc({ type: 'resize', cols: 100, rows: 40 }),
  );
  const filter = createRexStream({
    nonce: NONCE,
    onMessage: (m) => seen.push(m.type),
    onChildExited: (m) => seen.push(`exit ${m.exit_code}`),
    onResize: (m) => seen.push(`${m.cols}x${m.rows}`),
  });
  assert.equal(filter.push(stream).length, 0);
  assert.deepEqual(seen, ['child_exited', 'exit 3', 'from_a_newer_server', 'resize', '100x40']);
}

// An APC that never ends must not swallow the rest of the stream.
{
  const seen = [];
  const filter = createRexStream({ nonce: NONCE, onMessage: (m) => seen.push(m) });
  const runaway = bytes(`\x1b_rex1;${NONCE};{"type":"resize"}`.padEnd(70 * 1024, ' '));
  assert.ok(filter.push(runaway).length > 0, 'the cap releases it instead of holding it');
  const resumed = decoder.decode(filter.push(bytes('after')));
  assert.equal(resumed, 'after');
  assert.ok(resumed.endsWith('after'), 'the stream resumes past the cap');
  assert.deepEqual(seen, [], 'a message that never ends is not applied');
  console.log('unterminated APC gives up after the cap');
}

console.log('rex-apc ok');
