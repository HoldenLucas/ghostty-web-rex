// Make or remove a Rex session for a Bombadil run: three shells in a split, so
// the page has tabs and panes to work with.
//
//   REX_ENDPOINT=https://rex-yourhost.ts.net node bombadil/session.mjs create
//   REX_ENDPOINT=https://rex-yourhost.ts.net node bombadil/session.mjs destroy session:<uuid>

import { RexClient } from '../web/rex-client.mjs';

const ENDPOINT = process.env.REX_ENDPOINT;
if (!ENDPOINT) throw new Error('set REX_ENDPOINT to your Rex server, such as https://rex-yourhost.ts.net');

const SHELL = { block: { flavor: 'com.superlogical.terminal.shell' } };
const LAYOUT = {
  split: { direction: 'horizontal', before: SHELL, after: { split: { direction: 'vertical', before: SHELL, after: SHELL } } },
};

const [command, sessionId] = process.argv.slice(2);
const rex = new RexClient(ENDPOINT, { onVt: () => {}, onResize: () => {} });
await rex.connect();

if (command === 'create') {
  const { session_id: created } = await rex.call('session.create', { label: 'bombadil', initial_windows: [{ layout: LAYOUT }] });
  console.log(created);
} else if (command === 'destroy') {
  await rex.attach(sessionId);
  await rex.call('session.destroy', { session_id: sessionId });
} else {
  throw new Error('usage: session.mjs create | destroy <session_id>');
}

rex.close();
process.exit(0);
