// Find where a Rex terminal stream stops being a Ghostty snapshot.
//
// The stream starts with one snapshot blob and then carries the program's raw
// VT output, with Rex's own messages as APC escape sequences in between. The
// blob has no total length, so the only way to find the VT bytes is to walk it.
// That walk needs no understanding of the contents: the envelope is a magic and
// a version, and every record after it is a header (u16 tag, u32 length, u32
// CRC32C) and that many payload bytes. Tag 6, FINISH, ends the blob.
//
// Layout from ghostty's src/terminal/snapshot/envelope.zig and snapshot.ksy.

const MAGIC = 'GHOSTSNP';
const ENVELOPE_BYTES = 10; // 8 magic bytes, then the version as a u16
const RECORD_HEADER_BYTES = 10; // u16 tag, u32 payload length, u32 CRC32C
const HEADER_LENGTH_OFFSET = 2;
const TAG_FINISH = 6;

// Returns how many bytes of the stream the snapshot takes, or 0 when the stream
// doesn't start with one.
export const snapshotLength = (bytes) => {
  if (bytes.length < ENVELOPE_BYTES) return 0;
  if (decodeMagic(bytes) !== MAGIC) return 0;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = ENVELOPE_BYTES;
  while (offset + RECORD_HEADER_BYTES <= bytes.length) {
    const tag = view.getUint16(offset, true);
    const payloadLength = view.getUint32(offset + HEADER_LENGTH_OFFSET, true);
    offset += RECORD_HEADER_BYTES + payloadLength;
    if (offset > bytes.length) return 0; // truncated stream, not a snapshot
    if (tag === TAG_FINISH) return offset;
  }
  return 0;
};

const decodeMagic = (bytes) => String.fromCharCode(...bytes.subarray(0, MAGIC.length));
