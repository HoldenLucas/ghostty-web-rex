// Properties of web/keybar.mjs: the keys a phone's keyboard lacks, the
// modifiers held from the bar for the next key, and a typed character as the
// key event client.key carries.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { BAR_KEYS, StickyMod, charKey, createStickyMods } from '../web/keybar.mjs';
import { REX_KEYS } from '../web/keys.mjs';

const MOD_ORDER = ['shift', 'ctrl', 'alt', 'super'];
const STICKY = Object.values(StickyMod);

const sampleKey = (mods = '') => ({ key: 'key_c', mods, consumed_mods: '', composing: false, text: 'c', unshifted_codepoint: 99, action: 'press' });

test('a modifier tapped an odd number of times holds for the next key only', () =>
  hegel.test((tc) => {
    const sticky = createStickyMods();
    const taps = tc.draw(gs.arrays(gs.sampledFrom(STICKY), { maxSize: 8 }), 'taps');
    for (const mod of taps) sticky.toggle(mod);
    const held = STICKY.filter((mod) => taps.filter((tap) => tap === mod).length % 2 === 1);

    assert.deepEqual(sticky.held(), held);
    const own = tc.draw(gs.subsequences(MOD_ORDER), 'own mods');
    const applied = sticky.apply(sampleKey(own.join('+')));
    assert.equal(applied.mods, MOD_ORDER.filter((mod) => own.includes(mod) || held.includes(mod)).join('+'));

    // Spent on that key.
    assert.deepEqual(sticky.held(), []);
    assert.equal(sticky.apply(sampleKey()).mods, '');
  }));

test('the bar keys are keys Rex names', () => {
  for (const { key } of BAR_KEYS) assert.ok(REX_KEYS.has(key.key), key.key);
});

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DIGITS = '0123456789'.split('');

test('a letter or digit is its own key, typing itself, by its unshifted character', () =>
  hegel.test((tc) => {
    const character = tc.draw(gs.sampledFrom([...LETTERS, ...DIGITS]), 'character');
    const key = charKey(character);
    const lower = character.toLowerCase();
    assert.equal(key.key, /[0-9]/.test(character) ? `digit_${character}` : `key_${lower}`);
    assert.equal(key.text, character);
    assert.equal(key.unshifted_codepoint, lower.codePointAt(0));
    // A capital letter is shift, which the layout used up.
    const capital = lower !== character;
    assert.equal(key.mods, capital ? 'shift' : '');
    assert.equal(key.consumed_mods, capital ? 'shift' : '');
  }));

test('any character makes a key Rex accepts, carrying the character as text', () =>
  hegel.test((tc) => {
    const character = tc.draw(gs.text({ minSize: 1, maxSize: 1 }), 'character');
    const key = charKey(character);
    assert.ok(key.key === 'unidentified' || REX_KEYS.has(key.key), key.key);
    assert.equal(key.text, character);
    assert.equal(key.action, 'press');
  }));
