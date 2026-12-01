// Check which panes the page draws for a window, and where.
//
//   node checks/layout.mjs
//
// No server needed: windows are random split trees in session.view's shape.

import assert from 'node:assert/strict';

import { FULL_RECT, PaneMode, TILED_MIN_WIDTH_PX, modeFor, panesOf } from '../web/layout.mjs';

const RUNS = 500;
const MAX_DEPTH = 5;

// A small seeded generator, so a failure names a seed that repeats it.
const random = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

// A layout node covering rect, split at random, with fresh block IDs.
const tree = (next, rect, depth, ids) => {
  if (depth >= MAX_DEPTH || next() < 0.35) {
    const blockId = `block:${ids.length}`;
    ids.push(blockId);
    return { rect, block_id: blockId, split: null };
  }

  const [x, y, w, h] = rect;
  const ratio = 0.1 + next() * 0.8;
  const direction = next() < 0.5 ? 'horizontal' : 'vertical';
  const [before, after] =
    direction === 'horizontal'
      ? [[x, y, w * ratio, h], [x + w * ratio, y, w * (1 - ratio), h]]
      : [[x, y, w, h * ratio], [x, y + h * ratio, w, h * (1 - ratio)]];

  return {
    rect,
    block_id: null,
    split: {
      split_id: `split:${ids.length}`,
      direction,
      ratio,
      before: tree(next, before, depth + 1, ids),
      after: tree(next, after, depth + 1, ids),
    },
  };
};

// Every leaf of a layout, in layout order.
const leavesOf = (node) => (node.split ? [...leavesOf(node.split.before), ...leavesOf(node.split.after)] : [node]);

const windowOf = (next) => {
  const ids = [];
  const layout = tree(next, FULL_RECT, 0, ids);
  const focused = ids[Math.floor(next() * ids.length)];
  return {
    layout,
    window: {
      window_id: 'window:1',
      focused_block_id: focused,
      layers: [{ layer_id: 'layer:0', kind: 'tiled', bounds: FULL_RECT, layout, blocks: [] }],
    },
  };
};

for (let seed = 1; seed <= RUNS; seed++) {
  const next = random(seed);
  const { layout, window } = windowOf(next);
  const leaves = leavesOf(layout);
  const label = `seed ${seed}`;

  // Tiled: one pane per leaf, where the server put it.
  const tiled = panesOf(window, PaneMode.TILED);
  assert.deepEqual(
    tiled.map(({ blockId, rect }) => [blockId, rect]),
    leaves.map(({ block_id, rect }) => [block_id, rect]),
    `${label}: tiled draws every leaf at its rect`,
  );

  // Single: the focused block alone, filling the window.
  assert.deepEqual(
    panesOf(window, PaneMode.SINGLE).map(({ blockId, rect }) => [blockId, rect]),
    [[window.focused_block_id, FULL_RECT]],
    `${label}: single draws the focused block full size`,
  );

  // A zoomed block fills the window in either mode.
  const zoomed = { ...window, zoomed_block_id: window.focused_block_id, tiled_zoomed_block_id: window.focused_block_id };
  for (const mode of [PaneMode.TILED, PaneMode.SINGLE]) {
    assert.deepEqual(
      panesOf(zoomed, mode).map(({ blockId, rect }) => [blockId, rect]),
      [[window.focused_block_id, FULL_RECT]],
      `${label}: ${mode} draws a zoomed block alone`,
    );
  }

  // A floating layer draws over the tiled one; a minimized one not at all.
  const floatingLeaf = { rect: [0.25, 0.25, 0.5, 0.5], block_id: 'block:float', split: null };
  const floating = { layer_id: 'layer:1', kind: 'floating', bounds: floatingLeaf.rect, layout: floatingLeaf, blocks: [] };
  const withFloat = { ...window, layers: [...window.layers, floating] };
  const drawn = panesOf(withFloat, PaneMode.TILED);
  assert.equal(drawn.at(-1).blockId, 'block:float', `${label}: a floating pane draws last`);
  assert.ok(drawn.at(-1).layer > drawn[0].layer, `${label}: a floating pane sits above the tiled ones`);

  const minimized = { ...withFloat, layers: [window.layers[0], { ...floating, state: 'minimized' }] };
  assert.equal(panesOf(minimized, PaneMode.TILED).length, leaves.length, `${label}: a minimized layer draws nothing`);
}

// No window, or no focused block, draws nothing.
assert.deepEqual(panesOf(undefined, PaneMode.TILED), []);
assert.deepEqual(panesOf({ window_id: 'window:1', layers: [] }, PaneMode.SINGLE), []);

// Auto tiles on a wide screen and shows one pane on a narrow one; a choice wins.
assert.equal(modeFor(PaneMode.AUTO, TILED_MIN_WIDTH_PX), PaneMode.TILED);
assert.equal(modeFor(PaneMode.AUTO, TILED_MIN_WIDTH_PX - 1), PaneMode.SINGLE);
assert.equal(modeFor(PaneMode.SINGLE, TILED_MIN_WIDTH_PX * 2), PaneMode.SINGLE);
assert.equal(modeFor(PaneMode.TILED, 1), PaneMode.TILED);

console.log(`layout ok: ${RUNS} random windows`);
