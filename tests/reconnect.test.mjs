// Properties of createReconnector (web/reconnect.mjs), driven through random
// sequences of drops, wake-ups, timers and connection attempts that succeed or
// fail, with a fake clock.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { Link, createReconnector } from '../web/reconnect.mjs';

const FIRST_MS = 100;
const MAX_MS = 1000;

const Op = Object.freeze({
  LOST: 'lost', // the connection dropped
  WAKE: 'wake', // the page came back into view, or the network came back
  FIRE: 'fire', // the pending timer ran out
  SUCCEED: 'succeed', // the attempt in flight connected
  FAIL: 'fail', // the attempt in flight failed
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

// A reconnector over a fake clock and a connect the test settles by hand.
const harness = () => {
  const h = { timers: [], attempts: [], inFlight: 0, maxInFlight: 0, ups: 0, waits: [] };
  h.reconnector = createReconnector({
    connect: () => {
      h.inFlight++;
      h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
      return new Promise((resolve, reject) => h.attempts.push({ resolve, reject }));
    },
    onUp: () => h.ups++,
    onWait: (ms) => h.waits.push(ms),
    schedule: (run, ms) => {
      const timer = { run, ms };
      h.timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      h.timers = h.timers.filter((pending) => pending !== timer);
    },
    firstMs: FIRST_MS,
    maxMs: MAX_MS,
  });
  h.settle = async (outcome) => {
    const attempt = h.attempts.shift();
    if (!attempt) return;
    h.inFlight--;
    if (outcome === Op.SUCCEED) attempt.resolve();
    else attempt.reject(new Error('refused'));
    await flush();
  };
  h.fire = async () => {
    const timer = h.timers.shift();
    if (!timer) return;
    timer.run();
    await flush();
  };
  return h;
};

const ops = gs.arrays(gs.sampledFrom(Object.values(Op)), { maxSize: 40 });

const run = async (h, sequence) => {
  for (const op of sequence) {
    if (op === Op.LOST) h.reconnector.lost();
    if (op === Op.WAKE) h.reconnector.wake();
    if (op === Op.FIRE) await h.fire();
    if (op === Op.SUCCEED || op === Op.FAIL) await h.settle(op);
    await flush();
  }
};

test('a dropped link is never left without an attempt in flight or a timer set', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    for (const op of tc.draw(ops, 'ops')) {
      await run(h, [op]);
      if (h.reconnector.link() === Link.UP) continue;
      assert.ok(h.inFlight > 0 || h.timers.length > 0, `stuck after ${op}`);
    }
  }));

test('never more than one attempt at a time, nor more than one timer', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    for (const op of tc.draw(ops, 'ops')) {
      await run(h, [op]);
      assert.ok(h.inFlight <= 1, `${h.inFlight} attempts after ${op}`);
      assert.ok(h.timers.length <= 1, `${h.timers.length} timers after ${op}`);
    }
  }));

test('the link is up exactly when the last attempt succeeded and nothing dropped since', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    let expected = Link.UP;
    for (const op of tc.draw(ops, 'ops')) {
      const settling = (op === Op.SUCCEED || op === Op.FAIL) && h.attempts.length > 0;
      await run(h, [op]);
      if (op === Op.LOST && expected === Link.UP) expected = Link.WAITING;
      if (settling && op === Op.SUCCEED) expected = Link.UP;
      assert.equal(h.reconnector.link() === Link.UP, expected === Link.UP, `after ${op}`);
    }
  }));

test('each success after a drop calls onUp once', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    let successes = 0;
    for (const op of tc.draw(ops, 'ops')) {
      if (op === Op.SUCCEED && h.attempts.length > 0) successes++;
      await run(h, [op]);
    }
    assert.equal(h.ups, successes);
  }));

test('waits start at firstMs, double, stop at maxMs, and start over once up', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    let expectedWait = FIRST_MS;
    for (const op of tc.draw(ops, 'ops')) {
      const waitsBefore = h.waits.length;
      const succeeding = op === Op.SUCCEED && h.attempts.length > 0;
      await run(h, [op]);
      if (succeeding) expectedWait = FIRST_MS;
      for (const wait of h.waits.slice(waitsBefore)) {
        assert.equal(wait, expectedWait);
        expectedWait = Math.min(expectedWait * 2, MAX_MS);
      }
    }
  }));

test('waking while waiting tries again at once', () =>
  hegel.testAsync(async (tc) => {
    const h = harness();
    await run(h, tc.draw(ops, 'ops'));
    // Bring it to waiting from wherever the ops left it.
    if (h.reconnector.link() === Link.UP) await run(h, [Op.LOST]);
    if (h.inFlight > 0) await run(h, [Op.FAIL]);
    assert.equal(h.reconnector.link(), Link.WAITING);

    await run(h, [Op.WAKE]);
    assert.equal(h.inFlight, 1);
    assert.equal(h.timers.length, 0);
  }));
