// Properties of web/keys.mjs: a browser KeyboardEvent as the key event Rex
// wants (llms.txt, client.key).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { heldModsOf, keyOf } from '../web/keys.mjs';

// The key names client.key accepts, from the server's llms.txt: each is a W3C
// KeyboardEvent code in snake_case.
const REX_KEYS = `backquote backslash bracket_left bracket_right comma digit_0 digit_1 digit_2 digit_3 digit_4
digit_5 digit_6 digit_7 digit_8 digit_9 equal intl_backslash intl_ro intl_yen key_a key_b key_c key_d key_e key_f
key_g key_h key_i key_j key_k key_l key_m key_n key_o key_p key_q key_r key_s key_t key_u key_v key_w key_x key_y
key_z minus period quote semicolon slash alt_left alt_right backspace caps_lock context_menu control_left
control_right enter meta_left meta_right shift_left shift_right space tab convert kana_mode non_convert delete end
help home insert page_down page_up arrow_down arrow_left arrow_right arrow_up num_lock numpad_0 numpad_1 numpad_2
numpad_3 numpad_4 numpad_5 numpad_6 numpad_7 numpad_8 numpad_9 numpad_add numpad_backspace numpad_clear
numpad_clear_entry numpad_comma numpad_decimal numpad_divide numpad_enter numpad_equal numpad_memory_add
numpad_memory_clear numpad_memory_recall numpad_memory_store numpad_memory_subtract numpad_multiply
numpad_paren_left numpad_paren_right numpad_subtract numpad_separator numpad_up numpad_down numpad_right
numpad_left numpad_begin numpad_home numpad_end numpad_insert numpad_delete numpad_page_up numpad_page_down escape f1 f2 f3 f4 f5 f6 f7 f8 f9 f10 f11 f12
f13 f14 f15 f16 f17 f18 f19 f20 f21 f22 f23 f24 f25 fn fn_lock print_screen scroll_lock pause browser_back
browser_favorites browser_forward browser_home browser_refresh browser_search browser_stop eject launch_app_1
launch_app_2 launch_mail media_play_pause media_select media_stop media_track_next media_track_previous power sleep
audio_volume_down audio_volume_mute audio_volume_up wake_up copy cut paste`.split(/\s+/);

// The W3C code a Rex name stands for: each word capitalised, joined.
const codeOf = (name) => name.split('_').map((word) => word[0].toUpperCase() + word.slice(1)).join('');

const MODIFIER_ORDER = ['shift', 'ctrl', 'alt', 'super'];

const keyboardEvents = gs.composite((tc) => ({
  code: codeOf(tc.draw(gs.sampledFrom(REX_KEYS), 'name')),
  key: tc.draw(gs.oneOf(gs.text({ minSize: 1, maxSize: 1 }), gs.sampledFrom(['Enter', 'Tab', 'Shift', 'ArrowUp', 'Dead'])), 'key'),
  shiftKey: tc.draw(gs.booleans(), 'shift'),
  ctrlKey: tc.draw(gs.booleans(), 'ctrl'),
  altKey: tc.draw(gs.booleans(), 'alt'),
  metaKey: tc.draw(gs.booleans(), 'meta'),
  repeat: tc.draw(gs.booleans(), 'repeat'),
  getModifierState: () => false,
}));

test('every key Rex names comes back under that name', () =>
  hegel.test((tc) => {
    const name = tc.draw(gs.sampledFrom(REX_KEYS), 'name');
    assert.equal(keyOf({ code: codeOf(name), key: '', getModifierState: () => false }).key, name);
  }));

test('the held modifiers are listed once each, in the fixed order', () =>
  hegel.test((tc) => {
    const event = tc.draw(keyboardEvents, 'event');
    const held = MODIFIER_ORDER.filter((_, index) => [event.shiftKey, event.ctrlKey, event.altKey, event.metaKey][index]);
    assert.equal(heldModsOf(event), held.join('+'));
    assert.equal(keyOf(event).mods, held.join('+'));
  }));

test('only shift is ever consumed, and only when it was held', () =>
  hegel.test((tc) => {
    const event = tc.draw(keyboardEvents, 'event');
    const { consumed_mods: consumed } = keyOf(event);
    assert.ok(consumed === '' || (consumed === 'shift' && event.shiftKey), `consumed ${consumed}`);
  }));

test('a key that types one character carries it as text; a repeat says so', () =>
  hegel.test((tc) => {
    const event = tc.draw(keyboardEvents, 'event');
    const key = keyOf(event);
    if (event.key.length === 1) assert.equal(key.text, event.key);
    assert.equal(key.action, event.repeat ? 'repeat' : 'press');
  }));

test('a key that types one character outside the BMP carries it too', () =>
  hegel.test((tc) => {
    const codepoint = tc.draw(gs.integers({ minValue: 0x10000, maxValue: 0x10ffff }), 'codepoint');
    const key = String.fromCodePoint(codepoint);
    assert.equal(keyOf({ code: 'KeyA', key, getModifierState: () => false }).text, key);
  }));

// Android's on-screen keyboards report an empty code, and some keyboards have
// keys Rex doesn't list, such as Lang1. The server refuses a name outside its
// list, so those go as unidentified.
test('the key name is always one Rex lists, or unidentified', () =>
  hegel.test((tc) => {
    const code = tc.draw(gs.oneOf(gs.text(), gs.sampledFrom(['', 'Lang1', 'Lang2', 'Unidentified', 'KeyA', 'NumpadEnter'])), 'code');
    const { key } = keyOf({ code, key: '', getModifierState: () => false });
    assert.ok(key === 'unidentified' || REX_KEYS.includes(key), `${JSON.stringify(code)} became ${JSON.stringify(key)}`);
  }));
