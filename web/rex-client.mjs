// A client for one Rex terminal, with no DOM and no renderer.
//
// Rex keeps the terminal: the server owns the VT parser, the scrollback and the
// size. This class carries the bytes and the events, so a page (or a test) can
// put them wherever it likes.
//
// Two connections are involved, both documented by the server at GET /llms.txt:
//
// - the control connection, one JSON WebSocket for method calls and events;
// - a data connection per terminal, a binary WebSocket that carries its bytes.
//
// The stream opens with a snapshot of the terminal in Ghostty's binary format,
// then carries the program's output with Rex's own messages in APC sequences.
// This class drops the snapshot and the messages and hands back plain VT.

import { createRexStream } from './rex-apc.mjs';
import { snapshotLength } from './snapshot.mjs';

const API_REVISION = 24;
const CONTROL_PROTOCOL = 'rex.control.v1';
const DATA_PROTOCOL = 'rex.data.terminal.v1';
const TERMINAL_CREATOR = 'com.superlogical.terminal';

const TICKET_BYTES = 16;
const DATA_HELLO = 0x01;
const DATA_WELCOME = 0x81;
// 1 type byte, a 16-byte reconnect token, 3 zero bytes, the keepalive in a u32.
const WELCOME_NONCE_OFFSET = 24;
const CLOSE_NORMAL = 1000;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const CONTROL_CLOSE = 'control closed';
const STREAM_CLOSE = 'stream closed';

export class RexClient {
  #endpoint;
  #socket;
  #requests = new Map();
  #nextId = 1;
  #stream;
  #sessionId;
  #blockId;
  #handlers;

  /**
   * @param {string} endpoint The server, such as https://rex-rpi5.example.ts.net.
   * @param {object} handlers
   * @param {(vt: Uint8Array) => void} handlers.onVt Bytes to write to a terminal.
   * @param {(size: {cols: number, rows: number}) => void} handlers.onResize
   * @param {() => void} [handlers.onExit] The terminal's program exited.
   * @param {(error: Error) => void} [handlers.onError]
   */
  constructor(endpoint, handlers) {
    this.#endpoint = endpoint;
    this.#handlers = handlers;
  }

  get sessionId() {
    return this.#sessionId;
  }

  get blockId() {
    return this.#blockId;
  }

  get url() {
    return this.#endpoint.replace(/^http/, 'ws');
  }

  // The control connection, opened up to the point where it can take calls.
  connect() {
    return new Promise((resolve, reject) => {
      this.#socket = new WebSocket(`${this.url}/api/control`, [CONTROL_PROTOCOL]);
      this.#socket.onopen = () =>
        this.#socket.send(
          JSON.stringify({
            type: 'hello',
            api_revision: API_REVISION,
            api_min_revision: API_REVISION,
            client: { kind: 'app', platform: 'web', name: 'ghostty-web-rex', version: '0.1.0' },
          }),
        );
      this.#socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.type === 'welcome') resolve(this);
        else if (message.type === 'response') this.#settle(message);
      };
      this.#socket.onclose = ({ code, reason }) =>
        reject(new Error(`${CONTROL_CLOSE} ${code} ${reason}`));
    });
  }

  #settle({ id, payload, error }) {
    const request = this.#requests.get(id);
    if (!request) return;
    this.#requests.delete(id);
    if (error) request.reject(new Error(`${error.code}: ${error.message}`));
    else request.resolve(payload);
  }

  call(method, payload) {
    const id = String(this.#nextId++);
    return new Promise((resolve, reject) => {
      this.#requests.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  // A terminal method, which always names the session and the block.
  terminal(method, args = {}) {
    return this.call(`${TERMINAL_CREATOR}.${method}`, {
      session_id: this.#sessionId,
      block_id: this.#blockId,
      args,
    });
  }

  // Attach to a session and take the ticket for its focused terminal in the same
  // call, so nothing can change in between. A server with no sessions gets one
  // with a shell in it, so opening the page always lands in a terminal.
  async attach(preferredSessionId) {
    let bootstrap = await this.#bootstrap(preferredSessionId);

    if (!viewOf(bootstrap)) {
      await this.call('session.create', {
        label: 'web',
        initial_windows: [{ layout: { block: { flavor: `${TERMINAL_CREATOR}.shell` } } }],
      });
      bootstrap = await this.#bootstrap();
    }

    // bootstrap answers a session it was told to attach in attached_sessions and
    // one it chose in selected_session; both carry the same view.
    const view = viewOf(bootstrap);
    const active =
      view?.windows?.find((candidate) => candidate.window_id === view.active_window_id) ??
      view?.windows?.[0];
    this.#sessionId = view?.session_id;
    this.#blockId = active?.focused_block_id;

    const ticket = bootstrap.data_tickets?.find((entry) => entry.block_id === this.#blockId)?.ticket;
    if (!ticket) throw new Error('the session has no terminal to attach to');
    return { sessionId: this.#sessionId, blockId: this.#blockId, ticket };
  }

  #bootstrap(preferredSessionId) {
    return this.call('session.bootstrap', {
      event_scope: 'session',
      ...(preferredSessionId
        ? { attach_session_ids: [preferredSessionId] }
        : { preferred_session_id: preferredSessionId }),
      data_tickets: [
        { creator_name: TERMINAL_CREATOR, data_ref_id: 'terminal', subprotocol: DATA_PROTOCOL },
      ],
    });
  }

  // Everything on the screen so far, as VT the terminal can apply. This stands
  // in for the stream's snapshot, which only a snapshot decoder can read.
  screen(extra = {}) {
    return this.terminal('format', { format: 'vt', extra_cursor: true, extra_modes: true, ...extra });
  }

  // Open the data connection and feed its VT to onVt until the stream ends.
  openStream(ticket) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`${this.url}/api/data`, [DATA_PROTOCOL]);
      socket.binaryType = 'arraybuffer';
      this.#stream = socket;

      let stream = null;
      let snapshot = new Uint8Array(0);
      let snapshotPending = true;

      socket.onopen = () => {
        const hello = new Uint8Array(1 + TICKET_BYTES);
        hello[0] = DATA_HELLO;
        hello.set(decodeTicket(ticket), 1);
        socket.send(hello);
      };

      socket.onmessage = ({ data }) => {
        const bytes = new Uint8Array(data);

        if (!stream) {
          if (bytes[0] !== DATA_WELCOME) {
            reject(new Error(`data handshake rejected: ${bytes[1]}`));
            return;
          }
          stream = createRexStream({
            nonce: nonceOf(bytes),
            onResize: this.#handlers.onResize,
            onChildExited: () => this.#handlers.onExit?.(),
          });
          return;
        }

        // The snapshot is state, not VT: measure it, drop it, keep the rest. It
        // can arrive in pieces, and the walk needs a whole record header.
        if (snapshotPending) {
          snapshot = concat(snapshot, bytes);
          const length = snapshotLength(snapshot);
          if (!length) {
            if (snapshot.length > MAX_SNAPSHOT_BYTES) snapshotPending = false;
            else return;
          }
          snapshotPending = false;
          const rest = snapshot.subarray(length ?? 0);
          snapshot = new Uint8Array(0);
          this.#emit(stream.push(rest));
          return;
        }

        this.#emit(stream.push(bytes));
      };

      socket.onclose = ({ code, reason }) => {
        const error = new Error(`${STREAM_CLOSE} ${code} ${reason}`);
        if (code === CLOSE_NORMAL) resolve();
        else {
          this.#handlers.onError?.(error);
          reject(error);
        }
      };
    });
  }

  // An empty result must not reach the terminal: ghostty-web allocates a
  // zero-length view for it and fails.
  #emit(vt) {
    if (vt.length) this.#handlers.onVt(vt);
  }

  key(key) {
    return this.call('client.key', { session_id: this.#sessionId, block_id: this.#blockId, key });
  }

  paste(text) {
    return this.call('block.event', {
      session_id: this.#sessionId,
      block_id: this.#blockId,
      event: { type: 'paste', payload: { text } },
    });
  }

  resize(columns, rows) {
    return this.terminal('resize', { columns, rows });
  }

  close() {
    this.#stream?.close(CLOSE_NORMAL);
    this.#socket?.close(CLOSE_NORMAL);
  }
}

// The session that bootstrap answered with, whether it was named or chosen.
const viewOf = (bootstrap) =>
  (bootstrap.attached_sessions?.[0] ?? bootstrap.selected_session)?.view;

// The ticket is 16 bytes written as 22 base64url characters, without padding.
const decodeTicket = (ticket) => {
  const binary = atob(ticket.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const nonceOf = (welcome) => {
  const view = new DataView(welcome.buffer, welcome.byteOffset, welcome.byteLength);
  return view.getBigUint64(WELCOME_NONCE_OFFSET, true).toString();
};

const concat = (first, second) => {
  const joined = new Uint8Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
};
