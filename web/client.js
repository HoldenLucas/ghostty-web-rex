// The page: a Ghostty terminal in the browser, driven by a Rex server.
//
// Everything about the server lives in rex-client.mjs and everything about the
// tab bar in tabs.mjs. What is left here is the DOM: a canvas to draw into, the
// keyboard, and following whichever tab the server says is active.

import { FitAddon, Terminal } from './vendor/ghostty-web.js';
import { createFollower } from './follow.mjs';
import { DEFAULT_WASM_URL, loadGhostty } from './ghostty.mjs';
import { keyOf, setComposing } from './keys.mjs';
import { RexClient } from './rex-client.mjs';
import { renderTabs } from './tabs.mjs';
import { TERMINAL_THEME } from './theme.mjs';

// The page and the server are different hosts: the page is static and the server
// is the host running Rex. The package bakes that host's endpoint into
// index.html (package.nix's serverUrl). A page built without one needs
// ?server=https://rex-yourhost.ts.net, which also points one page at another host.
const DEFAULT_SERVER = window.REX_SERVER || null;
const ENDPOINT = new URLSearchParams(window.location.search).get('server') ?? DEFAULT_SERVER;

// The tab bar and status dot draw in the terminal's colours (index.html's :root).
const CHROME_COLOURS = ['background', 'foreground', 'white', 'green', 'red'];
for (const name of CHROME_COLOURS) {
  document.documentElement.style.setProperty(`--${name}`, TERMINAL_THEME[name]);
}

// Switching tabs arrives as a burst of events; one redraw is enough for all of
// them.
const REFRESH_DELAY_MS = 50;

// Comic Code ships with the page (see the @font-face rules in index.html), so
// every device on the tailnet draws the same cells; the installed copy is the
// same family, and the stack below still ends in a monospace fallback. Override
// it with ?font=Comic%20Code%20Ligatures, url-encoded.
const FONT_SIZE_PX = 15;

// The renderer sets the family list straight into canvas ctx.font, so the
// browser falls back per glyph: the powerline and nerd icons Comic Code lacks
// come from the symbols font, which the page ships too. Symbols Nerd Font Mono
// is what WezTerm falls back to on the desktop.
const FONT_FAMILY =
  new URLSearchParams(window.location.search).get('font') ??
  '"Comic Code", "Comic Code Ligatures", "Symbols Nerd Font Mono", ui-monospace, monospace';

const status = document.getElementById('status');
const tabBar = document.getElementById('tabs');

const setStatus = (text, state = 'busy') => {
  status.textContent = text;
  status.dataset.state = state;
};

const main = async () => {
  // A page built without a server still loads; saying so beats a canvas that
  // never connects.
  if (!ENDPOINT) throw new Error('no server: open this page with ?server=https://rex-yourhost.ts.net');

  setStatus('loading libghostty');
  const [ghostty] = await Promise.all([
    loadGhostty(DEFAULT_WASM_URL),
    // Open measures one character cell, so the font has to be ready first or
    // every cell takes the fallback's width and the columns never line up.
    loadTerminalFont(),
  ]);

  const terminal = new Terminal({
    ghostty,
    // Keys go to Rex as key events, so ghostty-web must not encode them too.
    disableStdin: true,
    fontFamily: FONT_FAMILY,
    cursorBlink: true,
    fontSize: FONT_SIZE_PX,
    scrollback: 5000,
    theme: TERMINAL_THEME,
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(document.getElementById('terminal'));

  // ghostty-web sizes a row from the ink of a single "M": 0.72 em above the
  // baseline and nothing below it. Comic Code's own ink is taller — brackets and
  // bars reach 0.83 em, a "g" 0.22 em below the baseline — so tall letters lost
  // their tops to the row above and descenders were painted over by the row
  // below. Take the box from the glyphs themselves, in the renderer's shape: two
  // pixels of padding, baseline one below the tallest ink.
  const renderer = terminal.renderer;
  if (renderer) {
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `${FONT_SIZE_PX}px ${FONT_FAMILY}`;
    const ink = probe.measureText('Mgy|()[]'); // caps, descenders, brackets
    renderer.metrics = {
      ...renderer.metrics,
      height: Math.ceil(ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) + 2,
      baseline: Math.ceil(ink.actualBoundingBoxAscent) + 1,
    };
  }

  setStatus('connecting');
  let refreshTimer;
  const rex = new RexClient(ENDPOINT, {
    onVt: (vt) => terminal.write(vt),
    onResize: ({ cols, rows }) => terminal.resize(cols, rows),
    onExit: () => setStatus('exited', 'down'),
    onError: (error) => console.error(error),
    // Another client can add, close or switch tabs, so follow the server rather
    // than assume this page is the only one driving.
    onEvent: (event) => {
      if (event.type === 'session_event' && WATCHED_EVENTS.has(event.payload.event.type)) refresh();
    },
  });

  // Read the session, draw its tabs, and follow the active window's terminal.
  const { follow } = createFollower({
    rex,
    terminal,
    drawTabs: (view) =>
      renderTabs(tabBar, view.windows ?? [], view.active_window_id, {
        onSelect: (windowId) => act(() => rex.focusWindow(windowId)),
        onCreate: () => act(() => rex.newWindow()),
        onClose: (windowId) => act(() => rex.closeWindow(windowId)),
      }),
  });

  const runFollow = () =>
    follow().catch((error) => {
      console.error(error);
      setStatus(error.message, 'down');
    });

  // Server events arrive in bursts, so the redraw waits for the burst to end.
  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(runFollow, REFRESH_DELAY_MS);
  };

  // Run a tab action, then follow the result at once: the tab bar is rebuilt from
  // the server's answer, and the terminal takes the focus back because the button
  // that was clicked is gone. Keys still go to the right tab either way, because
  // following is what points them at the new block.
  const act = (action) =>
    action()
      .catch((error) => console.error(error))
      .then(runFollow)
      .finally(() => terminal.focus());

  await rex.connect();
  await rex.attach();

  // The browser decides how many cells fit; Rex applies our size because no
  // other client owns the block.
  terminal.onResize(({ cols, rows }) =>
    rex.resize(cols, rows).catch((error) => console.error('resize failed', error.message)),
  );
  terminal.onKey(({ domEvent }) =>
    rex.key(keyOf(domEvent)).catch((error) => console.error('key failed', error.message)),
  );

  // Bracketed paste is the server's call: it knows whether the program asked for
  // it, so the text travels as one paste event and never as keystrokes.
  document.getElementById('terminal').addEventListener(
    'paste',
    (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text') ?? '';
      if (text) rex.paste(text).catch((error) => console.error('paste failed', error.message));
    },
    true,
  );

  window.addEventListener('compositionstart', () => setComposing(true));
  window.addEventListener('compositionend', () => setComposing(false));
  window.addEventListener('resize', () => fit.fit());

  fit.fit();
  terminal.focus();
  setStatus('live', 'up');
  await follow();
};

// The three faces the terminal can draw with. A face that is missing only
// degrades how it looks, so a failure is not worth stopping for.
const FONT_WEIGHTS = [
  { weight: 400, style: 'normal' },
  { weight: 700, style: 'normal' },
  { weight: 400, style: 'italic' },
];

// The icons a first screen tends to hold: powerline separators, the folder and
// home glyphs a prompt prints. document.fonts.load only fetches what the sample
// names, so it has to name some.
const SYMBOL_SAMPLE = '\ue0b0\ue0b2\uf07b\uf015';

const loadTerminalFont = () =>
  Promise.all([
    ...FONT_WEIGHTS.map(({ weight, style }) =>
      document.fonts.load(`${style} ${weight} ${FONT_SIZE_PX}px "Comic Code"`).catch(() => []),
    ),
    document.fonts.load(`${FONT_SIZE_PX}px "Symbols Nerd Font Mono"`, SYMBOL_SAMPLE).catch(() => []),
  ]).catch(() => []);

// Events that change which tabs exist or which one is showing.
const WATCHED_EVENTS = new Set([
  'active_window_changed',
  'block_created',
  'block_closed',
  'session_view_changed',
  'window_closed',
  'window_created',
  'window_label_changed',
]);

main().catch((error) => {
  console.error(error);
  setStatus(error.message, 'down');
});
