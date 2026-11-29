// Properties of createRexStream (web/rex-apc.mjs): Rex's own APC messages come
// out of a terminal stream, and every other byte reaches the terminal, however
// the stream is cut into chunks.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { createRexStream } from '../web/rex-apc.mjs';

const NONCE = '1234567890123';
const ESC = 0x1b;
const encoder = new TextEncoder();
const bytesOf = (text) => encoder.encode(text);

// Output a program can print that is not an APC: any bytes but ESC, plus ESC
// sequences that are not APCs (CSI, OSC, a bare ESC before a letter).
const plainBytes = gs.binary({ maxSize: 40 }).map((bytes) => bytes.filter((byte) => byte !== ESC));
const otherEscape = gs.sampledFrom(['\x1b[31m', '\x1b[2J', '\x1b]0;title\x07', '\x1bM', '\x1b[?1049h']).map(bytesOf);

// An APC a program printed, or one for another channel: not ours, kept.
const foreignApc = gs
  .sampledFrom(['\x1b_rex1;999;{"type":"resize"}\x1b\\', '\x1b_Gf=24;AAAA\x1b\\', '\x1b_rex1;\x1b\\'])
  .map(bytesOf);

// One of ours, carrying a JSON message.
const message = gs.oneOf(
  gs.tuples(gs.integers({ minValue: 1, maxValue: 500 }), gs.integers({ minValue: 1, maxValue: 200 })).map(([cols, rows]) => ({
    type: 'resize',
    cols,
    rows,
  })),
  gs.integers({ minValue: -1, maxValue: 255 }).map((code) => ({ type: 'child_exited', exit_code: code })),
  gs.text({ maxSize: 8 }).map((text) => ({ type: 'future_type', text })),
);

const OURS = 'ours';
const OUTPUT = 'output';

// A stream: segments of output and our messages, in order.
const segments = gs.arrays(
  gs.oneOf(
    plainBytes.map((bytes) => ({ kind: OUTPUT, bytes })),
    otherEscape.map((bytes) => ({ kind: OUTPUT, bytes })),
    foreignApc.map((bytes) => ({ kind: OUTPUT, bytes })),
    message.map((value) => ({ kind: OURS, value, bytes: bytesOf(`\x1b_rex1;${NONCE};${JSON.stringify(value)}\x1b\\`) })),
  ),
  { maxSize: 12 },
);

const concat = (parts) => {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

// Cut bytes at the given offsets, in order.
const split = (bytes, cuts) => {
  const points = [...new Set(cuts.map((cut) => cut % (bytes.length + 1)))].sort((a, b) => a - b);
  const chunks = [];
  let start = 0;
  for (const point of [...points, bytes.length]) {
    chunks.push(bytes.subarray(start, point));
    start = point;
  }
  return chunks;
};

const run = (chunks) => {
  const messages = [];
  const stream = createRexStream({ nonce: NONCE, onMessage: (value) => messages.push(value) });
  const output = concat(chunks.map((chunk) => stream.push(chunk)));
  return { output, messages };
};

test('our messages are taken out and everything else passes through unchanged', () =>
  hegel.test((tc) => {
    const parts = tc.draw(segments, 'segments');
    const { output, messages } = run([concat(parts.map(({ bytes }) => bytes))]);

    const expected = concat(parts.filter(({ kind }) => kind === OUTPUT).map(({ bytes }) => bytes));
    assert.deepEqual(output, expected);
    assert.deepEqual(
      messages,
      parts.filter(({ kind }) => kind === OURS).map(({ value }) => value),
    );
  }));

test('how the stream is cut into chunks changes nothing', () =>
  hegel.test((tc) => {
    const parts = tc.draw(segments, 'segments');
    const whole = concat(parts.map(({ bytes }) => bytes));
    const cuts = tc.draw(gs.arrays(gs.integers({ minValue: 0, maxValue: 10_000 }), { maxSize: 10 }), 'cuts');

    assert.deepEqual(run(split(whole, cuts)), run([whole]));
  }));

test('a message with broken JSON is dropped without stopping the stream', () =>
  hegel.test((tc) => {
    const before = tc.draw(plainBytes, 'before');
    const after = tc.draw(plainBytes, 'after');
    const broken = tc.draw(gs.sampledFrom(['{', 'not json', '{"type":', '']), 'broken');
    const stream = concat([before, bytesOf(`\x1b_rex1;${NONCE};${broken}\x1b\\`), after]);

    const { output, messages } = run([stream]);
    assert.deepEqual(output, concat([before, after]));
    assert.deepEqual(messages, []);
  }));

test('resize, theme and child_exited reach their own handlers', () =>
  hegel.test((tc) => {
    const value = tc.draw(message, 'message');
    const calls = [];
    const stream = createRexStream({
      nonce: NONCE,
      onResize: (m) => calls.push(['resize', m]),
      onTheme: (m) => calls.push(['theme', m]),
      onChildExited: (m) => calls.push(['child_exited', m]),
    });
    stream.push(bytesOf(`\x1b_rex1;${NONCE};${JSON.stringify(value)}\x1b\\`));

    const handled = ['resize', 'theme', 'child_exited'].includes(value.type);
    assert.deepEqual(calls, handled ? [[value.type, value]] : []);
  }));

// A terminal ends an APC at ESC, CAN or SUB, not only at ESC \. The server
// sees the same, so a message it places after a cut-short APC is real.
test('an APC cut short by ESC, CAN or SUB does not swallow the message after it', () =>
  hegel.test((tc) => {
    const body = tc.draw(gs.text({ maxSize: 12 }).map((text) => text.replace(/[\x1b\x18\x1a]/g, '')), 'apc body');
    const cut = tc.draw(gs.sampledFrom(['\x1b[0m', '\x18', '\x1a', '\x1b]0;t\x07']), 'cut');
    const between = tc.draw(plainBytes, 'between');
    const value = tc.draw(message, 'message');
    const foreign = bytesOf(`\x1b_${body}${cut}`);
    const ours = bytesOf(`\x1b_rex1;${NONCE};${JSON.stringify(value)}\x1b\\`);

    const { output, messages } = run([concat([foreign, between, ours])]);
    assert.deepEqual(messages, [value]);
    assert.deepEqual(output, concat([foreign, between]));
  }));
