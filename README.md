# ghostty-web-rex

A Ghostty terminal in the browser, with a Rex server as the backend. Rex keeps
the terminal — the VT parser, the scrollback, the size — and this page draws it.

The page is static files. There is no daemon and no build step: `ghostty-web` is
an npm package with no dependencies, unpacked at build time and vendored next to
the page.

## Use

```nix
inputs.ghostty-web-rex.url = "github:HoldenLucas/ghostty-web-rex";
```

```nix
# a host that already runs services.rex
services.ghostty-web-rex = {
  enable = true;
  serverUrl = "https://rex-myhost.example.ts.net";
  tailscale = {
    serviceName = "ghostty-web";
    domain = "example.ts.net";
  };
};

# the browser stamps the page's origin on the WebSocket handshake, and a page
# that matches could drive a shell
services.rex.webSocketOriginPatterns = [ config.services.ghostty-web-rex.origin ];
```

1. Register the Service once in the Tailscale admin console: name
   `ghostty-web`, endpoint `tcp:443`.
2. `nixos-rebuild switch`.
3. Open `https://ghostty-web.<tailnet>.ts.net/`.

With `tailscale.domain` set, `services.ghostty-web-rex.origin` is the URL the Rex
server has to allow. The module does not wire that itself: defining an option the
host does not have fails the evaluation, and checking for the Rex module from
here means reading the whole config it is part of.

Serve the page somewhere other than a Tailscale Service by taking
`config.services.ghostty-web-rex.package` and pointing anything at it, then add
the page's origin to the Rex server by hand.

### Point one page at another server

`?server=https://rex-other.example.ts.net` overrides `serverUrl` for that page,
so a single deployment can reach every Rex server whose origin pattern allows it.
A page built without a `serverUrl` needs it: `index.html` ships the placeholder
`@REX_SERVER@`, which the package replaces, and an empty one leaves the page with
no server to talk to.

`?session=session:<uuid>` attaches to that session; without it the server picks
one.

## Panes

A tab's panes draw where the server's layout puts them, each in its own
terminal with its own stream. Click a pane to focus it.

The control at the end of the tab bar picks how:

- **auto** (default): tiled when the page is at least 900px wide, otherwise
  single.
- **tiled**: every pane.
- **single**: the focused pane fills the page; `‹ ›` step through the others.

The browser remembers the choice. `?panes=auto|tiled|single` overrides it for
one visit.

A block draws at its owner's size, so the page claims the blocks it shows when
it opens them and again whenever it comes back into focus. A Rex app showing
the same panes gets them back when it claims them.

`◫` and `⊟` split the focused pane right and down; `×` closes it. The page
performs Rex's client actions `pane.split` (with `direction` `right`, `left`,
`down` or `up`) and `pane.close` itself, so key bindings in Rex's configuration
file work, as do other clients' requests:

```sh
rex -C <client> do pane.split direction=down   # rex client list names the page
```

Beneath the configuration file the page binds `ctrl+shift+o` to split right
and `ctrl+shift+e` to split down. The browser keeps `ctrl+shift+w`, so closing
has no key of its own.

## Mouse

A program that asked for mouse reports, such as vim or htop, gets the mouse:
every button, drags and motion as it asked, with the modifiers held. Hold
shift to select on the page instead. Otherwise a drag selects on the page and
copies, a double click takes a word, and ctrl or cmd opens a link.

The wheel goes the same way: a program that asked for mouse reports gets them,
a full-screen program without them gets arrow keys, and a shell scrolls the
page's scrollback.

## Phones

Where the pointer is a finger, a bar under the panes adds the keys a phone's
keyboard lacks: Esc, Tab and the arrows, and Ctrl and Alt, which hold for the
next key, from the bar or the keyboard (Ctrl, then `c`, is ctrl+c). A drag
scrolls; a tap focuses a pane and opens the keyboard.

A phone keyboard names no keys for what it types, so the page sends that text
to the terminal as typed. A word composed with suggestions arrives when it is
finished.

## How the bytes flow

| File | Role |
| --- | --- |
| `web/rex-client.mjs` | Control WebSocket and data WebSocket. No DOM. |
| `web/rex-apc.mjs` | Splits Rex's `ESC _ rex1;<nonce>;<json> ESC \` messages out of the stream and returns plain VT. |
| `web/snapshot.mjs` | Measures the Ghostty snapshot that opens the stream, so it can be skipped. |
| `web/keys.mjs` | `KeyboardEvent` → the key event Rex wants. |
| `web/wheel.mjs` | The mouse wheel: mouse reports, arrow keys or scrollback, and how many steps. |
| `web/layout.mjs` | Which panes a window shows, and where; tiled or single. No DOM. |
| `web/follow.mjs` | Which panes are drawn: claim, restore, stream; one per block. No DOM. |
| `web/pane.mjs` | One pane: a terminal placed at its block's share of the window. |
| `web/tabs.mjs` | The tab bar under the terminal. |
| `web/ghostty.mjs` | Loads libghostty's WASM and measures the cell. |
| `web/theme-default.mjs` | The colours the canvas draws with. |
| `web/theme.mjs` | The default, or the host's `theme` merged over it. |
| `web/client.js` | The page: wires the above to the window, one status dot. |

Worth knowing:

- The stream opens with a **binary** snapshot, not VT. Without a snapshot decoder
  the page restores the screen with `com.superlogical.terminal.format --format=vt`
  and drops the snapshot instead. It reads the screen only after the snapshot has
  passed: output printed in between would be in neither.
- A stream that ends (`1000`, `1001`, `4000`) is a pane ending, not an error.
- ghostty-web 0.4.0 gives a new terminal the memory of one freed before it,
  screen included, so `follow.mjs` resets each pane's terminal before restoring
  it.
- The screen redraw asks for no palette: it arrives as OSC 4, which ghostty-web
  refuses, and its own theme is what draws anyway.
- **Keys go to Rex**, not to libghostty: `client.key` carries what the browser
  reported, and the server's key bindings and encoders stay in charge.

Read the protocol from a server before changing any of this:

```sh
curl -s https://rex-yourhost.example.ts.net/llms.txt > rexproto.md
```

## Fonts

`web/fonts` ships Symbols Nerd Font Mono (OFL) for the powerline and nerd icons
the default stack lacks. Point `services.ghostty-web-rex.fonts` at a directory of
`.woff2` files to add a font that cannot ship here, such as Comic Code, which is
commercial and licensed per user. The face list in `web/client.js` ends in
`monospace`, so leaving it out only changes the look.

The renderer measures one character cell when the terminal opens, so `client.js`
waits for the faces before it starts.

## Theme

`services.ghostty-web-rex.theme` takes colours in ghostty-web's `ITheme` keys,
merged over `web/theme-default.mjs`. Name only what changes. The tab bar and
status dot follow `background`, `foreground`, `white`, `green` and `red`.

```nix
services.ghostty-web-rex.theme = {
  background = "#1e1e2e";
  foreground = "#cdd6f4";
};
```

## Checks

```sh
node checks/apc.mjs      # stream framing, no server needed
node checks/keys.mjs     # key mapping, no server needed
node checks/osc.mjs      # palette handling, no server needed
node checks/layout.mjs   # which panes draw where, no server needed
node checks/follower.mjs # retries, reclaiming, keyboard focus, no server needed
node checks/wheel.mjs    # where the mouse wheel goes and how far, no server needed
nix flake check          # the theme option and the Hegel tests, no server needed
npm install && npm test  # the Hegel property tests in tests/, no server needed
node checks/tabs.mjs     # live: the tab bar matches the session
node checks/follow.mjs   # live: closing the last tab disposes its pane
node checks/panes.mjs    # live: panes, their sizes, single mode
node checks/latency.mjs  # live: a new tab's first prompt over a slow link
REX_ENDPOINT=https://rex-yourhost.example.ts.net node checks/stream.mjs
```

The live ones need a server in `REX_ENDPOINT`. `checks/stream.mjs` also needs
ghostty-web's files, which the Nix package installs:

```sh
npm pack ghostty-web && tar xzf ghostty-web-*.tgz
mkdir -p web/vendor && cp package/dist/ghostty-web.js package/ghostty-vt.wasm web/vendor/
```

### Bombadil

`bombadil/spec.ts` is a [Bombadil](https://github.com/antithesishq/bombadil)
spec: it clicks the tab bar, the pane controls and the panes, scrolls the wheel
over them, and checks what the page shows (the status dot never goes down, one
active tab, one focused pane, single mode shows one pane, panes stay in their
area and don't overlap). It never types: the panes are real shells.

```sh
REX_ENDPOINT=https://rex-yourhost.example.ts.net \
PAGE_ORIGIN=https://ghostty-web.example.ts.net \
nix run .#bombadil -- 10m
```

It runs against a live server, in a session it makes and removes. The server
only takes the page from an origin it allows, so `PAGE_ORIGIN` must be one of
`services.rex.webSocketOriginPatterns`; `bombadil/run.sh` serves the page
locally under that name to a headless Chromium. Exit code 2 means a property
failed; the trace path it prints opens with `bombadil browser inspect`.

## Not done yet

- Images from the kitty graphics protocol, such as rex-show's, don't draw:
  ghostty-web has no image support.
- Blocks that are not terminals (file copy, onboarding, tunnels) leave their
  space empty.
- On a phone, a tap is never a click, so a program that asked for the mouse
  can't be clicked there.
- Key binding modes (`client.mode.enter`) are not implemented; bindings in a
  mode never run.

Built on [ghostty-web](https://github.com/coder/ghostty-web) (MIT) and
[Ghostty](https://github.com/ghostty-org/ghostty)'s VT parser.
