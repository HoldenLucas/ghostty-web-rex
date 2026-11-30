// Check how the follower keeps panes alive: retrying a pane that failed to
// open, reopening a stream that ended, skipping blocks that are not terminals,
// sizing reclaimed blocks, and moving the keyboard only when focus moves.
//
//   node checks/follower.mjs
//
// No server needed: Rex and the panes are fakes that record what they are asked.

import assert from 'node:assert/strict';

import { createFollower } from '../web/follow.mjs';
import { PaneFocus, PaneMode } from '../web/layout.mjs';

const TERMINAL = 'com.superlogical.terminal';
const RETRY_MS = 10;
// What a pane's box fits, as the page's FitAddon would say.
const FITTED = { cols: 80, rows: 24 };

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// A window of blocks side by side; each is [blockId, creator].
const viewOf = (blocks, focused) => {
  const width = 1 / blocks.length;
  const leaves = blocks.map(([blockId], index) => ({ rect: [index * width, 0, width, 1], block_id: blockId, split: null }));
  const layout = leaves.reduce((before, after) => ({
    rect: [0, 0, 1, 1],
    block_id: null,
    split: { split_id: `split:${after.block_id}`, direction: 'horizontal', ratio: 0.5, before, after },
  }));
  return {
    active_window_id: 'window:1',
    windows: [
      {
        window_id: 'window:1',
        focused_block_id: focused,
        layers: [
          {
            layer_id: 'layer:0',
            kind: 'tiled',
            bounds: [0, 0, 1, 1],
            layout,
            blocks: blocks.map(([blockId, creator]) => ({ block_id: blockId, creator_name: creator })),
          },
        ],
      },
    ],
  };
};

const fakeRex = () => {
  const rex = {
    current: undefined,
    failScreen: new Set(),
    tickets: [],
    resizes: [],
    owned: [],
    streams: [],
    view: async () => rex.current,
    ticket: async (blockId) => {
      rex.tickets.push(blockId);
      return { ticket: `ticket-${blockId}` };
    },
    screen: async (extra, blockId) => {
      if (rex.failScreen.delete(blockId)) throw new Error(`no screen for ${blockId}`);
      return { content: `screen-${blockId}` };
    },
    resize: async (cols, rows, blockId) => rex.resizes.push([blockId, cols, rows]),
    ownBlocks: async (blockIds) => rex.owned.push(blockIds),
    // Output the stream carries as soon as its snapshot has passed, before the
    // page has read the screen.
    early: new Map(),
    streamBlock: (ticket, handlers) => {
      let end;
      const stream = { ticket, handlers, closed: false, done: new Promise((resolve) => (end = resolve)) };
      stream.end = end;
      stream.close = () => {
        stream.closed = true;
        end();
      };
      rex.streams.push(stream);
      queueMicrotask(() => {
        handlers.onLive?.();
        const blockId = ticket.replace('ticket-', '');
        if (rex.early.has(blockId)) handlers.onVt(rex.early.get(blockId));
      });
      return stream;
    },
  };
  return rex;
};

const fakePane = (blockId) => {
  const terminal = {
    cols: 0,
    rows: 0,
    written: [],
    write(data) {
      this.written.push(data);
    },
    resize(cols, rows) {
      this.cols = cols;
      this.rows = rows;
    },
  };
  return {
    blockId,
    terminal,
    focus: undefined,
    keyboard: 0,
    disposed: false,
    place() {
      terminal.resize(FITTED.cols, FITTED.rows);
    },
    fitted: () => FITTED,
    setFocus(focus) {
      this.focus = focus;
    },
    takeKeyboard() {
      this.keyboard++;
    },
    dispose() {
      this.disposed = true;
    },
  };
};

const setup = () => {
  const rex = fakeRex();
  const created = [];
  const follower = createFollower({
    rex,
    createPane: (blockId) => {
      const pane = fakePane(blockId);
      created.push(pane);
      return pane;
    },
    drawTabs: () => {},
    mode: () => PaneMode.TILED,
    retryMs: RETRY_MS,
  });
  return { rex, created, ...follower };
};

const streamsOf = (rex, blockId) => rex.streams.filter(({ ticket }) => ticket === `ticket-${blockId}`);

// The stream opens before the screen is read, so a prompt printed while the page
// sets the pane up is in one or the other. Output that came before the screen
// is in the screen and is not written twice; what follows it is written. The
// block is sized to what the pane fits, whatever the stream said.
{
  const { rex, follow, panes } = setup();
  rex.current = viewOf([['block:a', TERMINAL]], 'block:a');
  rex.early.set('block:a', 'early-output');
  rex.screen = async (extra, blockId) => {
    assert.equal(streamsOf(rex, blockId).length, 1, 'the stream is open before the screen is read');
    return { content: `screen-${blockId}` };
  };

  await follow();
  streamsOf(rex, 'block:a')[0].handlers.onResize({ cols: 10, rows: 5 });
  streamsOf(rex, 'block:a')[0].handlers.onVt('late-output');

  const written = panes().get('block:a').terminal.written;
  assert.deepEqual(written.slice(1), ['screen-block:a', 'late-output'], 'the screen, then only what came after it');
  assert.deepEqual(rex.resizes, [['block:a', FITTED.cols, FITTED.rows]], 'the block is sized to the pane');
}

// A pane that fails to open is dropped, not left blank, and the next follow
// tries it again. The follow itself still succeeds.
{
  const { rex, follow, panes, created } = setup();
  rex.current = viewOf([['block:a', TERMINAL], ['block:b', TERMINAL]], 'block:a');
  rex.failScreen.add('block:b');

  await follow();
  assert.deepEqual([...panes().keys()], ['block:a'], 'a pane that failed to open is not kept');
  assert.ok(created.find((pane) => pane.blockId === 'block:b').disposed, 'the failed pane is disposed');

  await follow();
  assert.deepEqual([...panes().keys()].sort(), ['block:a', 'block:b'], 'the next follow opens it again');
  assert.equal(streamsOf(rex, 'block:b').filter(({ closed }) => !closed).length, 1, 'and streams it, once');
}

// A block that is not a terminal gets no terminal pane and no ticket.
{
  const { rex, follow, panes } = setup();
  rex.current = viewOf([['block:a', TERMINAL], ['block:show', 'com.superlogical.show']], 'block:a');

  await follow();
  assert.deepEqual([...panes().keys()], ['block:a'], 'only the terminal is drawn');
  assert.ok(!rex.tickets.includes('block:show'), 'nothing asks for a non-terminal stream');
}

// Claiming again sends the pane's own size: another client may have resized
// the block, and the stream resized the terminal to match.
{
  const { rex, follow, claim, panes } = setup();
  rex.current = viewOf([['block:a', TERMINAL]], 'block:a');
  await follow();

  streamsOf(rex, 'block:a')[0].handlers.onResize({ cols: 200, rows: 60 });
  assert.equal(panes().get('block:a').terminal.cols, 200, 'the stream sized the terminal to the other client');

  rex.resizes.length = 0;
  await claim();
  assert.deepEqual(rex.owned.at(-1), ['block:a'], 'claim takes the block back');
  assert.deepEqual(rex.resizes, [['block:a', FITTED.cols, FITTED.rows]], 'and sends the size the pane fits');
  assert.equal(panes().get('block:a').terminal.cols, FITTED.cols, 'the terminal is back to the pane size');
}

// A stream that ends while its block is still drawn is reopened; one that ends
// because its pane left is not.
{
  const { rex, follow, panes } = setup();
  rex.current = viewOf([['block:a', TERMINAL], ['block:b', TERMINAL]], 'block:a');
  await follow();

  streamsOf(rex, 'block:a')[0].end();
  await tick(RETRY_MS * 5);
  assert.equal(streamsOf(rex, 'block:a').length, 2, 'an ended stream is opened again');
  assert.ok(panes().has('block:a'), 'its pane is still drawn');

  rex.current = viewOf([['block:a', TERMINAL]], 'block:a');
  await follow();
  await tick(RETRY_MS * 5);
  assert.equal(streamsOf(rex, 'block:b').length, 1, 'a pane that left is not reopened');
}

// The keyboard moves only when focus does, so a follow caused by some other
// client's change does not pull it back.
{
  const { rex, follow, panes } = setup();
  rex.current = viewOf([['block:a', TERMINAL], ['block:b', TERMINAL]], 'block:a');
  await follow();
  await follow();

  assert.equal(panes().get('block:a').keyboard, 1, 'the focused pane takes the keyboard once');
  assert.equal(panes().get('block:a').focus, PaneFocus.FOCUSED);
  assert.equal(panes().get('block:b').focus, PaneFocus.UNFOCUSED);
  assert.equal(panes().get('block:b').keyboard, 0);

  rex.current = viewOf([['block:a', TERMINAL], ['block:b', TERMINAL]], 'block:b');
  await follow();
  assert.equal(panes().get('block:b').keyboard, 1, 'a pane that gains focus takes the keyboard');
  assert.equal(panes().get('block:a').keyboard, 1, 'the one that lost it is not asked again');
}

console.log('follower ok');
