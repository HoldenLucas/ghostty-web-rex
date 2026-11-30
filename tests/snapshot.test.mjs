// Properties of snapshotLength (web/snapshot.mjs): where a Ghostty snapshot
// ends in a stream, from its envelope and record headers alone.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';

import { snapshotLength } from '../web/snapshot.mjs';

// Layout from web/snapshot.mjs: "GHOSTSNP", a u16 version, then records of a
// u16 tag, a u32 payload length and a u32 CRC32C; tag 6 (FINISH) ends it.
const MAGIC = 'GHOSTSNP';
const TAG_FINISH = 6;

const record = (tag, payload) => {
  const bytes = new Uint8Array(10 + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, tag, true);
  view.setUint32(2, payload.length, true);
  bytes.set(payload, 10);
  return bytes;
};

const concat = (parts) => {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
};

// A whole snapshot: envelope, records with any tag but FINISH, then FINISH.
const snapshots = gs
  .tuples(
    gs.integers({ minValue: 0, maxValue: 0xffff }),
    gs.arrays(
      gs.tuples(
        gs.integers({ minValue: 0, maxValue: 0xffff }).filter((tag) => tag !== TAG_FINISH),
        gs.binary({ maxSize: 64 }),
      ),
      { maxSize: 6 },
    ),
    gs.binary({ maxSize: 16 }),
  )
  .map(([version, records, finish]) => {
    const envelope = new Uint8Array(10);
    envelope.set(new TextEncoder().encode(MAGIC));
    new DataView(envelope.buffer).setUint16(8, version, true);
    return concat([envelope, ...records.map(([tag, payload]) => record(tag, payload)), record(TAG_FINISH, finish)]);
  });

test('a whole snapshot is measured to its end, whatever follows it', () =>
  hegel.test((tc) => {
    const snapshot = tc.draw(snapshots, 'snapshot');
    const rest = tc.draw(gs.binary({ maxSize: 64 }), 'rest');
    assert.equal(snapshotLength(concat([snapshot, rest])), snapshot.length);
  }));

test('a snapshot that has not fully arrived measures 0', () =>
  hegel.test((tc) => {
    const snapshot = tc.draw(snapshots, 'snapshot');
    const cut = tc.draw(gs.integers({ minValue: 0, maxValue: snapshot.length - 1 }), 'cut');
    assert.equal(snapshotLength(snapshot.subarray(0, cut)), 0);
  }));

test('bytes without the magic are not a snapshot', () =>
  hegel.test((tc) => {
    const bytes = tc.draw(gs.binary({ maxSize: 128 }), 'bytes');
    tc.assume(new TextDecoder('latin1').decode(bytes.subarray(0, MAGIC.length)) !== MAGIC);
    assert.equal(snapshotLength(bytes), 0);
  }));

test('a snapshot inside a larger buffer view is measured from the view', () =>
  hegel.test((tc) => {
    const snapshot = tc.draw(snapshots, 'snapshot');
    const lead = tc.draw(gs.binary({ maxSize: 9 }), 'lead');
    const backing = concat([lead, snapshot]);
    assert.equal(snapshotLength(backing.subarray(lead.length)), snapshot.length);
  }));
