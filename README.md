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

## How the bytes flow

| File | Role |
| --- | --- |
| `web/rex-client.mjs` | Control WebSocket and data WebSocket. No DOM. |
| `web/rex-apc.mjs` | Splits Rex's `ESC _ rex1;<nonce>;<json> ESC \` messages out of the stream and returns plain VT. |
| `web/snapshot.mjs` | Measures the Ghostty snapshot that opens the stream, so it can be skipped. |
| `web/keys.mjs` | `KeyboardEvent` → the key event Rex wants. |
| `web/client.js` | The page: libghostty WASM, canvas, keyboard, one status dot. |
| `web/config.js` | The server the page talks to; the Nix package writes it. |

Two things are worth knowing:

- The stream opens with a **binary** snapshot, not VT. Without a snapshot decoder
  the page restores the screen with `com.superlogical.terminal.format --format=vt`
  and drops the snapshot instead.
- **Keys go to Rex**, not to libghostty: `client.key` carries what the browser
  reported, and the server's key bindings and encoders stay in charge.

Read the protocol from a server before changing any of this:

```sh
curl -s https://rex-yourhost.example.ts.net/llms.txt > rexproto.md
```

## Checks

```sh
node check-apc.mjs      # stream framing, no server needed
node check-keys.mjs     # key mapping, no server needed
REX_ENDPOINT=https://rex-yourhost.example.ts.net node check-stream.mjs
```

`check-stream.mjs` needs ghostty-web's files, which the Nix package installs:

```sh
npm pack ghostty-web && tar xzf ghostty-web-*.tgz
mkdir -p web/vendor && cp package/dist/ghostty-web.js package/ghostty-vt.wasm web/vendor/
```

## Not done yet

- No reconnect: a dropped control connection leaves the page dead.
- No mouse, scrollback gestures or selection.

Built on [ghostty-web](https://github.com/coder/ghostty-web) (MIT) and
[Ghostty](https://github.com/ghostty-org/ghostty)'s VT parser.
