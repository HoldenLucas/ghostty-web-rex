// Pull Rex's own messages out of a terminal stream and hand back the VT bytes.
//
// After the snapshot, a Rex data stream is the program's raw output with Rex
// messages placed where nothing else is mid-sequence. Each is an APC:
//
//   ESC _ rex1;<nonce>;<json> ESC \
//
// <nonce> is the channel nonce from the data connection's WELCOME, in decimal.
// A program can print the same shape, so only a matching nonce counts; the rest
// is output the terminal should see. The messages say what a client cannot read
// from the stream itself: resize, theme, and child_exited.
//
// Layout from GET /llms.txt on the server, "The Terminal Stream".

const ESC = 0x1b;
const APC = 0x5f; // "_", the byte after ESC that starts an APC
const ST = 0x5c; // "\", the byte after ESC that ends one
const CAN = 0x18; // cancels a sequence, an APC included
const SUB = 0x1a; // so does SUB
const MARKER = 'rex1;';
const MAX_CANDIDATE_BYTES = 64 * 1024; // give up on an APC that never ends

/**
 * @param {object} options
 * @param {string|number} options.nonce From the data connection's WELCOME.
 * @param {(message: object) => void} [options.onMessage] Every accepted message.
 * @param {(size: {cols, rows, cell_width_px, cell_height_px}) => void} [options.onResize]
 * @param {(theme: object) => void} [options.onTheme]
 * @param {(message: {exit_code: number}) => void} [options.onChildExited]
 * @returns {{push: (bytes: Uint8Array) => Uint8Array}} Feed stream chunks in
 *   order; each push answers the VT bytes to write to the terminal.
 */
export const createRexStream = ({ nonce, onMessage, onResize, onTheme, onChildExited }) => {
  const prefix = `${MARKER}${nonce};`;
  let pending = new Uint8Array(0);

  // A message that arrives whole can be applied at once. Splitting the JSON off
  // the APC text keeps the framing out of the caller's way.
  const dispatch = (text) => {
    const message = JSON.parse(text);
    onMessage?.(message);
    switch (message.type) {
      case 'resize':
        onResize?.(message);
        break;
      case 'theme':
        onTheme?.(message);
        break;
      case 'child_exited':
        onChildExited?.(message);
        break;
      default:
        break; // a newer server may add a type; the doc says skip it
    }
  };

  return {
    push(bytes) {
      const buffer = pending.length ? concat(pending, bytes) : bytes;
      const output = [];
      let cursor = 0; // end of the bytes already resolved and flushed
      let index = 0;

      // Everything the scan skips over is output, so flush it as the scan moves
      // and keep only the tail that could still be part of a message.
      const flushTo = (end) => {
        if (end > cursor) output.push(buffer.subarray(cursor, end));
        cursor = end;
      };

      while (index < buffer.length) {
        if (buffer[index] !== ESC) {
          index += 1;
          continue;
        }

        // Hold anything that could still turn out to be an APC.
        if (index + 1 >= buffer.length) break;
        if (buffer[index + 1] !== APC) {
          index += 1;
          continue;
        }

        const stop = findApcEnd(buffer, index + 2);
        if (!stop) {
          if (buffer.length - index > MAX_CANDIDATE_BYTES) {
            index += 1; // not a bounded APC; let the parser see the ESC
            continue;
          }
          break; // wait for more bytes
        }

        // Cut short: not a message, and the terminal reads on from the byte
        // that cut it, which may start the next sequence.
        if (!stop.terminated) {
          index = stop.index;
          continue;
        }

        const end = stop.index;
        const text = decode(buffer.subarray(index + 2, end));
        if (!text.startsWith(prefix)) {
          index = end + 2; // a program printed it, or another channel's
          continue;
        }

        flushTo(index);
        cursor = end + 2;
        index = cursor;
        try {
          dispatch(text.slice(prefix.length));
        } catch {
          // Malformed JSON is not worth killing the stream over: the framing
          // said it was ours, so dropping it loses nothing the terminal needs.
        }
      }

      flushTo(index);
      pending = buffer.subarray(index);
      return output.length === 0 ? new Uint8Array(0) : concat(...output);
    },
  };
};

// Where an APC that starts at `from` stops, as a terminal reads it: at ESC "\"
// (terminated), or cut short by any other ESC, a CAN or a SUB. Null while it
// may still go on. A message is ASCII JSON, which escapes control characters,
// so scanning bytes is enough.
const findApcEnd = (buffer, from) => {
  for (let index = from; index < buffer.length; index += 1) {
    const byte = buffer[index];
    if (byte === CAN || byte === SUB) return { index, terminated: false };
    if (byte !== ESC) continue;
    if (index + 1 >= buffer.length) return null;
    return { index, terminated: buffer[index + 1] === ST };
  }
  return null;
};

const concat = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

const decode = (bytes) => new TextDecoder().decode(bytes);
