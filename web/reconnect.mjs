// Getting the server back after the connection drops, as when a phone sleeps or
// changes network. No DOM and no clock of its own, so a check can drive it.
//
// The first attempt goes at once; failures wait twice as long each time, up to
// a cap, and a wake (the page back in view, the network back) skips the wait.

export const Link = Object.freeze({
  UP: 'up',
  CONNECTING: 'connecting', // an attempt is in flight
  WAITING: 'waiting', // the last attempt failed; another is scheduled
});

export const FIRST_RETRY_MS = 500;
export const MAX_RETRY_MS = 30_000;

/**
 * @param {object} deps
 * @param {() => Promise<void>} deps.connect One attempt: connect and attach.
 * @param {() => void} deps.onUp An attempt succeeded.
 * @param {(ms: number, error: Error) => void} [deps.onWait] An attempt failed;
 *   the next goes in ms.
 * @param {(run: () => void, ms: number) => unknown} [deps.schedule]
 * @param {(timer: unknown) => void} [deps.cancel]
 * @param {number} [deps.firstMs]
 * @param {number} [deps.maxMs]
 */
export const createReconnector = ({
  connect,
  onUp,
  onWait = () => {},
  schedule = setTimeout,
  cancel = clearTimeout,
  firstMs = FIRST_RETRY_MS,
  maxMs = MAX_RETRY_MS,
}) => {
  let link = Link.UP;
  let waitMs = firstMs;
  let timer;

  const attempt = () => {
    link = Link.CONNECTING;
    connect().then(
      () => {
        link = Link.UP;
        waitMs = firstMs;
        onUp();
      },
      (error) => {
        link = Link.WAITING;
        onWait(waitMs, error);
        timer = schedule(attempt, waitMs);
        waitMs = Math.min(waitMs * 2, maxMs);
      },
    );
  };

  return {
    link: () => link,

    // An attempt already in flight or waiting will bring it back.
    lost() {
      if (link !== Link.UP) return;
      attempt();
    },

    wake() {
      if (link !== Link.WAITING) return;
      cancel(timer);
      attempt();
    },
  };
};
