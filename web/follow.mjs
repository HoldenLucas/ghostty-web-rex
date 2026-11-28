// Following the server: which tab is showing, and what its screen holds.
//
// Kept apart from the page so a check can drive it with a real terminal and no
// DOM. The tab bar is the only thing here that draws, and it arrives as
// drawTabs.

// No extra_palette: the redraw sets the 256 colours with OSC 4, which ghostty-web
// refuses, so it costs 256 warnings per tab switch and changes nothing. Its own
// theme is what draws, and a theme message cannot change that after open().
const SCREEN_EXTRAS = { extra_keyboard: true };

// ED 3 drops the scrollback too: without it the tab that is leaving leaves its
// history behind for the tab that arrives.
const CLEAR_SCREEN = '\x1b[3J\x1b[2J\x1b[H';

/**
 * @param {object} deps
 * @param {object} deps.rex A RexClient attached to the session.
 * @param {object} deps.terminal A ghostty-web terminal to draw into.
 * @param {(view: object) => void} deps.drawTabs Draws the session's tabs.
 */
export const createFollower = ({ rex, terminal, drawTabs }) => {
  let currentBlockId;
  let showing = 0; // a generation, so a slow switch cannot win a fast one

  // Read the session, draw its tabs, and follow the active window's terminal.
  const follow = async () => {
    const view = await rex.view();
    const active = view.windows?.find((window) => window.window_id === view.active_window_id);
    drawTabs(view);

    const blockId = active?.focused_block_id;
    if (blockId === currentBlockId) return;
    currentBlockId = blockId;

    // A new terminal: clear what the last one left, restore this one's screen,
    // then let its stream take over.
    const generation = ++showing;
    // Stop the tab that is leaving first: bytes still in flight from it must not
    // land on the new tab's screen. Selecting the new one also points screen()
    // and the keyboard at it.
    rex.stopStream();
    terminal.write(CLEAR_SCREEN);

    // Closing the last tab leaves no terminal to show. Its program is gone, so
    // its screen goes too: keeping it would look like a tab that still works.
    if (!blockId) return;

    const ticket = await rex.select(blockId);
    if (generation !== showing) return;
    const { content } = await rex.screen(SCREEN_EXTRAS);
    if (generation !== showing) return; // another switch overtook this one
    terminal.write(content);
    await rex.resize(terminal.cols, terminal.rows);
    if (generation !== showing) return;
    rex.openStream(ticket).catch((error) => console.error('stream:', error.message));
  };

  return { follow };
};
