// Which panes a window shows, and where. No DOM, so a check can drive it.
//
// A window holds layers, back to front: the tiled one that fills the window,
// then floating ones. Each layer's layout is a tree of splits whose nodes carry
// their rect as [x, y, w, h] fractions of the window (session.view).

export const PaneMode = Object.freeze({
  AUTO: 'auto', // tiled on a wide screen, single on a narrow one
  TILED: 'tiled', // every pane, laid out as the server says
  SINGLE: 'single', // the focused pane alone, filling the window
});

// How a drawn pane shows focus: the one that gets the keys, or not.
export const PaneFocus = Object.freeze({ FOCUSED: 'focused', UNFOCUSED: 'unfocused' });

// Which way to step focus when only one pane shows.
export const PaneStep = Object.freeze({ NEXT: 'next', PREVIOUS: 'previous' });

// Below this, panes get too narrow to read: a phone in portrait or a split
// browser window.
export const TILED_MIN_WIDTH_PX = 900;

export const FULL_RECT = Object.freeze([0, 0, 1, 1]);

const MINIMIZED = 'minimized';

export const modeFor = (setting, widthPx) => {
  if (setting !== PaneMode.AUTO) return setting;
  return widthPx >= TILED_MIN_WIDTH_PX ? PaneMode.TILED : PaneMode.SINGLE;
};

// Every leaf of a layout, in layout order.
const leavesOf = (node) => {
  if (!node) return [];
  if (node.split) return [...leavesOf(node.split.before), ...leavesOf(node.split.after)];
  return [node];
};

// The creator of every block in the window, such as com.superlogical.terminal.
const creatorsOf = (window) =>
  new Map((window.layers ?? []).flatMap((layer) => (layer.blocks ?? []).map((block) => [block.block_id, block.creator_name])));

/**
 * The panes to draw for a window, back to front.
 *
 * @param {object | undefined} window A window from session.view.
 * @param {string} mode PaneMode.TILED or PaneMode.SINGLE.
 * @returns {{blockId: string, creator: string | undefined, rect: number[], layer: number}[]}
 */
export const panesOf = (window, mode) => {
  if (!window) return [];
  const creators = creatorsOf(window);

  const zoomed = window.zoomed_block_id;
  const fill = (blockId) => ({ blockId, creator: creators.get(blockId), rect: FULL_RECT, layer: 0 });

  // A block zoomed in the tiled layer fills the window behind the floating
  // layers; one zoomed in a floating layer fills it in front of everything.
  const tiledZoom = zoomed && zoomed === window.tiled_zoomed_block_id;
  if (zoomed && (!tiledZoom || mode === PaneMode.SINGLE)) return [fill(zoomed)];
  if (mode === PaneMode.SINGLE) return window.focused_block_id ? [fill(window.focused_block_id)] : [];

  // TODO: a block zoomed in the tiled layer while focus is in a floating one
  // (tiled_zoomed_block_id without zoomed_block_id) draws its whole layer.
  return (window.layers ?? []).flatMap((layer, index) => {
    if (layer.state === MINIMIZED) return [];
    if (tiledZoom && index === 0) return [fill(zoomed)];
    return leavesOf(layer.layout).map((leaf) => ({
      blockId: leaf.block_id,
      creator: creators.get(leaf.block_id),
      rect: leaf.rect,
      layer: index,
    }));
  });
};
