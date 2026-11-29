// Properties of web/layout.mjs: which panes a window shows and where, and
// which mode a width and a setting choose.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { FULL_RECT, PaneMode, TILED_MIN_WIDTH_PX, modeFor, panesOf } from '../web/layout.mjs';

const TERMINAL = 'com.superlogical.terminal';
const CREATORS = [TERMINAL, 'com.superlogical.show', undefined];

// A split tree in session.view's shape: rect-carrying nodes, with block IDs
// numbered in layout order. Rects are what the server would send.
const splitTree = gs.recursive(
  gs.just({ leaf: true }),
  (children) =>
    gs
      .tuples(children, children, gs.sampledFrom(['horizontal', 'vertical']), gs.floats({ minValue: 0.1, maxValue: 0.9 }))
      .map(([before, after, direction, ratio]) => ({ before, after, direction, ratio })),
  { maxLeaves: 12 },
);

let nextId = 0;
const toLayout = (shape, rect) => {
  if (shape.leaf) return { rect, block_id: `block:${nextId++}`, split: null };
  const [x, y, w, h] = rect;
  const { ratio } = shape;
  const [beforeRect, afterRect] =
    shape.direction === 'horizontal'
      ? [[x, y, w * ratio, h], [x + w * ratio, y, w * (1 - ratio), h]]
      : [[x, y, w, h * ratio], [x, y + h * ratio, w, h * (1 - ratio)]];
  return {
    rect,
    block_id: null,
    split: { split_id: `split:${nextId++}`, direction: shape.direction, ratio, before: toLayout(shape.before, beforeRect), after: toLayout(shape.after, afterRect) },
  };
};

const leavesOf = (node) => (node.split ? [...leavesOf(node.split.before), ...leavesOf(node.split.after)] : [node]);

// A window with one tiled layer, a creator per block and one of them focused.
const windows = gs.composite((tc) => {
  nextId = 0;
  const layout = toLayout(tc.draw(splitTree, 'tree'), FULL_RECT);
  const leaves = leavesOf(layout);
  const creators = leaves.map(() => tc.draw(gs.sampledFrom(CREATORS)));
  const focused = leaves[tc.draw(gs.integers({ minValue: 0, maxValue: leaves.length - 1 }))].block_id;
  return {
    window_id: 'window:1',
    focused_block_id: focused,
    layers: [
      {
        layer_id: 'layer:0',
        kind: 'tiled',
        bounds: FULL_RECT,
        layout,
        blocks: leaves.map((leaf, index) => ({ block_id: leaf.block_id, creator_name: creators[index] })),
      },
    ],
  };
});

test('tiled draws every leaf, in layout order, at the rect the server gave it', () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    const leaves = leavesOf(window.layers[0].layout);
    assert.deepEqual(
      panesOf(window, PaneMode.TILED).map(({ blockId, rect }) => [blockId, rect]),
      leaves.map(({ block_id, rect }) => [block_id, rect]),
    );
  }));

test("every pane carries its block's creator", () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    const mode = tc.draw(gs.sampledFrom([PaneMode.TILED, PaneMode.SINGLE]), 'mode');
    const creators = new Map(window.layers[0].blocks.map((block) => [block.block_id, block.creator_name]));
    for (const pane of panesOf(window, mode)) assert.equal(pane.creator, creators.get(pane.blockId));
  }));

test('single draws the focused block alone, filling the window', () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    assert.deepEqual(
      panesOf(window, PaneMode.SINGLE).map(({ blockId, rect }) => [blockId, rect]),
      [[window.focused_block_id, FULL_RECT]],
    );
  }));

test('a zoomed block is drawn alone, filling the window, in either mode', () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    const mode = tc.draw(gs.sampledFrom([PaneMode.TILED, PaneMode.SINGLE]), 'mode');
    const zoomed = { ...window, zoomed_block_id: window.focused_block_id };
    assert.deepEqual(
      panesOf(zoomed, mode).map(({ blockId, rect }) => [blockId, rect]),
      [[window.focused_block_id, FULL_RECT]],
    );
  }));

test('a minimized floating layer adds no panes; a normal one draws above', () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    const state = tc.draw(gs.sampledFrom(['minimized', undefined]), 'state');
    const leaf = { rect: [0.25, 0.25, 0.5, 0.5], block_id: 'block:float', split: null };
    const floating = { layer_id: 'layer:1', kind: 'floating', bounds: leaf.rect, layout: leaf, blocks: [], state };
    const tiled = panesOf(window, PaneMode.TILED);
    const drawn = panesOf({ ...window, layers: [...window.layers, floating] }, PaneMode.TILED);

    if (state === 'minimized') assert.deepEqual(drawn, tiled);
    else assert.deepEqual(drawn, [...tiled, { blockId: 'block:float', creator: undefined, rect: leaf.rect, layer: 1 }]);
  }));

test('auto tiles exactly from the breakpoint up; a chosen mode ignores width', () =>
  hegel.test((tc) => {
    const width = tc.draw(gs.integers({ minValue: 0, maxValue: 10_000 }), 'width');
    const setting = tc.draw(gs.sampledFrom(Object.values(PaneMode)), 'setting');
    const expected = setting !== PaneMode.AUTO ? setting : width >= TILED_MIN_WIDTH_PX ? PaneMode.TILED : PaneMode.SINGLE;
    assert.equal(modeFor(setting, width), expected);
  }));

// session.view: a block zoomed in the tiled layer (zoomed_block_id equal to
// tiled_zoomed_block_id) draws over the whole window, behind floating layers.
test('a block zoomed in the tiled layer fills the window behind the floating layers', () =>
  hegel.test((tc) => {
    const window = tc.draw(windows, 'window');
    const leaf = { rect: [0.25, 0.25, 0.5, 0.5], block_id: 'block:float', split: null };
    const floating = { layer_id: 'layer:1', kind: 'floating', bounds: leaf.rect, layout: leaf, blocks: [] };
    const zoomed = {
      ...window,
      zoomed_block_id: window.focused_block_id,
      tiled_zoomed_block_id: window.focused_block_id,
      layers: [...window.layers, floating],
    };
    assert.deepEqual(
      panesOf(zoomed, PaneMode.TILED).map(({ blockId, rect, layer }) => [blockId, rect, layer]),
      [
        [window.focused_block_id, FULL_RECT, 0],
        ['block:float', leaf.rect, 1],
      ],
    );
  }));
