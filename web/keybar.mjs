// The key bar: keys a phone's keyboard lacks, and Ctrl and Alt held for the
// next key. No DOM, so a check can drive it; tabs.mjs draws it.
//
// Keys are built as client.key carries them (keys.mjs).

import { nameOf } from './keys.mjs';

export const StickyMod = Object.freeze({ CTRL: 'ctrl', ALT: 'alt' });

const MOD_ORDER = ['shift', 'ctrl', 'alt', 'super'];

const pressOf = (key, { text = '', mods = '', consumedMods = '', unshifted = 0 } = {}) => ({
  key,
  mods,
  consumed_mods: consumedMods,
  composing: false,
  text,
  unshifted_codepoint: unshifted,
  action: 'press',
});

// What a phone keyboard's Enter and Backspace send as edits, as keys.
export const ENTER_KEY = pressOf('enter', { text: '\r' });
export const BACKSPACE_KEY = pressOf('backspace', { text: '\x7f' });

// Escape and Tab type their control characters, as keys.mjs sends them.
export const BAR_KEYS = [
  { label: 'Esc', title: 'Escape', key: pressOf('escape', { text: '\x1b' }) },
  { label: 'Tab', title: 'Tab', key: pressOf('tab', { text: '\t' }) },
  { label: '←', title: 'Left', key: pressOf('arrow_left') },
  { label: '↓', title: 'Down', key: pressOf('arrow_down') },
  { label: '↑', title: 'Up', key: pressOf('arrow_up') },
  { label: '→', title: 'Right', key: pressOf('arrow_right') },
];

// Characters a US layout types without shift, by the key that types them.
const UNSHIFTED_KEYS = {
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '`': 'Backquote',
  ' ': 'Space',
};

/**
 * A character from the phone's keyboard as a key, for when a modifier from the
 * bar is held: ctrl and c typed is ctrl+c. Its key follows a US layout, which
 * is what bindings and the encoder read; any other character is unidentified
 * and carries only its text.
 */
export const charKey = (character) => {
  if (/^[a-zA-Z]$/.test(character)) {
    const lower = character.toLowerCase();
    const capital = lower !== character;
    return pressOf(nameOf(`Key${lower.toUpperCase()}`), {
      text: character,
      mods: capital ? 'shift' : '',
      consumedMods: capital ? 'shift' : '',
      unshifted: lower.codePointAt(0),
    });
  }
  if (/^[0-9]$/.test(character)) return pressOf(nameOf(`Digit${character}`), { text: character, unshifted: character.codePointAt(0) });

  const code = UNSHIFTED_KEYS[character];
  if (code) return pressOf(nameOf(code), { text: character, unshifted: character.codePointAt(0) });
  return pressOf(nameOf(''), { text: character });
};

/**
 * Modifiers tapped on the bar, held for the next key only. Tapping one again
 * lets it go.
 *
 * @param {(held: string[]) => void} [onChange] To redraw the bar.
 */
export const createStickyMods = (onChange = () => {}) => {
  const held = new Set();
  const order = Object.values(StickyMod);
  const list = () => order.filter((mod) => held.has(mod));

  return {
    held: list,

    toggle(mod) {
      if (held.has(mod)) held.delete(mod);
      else held.add(mod);
      onChange(list());
    },

    // The key with the held modifiers added to its own, which spends them.
    apply(key) {
      if (!held.size) return key;
      const own = key.mods ? key.mods.split('+') : [];
      const mods = [
        ...MOD_ORDER.filter((mod) => own.includes(mod) || held.has(mod)),
        ...own.filter((mod) => !MOD_ORDER.includes(mod)), // locks, which come after
      ];
      held.clear();
      onChange(list());
      return { ...key, mods: mods.join('+') };
    },
  };
};
