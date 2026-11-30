// Properties of web/touch.mjs: telling a tap from a drag, and turning a drag
// into wheel deltas.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { TAP_SLOP_PX, TouchGesture, createTouchScroller } from '../web/touch.mjs';

const positions = gs.floats({ minValue: -2000, maxValue: 2000 });

// Runs a touch from start through each move; returns the deltas and the gesture.
const drag = (start, moves) => {
  const scroller = createTouchScroller();
  scroller.start(start);
  const deltas = moves.map((y) => scroller.move(y));
  return { deltas, gesture: scroller.end() };
};

test('a touch that stays within the slop is a tap and scrolls nothing', () =>
  hegel.test((tc) => {
    const start = tc.draw(positions, 'start');
    const offsets = gs.floats({ minValue: -TAP_SLOP_PX, maxValue: TAP_SLOP_PX });
    const moves = tc.draw(gs.arrays(offsets), 'offsets').map((offset) => start + offset);
    const { deltas, gesture } = drag(start, moves);
    assert.equal(gesture, TouchGesture.TAP);
    assert.ok(deltas.every((delta) => delta === 0));
  }));

test('a touch that leaves the slop is a scroll', () =>
  hegel.test((tc) => {
    const start = tc.draw(positions, 'start');
    const moves = tc.draw(gs.arrays(positions, { minSize: 1 }), 'moves');
    tc.assume(moves.some((y) => Math.abs(y - start) > TAP_SLOP_PX));
    assert.equal(drag(start, moves).gesture, TouchGesture.SCROLL);
  }));

// The page follows the finger: dragging down by some pixels is a wheel up by
// as many, so the deltas sum to how far the finger went, opposite way.
test('a scroll moves the page as far as the finger, the other way', () =>
  hegel.test((tc) => {
    const start = tc.draw(positions, 'start');
    const moves = tc.draw(gs.arrays(positions, { minSize: 1 }), 'moves');
    const { deltas, gesture } = drag(start, moves);
    tc.assume(gesture === TouchGesture.SCROLL);
    const total = deltas.reduce((sum, delta) => sum + delta, 0);
    const expected = start - moves.at(-1);
    assert.ok(Math.abs(total - expected) < 1e-6, `${total} vs ${expected}`);
  }));

test('a new touch forgets the last one', () =>
  hegel.test((tc) => {
    const scroller = createTouchScroller();
    scroller.start(tc.draw(positions, 'first'));
    scroller.move(tc.draw(positions, 'firstMove'));
    scroller.end();

    const start = tc.draw(positions, 'second');
    scroller.start(start);
    const offset = tc.draw(gs.floats({ minValue: -TAP_SLOP_PX, maxValue: TAP_SLOP_PX }), 'offset');
    assert.equal(scroller.move(start + offset), 0);
    assert.equal(scroller.end(), TouchGesture.TAP);
  }));
