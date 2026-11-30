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

import { PaneStep } from './layout.mjs';
import { createRexStream } from './rex-apc.mjs';
import { snapshotLength } from './snapshot.mjs';

const API_REVISION = 24;
const CONTROL_PROTOCOL = 'rex.control.v1';
const DATA_PROTOCOL = 'rex.data.terminal.v1';
export const TERMINAL_CREATOR = 'com.superlogical.terminal';

const TICKET_BYTES = 16;
const DATA_HELLO = 0x01;
const DATA_WELCOME = 0x81;
// 1 type byte, a 16-byte reconnect token, 3 zero bytes, the keepalive in a u32.
const WELCOME_NONCE_OFFSET = 24;
const CLOSE_NORMAL = 1000;
const CLOSE_KEEPALIVE = 1001; // the server stopped hearing pings, as when a tab leaves
const CLOSE_BLOCK_CLOSED = 4000; // the block ended; the doc says do not reconnect
const CLOSED_STREAM_CODES = new Set([CLOSE_NORMAL, CLOSE_KEEPALIVE, CLOSE_BLOCK_CLOSED]);
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const CONTROL_CLOSE = 'control closed';
const CONTROL_DOWN = 'control not connected';
const PROBE_TIMEOUT = 'control stopped answering';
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
   * @param {string} endpoint The server, such as https://rex-yourhost.example.ts.net.
   * @param {object} handlers
   * @param {(vt: Uint8Array) => void} handlers.onVt Bytes to write to a terminal.
   * @param {(size: {cols: number, rows: number}) => void} handlers.onResize
   * @param {(event: object) => void} [handlers.onEvent] Server events, so the page
   *   can follow changes another client made.
   * @param {() => void} [handlers.onExit] The terminal's program exited.
   * @param {(error: Error) => void} [handlers.onDisconnect] The control
   *   connection dropped after it was up; connect and attach again to go on.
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
      const socket = new WebSocket(`${this.url}/api/control`, [CONTROL_PROTOCOL]);
      this.#socket = socket;
      let welcomed = false;
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            type: 'hello',
            api_revision: API_REVISION,
            api_min_revision: API_REVISION,
            client: { kind: 'app', platform: 'web', name: 'ghostty-web-rex', version: '0.1.0' },
          }),
        );
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.type === 'welcome') {
          welcomed = true;
          resolve(this);
        } else if (message.type === 'response') this.#settle(message);
        else if (message.type === 'event') this.#handlers.onEvent?.(message.payload);
      };
      socket.onclose = ({ code, reason }) => {
        const error = new Error(`${CONTROL_CLOSE} ${code} ${reason}`);
        if (welcomed) this.#drop(socket, error);
        else reject(error);
      };
    });
  }

  // A dropped connection fails what waits on it, so no caller hangs, and tells
  // the page once. A connection replaced since is no longer the page's concern.
  #drop(socket, error) {
    if (socket !== this.#socket) return;
    this.#socket = undefined;
    socket.onclose = socket.onmessage = null;
    socket.close();

    const requests = [...this.#requests.values()];
    this.#requests.clear();
    for (const request of requests) request.reject(error);
    this.#handlers.onDisconnect?.(error);
  }

  /**
   * Check the control connection answers. One can die without closing, as
   * when a phone sleeps: the socket still says it is open and nothing returns.
   * No answer within timeoutMs drops it, as a close would.
   */
  async probe(timeoutMs) {
    const socket = this.#socket;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(PROBE_TIMEOUT)), timeoutMs);
    });
    try {
      await Promise.race([this.call('session.view', { session_id: this.#sessionId }), timeout]);
    } catch (error) {
      if (error.message === PROBE_TIMEOUT) this.#drop(socket, error);
    } finally {
      clearTimeout(timer);
    }
  }

  #settle({ id, payload, error }) {
    const request = this.#requests.get(id);
    if (!request) return;
    this.#requests.delete(id);
    if (error) request.reject(new Error(`${error.code}: ${error.message}`));
    else request.resolve(payload);
  }

  call(method, payload) {
    if (this.#socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error(CONTROL_DOWN));
    const id = String(this.#nextId++);
    return new Promise((resolve, reject) => {
      this.#requests.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  // A terminal method, which always names the session and the block. The block
  // defaults to the selected one.
  terminal(method, args = {}, blockId = this.#blockId) {
    return this.call(`${TERMINAL_CREATOR}.${method}`, {
      session_id: this.#sessionId,
      block_id: blockId,
      args,
    });
  }

  // Attach to a session, taking a ticket for its focused terminal in the same
  // call so nothing can change in between. A server with no sessions gets one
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
    this.#sessionId = view?.session_id;
    this.#blockId = activeBlockOf(view);

    // No ticket when the focused block is not a terminal; the page opens its
    // panes' streams itself, so only a caller that streams this block needs one.
    const ticket = bootstrap.data_tickets?.find((entry) => entry.block_id === this.#blockId)?.ticket;
    return { sessionId: this.#sessionId, blockId: this.#blockId, ticket };
  }

  // A ticket for a block's stream, which must belong to the attached session.
  ticket(blockId) {
    return this.call('data.connect', {
      session_id: this.#sessionId,
      block_id: blockId,
      data_ref_id: 'terminal',
      subprotocol: DATA_PROTOCOL,
    });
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

  // The session's tabs and which one is showing. A window is a tab.
  view() {
    return this.call('session.view', { session_id: this.#sessionId });
  }

  focusWindow(windowId) {
    return this.call('session.focus_window', { session_id: this.#sessionId, window_id: windowId });
  }

  // A tab the page made. It becomes the active window, so the caller can follow
  // it with openBlockStream once the view is read again.
  newWindow(windowLabel) {
    return this.call('session.new_window', {
      session_id: this.#sessionId,
      layout: { block: { flavor: `${TERMINAL_CREATOR}.shell` } },
      ...(windowLabel ? { window_label: windowLabel } : {}),
    });
  }

  focusBlock(blockId) {
    return this.call('session.focus_block', { session_id: this.#sessionId, block_id: blockId });
  }

  // Step focus through the active window's panes, for a screen that shows one.
  focusPane(direction) {
    const method = direction === PaneStep.NEXT ? 'session.focus_next_pane' : 'session.focus_previous_pane';
    return this.call(method, { session_id: this.#sessionId, wrap: true });
  }

  // A block takes its size from its owner, so a page that draws a block claims
  // it to make it fit. The last client to claim wins.
  ownBlocks(blockIds) {
    return this.call('session.own_block', { session_id: this.#sessionId, block_ids: blockIds, mode: 'take' });
  }

  // A new block of flavor beside anchorId, which takes the focus.
  newSplit(anchorId, { direction, side }, flavor) {
    return this.call('session.new_split', {
      session_id: this.#sessionId,
      anchor_id: anchorId,
      direction,
      side,
      layout: { block: { flavor } },
      focus: true,
    });
  }

  closeBlock(blockId) {
    return this.call('block.close', {
      session_id: this.#sessionId,
      block_id: blockId,
      undoable: true, // a person closed it, so client.undo_close can bring it back
    });
  }

  // The keymap, with the actions this client performs and its own default
  // bindings beneath the configuration file's.
  keymap(actions, defaults) {
    return this.call('client.keymap', { actions, defaults });
  }

  // Answer a client_perform_requested event: a result, or an error with a code.
  reply(callId, { result = null, error } = {}) {
    return this.call('client.reply', {
      call_id: callId,
      ...(error ? { error: { code: error.code ?? 'internal', message: error.message } } : { result }),
    });
  }

  closeWindow(windowId) {
    return this.call('session.close_window', {
      session_id: this.#sessionId,
      window_id: windowId,
      undoable: true, // a person closed it, so client.undo_close can bring it back
    });
  }

  // Take the ticket that opens a block's stream on this connection, which must
  // be attached to the session that holds it. The block becomes the one that
  // key, paste, resize and screen act on.
  async select(blockId) {
    this.#blockId = blockId;
    const { ticket } = await this.ticket(blockId);
    return ticket;
  }

  // Everything on the screen so far, as VT the terminal can apply. This stands
  // in for the stream's snapshot, which only a snapshot decoder can read.
  screen(extra = {}, blockId = this.#blockId) {
    return this.terminal('format', { format: 'vt', extra_cursor: true, extra_modes: true, ...extra }, blockId);
  }

  // Show one block without restoring its screen, for a caller that does not draw.
  async openBlockStream(blockId) {
    this.stopStream();
    return this.openStream(await this.select(blockId));
  }

  // Ending a stream with a normal close tells the server to keep nothing back.
  stopStream() {
    this.#stream?.close();
    this.#stream = undefined;
  }

  // The selected block's stream, fed to the handlers the client was made with.
  openStream(ticket) {
    this.#stream = this.streamBlock(ticket, this.#handlers);
    return this.#stream.done;
  }

  /**
   * Open a block's data connection and feed its VT to handlers.onVt until the
   * stream ends. Several can run at once, one per pane.
   *
   * @param {string} ticket From select() or ticket().
   * @param {object} handlers onVt, onResize, onExit and onError, as for the
   *   constructor, and onLive: the snapshot has passed and live output follows.
   * @returns {{done: Promise<void>, close: () => void}}
   */
  streamBlock(ticket, handlers) {
    const socket = new WebSocket(`${this.url}/api/data`, [DATA_PROTOCOL]);
    socket.binaryType = 'arraybuffer';
    const done = this.#pump(socket, ticket, handlers);
    return { done, close: () => socket.close(CLOSE_NORMAL) };
  }

  #pump(socket, ticket, handlers) {
    return new Promise((resolve, reject) => {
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
            onResize: handlers.onResize,
            onChildExited: () => handlers.onExit?.(),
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
          handlers.onLive?.();
          emit(handlers, stream.push(rest));
          return;
        }

        emit(handlers, stream.push(bytes));
      };

      socket.onclose = ({ code, reason }) => {
        // A stream that ends is the normal end of a tab, so only a code the doc
        // calls a failure is worth reporting.
        const error = new Error(`${STREAM_CLOSE} ${code} ${reason}`);
        if (CLOSED_STREAM_CODES.has(code)) resolve();
        else {
          handlers.onError?.(error);
          reject(error);
        }
      };
    });
  }

  // prefix: the keys of a sequence before this one, for a Lua binding on the
  // sequence (client.key in llms.txt).
  key(key, blockId = this.#blockId, prefix = []) {
    return this.call('client.key', {
      session_id: this.#sessionId,
      block_id: blockId,
      key,
      ...(prefix.length ? { prefix } : {}),
    });
  }

  // Text typed as a whole, such as a phone keyboard's word, rather than as keys.
  write(text, blockId = this.#blockId) {
    return this.terminal('write', { data: text }, blockId);
  }

  paste(text, blockId = this.#blockId) {
    return this.call('block.event', {
      session_id: this.#sessionId,
      block_id: blockId,
      event: { type: 'paste', payload: { text } },
    });
  }

  // One step of the mouse wheel, which the server turns into a mouse report
  // for a program that asked for them.
  // A mouse button or motion, which the server turns into a mouse report for a
  // program that asked for them (mouse.mjs).
  mouse(payload, blockId = this.#blockId) {
    return this.call('block.event', {
      session_id: this.#sessionId,
      block_id: blockId,
      event: { type: 'mouse', payload },
    });
  }

  wheel(payload, blockId = this.#blockId) {
    return this.call('block.event', {
      session_id: this.#sessionId,
      block_id: blockId,
      event: { type: 'wheel', payload },
    });
  }

  resize(columns, rows, blockId = this.#blockId) {
    return this.terminal('resize', { columns, rows }, blockId);
  }

  // A close asked for is not a drop: the page hears nothing of it.
  close() {
    this.#stream?.close();
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(CLOSE_NORMAL);
  }
}

// An empty result must not reach the terminal: ghostty-web allocates a
// zero-length view for it and fails.
const emit = (handlers, vt) => {
  if (vt.length) handlers.onVt(vt);
};

// The block that has focus in the session's active window.
const activeBlockOf = (view) => {
  const active =
    view?.windows?.find((candidate) => candidate.window_id === view.active_window_id) ??
    view?.windows?.[0];
  return active?.focused_block_id;
};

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
