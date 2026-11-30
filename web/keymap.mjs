// Which key presses run which of this client's bindings. The server resolves
// the keymap (client.keymap in llms.txt) but keeps no state between keys, so
// matching presses to bindings, and waiting through a sequence, is the client's
// job. No DOM, so a check can drive it.
//
// Keys arrive as client.key carries them (keys.mjs).

import { REX_KEYS, nameOf } from './keys.mjs';

// A binding to a Lua function: send the key to client.key, which runs it.
export const FORWARD_ACTION = 'client.key.forward';

export const Outcome = Object.freeze({
  PERFORM: 'perform', // run the binding's action; the key goes nowhere else
  WAIT: 'wait', // a sequence has begun; hold the key
  FORWARD: 'forward', // send the key to client.key, with prefix
});

const MOD_NAMES = {
  shift: 'shift',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  opt: 'alt',
  option: 'alt',
  super: 'super',
  cmd: 'super',
  command: 'super',
};
const MODS = ['shift', 'ctrl', 'alt', 'super'];

// Names a binding may give a key that types nothing, beyond Rex's own key names.
const KEY_ALIASES = {
  left: 'arrow_left',
  right: 'arrow_right',
  up: 'arrow_up',
  down: 'arrow_down',
  return: 'enter',
  esc: 'escape',
  pageup: 'page_up',
  pagedown: 'page_down',
  del: 'delete',
};

const PHYSICAL = /^\[(\w+)\]$/;

// "ctrl+shift+d" as its modifiers and key. A key that is itself + ends in "++".
// A modifier this client doesn't know leaves the binding unmatchable.
const parse = (spelling) => {
  const plusKey = spelling === '+' || spelling.endsWith('++');
  const parts = plusKey ? [...spelling.slice(0, -1).split('+').filter(Boolean), '+'] : spelling.split('+');
  const key = parts.pop();
  const mods = parts.map((mod) => MOD_NAMES[mod.toLowerCase()]);
  if (mods.some((mod) => !mod) || !key) return null;
  return { mods: modSet(mods), key };
};

const modSet = (mods) => MODS.filter((mod) => mods.includes(mod)).join('+');
const heldMods = (mods) => modSet(mods.split('+'));
const withoutConsumed = (mods, consumed) => modSet(mods.split('+').filter((mod) => !consumed.split('+').includes(mod)));

const isLetter = (character) => character.toLowerCase() !== character.toUpperCase();

/**
 * Does a press match one key of a binding?
 *
 * - `[KeyD]` names the physical key.
 * - A character follows the layout: what the key types without shift, with the
 *   same modifiers (ctrl+d, shift+5); or, for a symbol, what it typed with the
 *   modifiers the layout used up taken off (% for shift+5).
 * - A name such as left or page_up names a key that types nothing.
 */
const matches = (binding, press) => {
  if (!binding) return false;
  const mods = heldMods(press.mods);
  const physical = PHYSICAL.exec(binding.key);
  if (physical) return press.key === nameOf(physical[1]) && binding.mods === mods;

  if ([...binding.key].length === 1) {
    const character = binding.key.toLowerCase();
    if (press.unshifted_codepoint && String.fromCodePoint(press.unshifted_codepoint) === character && binding.mods === mods) return true;
    return !isLetter(character) && press.text === binding.key && binding.mods === withoutConsumed(mods, press.consumed_mods);
  }

  const name = binding.key.toLowerCase();
  const rexName = KEY_ALIASES[name] ?? name;
  return REX_KEYS.has(rexName) && press.key === rexName && binding.mods === mods;
};

/**
 * @param {Array<{keys: string[], action: string, args?: object, mode?: string}>} bindings
 *   client.keymap's resolved bindings, in the order to try them.
 * @param {Set<string>} performable The actions this client can run, with
 *   FORWARD_ACTION if it sends Lua's keys on.
 */
export const createKeymap = (bindings, performable) => {
  // TODO: modes, entered with client.mode.enter. Until then their bindings never run.
  const usable = bindings
    .filter(({ mode, action }) => !mode && performable.has(action))
    .map((binding) => ({ ...binding, parsed: binding.keys.map(parse) }));
  let pending = [];

  return {
    /** @returns {{type: string, action?: string, args?: object, prefix?: string[]}} */
    feed(press) {
      const sequence = [...pending, press];

      // When several bindings share the keys, the first decides.
      for (const binding of usable) {
        if (binding.parsed.length < sequence.length) continue;
        if (!sequence.every((key, index) => matches(binding.parsed[index], key))) continue;

        if (binding.parsed.length > sequence.length) {
          pending = sequence;
          return { type: Outcome.WAIT };
        }
        pending = [];
        if (binding.action === FORWARD_ACTION) return { type: Outcome.FORWARD, prefix: binding.keys.slice(0, -1) };
        return { type: Outcome.PERFORM, action: binding.action, args: binding.args };
      }

      // Nothing takes the keys: only the last goes on, as the server would do.
      pending = [];
      return { type: Outcome.FORWARD, prefix: [] };
    },
  };
};
