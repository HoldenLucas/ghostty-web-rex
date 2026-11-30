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

// The key names client.key accepts (llms.txt). The server refuses any other.
export const REX_KEYS = new Set(
  `backquote backslash bracket_left bracket_right comma digit_0 digit_1 digit_2 digit_3 digit_4 digit_5 digit_6
  digit_7 digit_8 digit_9 equal intl_backslash intl_ro intl_yen key_a key_b key_c key_d key_e key_f key_g key_h key_i
  key_j key_k key_l key_m key_n key_o key_p key_q key_r key_s key_t key_u key_v key_w key_x key_y key_z minus period
  quote semicolon slash alt_left alt_right backspace caps_lock context_menu control_left control_right enter
  meta_left meta_right shift_left shift_right space tab convert kana_mode non_convert delete end help home insert
  page_down page_up arrow_down arrow_left arrow_right arrow_up num_lock numpad_0 numpad_1 numpad_2 numpad_3 numpad_4
  numpad_5 numpad_6 numpad_7 numpad_8 numpad_9 numpad_add numpad_backspace numpad_clear numpad_clear_entry
  numpad_comma numpad_decimal numpad_divide numpad_enter numpad_equal numpad_memory_add numpad_memory_clear
  numpad_memory_recall numpad_memory_store numpad_memory_subtract numpad_multiply numpad_paren_left
  numpad_paren_right numpad_subtract numpad_separator numpad_up numpad_down numpad_right numpad_left numpad_begin
  numpad_home numpad_end numpad_insert numpad_delete numpad_page_up numpad_page_down escape f1 f2 f3 f4 f5 f6 f7 f8
  f9 f10 f11 f12 f13 f14 f15 f16 f17 f18 f19 f20 f21 f22 f23 f24 f25 fn fn_lock print_screen scroll_lock pause
  browser_back browser_favorites browser_forward browser_home browser_refresh browser_search browser_stop eject
  launch_app_1 launch_app_2 launch_mail media_play_pause media_select media_stop media_track_next
  media_track_previous power sleep audio_volume_down audio_volume_mute audio_volume_up wake_up copy cut paste`.split(/\s+/),
);
export const UNIDENTIFIED = 'unidentified';

// KeyA is key_a, ArrowUp is arrow_up, NumpadAdd is numpad_add. Every code Rex
// lists is its name split on the camel case, so no table is needed. A digit only
// takes a separator after a lowercase letter, which keeps Digit7 as digit_7 and
// leaves F1 as f1. A code Rex doesn't list, such as the empty one Android's
// on-screen keyboards send, or Lang1, is unidentified.
export const nameOf = (code) => {
  const name = code
    .replace(/([a-z])([0-9])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
  return REX_KEYS.has(name) ? name : UNIDENTIFIED;
};

// Keys the browser must still see: paste, and copy on a Mac, as ghostty-web
// leaves them.
export const leftToBrowser = (event) =>
  ((event.ctrlKey || event.metaKey) && event.code === 'KeyV') || (event.metaKey && event.code === 'KeyC');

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
