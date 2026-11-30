// Properties of web/actions.mjs: the pane actions this client performs itself,
// for its key bindings, its buttons and other clients' client.perform.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { CLIENT_ACTIONS, DEFAULT_BINDINGS, PaneAction, SplitDirection, performAction, splitOf } from '../web/actions.mjs';

const BLOCK = 'block:focused';

const fakeRex = () => {
  const calls = [];
  return {
    calls,
    newSplit: async (anchorId, split) => calls.push(['split', anchorId, split]),
    closeBlock: async (blockId) => calls.push(['close', blockId]),
  };
};

// Where the new pane goes, as session.new_split takes it: horizontal is side by
// side, and after is the right or bottom part.
const PLACEMENT = {
  [SplitDirection.RIGHT]: { direction: 'horizontal', side: 'after' },
  [SplitDirection.LEFT]: { direction: 'horizontal', side: 'before' },
  [SplitDirection.DOWN]: { direction: 'vertical', side: 'after' },
  [SplitDirection.UP]: { direction: 'vertical', side: 'before' },
};

test('each split direction puts the new pane on that side', () =>
  hegel.test((tc) => {
    const direction = tc.draw(gs.sampledFrom(Object.values(SplitDirection)), 'direction');
    assert.deepEqual(splitOf(direction), PLACEMENT[direction]);
  }));

test('a split splits the pane it was asked for, to the right unless told otherwise', () =>
  hegel.testAsync(async (tc) => {
    const rex = fakeRex();
    const direction = tc.draw(gs.oneOf(gs.just(undefined), gs.sampledFrom(Object.values(SplitDirection))), 'direction');
    await performAction(rex, { action: PaneAction.SPLIT, args: direction ? { direction } : undefined, blockId: BLOCK });
    assert.deepEqual(rex.calls, [['split', BLOCK, PLACEMENT[direction ?? SplitDirection.RIGHT]]]);
  }));

test('a direction named after an Object property is not a direction', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(splitOf(name), undefined, name);
});

test('a close closes the pane it was asked for', async () => {
  const rex = fakeRex();
  await performAction(rex, { action: PaneAction.CLOSE, blockId: BLOCK });
  assert.deepEqual(rex.calls, [['close', BLOCK]]);
});

// client.reply passes the code on to the client that asked, unchanged.
test('an action or direction this client does not have fails as not_supported, and does nothing', () =>
  hegel.testAsync(async (tc) => {
    const rex = fakeRex();
    const unknownAction = tc.draw(gs.booleans(), 'unknown action');
    const request = unknownAction
      ? { action: tc.draw(gs.text({ minSize: 1 }).filter((name) => !Object.values(PaneAction).includes(name)), 'action'), blockId: BLOCK }
      : { action: PaneAction.SPLIT, args: { direction: tc.draw(gs.text().filter((name) => !Object.values(SplitDirection).includes(name)), 'direction') }, blockId: BLOCK };

    await assert.rejects(performAction(rex, request), { code: 'not_supported' });
    assert.deepEqual(rex.calls, []);
  }));

test('every default binding names an action the client declares', () => {
  const declared = new Set(CLIENT_ACTIONS.map(({ name }) => name));
  for (const binding of DEFAULT_BINDINGS) assert.ok(declared.has(binding.action), binding.action);
  for (const { kind } of CLIENT_ACTIONS) assert.equal(kind, 'client');
});
