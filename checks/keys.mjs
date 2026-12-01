// Self-check for web/keys.mjs: node checks/keys.mjs
//
// The mapping is the whole input path: a wrong name or an unmarked modifier
// turns Ctrl+C into a plain c or a key the server cannot name.

import assert from 'node:assert/strict';
import { keyOf, setComposing } from '../web/keys.mjs';

const event = (overrides) => ({
  code: 'KeyA',
  key: 'a',
  repeat: false,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  getModifierState: () => false,
  ...overrides,
});

// W3C codes become the names Rex lists, by splitting the camel case.
assert.equal(keyOf(event({})).key, 'key_a');
assert.equal(keyOf(event({ code: 'KeyZ' })).key, 'key_z');
assert.equal(keyOf(event({ code: 'Digit7', key: '7' })).key, 'digit_7');
assert.equal(keyOf(event({ code: 'ArrowUp', key: 'ArrowUp' })).key, 'arrow_up');
assert.equal(keyOf(event({ code: 'NumpadAdd', key: '+' })).key, 'numpad_add');
assert.equal(keyOf(event({ code: 'ControlLeft', key: 'Control' })).key, 'control_left');
assert.equal(keyOf(event({ code: 'IntlYen', key: '¥' })).key, 'intl_yen');

// Ctrl+C must arrive as ctrl, and the letter must not be mistaken for text.
{
  const key = keyOf(event({ code: 'KeyC', key: 'c', ctrlKey: true }));
  assert.equal(key.mods, 'ctrl');
  assert.equal(key.text, 'c');
}

// Shift+A is an A, so the layout used shift up; Ctrl+Shift+A is not.
assert.equal(keyOf(event({ key: 'A', shiftKey: true })).consumed_mods, 'shift');
assert.equal(keyOf(event({ key: 'A', shiftKey: true, ctrlKey: true })).consumed_mods, 'shift');
assert.equal(keyOf(event({})).consumed_mods, '', 'shift was not pressed');

// Shift+Tab and shift+arrow keep shift: the encoder turns them into back-tab
// and shift+arrow, so the server must see it.
assert.equal(keyOf(event({ code: 'Tab', key: 'Tab', shiftKey: true })).consumed_mods, '');
assert.equal(keyOf(event({ code: 'ArrowUp', key: 'ArrowUp', shiftKey: true })).consumed_mods, '');
assert.equal(keyOf(event({ code: 'Tab', key: 'Tab', shiftKey: true })).mods, 'shift');

// Keys that type nothing still send what a program expects.
assert.equal(keyOf(event({ code: 'Enter', key: 'Enter' })).text, '\r');
assert.equal(keyOf(event({ code: 'Tab', key: 'Tab' })).text, '\t');
assert.equal(keyOf(event({ code: 'ArrowUp', key: 'ArrowUp' })).text, '');
assert.equal(keyOf(event({ code: 'ArrowUp', key: 'ArrowUp' })).unshifted_codepoint, 0);

// The unshifted code point follows the layout: 97 for KeyA, 55 for Digit7.
assert.equal(keyOf(event({})).unshifted_codepoint, 97);
assert.equal(keyOf(event({ code: 'Digit7', key: '7' })).unshifted_codepoint, 55);
assert.equal(keyOf(event({ code: 'Space', key: ' ' })).unshifted_codepoint, 32);

// Locks come after the held modifiers, and repeat is reported as such.
{
  const key = keyOf(
    event({ ctrlKey: true, altKey: true, repeat: true, getModifierState: (lock) => lock === 'CapsLock' }),
  );
  assert.equal(key.mods, 'ctrl+alt+caps_lock');
  assert.equal(key.action, 'repeat');
}

// A composition is the input method's, so the server must not commit it.
setComposing(true);
assert.equal(keyOf(event({ key: 'n' })).composing, true);
setComposing(false);
assert.equal(keyOf(event({ key: 'n' })).composing, false);

console.log('keys ok');
