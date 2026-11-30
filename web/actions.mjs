// The actions this client performs itself (client.keymap and client.perform in
// llms.txt): what its key bindings, its buttons and other clients can ask for,
// such as `rex -C <this client> do pane.split direction=down`.

export const PaneAction = Object.freeze({ SPLIT: 'pane.split', CLOSE: 'pane.close' });

export const SplitDirection = Object.freeze({ RIGHT: 'right', LEFT: 'left', DOWN: 'down', UP: 'up' });

// A request this client can't perform, as client.reply reports it.
export const NOT_SUPPORTED = 'not_supported';

export const CLIENT_ACTIONS = [
  {
    name: PaneAction.SPLIT,
    kind: 'client',
    title: 'Split Pane',
    description: 'Open a shell beside the focused pane.',
    category: 'Pane',
    args: {
      type: 'object',
      properties: { direction: { type: 'string', enum: Object.values(SplitDirection) } },
      additionalProperties: false,
    },
  },
  { name: PaneAction.CLOSE, kind: 'client', title: 'Close Pane', description: 'Close the focused pane.', category: 'Pane' },
];

// Beneath the configuration file, which can rebind or remove them. Ghostty's
// Linux keys for the same splits; the browser keeps ctrl+shift+w, so closing
// has no default key.
export const DEFAULT_BINDINGS = [
  { keys: ['ctrl+shift+o'], action: PaneAction.SPLIT, args: { direction: SplitDirection.RIGHT } },
  { keys: ['ctrl+shift+e'], action: PaneAction.SPLIT, args: { direction: SplitDirection.DOWN } },
];

const SHELL_FLAVOR = 'com.superlogical.terminal.shell';

const PLACEMENTS = {
  [SplitDirection.RIGHT]: { direction: 'horizontal', side: 'after' },
  [SplitDirection.LEFT]: { direction: 'horizontal', side: 'before' },
  [SplitDirection.DOWN]: { direction: 'vertical', side: 'after' },
  [SplitDirection.UP]: { direction: 'vertical', side: 'before' },
};

/** Where session.new_split puts a pane split off in a direction; undefined for one it doesn't know. */
export const splitOf = (direction) => (Object.hasOwn(PLACEMENTS, direction) ? PLACEMENTS[direction] : undefined);

const notSupported = (message) => Object.assign(new Error(message), { code: NOT_SUPPORTED });

/**
 * @param {object} rex A RexClient attached to the session.
 * @param {{action: string, args?: object, blockId: string}} request The block
 *   is the pane to act on: the focused one, unless a request named another.
 */
export const performAction = async (rex, { action, args, blockId }) => {
  if (action === PaneAction.CLOSE) return rex.closeBlock(blockId);
  if (action !== PaneAction.SPLIT) throw notSupported(`no action ${action}`);

  const split = splitOf(args?.direction ?? SplitDirection.RIGHT);
  if (!split) throw notSupported(`no split direction ${args.direction}`);
  return rex.newSplit(blockId, split, SHELL_FLAVOR);
};
