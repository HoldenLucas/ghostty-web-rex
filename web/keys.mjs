// Turn a browser KeyboardEvent into the key event Rex wants.
//
// Rex names the physical key after its W3C code in snake_case (KeyA is key_a),
// takes the modifiers joined in a fixed order, and needs the text the key typed
// so its encoder can tell a letter from a shortcut. Documented in the server's
// GET /llms.txt, under client.key.
//
// Kept apart from the page so it can be checked without a browser.

const MODIFIERS = [
  ['shiftKey', 'shift'],
  ['ctrlKey', 'ctrl'],
  ['altKey', 'alt'],
  ['metaKey', 'super'],
];

// The locks are part of the string too, after the held modifiers, so a binding
// can tell whether one is on.
const LOCKS = [
  ['CapsLock', 'caps_lock'],
  ['NumLock', 'num_lock'],
];

// Keys that type nothing still mean something to a program: Enter is a CR and
// Tab a tab.
const CONTROL_TEXT = { Enter: '\r', Tab: '\t', Backspace: '\x7f', Escape: '\x1b' };

// In ASCII, a letter's lowercase code point is its uppercase one plus 32.
const LOWERCASE_OFFSET = 32;
const SPACE_CODEPOINT = 32;

// An input method owns the keys it is composing, so the server must not send
// them on as if they were complete.
let composing = false;
export const setComposing = (value) => {
  composing = value;
};

export const keyOf = (event) => ({
  key: nameOf(event.code),
  mods: modsOf(event),
  consumed_mods: consumedModsOf(event),
  composing,
  text: textOf(event),
  unshifted_codepoint: unshiftedCodepointOf(event),
  action: event.repeat ? 'repeat' : 'press',
});

// KeyA is key_a, ArrowUp is arrow_up, NumpadAdd is numpad_add. Every code Rex
// lists is its name split on the camel case, so no table is needed. A digit only
// takes a separator after a lowercase letter, which keeps Digit7 as digit_7 and
// leaves F1 as f1.
const nameOf = (code) =>
  code
    .replace(/([a-z])([0-9])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();

// The held modifiers alone, as a wheel event carries them.
export const heldModsOf = (event) =>
  MODIFIERS.filter(([flag]) => event[flag])
    .map(([, name]) => name)
    .join('+');

const modsOf = (event) =>
  [heldModsOf(event), ...LOCKS.filter(([lock]) => event.getModifierState?.(lock)).map(([, name]) => name)]
    .filter(Boolean)
    .join('+');

// Shift is only part of the key when the layout used it up. Shift+A types A, so
// the layout consumed shift and a binding for ctrl+shift+a must not match.
// Shift+Tab and shift+arrow type nothing new, so shift stays and the encoder can
// still see it.
const consumedModsOf = (event) => {
  if (!event.shiftKey) return '';
  const unshifted = unshiftedCodepointOf(event);
  if (!unshifted) return '';
  return textOf(event) === String.fromCodePoint(unshifted) ? '' : 'shift';
};

// One character, counted in code points: an emoji is two UTF-16 units.
const textOf = (event) => ([...event.key].length === 1 ? event.key : (CONTROL_TEXT[event.key] ?? ''));

// The character the key types without shift, for bindings that follow the
// layout rather than the physical key: 97 for KeyA, 55 for Digit7.
const unshiftedCodepointOf = (event) => {
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
  if (match?.[1]) return match[1].codePointAt(0) + LOWERCASE_OFFSET;
  if (match?.[2]) return match[2].codePointAt(0);
  if (event.code === 'Space') return SPACE_CODEPOINT;
  return 0;
};
