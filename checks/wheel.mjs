// Check where the mouse wheel goes and how far: to the program as mouse
// reports, to a full-screen program as arrow keys, or to the page's scrollback.
//
//   node checks/wheel.mjs
//
// No server needed.

import assert from 'node:assert/strict';

import {
  DeltaMode,
  MAX_STEPS_PER_EVENT,
  WheelRoute,
  arrowKey,
  cellAt,
  createWheelStepper,
  wheelPayload,
  wheelRoute,
} from '../web/wheel.mjs';

const CELL_HEIGHT_PX = 18;
const ROWS = 30;
const RUNS = 300;

// Mouse reporting wins; a full-screen program without it gets arrows when it
// left alternate scroll on; anything else scrolls the page.
const routes = [
  [{ mouseReporting: true, alternateScreen: true, alternateScroll: true }, WheelRoute.REPORT],
  [{ mouseReporting: true, alternateScreen: false, alternateScroll: false }, WheelRoute.REPORT],
  [{ mouseReporting: false, alternateScreen: true, alternateScroll: true }, WheelRoute.ARROWS],
  [{ mouseReporting: false, alternateScreen: true, alternateScroll: false }, WheelRoute.SCROLL],
  [{ mouseReporting: false, alternateScreen: false, alternateScroll: true }, WheelRoute.SCROLL],
];
for (const [state, route] of routes) assert.equal(wheelRoute(state), route, JSON.stringify(state));

// Lines and pages are whole steps already; a page is the screen's rows.
{
  const step = createWheelStepper();
  assert.equal(step(3, DeltaMode.LINE, CELL_HEIGHT_PX, ROWS), 3);
  assert.equal(step(-2, DeltaMode.LINE, CELL_HEIGHT_PX, ROWS), -2);
  assert.equal(createWheelStepper()(1, DeltaMode.PAGE, CELL_HEIGHT_PX, ROWS), MAX_STEPS_PER_EVENT, 'a page is capped');
}

// Pixels add up across events: a trackpad's many small deltas move as far as
// one big one, and none is lost to rounding. Random runs in one direction,
// each event below the cap.
const random = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};
for (let seed = 1; seed <= RUNS; seed++) {
  const next = random(seed);
  const sign = next() < 0.5 ? -1 : 1;
  const step = createWheelStepper();
  let pixels = 0;
  let steps = 0;
  const events = 1 + Math.floor(next() * 40);
  for (let i = 0; i < events; i++) {
    const delta = sign * next() * CELL_HEIGHT_PX * (MAX_STEPS_PER_EVENT - 1);
    pixels += delta;
    steps += step(delta, DeltaMode.PIXEL, CELL_HEIGHT_PX, ROWS);
  }
  assert.equal(steps, Math.trunc(pixels / CELL_HEIGHT_PX), `seed ${seed}: steps follow the pixels`);
}

// Turning the wheel back drops what was left over the other way.
{
  const step = createWheelStepper();
  assert.equal(step(CELL_HEIGHT_PX * 0.9, DeltaMode.PIXEL, CELL_HEIGHT_PX, ROWS), 0);
  assert.equal(step(-CELL_HEIGHT_PX * 0.2, DeltaMode.PIXEL, CELL_HEIGHT_PX, ROWS), 0, 'not a step down');
}

// One wheel event per step, at the cell under the pointer, as Rex sends one
// mouse report per event.
assert.deepEqual(cellAt(25, 40, 10, CELL_HEIGHT_PX, 80, ROWS), { x: 2, y: 2 });
assert.deepEqual(wheelPayload({ x: 2, y: 3 }, -1, 'ctrl'), {
  x: 2,
  y: 3,
  delta_x: 0,
  delta_y: -1,
  delta_mode: DeltaMode.LINE,
  mods: 'ctrl',
});

assert.equal(arrowKey(-1).key, 'arrow_up', 'scrolling up is the up arrow');
assert.equal(arrowKey(1).key, 'arrow_down');
assert.equal(arrowKey(1).action, 'press');

console.log(`wheel ok: ${RUNS} random trackpad runs`);
