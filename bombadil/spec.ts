// Bombadil spec for the page: it clicks the tab bar, the pane controls and the
// panes, scrolls the wheel over them, and checks what the page shows.
//
// It never types: the panes are real shells on a real Rex server, and random
// keys would run random commands. Run it against a session made for it; see
// bombadil/run.sh.

import { always, eventually, extract, now } from "@antithesishq/bombadil";
import { actions, getFingerprint, weighted } from "@antithesishq/bombadil/browser";

export {
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

// Pane rects can sum a hair past 100% in floating point.
const PIXEL_SLACK = 1;
// Opening a page, a tab or a pane is a few round trips to the server.
const SETTLE_SECONDS = 10;
const MODES = ["auto", "tiled", "single"];

// What the page shows, read in the browser on every state.

const status = extract((state) => state.document.getElementById("status")?.dataset.state ?? null);

const tabs = extract((state) =>
  [...state.document.querySelectorAll("#tabs .tab")].map((tab) => (tab as HTMLElement).dataset.active === "true"),
);

const panes = extract((state) => {
  const area = state.document.getElementById("terminal");
  if (!area) return null;
  const bounds = area.getBoundingClientRect();
  return {
    mode: area.dataset.mode ?? null,
    area: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
    panes: [...area.querySelectorAll(".pane")].map((pane) => {
      const rect = pane.getBoundingClientRect();
      const element = pane as HTMLElement;
      return {
        focus: element.dataset.focus ?? null,
        layer: Number(element.style.zIndex || 0),
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      };
    }),
  };
});

const controls = extract((state) => {
  const element = state.document.getElementById("pane-controls");
  if (!element) return null;
  const position = element.querySelector(".pane-position")?.textContent ?? null;
  const mode = element.querySelector('[title^="Panes"]')?.textContent ?? null;
  return { position, mode };
});

// Properties.

export const becomesLive = eventually(() => status.current === "up").within(SETTLE_SECONDS, "seconds");

export const neverDown = always(() => status.current !== "down");

export const oneActiveTab = always(() => tabs.current.filter((active) => active).length <= 1);

export const singleShowsOnePane = always(
  () => panes.current?.mode !== "single" || panes.current.panes.length <= 1,
);

export const oneFocusedPane = always(
  () => (panes.current?.panes ?? []).filter((pane) => pane.focus === "focused").length <= 1,
);

export const panesStayInTheirArea = always(() => {
  const view = panes.current;
  if (!view) return true;
  return view.panes.every(
    (pane) =>
      pane.left >= view.area.left - PIXEL_SLACK &&
      pane.top >= view.area.top - PIXEL_SLACK &&
      pane.right <= view.area.right + PIXEL_SLACK &&
      pane.bottom <= view.area.bottom + PIXEL_SLACK,
  );
});

// Tiled panes of one layer share the area without covering each other.
export const tiledPanesDoNotOverlap = always(() => {
  const view = panes.current;
  if (!view) return true;
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left) - PIXEL_SLACK) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) - PIXEL_SLACK);
  return view.panes.every((a, i) =>
    view.panes.every((b, j) => i >= j || a.layer !== b.layer || overlap(a, b) === 0),
  );
});

export const pagePositionIsInRange = always(() => {
  const position = controls.current?.position;
  if (!position) return true;
  const [index, count] = position.split("/").map(Number);
  return Number.isInteger(index) && Number.isInteger(count) && index >= 1 && index <= count;
});

export const modeIsKnown = always(() => {
  const mode = controls.current?.mode;
  return mode === null || mode === undefined || MODES.includes(mode);
});

// Once a tab bar shows tabs, one of them is active.
export const someTabActive = always(
  now(() => tabs.current.length > 0).implies(
    eventually(() => tabs.current.some((active) => active)).within(SETTLE_SECONDS, "seconds"),
  ),
);

// Actions: clicks on the page's own buttons and its panes, and the wheel.

const targets = extract((state) => {
  const centre = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      fingerprint: getFingerprint(element),
      point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    };
  };
  const all = (selector: string) =>
    [...state.document.querySelectorAll(selector)].map(centre).filter((target) => target !== null);
  return {
    tabs: all("#tabs .tab-label"),
    // The first tab holds the session's split, and nothing on the page can
    // make another, so it stays open.
    closes: all("#tabs .tab:not(:first-child) .tab-close"),
    create: all("#tabs .tab-create"),
    controls: all('#pane-controls .pane-control:not([title="Close pane"])'),
    // Closing the last pane would close the first tab; leave one.
    closePane:
      state.document.querySelectorAll("#terminal .pane").length > 1 ? all('#pane-controls [title="Close pane"]') : [],
    panes: all("#terminal .pane"),
  };
});

const clickAll = (pick: (t: NonNullable<typeof targets.current>) => { fingerprint: unknown; point: { x: number; y: number } }[]) =>
  actions(() => (targets.current ? pick(targets.current).map((target) => ({ Click: target })) : []));

const scrollPanes = actions(() =>
  (targets.current?.panes ?? []).flatMap(({ point }) => [
    { ScrollUp: { origin: point, distance: [20, 400] } },
    { ScrollDown: { origin: point, distance: [20, 400] } },
  ]),
);

// Closing tabs is rarer than making them, so a run keeps something to look at.
export const explore = weighted([
  [10, clickAll((t) => t.tabs)],
  [6, clickAll((t) => t.create)],
  [2, clickAll((t) => t.closes)],
  [10, clickAll((t) => t.controls)],
  [2, clickAll((t) => t.closePane)],
  [10, clickAll((t) => t.panes)],
  [10, scrollPanes],
  // While the page loads there is nothing else to do.
  [1, actions(() => ["Wait"])],
]);
