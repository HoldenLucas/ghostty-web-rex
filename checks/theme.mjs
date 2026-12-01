// Check that a package built with a theme draws in it.
//
//   THEME_DIR=$(nix build .#checks.x86_64-linux.theme ...) node checks/theme.mjs
//
// Run by `nix flake check`, which builds the page with THEME_OVERRIDE below.

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// Keep in step with the `theme` check in flake.nix.
export const THEME_OVERRIDE = { background: '#1e1e2e', red: '#f38ba8' };

const dir = process.env.THEME_DIR ?? './web';
const built = await import(pathToFileURL(`${dir}/theme.mjs`).href);
const defaults = await import(pathToFileURL(`${dir}/theme-default.mjs`).href);

const { TERMINAL_THEME } = built;

for (const [key, colour] of Object.entries(THEME_OVERRIDE)) {
  assert.equal(TERMINAL_THEME[key], colour, `${key} takes the override`);
}

// A theme names only what it changes; the rest stays the default.
assert.equal(TERMINAL_THEME.green, defaults.TERMINAL_THEME.green);
assert.equal(TERMINAL_THEME.foreground, defaults.TERMINAL_THEME.foreground);

console.log('theme ok');
