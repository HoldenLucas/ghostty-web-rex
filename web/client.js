// The page: Ghostty terminals in the browser, driven by a Rex server.
//
// Everything about the server lives in rex-client.mjs, the tab bar in tabs.mjs,
// which panes to draw in layout.mjs and follow.mjs, and one pane's terminal in
// pane.mjs. What is left here is wiring them to the window.

import { CLIENT_ACTIONS, DEFAULT_BINDINGS, PaneAction, performAction } from './actions.mjs';
import { createFollower } from './follow.mjs';
import { DEFAULT_WASM_URL, loadGhostty } from './ghostty.mjs';
import { createStickyMods, charKey } from './keybar.mjs';
import { setComposing } from './keys.mjs';
import { FORWARD_ACTION, Outcome, createKeymap } from './keymap.mjs';
import { PaneMode, modeFor, panesOf } from './layout.mjs';
import { paneFactory } from './pane.mjs';
import { Link, createReconnector } from './reconnect.mjs';
import { RexClient } from './rex-client.mjs';
import { renderKeyBar, renderPaneControls, renderTabs } from './tabs.mjs';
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

const KEY_REPEAT = 'repeat'; // client.key's action for a held key

// This client's own layer of key bindings, beneath the configuration file.
const DEFAULT_LAYER = 'web';
// What a binding can ask of this client: its own actions, and sending a key on
// to a Lua function.
const PERFORMABLE = new Set([...CLIENT_ACTIONS.map(({ name }) => name), FORWARD_ACTION]);

// Switching tabs arrives as a burst of events; one redraw is enough for all of
// them.
const REFRESH_DELAY_MS = 50;

// How long a page back in view waits for the server to answer before it takes
// the connection for dead and makes a new one.
const PROBE_MS = 3000;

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

// Tiled or single panes: ?panes= for this visit, else the choice this browser
// remembers, else auto (tiled when the window is wide enough).
const PANE_SETTING_KEY = 'ghostty-web-rex.panes';
const PANE_SETTINGS = Object.values(PaneMode);

const status = document.getElementById('status');
const tabBar = document.getElementById('tabs');
const paneControls = document.getElementById('pane-controls');
const paneArea = document.getElementById('terminal');
const keyBar = document.getElementById('keybar');

// Storage can be missing or throw (private windows, blocked site data); the
// setting then lasts as long as the page.
const readPaneSetting = () => {
  const asked = new URLSearchParams(window.location.search).get('panes');
  if (PANE_SETTINGS.includes(asked)) return asked;
  try {
    const kept = localStorage.getItem(PANE_SETTING_KEY);
    if (PANE_SETTINGS.includes(kept)) return kept;
  } catch {
    // fall through to the default
  }
  return PaneMode.AUTO;
};

const keepPaneSetting = (setting) => {
  try {
    localStorage.setItem(PANE_SETTING_KEY, setting);
  } catch {
    // remembered for this page only
  }
};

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

  setStatus('connecting');
  let refreshTimer;
  let paneSetting = readPaneSetting();
  const currentMode = () => modeFor(paneSetting, paneArea.clientWidth);
  // The active window's focused block, as the last follow drew it.
  let focusedBlockId;
  // Bindings for this client's actions; none until the server sends them.
  let keymap = createKeymap([], PERFORMABLE);

  // Panes stream on their own connections; this client's handlers only carry
  // events.
  const rex = new RexClient(ENDPOINT, {
    onVt: () => {},
    onResize: () => {},
    onError: (error) => console.error(error),
    onDisconnect: (error) => {
      console.error(error);
      setStatus('reconnecting');
      reconnector.lost();
    },
    // Another client can add, close or switch tabs, so follow the server rather
    // than assume this page is the only one driving.
    onEvent: (event) => {
      if (event.type === 'session_event' && WATCHED_EVENTS.has(event.payload.event.type)) refresh();
      if (event.type === 'keymap_changed') loadKeymap();
      if (event.type === 'client_perform_requested') performFor(event.payload);
    },
  });

  // An action of this client's own, on the focused pane unless it names another.
  // The layout changes, so follow it at once.
  const perform = (request) => performAction(rex, { blockId: focusedBlockId, ...request }).finally(runFollow);

  // Another client asked, as `rex do pane.split` does; it waits for the answer.
  const performFor = ({ call_id: callId, action, args, block_id: blockId }) =>
    perform({ action, args, ...(blockId ? { blockId } : {}) })
      .then(
        () => rex.reply(callId),
        (error) => rex.reply(callId, { error }),
      )
      .catch((error) => console.error('reply:', error.message));

  // Declare the actions, which client.perform needs on each connection, and take
  // the bindings for them.
  const loadKeymap = () =>
    rex
      .keymap(CLIENT_ACTIONS, [{ name: DEFAULT_LAYER, bindings: DEFAULT_BINDINGS }])
      .then(({ bindings }) => (keymap = createKeymap(bindings ?? [], PERFORMABLE)))
      .catch((error) => console.error('keymap:', error.message));

  // Ctrl and Alt from the key bar, held for the next key from anywhere.
  const sticky = createStickyMods((held) => drawKeyBar(held));

  // A key a binding takes runs its action; the rest go to the pane's block.
  const routeKey = (pressed, blockId) => {
    const key = sticky.apply(pressed);
    const outcome = keymap.feed(key);
    if (outcome.type === Outcome.WAIT) return;
    if (outcome.type === Outcome.PERFORM) {
      // Holding the key runs the action once; none of this client's repeat.
      if (key.action === KEY_REPEAT) return;
      perform({ action: outcome.action, args: outcome.args, blockId }).catch((error) => console.error(error));
      return;
    }
    rex.key(key, blockId, outcome.prefix).catch((error) => console.error(`key ${blockId}:`, error.message));
  };

  // Text an input method committed goes in as typed, unless a modifier from the
  // bar is held: then a character is a key, so ctrl and c is ctrl+c.
  const routeText = (text, blockId) => {
    if (sticky.held().length && [...text].length === 1) return routeKey(charKey(text), blockId);
    rex.write(text, blockId).catch((error) => console.error(`write ${blockId}:`, error.message));
  };

  const drawKeyBar = (held) =>
    renderKeyBar(keyBar, held, {
      onKey: (key) => focusedBlockId && routeKey(key, focusedBlockId),
      onMod: (mod) => sticky.toggle(mod),
    });
  drawKeyBar([]);

  const createPane = paneFactory({
    ghostty,
    container: paneArea,
    rex,
    terminalOptions: {
      // Keys go to Rex as key events, so ghostty-web must not encode them too.
      disableStdin: true,
      fontFamily: FONT_FAMILY,
      cursorBlink: true,
      fontSize: FONT_SIZE_PX,
      scrollback: 5000,
      theme: TERMINAL_THEME,
    },
    onFocus: (blockId) => act(() => rex.focusBlock(blockId)),
    onKey: routeKey,
    onText: routeText,
  });

  const drawControls = (window) => {
    const all = panesOf(window, PaneMode.TILED);
    renderPaneControls(
      paneControls,
      {
        setting: paneSetting,
        single: currentMode() === PaneMode.SINGLE,
        index: all.findIndex(({ blockId }) => blockId === window?.focused_block_id),
        count: all.length,
      },
      {
        onStep: (direction) => act(() => rex.focusPane(direction)),
        onSplit: (direction) => perform({ action: PaneAction.SPLIT, args: { direction } }).catch((error) => console.error(error)),
        onClosePane: () => perform({ action: PaneAction.CLOSE }).catch((error) => console.error(error)),
        onMode: () => {
          paneSetting = PANE_SETTINGS[(PANE_SETTINGS.indexOf(paneSetting) + 1) % PANE_SETTINGS.length];
          keepPaneSetting(paneSetting);
          act(() => Promise.resolve());
        },
      },
    );
  };

  // Read the session, draw its tabs, and follow the active window's panes.
  const { follow, claim, reopen } = createFollower({
    rex,
    createPane,
    mode: () => {
      const mode = currentMode();
      paneArea.dataset.mode = mode;
      return mode;
    },
    drawTabs: (view, window) => {
      focusedBlockId = window?.focused_block_id;
      renderTabs(tabBar, view.windows ?? [], view.active_window_id, {
        onSelect: (windowId) => act(() => rex.focusWindow(windowId)),
        onCreate: () => act(() => rex.newWindow()),
        onClose: (windowId) => act(() => rex.closeWindow(windowId)),
      });
      drawControls(window);
    },
  });

  // While the connection is away, follows fail until it comes back, and coming
  // back follows again.
  const followFailed = (error) => {
    console.error(error);
    if (reconnector.link() !== Link.UP) return;
    setStatus(error.message, 'down');
  };
  const runFollow = () => follow().catch(followFailed);

  // Server events arrive in bursts, so the redraw waits for the burst to end.
  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(runFollow, REFRESH_DELAY_MS);
  };

  // Run an action, then follow the result at once: the tab bar is rebuilt from
  // the server's answer, and the focused pane takes the keyboard back because
  // the button that was clicked is gone.
  const act = (action) =>
    action()
      .catch((error) => console.error(error))
      .then(runFollow);

  // Another client may have claimed these blocks while the page was away, and a
  // block draws at its owner's size.
  const reclaim = () => claim().catch((error) => console.error('claim:', error.message));

  // A dropped connection comes back to the same session, and the panes its
  // streams took down open again.
  const reconnector = createReconnector({
    connect: async () => {
      await rex.connect();
      await rex.attach(rex.sessionId);
      await loadKeymap();
    },
    onUp: () => {
      setStatus('live', 'up');
      reopen().catch(followFailed).then(reclaim);
    },
    onWait: (ms, error) => {
      console.error(error);
      setStatus(`reconnecting in ${Math.ceil(ms / 1000)}s`);
    },
  });

  await rex.connect();
  // ?session= picks a session; without it the server chooses.
  await rex.attach(new URLSearchParams(window.location.search).get('session') ?? undefined);
  await loadKeymap();

  window.addEventListener('compositionstart', () => setComposing(true));
  window.addEventListener('compositionend', () => setComposing(false));

  // Each pane fits itself as its box changes. Crossing the width where auto
  // switches between tiled and single needs a new set of panes.
  let lastMode = currentMode();
  window.addEventListener('resize', () => {
    if (currentMode() === lastMode) return;
    lastMode = currentMode();
    refresh();
  });

  // A page back in view, or a network back, may hold a connection that died
  // without closing (a phone asleep): check it, or retry at once if it is known
  // to be down.
  const wake = () => {
    if (reconnector.link() !== Link.UP) return reconnector.wake();
    rex.probe(PROBE_MS).then(() => {
      if (reconnector.link() === Link.UP) reclaim();
    });
  };
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wake();
  });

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
