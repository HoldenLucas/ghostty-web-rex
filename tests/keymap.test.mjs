// Properties of web/keymap.mjs: which key presses run which of the client's
// bindings (llms.txt, client.keymap), given keys as client.key carries them.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { FORWARD_ACTION, Outcome, createKeymap } from '../web/keymap.mjs';

const SPLIT = 'pane.split';
const CLOSE = 'pane.close';
const PERFORMABLE = new Set([SPLIT, CLOSE, FORWARD_ACTION]);

const MODS = ['shift', 'ctrl', 'alt', 'super'];
// Every way a binding may spell each modifier.
const MOD_SPELLINGS = { shift: ['shift'], ctrl: ['ctrl', 'control'], alt: ['alt', 'opt', 'option'], super: ['super', 'cmd', 'command'] };

// Keys that type nothing, by Rex name, with the names a binding may use.
const NAMED = {
  arrow_left: ['left', 'arrow_left'],
  arrow_right: ['right', 'arrow_right'],
  arrow_up: ['up', 'arrow_up'],
  arrow_down: ['down', 'arrow_down'],
  enter: ['enter', 'return'],
  escape: ['esc', 'escape'],
  tab: ['tab'],
  page_up: ['pageup', 'page_up'],
  page_down: ['pagedown', 'page_down'],
  f5: ['f5'],
};

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');
const DIGITS = '0123456789'.split('');

const codeOf = (name) => name.split('_').map((word) => word[0].toUpperCase() + word.slice(1)).join('');

// A key press as client.key carries it, and how a binding may spell it.
const presses = gs.composite((tc) => {
  const mods = MODS.filter((mod) => tc.draw(gs.booleans(), mod));
  const kind = tc.draw(gs.sampledFrom(['letter', 'digit', 'named']), 'kind');

  if (kind === 'named') {
    const key = tc.draw(gs.sampledFrom(Object.keys(NAMED)), 'named');
    return { mods, key, text: '', unshifted: 0, spellings: NAMED[key], physical: codeOf(key) };
  }

  const character = tc.draw(gs.sampledFrom(kind === 'letter' ? LETTERS : DIGITS), 'character');
  const key = kind === 'letter' ? `key_${character}` : `digit_${character}`;
  const shifted = mods.includes('shift') && kind === 'letter';
  return {
    mods,
    key,
    text: shifted ? character.toUpperCase() : character,
    consumed: shifted ? 'shift' : '',
    unshifted: character.codePointAt(0),
    spellings: kind === 'letter' ? [character, character.toUpperCase()] : [character],
    physical: kind === 'letter' ? `Key${character.toUpperCase()}` : `Digit${character}`,
  };
});

const rexKeyOf = (press) => ({
  key: press.key,
  mods: press.mods.join('+'),
  consumed_mods: press.consumed ?? '',
  composing: false,
  text: press.text,
  unshifted_codepoint: press.unshifted,
  action: 'press',
});

// One spelling of a press: its modifiers in any order and under any alias, the
// key by what it types or by its position.
const spell = (tc, press) => {
  const mods = tc.draw(gs.permutations(press.mods), 'mod order').map((mod) => tc.draw(gs.sampledFrom(MOD_SPELLINGS[mod]), `${mod} as`));
  const key = tc.draw(gs.booleans(), 'physical') ? `[${press.physical}]` : tc.draw(gs.sampledFrom(press.spellings), 'key as');
  return [...mods, key].join('+');
};

const samePress = (a, b) => a.key === b.key && a.mods.join() === b.mods.join();

test('a binding runs on the key it spells, however it spells it', () =>
  hegel.test((tc) => {
    const press = tc.draw(presses, 'press');
    const keymap = createKeymap([{ keys: [spell(tc, press)], action: SPLIT, args: { direction: 'right' } }], PERFORMABLE);
    assert.deepEqual(keymap.feed(rexKeyOf(press)), { type: Outcome.PERFORM, action: SPLIT, args: { direction: 'right' } });
  }));

test('a binding never runs on another key or other modifiers', () =>
  hegel.test((tc) => {
    const bound = tc.draw(presses, 'bound');
    const pressed = tc.draw(presses, 'pressed');
    tc.assume(!samePress(bound, pressed));
    const keymap = createKeymap([{ keys: [spell(tc, bound)], action: SPLIT }], PERFORMABLE);
    assert.deepEqual(keymap.feed(rexKeyOf(pressed)), { type: Outcome.FORWARD, prefix: [] });
  }));

// The likeliest slip: the right key with other modifiers held, such as ctrl+d
// for a binding on d, or shift+a (typing A) for one on a.
test('a binding never runs on its own key with other modifiers held', () =>
  hegel.test((tc) => {
    const bound = tc.draw(presses, 'bound');
    const mods = MODS.filter((mod) => tc.draw(gs.booleans(), `pressed ${mod}`));
    tc.assume(mods.join() !== bound.mods.join());
    const shifted = mods.includes('shift') && bound.key.startsWith('key_');
    const character = bound.unshifted ? String.fromCodePoint(bound.unshifted) : '';
    const pressed = { ...bound, mods, text: shifted ? character.toUpperCase() : character, consumed: shifted ? 'shift' : '' };

    const keymap = createKeymap([{ keys: [spell(tc, bound)], action: SPLIT }], PERFORMABLE);
    assert.deepEqual(keymap.feed(rexKeyOf(pressed)), { type: Outcome.FORWARD, prefix: [] });
  }));

test('with no bindings every key goes on to the block', () =>
  hegel.test((tc) => {
    const keymap = createKeymap([], PERFORMABLE);
    for (const press of tc.draw(gs.arrays(presses, { maxSize: 10 }), 'presses')) {
      assert.deepEqual(keymap.feed(rexKeyOf(press)), { type: Outcome.FORWARD, prefix: [] });
    }
  }));

test('a sequence waits for each key but the last, then runs', () =>
  hegel.test((tc) => {
    const sequence = tc.draw(gs.arrays(presses, { minSize: 2, maxSize: 4 }), 'sequence');
    const keymap = createKeymap([{ keys: sequence.map((press) => spell(tc, press)), action: CLOSE }], PERFORMABLE);
    const outcomes = sequence.map((press) => keymap.feed(rexKeyOf(press)));
    assert.ok(outcomes.slice(0, -1).every(({ type }) => type === Outcome.WAIT));
    assert.deepEqual(outcomes.at(-1), { type: Outcome.PERFORM, action: CLOSE, args: undefined });
  }));

// The server reads the keys of a sequence that nothing takes: only the last
// goes on to the block, and the next key starts afresh.
test('a sequence broken off sends only the breaking key, and starts over', () =>
  hegel.test((tc) => {
    const [first, second] = [tc.draw(presses, 'first'), tc.draw(presses, 'second')];
    const breaking = tc.draw(presses, 'breaking');
    tc.assume(!samePress(breaking, second));
    tc.assume(!samePress(breaking, first));
    const keymap = createKeymap([{ keys: [spell(tc, first), spell(tc, second)], action: SPLIT }], PERFORMABLE);

    assert.equal(keymap.feed(rexKeyOf(first)).type, Outcome.WAIT);
    assert.deepEqual(keymap.feed(rexKeyOf(breaking)), { type: Outcome.FORWARD, prefix: [] });
    assert.equal(keymap.feed(rexKeyOf(first)).type, Outcome.WAIT);
    assert.equal(keymap.feed(rexKeyOf(second)).type, Outcome.PERFORM);
  }));

// A key bound to a Lua function goes to client.key, with the keys before it in
// prefix, spelled as the binding spells them.
test('a sequence forwarded to Lua carries its earlier keys as the prefix', () =>
  hegel.test((tc) => {
    const sequence = tc.draw(gs.arrays(presses, { minSize: 1, maxSize: 3 }), 'sequence');
    const keys = sequence.map((press) => spell(tc, press));
    const keymap = createKeymap([{ keys, action: FORWARD_ACTION }], PERFORMABLE);
    const outcomes = sequence.map((press) => keymap.feed(rexKeyOf(press)));
    assert.deepEqual(outcomes.at(-1), { type: Outcome.FORWARD, prefix: keys.slice(0, -1) });
  }));

test('of bindings on one key, the first the client can perform runs', () =>
  hegel.test((tc) => {
    const press = tc.draw(presses, 'press');
    const firstAvailable = tc.draw(gs.booleans(), 'first available');
    const keymap = createKeymap(
      [
        { keys: [spell(tc, press)], action: firstAvailable ? SPLIT : 'pane.unknown' },
        { keys: [spell(tc, press)], action: CLOSE },
      ],
      PERFORMABLE,
    );
    assert.equal(keymap.feed(rexKeyOf(press)).action, firstAvailable ? SPLIT : CLOSE);
  }));

// The client decides which mode is active; this one never enters any.
// TODO: client.mode.enter and modes.
test('bindings in a mode never run', () =>
  hegel.test((tc) => {
    const press = tc.draw(presses, 'press');
    const keymap = createKeymap([{ keys: [spell(tc, press)], action: SPLIT, mode: 'resize' }], PERFORMABLE);
    assert.equal(keymap.feed(rexKeyOf(press)).type, Outcome.FORWARD);
  }));

test('a key bound by what it types with shift matches that text', () => {
  const percent = { key: 'digit_5', mods: 'shift', consumed_mods: 'shift', composing: false, text: '%', unshifted_codepoint: 53, action: 'press' };
  for (const spelling of ['%', 'shift+5']) {
    const keymap = createKeymap([{ keys: [spelling], action: SPLIT }], PERFORMABLE);
    assert.equal(keymap.feed(percent).type, Outcome.PERFORM, spelling);
  }
});

// The server reads ctrl+D as ctrl+d, so a capital letter in a binding is the
// letter: typing A with shift must not run a binding spelled A.
test('a capital letter in a binding does not match typing it with shift', () => {
  const capitalA = { key: 'key_a', mods: 'shift', consumed_mods: 'shift', composing: false, text: 'A', unshifted_codepoint: 97, action: 'press' };
  const keymap = createKeymap([{ keys: ['A'], action: SPLIT }], PERFORMABLE);
  assert.deepEqual(keymap.feed(capitalA), { type: Outcome.FORWARD, prefix: [] });
});
