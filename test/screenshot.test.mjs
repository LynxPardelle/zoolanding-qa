import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeShot } from '../src/screenshot.mjs';
import { Refusal } from '../src/validation.mjs';

import { sample, bytes, table, segment, pair, encode } from './jpeg-fixture.mjs';
function rejected(input, status = 400) {
  assert.throws(
    () => sanitizeShot(input),
    (error) => error instanceof Refusal && error.status === status && error.message.startsWith('La captura'),
  );
}

test('removes every APP marker and comment while retaining only the image structure and scan', () => {
  const metadata = Array.from({ length: 16 }, (_, index) => segment(224 + index, 'synthetic'));
  metadata.push(segment(254, 'comment'), segment(225, 'Exif', [0, 0, 255, 217]));
  const safe = sanitizeShot(encode(sample({ metadata })));
  assert.deepEqual(safe, sample());
  assert.deepEqual(sanitizeShot(encode(safe)), safe);
});

test('limits bytes before decoding, limits dimensions before validating pixels and accepts exact limits', () => {
  const max = 245760;
  const padding = max - sample().length - 4 * 4;
  const metadata = [60000, 60000, 60000, padding - 180000].map((size) => segment(225, Buffer.alloc(size)));
  const full = sample({ metadata });
  assert.equal(full.length, max);
  assert.deepEqual(sanitizeShot(encode(full)), sample());
  rejected(encode(bytes(full, [0])), 413);
  for (const dimensions of [{ width: 1601 }, { height: 1601 }, { width: 65535, height: 65535 }]) {
    rejected(encode(sample(dimensions)), 413);
  }
  const large = sample({ width: 1600, height: 1600, sampling: 0x22, entropy: Buffer.alloc(15000) });
  assert.deepEqual(sanitizeShot(encode(large)), large);
});

test('requires canonical base64 and rejects foreign, truncated and appended data', () => {
  const good = sample();
  const base64 = encode(good);
  for (const value of [
    null,
    3,
    '',
    [],
    {},
    'data:image/jpeg;base64,' + base64,
    base64 + '=',
    base64 + '\n',
    '-_',
    '<svg/>',
    encode(Buffer.from('not an image')),
  ]) {
    rejected(value);
  }
  for (let cut = 0; cut < good.length; cut++) rejected(encode(good.subarray(0, cut)));
  for (const altered of [
    bytes(good, good),
    bytes(good, [0]),
    bytes(good.subarray(0, -3), [255, 217]),
    bytes(good.subarray(0, -2), [0, 255, 217]),
  ])
    rejected(encode(altered));
});

test('handles escaped scan bytes and validates the final partial byte', () => {
  // One Y block with DC 1 and two chroma blocks with DC 511. The second chroma produces FF.
  const dht = [table(0, 1), table(1, 9), table(16), table(17)];
  const bits = ('010' + ('0' + '1'.repeat(9) + '0').repeat(2)).padEnd(32, '1');
  const entropy = bits.match(/.{8}/g).flatMap((seq) => {
    const n = parseInt(seq, 2);
    return n === 255 ? [n, 0] : [n];
  });
  const good = sample({ dht, entropy });
  assert.deepEqual(sanitizeShot(encode(good)), good);
  rejected(encode(sample({ dht, entropy: entropy.filter((value) => value !== 0) })));
  rejected(encode(sample({ dht, entropy: entropy.slice(0, -1) })));
});

test('rejects unsupported frames, invalid segment tables, missing blocks, invalid codes and padding', () => {
  for (const options of [
    { width: 0 },
    { height: 0 },
    { sampling: 0x41 },
    { frame: 0xc2 },
    { scan: 62 },
    { quant: Buffer.alloc(64) },
    { entropy: [0] },
    { entropy: [0x83] },
    { entropy: [0xff, 0xd0] },
    { entropy: [0x03, 0xff, 0x00] },
    { entropy: [] },
    { width: 9 },
    { metadata: [segment(0xdd, [0, 1])] },
    { metadata: [[255, 225, 255, 255]] },
    { metadata: [[255, 225, 0, 1]] },
    { metadata: [segment(0xc4, table(0))] },
    { dht: [table(0), table(1), table(16)] },
    { dht: [table(0, 12), table(1), table(16), table(17)] },
    { dht: [table(0), table(1), table(16, 11), table(17)] },
    { dht: [table(0), table(1), table(16, 240), table(17)], entropy: [0, 0] },
    { dht: [table(0), table(1), table(16), table(17).subarray(0, -1)] },
  ])
    rejected(encode(sample(options)));
});
