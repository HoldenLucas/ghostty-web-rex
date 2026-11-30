// Properties of web/wheel.mjs: where the mouse wheel goes and how many steps
// it moves.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import {
  DeltaMode,
  MAX_STEPS_PER_EVENT,
  WheelRoute,
  cellAt,
  createWheelStepper,
  deltaModeOf,
  wheelRoute,
} from '../web/wheel.mjs';

const cellHeights = gs.floats({ minValue: 8, maxValue: 40 });
const rows = gs.integers({ minValue: 1, maxValue: 200 });
const modes = gs.sampledFrom(Object.values(DeltaMode));

test('mouse reporting wins, alternate screen with alternate scroll gets arrows, the rest scrolls', () =>
  hegel.test((tc) => {
    const state = {
      mouseReporting: tc.draw(gs.booleans(), 'mouseReporting'),
      alternateScreen: tc.draw(gs.booleans(), 'alternateScreen'),
      alternateScroll: tc.draw(gs.booleans(), 'alternateScroll'),
    };
    const expected = state.mouseReporting
      ? WheelRoute.REPORT
      : state.alternateScreen && state.alternateScroll
        ? WheelRoute.ARROWS
        : WheelRoute.SCROLL;
    assert.equal(wheelRoute(state), expected);
  }));

test('a step count is a whole number, capped, and goes the way the wheel did', () =>
  hegel.test((tc) => {
    const step = createWheelStepper();
    const events = tc.draw(
      gs.arrays(gs.tuples(gs.floats({ minValue: -5000, maxValue: 5000 }), modes), { minSize: 1, maxSize: 30 }),
      'events',
    );
    const height = tc.draw(cellHeights, 'cellHeight');
    const screenRows = tc.draw(rows, 'rows');

    for (const [delta, mode] of events) {
      const steps = step(delta, mode, height, screenRows);
      assert.ok(Number.isInteger(steps) && !Object.is(steps, -0), `whole: ${steps}`);
      assert.ok(Math.abs(steps) <= MAX_STEPS_PER_EVENT, `capped: ${steps}`);
      assert.ok(steps === 0 || Math.sign(steps) === Math.sign(delta), `direction: ${steps} for ${delta}`);
    }
  }));

test('pixels in one direction add up to the lines they cover, none lost to rounding', () =>
  hegel.test((tc) => {
    const height = tc.draw(cellHeights, 'cellHeight');
    const sign = tc.draw(gs.sampledFrom([-1, 1]), 'sign');
    // Each below the cap, so no event is cut short.
    const deltas = tc.draw(
      gs.arrays(gs.floats({ minValue: 0, maxValue: height * (MAX_STEPS_PER_EVENT - 1) }), { maxSize: 40 }),
      'deltas',
    );
    const step = createWheelStepper();
    const steps = deltas.reduce((sum, delta) => sum + step(sign * delta, DeltaMode.PIXEL, height, 30), 0);
    const pixels = deltas.reduce((sum, delta) => sum + delta, 0);

    // Float sums can land a hair either side of a whole line; there, either
    // neighbour is right.
    const lines = (sign * pixels) / height;
    const nearWhole = Math.abs(lines - Math.round(lines)) < 1e-9;
    if (nearWhole) assert.ok(Math.abs(steps - Math.round(lines)) <= 1, `${steps} for ${lines} lines`);
    else assert.equal(steps, Math.trunc(lines) || 0, `${steps} for ${lines} lines`);
  }));

test('whole lines below the cap pass through as they are', () =>
  hegel.test((tc) => {
    const lines = tc.draw(gs.integers({ minValue: -MAX_STEPS_PER_EVENT, maxValue: MAX_STEPS_PER_EVENT }), 'lines');
    assert.equal(createWheelStepper()(lines, DeltaMode.LINE, 18, 30), lines);
  }));

test('whole lines of pixels give exactly that many steps, however finely they are cut', () =>
  hegel.test((tc) => {
    const height = tc.draw(gs.integers({ minValue: 8, maxValue: 40 }), 'cellHeight');
    const lines = tc.draw(gs.integers({ minValue: 1, maxValue: MAX_STEPS_PER_EVENT }), 'lines');
    const pieces = tc.draw(gs.integers({ minValue: 1, maxValue: 60 }), 'pieces');
    const step = createWheelStepper();
    let steps = 0;
    for (let piece = 0; piece < pieces; piece++) steps += step((lines * height) / pieces, DeltaMode.PIXEL, height, 30);
    assert.equal(steps, lines);
  }));

test('the cell under the pointer contains the pointer', () =>
  hegel.test((tc) => {
    const width = tc.draw(gs.floats({ minValue: 4, maxValue: 40 }), 'cellWidth');
    const height = tc.draw(cellHeights, 'cellHeight');
    const x = tc.draw(gs.floats({ minValue: 0, maxValue: 4000 }), 'x');
    const y = tc.draw(gs.floats({ minValue: 0, maxValue: 4000 }), 'y');
    const cell = cellAt(x, y, width, height, 4000, 4000);

    assert.ok(Number.isInteger(cell.x) && Number.isInteger(cell.y));
    assert.ok(cell.x * width <= x && x < (cell.x + 1) * width, `x ${x} in column ${cell.x}`);
    assert.ok(cell.y * height <= y && y < (cell.y + 1) * height, `y ${y} in row ${cell.y}`);
  }));

test('a pointer left of or above the terminal is in the first column or row', () =>
  hegel.test((tc) => {
    const x = tc.draw(gs.floats({ minValue: -500, maxValue: 0 }), 'x');
    const y = tc.draw(gs.floats({ minValue: -500, maxValue: 0 }), 'y');
    const cell = cellAt(x, y, 9, 18, 80, 24);
    assert.ok(cell.x >= 0 && cell.y >= 0);
  }));

test('a pointer past the last column or row is in the last one', () =>
  hegel.test((tc) => {
    const cols = tc.draw(gs.integers({ minValue: 1, maxValue: 300 }), 'cols');
    const rows = tc.draw(gs.integers({ minValue: 1, maxValue: 100 }), 'rows');
    const x = tc.draw(gs.floats({ minValue: 0, maxValue: 10_000 }), 'x');
    const y = tc.draw(gs.floats({ minValue: 0, maxValue: 10_000 }), 'y');
    const cell = cellAt(x, y, 9, 18, cols, rows);
    assert.ok(cell.x < cols && cell.y < rows, `${cell.x},${cell.y} in ${cols}x${rows}`);
  }));

test('WheelEvent delta modes 0, 1 and 2 are pixels, lines and pages', () =>
  hegel.test((tc) => {
    const domMode = tc.draw(gs.integers({ minValue: 0, maxValue: 2 }), 'deltaMode');
    assert.equal(deltaModeOf({ deltaMode: domMode }), [DeltaMode.PIXEL, DeltaMode.LINE, DeltaMode.PAGE][domMode]);
  }));
