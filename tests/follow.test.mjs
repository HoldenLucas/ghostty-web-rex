// Properties of createFollower (web/follow.mjs), driven through random
// sequences of what the server and the network do, against a fake Rex.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { createFollower } from '../web/follow.mjs';
import { PaneFocus, PaneMode, panesOf } from '../web/layout.mjs';

const TERMINAL = 'com.superlogical.terminal';
const BLOCKS = ['block:a', 'block:b', 'block:c', 'block:d', 'block:e'];
// A block keeps its creator for life; one of them is not a terminal.
const CREATOR_OF = { 'block:a': TERMINAL, 'block:b': TERMINAL, 'block:c': TERMINAL, 'block:d': TERMINAL, 'block:e': 'com.superlogical.show' };
const FITTED = { cols: 80, rows: 24 };
const RETRY_MS = 1;

const tick = () => new Promise((resolve) => setTimeout(resolve, RETRY_MS * 3));

// A window of distinct blocks side by side, one of them focused.
const windows = gs.composite((tc) => {
  const ids = tc.draw(gs.subsequences(BLOCKS).filter((picked) => picked.length > 0), 'blocks');
  const focused = tc.draw(gs.sampledFrom(ids), 'focused');
  const width = 1 / ids.length;
  const leaves = ids.map((blockId, index) => ({ rect: [index * width, 0, width, 1], block_id: blockId, split: null }));
  const layout = leaves.reduce((before, after) => ({
    rect: [0, 0, 1, 1],
    block_id: null,
    split: { split_id: `split:${after.block_id}`, direction: 'horizontal', ratio: 0.5, before, after },
  }));
  return {
    window_id: 'window:1',
    focused_block_id: focused,
    layers: [{ layer_id: 'layer:0', kind: 'tiled', bounds: [0, 0, 1, 1], layout, blocks: ids.map((id) => ({ block_id: id, creator_name: CREATOR_OF[id] })) }],
  };
});

const fakeRex = () => {
  const rex = {
    view: undefined,
    failScreen: new Set(),
    streams: [],
    resizes: [],
    owned: [],
    async ticket(blockId) {
      return { ticket: blockId };
    },
    async screen(extra, blockId) {
      if (rex.failScreen.delete(blockId)) throw new Error(`no screen for ${blockId}`);
      return { content: `screen-${blockId}` };
    },
    async resize(cols, rows, blockId) {
      rex.resizes.push([blockId, cols, rows]);
    },
    async ownBlocks(blockIds) {
      rex.owned.push(blockIds);
    },
    streamBlock(ticket, handlers) {
      let end;
      const stream = { blockId: ticket, handlers, closed: false, ended: false, done: new Promise((resolve) => (end = resolve)) };
      stream.end = () => {
        stream.ended = true;
        end();
      };
      stream.close = () => {
        stream.closed = true;
        end();
      };
      rex.streams.push(stream);
      queueMicrotask(() => handlers.onLive?.());
      return stream;
    },
  };
  rex.viewResult = () => ({ active_window_id: 'window:1', windows: rex.view ? [rex.view] : [] });
  return rex;
};

const fakePane = (blockId) => ({
  blockId,
  terminal: { cols: 0, rows: 0, write() {}, resize(cols, rows) { this.cols = cols; this.rows = rows; } },
  focus: undefined,
  keyboard: 0,
  disposed: false,
  place() { this.terminal.resize(FITTED.cols, FITTED.rows); },
  fitted: () => FITTED,
  setFocus(focus) { this.focus = focus; },
  takeKeyboard() { this.keyboard++; },
  dispose() { this.disposed = true; },
});

const Op = Object.freeze({ VIEW: 'view', FOLLOW: 'follow', DROP: 'drop', FAIL: 'fail', CLAIM: 'claim', MODE: 'mode', REOPEN: 'reopen' });

test('random server and network events keep panes, streams and focus consistent', () =>
  hegel.testAsync(async (tc) => {
    const rex = fakeRex();
    const created = [];
    let mode = PaneMode.TILED;
    let keyboardPane;
    const { follow, claim, reopen, panes } = createFollower({
      rex: { ...rex, view: async () => rex.viewResult(), ticket: rex.ticket, screen: rex.screen, resize: rex.resize, ownBlocks: rex.ownBlocks, streamBlock: rex.streamBlock },
      createPane: (blockId) => {
        const pane = fakePane(blockId);
        const take = pane.takeKeyboard.bind(pane);
        pane.takeKeyboard = () => {
          take();
          keyboardPane = pane;
        };
        created.push(pane);
        return pane;
      },
      drawTabs: () => {},
      mode: () => mode,
      retryMs: RETRY_MS,
    });

    rex.view = tc.draw(windows, 'first window');
    const steps = tc.draw(gs.integers({ minValue: 1, maxValue: 20 }), 'steps');

    for (let step = 0; step < steps; step++) {
      const op = tc.draw(gs.sampledFrom(Object.values(Op)), `op ${step}`);
      if (op === Op.VIEW) rex.view = tc.draw(windows, 'window');
      if (op === Op.FAIL) rex.failScreen.add(tc.draw(gs.sampledFrom(BLOCKS), 'fails'));
      if (op === Op.MODE) mode = mode === PaneMode.TILED ? PaneMode.SINGLE : PaneMode.TILED;
      if (op === Op.DROP) {
        const live = rex.streams.filter(({ closed, ended }) => !closed && !ended);
        if (live.length) live[tc.draw(gs.integers({ minValue: 0, maxValue: live.length - 1 }), 'drops')].end();
        await tick(); // the retry is scheduled, not immediate
      }
      if (op === Op.CLAIM) await claim();
      // After a reconnect no stream from before can be trusted: one may have
      // died without closing. Every one is replaced.
      if (op === Op.REOPEN) {
        const before = rex.streams.filter(({ closed, ended }) => !closed && !ended);
        await reopen();
        assert.ok(before.every(({ closed }) => closed), 'a stream from before the reopen is still open');
      }

      const failing = new Set(rex.failScreen);
      await follow();
      const shown = panes();

      // Drawn panes are live; a pane that left took its stream with it.
      for (const pane of shown.values()) assert.ok(!pane.disposed, `${pane.blockId} drawn but disposed`);
      for (const pane of created.filter(({ disposed }) => disposed)) {
        const streams = rex.streams.filter(({ blockId }) => blockId === pane.blockId && pane.disposed);
        assert.ok(streams.every(({ closed, ended }) => closed || ended) || shown.has(pane.blockId), `${pane.blockId} left a stream open`);
      }

      // A drawn pane streams on exactly one live connection; anything else none.
      for (const blockId of BLOCKS) {
        const live = rex.streams.filter((s) => s.blockId === blockId && !s.closed && !s.ended);
        assert.equal(live.length, shown.has(blockId) ? 1 : 0, `${blockId} has ${live.length} live streams`);
      }

      // After a follow: exactly the terminals the window shows, less those whose
      // screen failed just now.
      const wanted = panesOf(rex.view, mode)
        .filter(({ creator }) => !creator || creator === TERMINAL)
        .map(({ blockId }) => blockId)
        .filter((blockId) => !failing.has(blockId) || shown.has(blockId));
      assert.deepEqual([...shown.keys()].sort(), wanted.sort());

      // The focused block's pane shows focus and has the keyboard; no other does.
      const focused = rex.view.focused_block_id;
      for (const [blockId, pane] of shown) {
        assert.equal(pane.focus, blockId === focused ? PaneFocus.FOCUSED : PaneFocus.UNFOCUSED, blockId);
      }
      if (shown.has(focused)) assert.equal(keyboardPane, shown.get(focused), 'the focused pane has the keyboard');
    }
  }));

test('a pane that failed to open comes back on its own, with no other event', () =>
  hegel.testAsync(async (tc) => {
    const rex = fakeRex();
    const window = tc.draw(windows, 'window');
    const terminals = panesOf(window, PaneMode.TILED).filter(({ creator }) => creator === TERMINAL);
    tc.assume(terminals.length > 0);
    const failing = tc.draw(gs.sampledFrom(terminals.map(({ blockId }) => blockId)), 'failing');
    rex.view = window;
    rex.failScreen.add(failing);

    const { follow, panes } = createFollower({
      rex: { ...rex, view: async () => rex.viewResult(), ticket: rex.ticket, screen: rex.screen, resize: rex.resize, ownBlocks: rex.ownBlocks, streamBlock: rex.streamBlock },
      createPane: fakePane,
      drawTabs: () => {},
      mode: () => PaneMode.TILED,
      retryMs: RETRY_MS,
    });

    await follow();
    assert.ok(!panes().has(failing), 'the failed pane is not drawn blank');
    await tick();
    await tick();
    assert.ok(panes().has(failing), 'it is drawn after the retry');
  }));

// A retry runs on its own, with nothing to catch what it throws, as when the
// connection has dropped and every call fails.
test('a retry that fails leaves no rejection unhandled', async () => {
  const rex = fakeRex();
  rex.view = { window_id: 'window:1', focused_block_id: 'block:a', layers: [{ layer_id: 'layer:0', kind: 'tiled', bounds: [0, 0, 1, 1], layout: { rect: [0, 0, 1, 1], block_id: 'block:a', split: null }, blocks: [{ block_id: 'block:a', creator_name: TERMINAL }] }] };
  let connected = true;
  const { follow } = createFollower({
    rex: {
      ...rex,
      view: async () => {
        if (!connected) throw new Error('control not connected');
        return rex.viewResult();
      },
    },
    createPane: fakePane,
    drawTabs: () => {},
    mode: () => PaneMode.TILED,
    retryMs: RETRY_MS,
  });

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    await follow();
    connected = false;
    rex.streams[0].end(); // the stream drops with the connection; a retry is scheduled
    await tick();
    await tick();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled.map((error) => error.message), []);
});
