// Following the server: which tab is showing, which of its panes are drawn, and
// what each one's screen holds.
//
// Kept apart from the page so a check can drive it with real terminals and no
// DOM. Panes arrive from createPane, the tab bar from drawTabs.

import { PaneFocus, panesOf } from './layout.mjs';
import { TERMINAL_CREATOR } from './rex-client.mjs';

// No extra_palette: the redraw sets the 256 colours with OSC 4, which ghostty-web
// refuses, so it costs 256 warnings per pane and changes nothing. Its own theme
// is what draws, and a theme message cannot change that after open().
const SCREEN_EXTRAS = { extra_keyboard: true };

// A full reset (RIS), then the scrollback (ED 3). ghostty-web 0.4.0 hands a new
// terminal the memory of one freed before it without clearing it, so a pane
// opens on the last pane's screen, cursor and modes until it is reset.
// TODO: drop once ghostty-web clears new terminals itself.
const FRESH_TERMINAL = '\x1bc\x1b[3J';

// How long to wait before opening a stream that ended while its pane is drawn,
// as when a phone backgrounds the page and the server stops hearing pings.
// TODO: back off when a stream keeps ending straight away.
const RETRY_MS = 1000;

/**
 * A pane: one terminal drawing one block.
 *
 * @typedef {object} Pane
 * @property {object} terminal A ghostty-web terminal (cols, rows, write, resize).
 * @property {(rect: number[], layer: number) => void} place Where it sits, as
 *   [x, y, w, h] fractions of the window; fits the terminal to it.
 * @property {() => {cols: number, rows: number}} fitted The size its box fits.
 * @property {(focus: string) => void} setFocus A PaneFocus, for the border.
 * @property {() => void} takeKeyboard Make it the pane keys go to.
 * @property {() => void} dispose
 */

/**
 * @param {object} deps
 * @param {object} deps.rex A RexClient attached to the session.
 * @param {(blockId: string) => Pane} deps.createPane
 * @param {(view: object, window: object | undefined) => void} deps.drawTabs
 * @param {() => string} deps.mode PaneMode.TILED or PaneMode.SINGLE, read on every follow.
 * @param {number} [deps.retryMs] Wait before reopening an ended stream.
 */
export const createFollower = ({ rex, createPane, drawTabs, mode, retryMs = RETRY_MS }) => {
  const shown = new Map(); // blockId -> { pane, stream, hidden }
  let queue = Promise.resolve();
  let keyboardBlockId; // the pane last given the keyboard

  // Open a new pane's stream, restore its screen, then size its block.
  //
  // The stream opens first: its snapshot is the only record of output printed
  // before it, and the page cannot read that format. Read the screen once the
  // snapshot has passed and drop the output held until then, which the screen
  // already shows. Reading the screen first lost whatever came in between, such
  // as a new shell's first prompt.
  // TODO: decode the snapshot instead, once libghostty's WASM build can load
  // one; that would also close the gap between the screen and its reply.
  const restore = async (blockId, entry) => {
    const { ticket } = await rex.ticket(blockId);
    if (entry.hidden) return;

    const { terminal } = entry.pane;
    let restored = false;
    let live;
    const snapshotPassed = new Promise((resolve) => (live = resolve));

    entry.stream = rex.streamBlock(ticket, {
      onLive: live,
      onVt: (vt) => {
        if (restored) terminal.write(vt);
      },
      onResize: ({ cols, rows }) => terminal.resize(cols, rows),
      onError: (error) => console.error(`stream ${blockId}:`, error.message),
    });

    // A stream can end with its block still drawn. Drop the pane so a later
    // follow opens it afresh; onError already said why it ended.
    entry.stream.done
      .catch(() => {})
      .then(() => {
        if (entry.hidden) return;
        hide(blockId);
        retry();
      });

    // A stream that ends before its snapshot passes is handled above.
    await Promise.race([snapshotPassed, entry.stream.done.catch(() => {})]);
    if (entry.hidden) return;

    const { content } = await rex.screen(SCREEN_EXTRAS, blockId);
    if (entry.hidden) return;
    terminal.write(FRESH_TERMINAL);
    terminal.write(content);
    restored = true;

    // The pane's size, not the terminal's: the stream has sized the terminal to
    // whatever the block was.
    const { cols, rows } = entry.pane.fitted();
    terminal.resize(cols, rows);
    await rex.resize(cols, rows, blockId);
  };

  // A pane that fails to open is dropped rather than left blank, and a follow
  // is scheduled to open it again.
  const open = (blockId) => {
    const entry = shown.get(blockId);
    return restore(blockId, entry).catch((error) => {
      console.error(`open ${blockId}:`, error.message);
      if (entry.hidden) return;
      hide(blockId);
      retry();
    });
  };

  // A pane that leaves takes its stream with it, so no bytes land after it goes.
  const hide = (blockId) => {
    const entry = shown.get(blockId);
    entry.hidden = true;
    entry.stream?.close();
    entry.pane.dispose();
    shown.delete(blockId);
  };

  const run = async () => {
    const view = await rex.view();
    const window = view.windows?.find((candidate) => candidate.window_id === view.active_window_id);
    drawTabs(view, window);

    const wanted = panesOf(window, mode());
    const wantedIds = new Set(wanted.map(({ blockId }) => blockId));
    for (const blockId of [...shown.keys()]) {
      if (!wantedIds.has(blockId)) hide(blockId);
    }

    const focused = window?.focused_block_id;
    const arrived = [];
    for (const { blockId, creator, rect, layer } of wanted) {
      // TODO: draw blocks that are not terminals, such as graphics panes.
      if (creator && creator !== TERMINAL_CREATOR) continue;

      if (!shown.has(blockId)) {
        shown.set(blockId, { pane: createPane(blockId), stream: undefined, hidden: false });
        arrived.push(blockId);
      }
      const { pane } = shown.get(blockId);
      pane.place(rect, layer);
      pane.setFocus(blockId === focused ? PaneFocus.FOCUSED : PaneFocus.UNFOCUSED);
    }

    // The keyboard moves only when focus does, or its pane is new: a follow
    // another client caused must not pull it back, as it would reopen a phone's
    // on-screen keyboard.
    if (focused !== keyboardBlockId || arrived.includes(focused)) {
      shown.get(focused)?.pane.takeKeyboard();
      keyboardBlockId = focused;
    }

    if (!arrived.length) return;
    await rex.ownBlocks(arrived).catch((error) => console.error('own:', error.message));
    await Promise.all(arrived.map(open));
  };

  // A retry runs on its own, so nothing else would hear that it failed, as every
  // follow does while the connection is away; reconnecting follows again.
  const retry = () =>
    setTimeout(() => follow().catch((error) => console.error('follow:', error.message)), retryMs);

  // One follow at a time: a burst of events must not draw a pane twice.
  const follow = () => {
    queue = queue.then(run, run);
    return queue;
  };

  // Open every drawn pane afresh, as after a reconnect: a stream from before
  // may have died without closing (a phone asleep) and would never draw again.
  const reopen = () => {
    const rerun = async () => {
      for (const blockId of [...shown.keys()]) hide(blockId);
      await run();
    };
    queue = queue.then(rerun, rerun);
    return queue;
  };

  // Claim every drawn block again, as when the page comes back into view after
  // another client took them, and size each to its pane: that client resized
  // it, and the stream resized the terminal to match.
  const claim = async () => {
    if (!shown.size) return;
    await rex.ownBlocks([...shown.keys()]);
    await Promise.all(
      [...shown].map(([blockId, { pane }]) => {
        const { cols, rows } = pane.fitted();
        pane.terminal.resize(cols, rows);
        return rex.resize(cols, rows, blockId);
      }),
    );
  };

  return { follow, claim, reopen, panes: () => new Map([...shown].map(([blockId, { pane }]) => [blockId, pane])) };
};
