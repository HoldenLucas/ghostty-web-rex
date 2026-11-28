// Prove a Rex server can feed a browser terminal: control WebSocket, then a
// terminal data stream. Run against a session that has a shell in it:
//
//   REX_ENDPOINT=https://rex-yourhost.ts.net node probe.mjs 'session:<uuid>' > stream.bin
//
// The stream should start with Ghostty's binary snapshot and then carry the
// program's raw VT output. The protocol is documented by the server itself at
// GET /llms.txt ("Data Connections").
//
// Confirmed against rex 0.1.0-preview.25: the snapshot starts with the magic
// "GHOSTSNP", and the first Rex message after it is an APC carrying the size:
// ESC _ rex1;<nonce>;{"type":"resize","cols":80,"rows":24,...} ESC \\
// The snapshot carries no byte length up front, so a client needs the decoder
// to find where it ends. That is why ghostty-web's WASM build must include
// ghostty_snapshot_decoder_*.

import { writeFileSync } from 'node:fs';
import { snapshotLength } from './web/snapshot.mjs';

const [sessionId] = process.argv.slice(2);
const base = process.env.REX_ENDPOINT;
if (!base) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');
const wsBase = base.replace(/^http/, 'ws');

// The server translates every message to this revision, so the shapes below
// match the doc it serves.
const API_REVISION = 24;
const CONTROL_PROTOCOL = 'rex.control.v1';
const DATA_PROTOCOL = 'rex.data.terminal.v1';
const SUBPROTOCOL = DATA_PROTOCOL;

const HELLO = 0x01;
const WELCOME = 0x81;
const TICKET_BYTES = 16;

const control = new WebSocket(`${wsBase}/api/control`, [CONTROL_PROTOCOL]);
const requests = new Map();
let nextRequestId = 1;

const call = (method, payload) =>
  new Promise((resolve, reject) => {
    const id = String(nextRequestId++);
    requests.set(id, { resolve, reject });
    control.send(JSON.stringify({ type: 'request', id, method, payload }));
  });

control.onmessage = async ({ data }) => {
  const message = JSON.parse(data);

  if (message.type === 'response') {
    const { resolve, reject } = requests.get(message.id);
    requests.delete(message.id);
    if (message.error) reject(new Error(`${message.error.code}: ${message.error.message}`));
    else resolve(message.payload);
    return;
  }

  if (message.type === 'welcome') {
    console.error('control welcome, api_revision', message.api_revision);
    try {
      await run(message.limits);
    } catch (error) {
      console.error('failed:', error.message);
      process.exitCode = 1;
    }
    control.close();
  }
};

control.onopen = () => {
  control.send(
    JSON.stringify({
      type: 'hello',
      api_revision: API_REVISION,
      api_min_revision: API_REVISION,
      client: { kind: 'other', platform: 'web', name: 'ghostty-rex-probe', version: '0.1.0' },
    }),
  );
};

control.onclose = ({ code, reason }) => console.error('control closed', code, reason);

// Ask for a ticket in the same call that attaches, so the stream needs no
// second round trip.
const bootstrap = (payload) =>
  call('session.bootstrap', {
    event_scope: 'session',
    data_tickets: [
      { creator_name: 'com.superlogical.terminal', data_ref_id: 'terminal', subprotocol: SUBPROTOCOL },
    ],
    ...payload,
  });

async function run(limits) {
  const result = await bootstrap(sessionId ? { attach_session_ids: [sessionId] } : {});

  // bootstrap answers a session it was told to attach in attached_sessions and
  // one it chose in selected_session; both carry the same view.
  const view = (result.attached_sessions?.[0] ?? result.selected_session)?.view;
  const window =
    view?.windows?.find((w) => w.window_id === view.active_window_id) ?? view?.windows?.[0];
  const session = view?.session_id;
  const blockId = window?.focused_block_id;
  const ticket = result.data_tickets?.find((t) => t.block_id === blockId)?.ticket;
  console.error('session', session, 'block', blockId, 'ticket', Boolean(ticket));
  if (!ticket) throw new Error('no data ticket for the focused block');

  // The snapshot is state, not VT, so a frontend without a snapshot decoder
  // primes its screen with a VT redraw from the server instead.
  const screen = await call('com.superlogical.terminal.format', {
    session_id: session,
    block_id: blockId,
    args: { format: 'vt', extra_cursor: true, extra_modes: true, extra_palette: true },
  }).catch((error) => {
    console.error('format failed:', error.message);
    return { content: '' };
  });
  writeFileSync('/tmp/ghostty-rex-screen.vt', screen.content);
  console.error('screen VT bytes', Buffer.byteLength(screen.content));

  const messages = await readStream(ticket);
  const bytes = Buffer.concat(messages);
  writeFileSync('/tmp/ghostty-rex-stream.bin', bytes);

  // Everything after the snapshot is what a terminal emulator can write.
  const snapshot = snapshotLength(bytes);
  writeFileSync('/tmp/ghostty-rex-stream.vt', bytes.subarray(snapshot));

  const firstMessage = bytes.subarray(0, 64).toString('hex');
  const rexMessage = bytes.indexOf('\x1b_rex1;');
  console.error('stream bytes', bytes.length, 'messages', messages.length);
  console.error('snapshot bytes', snapshot, 'vt bytes', bytes.length - snapshot);
  console.error('first 64 bytes', firstMessage);
  console.error('first Rex APC at', rexMessage);
  console.error('message sizes', messages.slice(0, 8).map((m) => m.length).join(', '));
}

// Open the data connection and collect the stream until it goes quiet.
function readStream(ticket) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${wsBase}/api/data`, [DATA_PROTOCOL]);
    socket.binaryType = 'arraybuffer';
    const messages = [];
    let welcomed = false;
    let quiet;

    const finish = () => {
      clearTimeout(quiet);
      socket.close(1000);
      resolve(messages);
    };

    socket.onopen = () => {
      const hello = Buffer.alloc(1 + TICKET_BYTES);
      hello[0] = HELLO;
      Buffer.from(ticket, 'base64url').copy(hello, 1);
      socket.send(hello);
    };

    socket.onmessage = ({ data }) => {
      const message = Buffer.from(data);

      // The first message is the handshake answer, never stream data.
      if (!welcomed) {
        welcomed = true;
        if (message[0] !== WELCOME) return reject(new Error(`handshake rejected: ${message[1]}`));
        console.error('data welcome', message.length, 'bytes');
        // Stop reading once the terminal stops printing, so the probe exits.
        quiet = setTimeout(finish, 1500);
        return;
      }

      messages.push(message);
      clearTimeout(quiet);
      quiet = setTimeout(finish, 1500);
    };

    socket.onerror = (event) => reject(new Error(`data socket error: ${event.message ?? event.type}`));
    socket.onclose = ({ code, reason }) => console.error('data closed', code, reason);
  });
}
