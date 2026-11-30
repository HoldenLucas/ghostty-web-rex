// Properties of web/mouse.mjs: mouse buttons and motion as the block.event
// mouse payload Rex takes, for programs that asked for mouse reports.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { MouseAction, MouseRoute, buttonOf, buttonsOf, createMotionFilter, mousePayload, mouseRoute } from '../web/mouse.mjs';

// PointerEvent.button and the bit it holds in PointerEvent.buttons, with the
// name Rex gives it: back and forward are X11's buttons 8 and 9.
const BUTTONS = [
  { button: 0, bit: 1, name: 'left' },
  { button: 1, bit: 4, name: 'middle' },
  { button: 2, bit: 2, name: 'right' },
  { button: 3, bit: 8, name: 'eight' },
  { button: 4, bit: 16, name: 'nine' },
];

test('each DOM button has its Rex name, and an unknown one has none', () =>
  hegel.test((tc) => {
    const button = tc.draw(gs.integers({ minValue: -1, maxValue: 10 }), 'button');
    const known = BUTTONS.find((entry) => entry.button === button);
    assert.equal(buttonOf(button), known?.name);
  }));

test('the held buttons map each pressed bit to true, and nothing else', () =>
  hegel.test((tc) => {
    const held = tc.draw(gs.subsequences(BUTTONS), 'held');
    const extra = tc.draw(gs.integers({ minValue: 0, maxValue: 7 }), 'unknown bits') << 5;
    const bits = held.reduce((sum, { bit }) => sum | bit, extra);
    assert.deepEqual(buttonsOf(bits), Object.fromEntries(held.map(({ name }) => [name, true])));
  }));

test('a payload carries what happened, where, and the modifiers', () =>
  hegel.test((tc) => {
    const action = tc.draw(gs.sampledFrom(Object.values(MouseAction)), 'action');
    const cell = { x: tc.draw(gs.integers({ minValue: 0, maxValue: 500 }), 'x'), y: tc.draw(gs.integers({ minValue: 0, maxValue: 200 }), 'y') };
    const entry = tc.draw(gs.sampledFrom(BUTTONS), 'button');
    const bits = tc.draw(gs.integers({ minValue: 0, maxValue: 31 }), 'buttons');
    const mods = tc.draw(gs.sampledFrom(['', 'shift', 'ctrl+alt']), 'mods');

    const payload = mousePayload({ action, button: entry.button, buttons: bits, cell, mods });
    assert.equal(payload.action, action);
    assert.equal(payload.x, cell.x);
    assert.equal(payload.y, cell.y);
    assert.equal(payload.mods, mods);
    assert.deepEqual(payload.buttons, buttonsOf(bits));
    // Motion names no button; press and release name the one that changed.
    if (action === MouseAction.MOTION) assert.equal(payload.button, undefined);
    else assert.equal(payload.button, entry.name);
  }));

// Pointer moves come many to a cell; a program only sees cells.
test('motion goes on only when the cell or the held buttons change', () =>
  hegel.test((tc) => {
    const moves = tc.draw(
      gs.arrays(gs.tuples(gs.integers({ minValue: 0, maxValue: 3 }), gs.integers({ minValue: 0, maxValue: 3 }), gs.sampledFrom([0, 1, 2])), { maxSize: 30 }),
      'moves',
    );
    const filter = createMotionFilter();
    let last = null;
    for (const [x, y, buttons] of moves) {
      const changed = !last || last[0] !== x || last[1] !== y || last[2] !== buttons;
      assert.equal(filter({ x, y }, buttons), changed, JSON.stringify([last, [x, y, buttons]]));
      last = [x, y, buttons];
    }
  }));

test('after a reset the next motion goes on, wherever it is', () =>
  hegel.test((tc) => {
    const filter = createMotionFilter();
    const cell = { x: tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), 'x'), y: 0 };
    filter(cell, 0);
    filter.reset();
    assert.equal(filter(cell, 0), true);
  }));

// As in Ghostty and xterm, shift lets the page select even when a program
// asked for the mouse.
test('the mouse goes to the program when it asked for reports and shift is up; else the page selects', () =>
  hegel.test((tc) => {
    const reporting = tc.draw(gs.booleans(), 'reporting');
    const shift = tc.draw(gs.booleans(), 'shift');
    assert.equal(mouseRoute({ reporting, shift }), reporting && !shift ? MouseRoute.REPORT : MouseRoute.SELECT);
  }));
