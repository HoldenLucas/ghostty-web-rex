// The page: a Ghostty terminal in the browser, driven by a Rex server.
//
// Everything about the server lives in rex-client.mjs. What is left here is the
// DOM: a canvas to draw into, the keyboard, and the corner dot that says whether
// the connection is alive.

import { FitAddon, Ghostty, Terminal } from './vendor/ghostty-web.js';
import { SERVER } from './config.js';
import { keyOf, setComposing } from './keys.mjs';
import { RexClient } from './rex-client.mjs';

const WASM_URL = './vendor/ghostty-vt.wasm';

// The page and the server are different hosts: the page is static and the server
// is the host running Rex. SERVER is written into config.js by the Nix package;
// ?server=https://... points one page at another host without rebuilding.
const ENDPOINT = new URLSearchParams(window.location.search).get('server') ?? SERVER;

const status = document.getElementById('status');

const setStatus = (text, state = 'busy') => {
  status.textContent = text;
  status.dataset.state = state;
};

const main = async () => {
  setStatus('loading libghostty');
  const ghostty = await Ghostty.load(WASM_URL);

  const terminal = new Terminal({
    ghostty,
    // Keys go to Rex as key events, so ghostty-web must not encode them too.
    disableStdin: true,
    cursorBlink: true,
    scrollback: 5000,
    theme: { background: '#1e1e1e' },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(document.getElementById('terminal'));

  setStatus('connecting');
  const rex = new RexClient(ENDPOINT, {
    onVt: (vt) => terminal.write(vt),
    onResize: ({ cols, rows }) => terminal.resize(cols, rows),
    onExit: () => setStatus('exited', 'down'),
    onError: (error) => console.error(error),
  });
  await rex.connect();
  const { ticket } = await rex.attach();

  // The screen so far, before the stream takes over.
  const { content } = await rex.screen({ extra_palette: true, extra_keyboard: true });
  terminal.write(content);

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

  await rex.openStream(ticket);
};

main().catch((error) => {
  console.error(error);
  setStatus(error.message, 'down');
});
