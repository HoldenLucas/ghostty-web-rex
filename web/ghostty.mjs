// ghostty-vt, loaded here instead of through Ghostty.load so its log can be
// filtered, and so a check can drive the same loader with the bytes from disk.

import { Ghostty } from './vendor/ghostty-web.js';

export const DEFAULT_WASM_URL = './vendor/ghostty-vt.wasm';

// The allocator this build of ghostty-vt leaves out makes it unable to answer
// the colour queries every full-screen program makes before drawing (OSC 10 and
// 11 for the foreground and background, 4;N for each palette entry), and it has
// nothing to do with an OSC 7501 state message. Each one would otherwise print a
// warning on every prompt, which reads as a bug and buries the messages that
// matter. Anything else is logged as it comes.
const UNANSWERABLE = /^warning\(osc\): (?:OSC (?:10|11|4) requires an allocator|invalid OSC command: (?:10|11|4|7501)\b)/;

/**
 * @param {string | BufferSource} source A URL to fetch the module from, or the
 *   module's bytes.
 * @returns {Promise<Ghostty>} A Ghostty ready to create terminals.
 */
export const loadGhostty = async (source) => {
  const bytes = typeof source === 'string' ? await (await fetch(source)).arrayBuffer() : source;

  let instance;
  ({ instance } = await WebAssembly.instantiate(bytes, {
    env: {
      // ghostty-vt logs by writing here, up to the moment the module is built,
      // which is why the instance is optional.
      log: (pointer, length) => {
        if (!instance) return;
        const text = new TextDecoder().decode(
          new Uint8Array(instance.exports.memory.buffer, pointer, length),
        );
        if (!UNANSWERABLE.test(text)) console.log('[ghostty-vt]', text);
      },
    },
  }));

  return new Ghostty(instance);
};
