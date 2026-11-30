// Properties of RexClient's control connection (web/rex-client.mjs) when it
// drops, against a fake WebSocket: no call may hang, and the page hears of
// each drop once.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { RexClient } from '../web/rex-client.mjs';

const ABNORMAL_CLOSE = 1006;
const PROBE_MS = 5;

const ReadyState = Object.freeze({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

// A WebSocket the test opens, answers and drops by hand.
class FakeSocket {
  static all = [];

  constructor(url) {
    this.url = url;
    this.readyState = ReadyState.CONNECTING;
    this.sent = [];
    FakeSocket.all.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = ReadyState.CLOSED;
  }

  open() {
    this.readyState = ReadyState.OPEN;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ type: 'welcome' }) });
  }

  answer(id) {
    this.onmessage?.({ data: JSON.stringify({ type: 'response', id, payload: {} }) });
  }

  drop() {
    this.readyState = ReadyState.CLOSED;
    this.onclose?.({ code: ABNORMAL_CLOSE, reason: '' });
  }
}
FakeSocket.OPEN = ReadyState.OPEN;
globalThis.WebSocket = FakeSocket;

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Tracks how each call settled, so a test can tell one that never will.
const track = (promise) => {
  const call = { settled: false };
  promise.then(
    () => (call.settled = true),
    () => (call.settled = true),
  );
  return call;
};

const connected = async () => {
  const disconnects = [];
  const rex = new RexClient('https://rex.example', {
    onVt: () => {},
    onResize: () => {},
    onDisconnect: (error) => disconnects.push(error),
  });
  const connecting = rex.connect();
  const socket = FakeSocket.all.at(-1);
  socket.open();
  await connecting;
  return { rex, socket, disconnects };
};

const Op = Object.freeze({ CALL: 'call', ANSWER: 'answer', DROP: 'drop', RECONNECT: 'reconnect' });

test('once the control connection drops, every call settles: those waiting and those after', () =>
  hegel.testAsync(async (tc) => {
    const { rex, socket } = await connected();
    const before = tc.draw(gs.integers({ minValue: 0, maxValue: 5 }), 'calls before');
    const after = tc.draw(gs.integers({ minValue: 0, maxValue: 5 }), 'calls after');

    const calls = Array.from({ length: before }, () => track(rex.view()));
    socket.drop();
    calls.push(...Array.from({ length: after }, () => track(rex.view())));
    await flush();

    assert.ok(calls.every((call) => call.settled));
  }));

test('the page hears of each drop once, and never of an old connection closing', () =>
  hegel.testAsync(async (tc) => {
    const { rex, disconnects } = await connected();
    const sockets = [FakeSocket.all.at(-1)];
    let drops = 0;

    for (const op of tc.draw(gs.arrays(gs.sampledFrom(Object.values(Op)), { maxSize: 20 }), 'ops')) {
      const current = sockets.at(-1);
      if (op === Op.CALL) rex.view().catch(() => {});
      if (op === Op.ANSWER) {
        const request = current.sent.findLast((message) => message.type === 'request');
        if (request) current.answer(request.id);
      }
      if (op === Op.DROP) {
        // Any connection may close late, the old ones included.
        const victim = tc.draw(gs.sampledFrom(sockets), 'victim');
        if (victim === current && victim.readyState === ReadyState.OPEN) drops++;
        victim.drop();
      }
      if (op === Op.RECONNECT) {
        const connecting = rex.connect().catch(() => {});
        sockets.push(FakeSocket.all.at(-1));
        sockets.at(-1).open();
        await connecting;
      }
      await flush();
    }

    assert.equal(disconnects.length, drops);
  }));

// A connection can die without closing, as when a phone sleeps: nothing comes
// back, and the socket still says it is open.
test('a probe that gets no answer drops the connection', async () => {
  const { rex, socket, disconnects } = await connected();
  const probe = track(rex.probe(PROBE_MS));
  await new Promise((resolve) => setTimeout(resolve, PROBE_MS * 4));

  assert.ok(probe.settled);
  assert.equal(disconnects.length, 1);
  assert.ok(track(rex.view()) && socket.readyState === ReadyState.CLOSED);
});

test('a probe that gets an answer keeps the connection', async () => {
  const { rex, socket, disconnects } = await connected();
  const probe = rex.probe(PROBE_MS * 100);
  socket.answer(socket.sent.at(-1).id);
  await probe;

  assert.equal(disconnects.length, 0);
  assert.equal(socket.readyState, ReadyState.OPEN);
});
