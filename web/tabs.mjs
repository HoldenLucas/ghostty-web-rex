// The tab bar: one tab per window in the session, plus the button that makes
// one. A window is Rex's word for a tab, and each holds the layout of panes.
//
// Rendering is a full replace on every change, because the server sends events
// for changes made anywhere — this page, the CLI, or an app on another device —
// and reconciling a handful of buttons costs less than tracking them.
//
// Kept apart from the page so it has no idea what a WebSocket is.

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
