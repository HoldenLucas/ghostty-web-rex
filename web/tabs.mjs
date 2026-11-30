// The tab bar: one tab per window in the session, plus the button that makes
// one. A window is Rex's word for a tab, and each holds the layout of panes.
//
// Rendering is a full replace on every change, because the server sends events
// for changes made anywhere — this page, the CLI, or an app on another device —
// and reconciling a handful of buttons costs less than tracking them.
//
// Kept apart from the page so it has no idea what a WebSocket is.

import { SplitDirection } from './actions.mjs';
import { BAR_KEYS, StickyMod } from './keybar.mjs';
import { PaneStep } from './layout.mjs';

const CREATE_LABEL = '+';
const CLOSE_LABEL = '×';

// @param {HTMLElement} element Where the tabs go.
// @param {{window_id: string, label: string}[]} windows In the session's order.
// @param {string} activeWindowId
// @param {{onSelect: (id: string) => void, onCreate: () => void, onClose: (id: string) => void}} handlers
export const renderTabs = (element, windows, activeWindowId, handlers) => {
  const tabs = windows.map((window) => {
    const tab = document.createElement('div');
    tab.className = 'tab';
    tab.dataset.active = String(window.window_id === activeWindowId);
    tab.title = window.label;

    const label = document.createElement('button');
    label.className = 'tab-label';
    label.textContent = window.label;
    label.onclick = () => handlers.onSelect(window.window_id);

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = CLOSE_LABEL;
    close.title = `Close ${window.label}`;
    close.onclick = (event) => {
      event.stopPropagation(); // closing a tab must not also select it
      handlers.onClose(window.window_id);
    };

    tab.append(label, close);
    return tab;
  });

  const create = document.createElement('button');
  create.className = 'tab-create';
  create.textContent = CREATE_LABEL;
  create.title = 'New tab';
  create.onclick = handlers.onCreate;

  element.replaceChildren(...tabs, create);
};

const PREVIOUS_LABEL = '‹';
const NEXT_LABEL = '›';
// A pane with its new half: beside it, below it.
const SPLIT_RIGHT_LABEL = '◫';
const SPLIT_DOWN_LABEL = '⊟';

// The pane controls at the end of the tab bar: which pane of how many when only
// one shows, splitting and closing the focused pane, and the setting that picks
// tiled or single.
//
// @param {HTMLElement} element
// @param {{setting: string, single: boolean, index: number, count: number}} state
// @param {{onStep: (direction: string) => void, onMode: () => void,
//   onSplit: (direction: string) => void, onClosePane: () => void}} handlers
export const renderPaneControls = (element, state, handlers) => {
  const button = (label, title, onclick) => {
    const control = document.createElement('button');
    control.className = 'pane-control';
    control.textContent = label;
    control.title = title;
    control.onclick = onclick;
    return control;
  };

  const mode = button(state.setting, 'Panes: auto, tiled or single', handlers.onMode);
  const edit = [
    button(SPLIT_RIGHT_LABEL, 'Split right', () => handlers.onSplit(SplitDirection.RIGHT)),
    button(SPLIT_DOWN_LABEL, 'Split down', () => handlers.onSplit(SplitDirection.DOWN)),
    button(CLOSE_LABEL, 'Close pane', handlers.onClosePane),
  ];
  if (!state.single || state.count < 2) {
    element.replaceChildren(...edit, mode);
    return;
  }

  const position = document.createElement('span');
  position.className = 'pane-position';
  position.textContent = `${state.index + 1}/${state.count}`;

  element.replaceChildren(
    button(PREVIOUS_LABEL, 'Previous pane', () => handlers.onStep(PaneStep.PREVIOUS)),
    position,
    button(NEXT_LABEL, 'Next pane', () => handlers.onStep(PaneStep.NEXT)),
    ...edit,
    mode,
  );
};

const MOD_LABELS = { [StickyMod.CTRL]: 'Ctrl', [StickyMod.ALT]: 'Alt' };

// The key bar (keybar.mjs): modifiers that hold for the next key, then keys.
// A button that took the focus would close the phone's keyboard, so pressing
// one never moves it.
//
// @param {HTMLElement} element
// @param {string[]} held The modifiers held now.
// @param {{onKey: (key: object) => void, onMod: (mod: string) => void}} handlers
export const renderKeyBar = (element, held, handlers) => {
  const button = (label, title, onclick) => {
    const key = document.createElement('button');
    key.className = 'bar-key';
    key.textContent = label;
    key.title = title;
    key.addEventListener('pointerdown', (event) => event.preventDefault());
    key.onclick = onclick;
    return key;
  };

  const mods = Object.values(StickyMod).map((mod) => {
    const key = button(MOD_LABELS[mod], `${MOD_LABELS[mod]}, for the next key`, () => handlers.onMod(mod));
    key.dataset.held = String(held.includes(mod));
    return key;
  });
  const keys = BAR_KEYS.map(({ label, title, key }) => button(label, title, () => handlers.onKey(key)));
  element.replaceChildren(...mods, ...keys);
};
