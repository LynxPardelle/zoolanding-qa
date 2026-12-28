const bytes = (...items) => Buffer.concat(items.map((item) => Buffer.from(item)));
const pair = (value) => [value >> 8, value & 255];
const segment = (marker, ...items) => {
  const body = bytes(...items);
  return bytes([255, marker], pair(body.length + 2), body);
};
const table = (type, value = 0) => bytes([type, 1], Buffer.alloc(15), [value]);
const encode = (data) => data.toString('base64');

// A synthetic 8 × 8 square. Each channel has zero DC and immediate end-of-block.
function sample({
  width = 8,
  height = 8,
  metadata = [],
  frame = 0xc0,
  sampling = 0x11,
  entropy = [3],
  quant = Buffer.alloc(64, 1),
  dht = [table(0), table(1), table(16), table(17)],
  scan = 63,
} = {}) {
  return bytes(
    [255, 216],
    ...metadata,
    segment(0xdb, [0], quant, [1], Buffer.alloc(64, 1)),
    segment(frame, [8], pair(height), pair(width), [3, 1, sampling, 0, 2, 17, 1, 3, 17, 1]),
    segment(0xc4, ...dht),
    segment(0xda, [3, 1, 0, 2, 17, 3, 17, 0, scan, 0]),
    entropy,
    [255, 217],
  );
}
export { sample, bytes, table, segment, pair, encode };
