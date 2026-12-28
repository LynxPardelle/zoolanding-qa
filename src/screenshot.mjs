import { ensure } from './validation.mjs';

const maxBytes = 240 * 1024;
const maxSide = 1600;
// Y uses quantizer 0, Cb and Cr use quantizer 1 with 1×1 sampling.
// The scan references the corresponding DC/AC tables and all 64 coefficients.
const componentTail = Buffer.from([0, 2, 0x11, 1, 3, 0x11, 1]);
const scanHeader = Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
const check = (ok) => ensure(ok, 'La captura no es válida. Vuelve a prepararla.');
const fits = (ok) => ensure(ok, 'La captura es demasiado grande. Reduce su tamaño.', 413);

// Accept only the canvas baseline JPEG profile (YCbCr, one scan, 8-bit tables).
// Count coded blocks without allocating pixel buffers or changing image quality.
function tables(segment, codes) {
  let pos = 0;
  while (pos < segment.length) {
    const id = segment[pos++];
    check([0, 1, 16, 17].includes(id) && !codes.has(id) && pos + 16 <= segment.length);
    const counts = segment.subarray(pos, pos + 16);
    pos += 16;
    const tree = new Map();
    // The leading 1 distinguishes codes with different lengths. All-ones is reserved for padding.
    let key = 1;
    for (const [depth, count] of counts.entries()) {
      key *= 2;
      check(key + count < 2 ** (depth + 2) && pos + count <= segment.length);
      for (let n = 0; n < count; ++n) {
        const value = segment[pos++];
        check(
          id < 16 ? value <= 11 : value === 0 || value === 240 || ((value & 15) >= 1 && (value & 15) <= 10),
        );
        tree.set(key++, value);
      }
    }
    check(tree.size > 0 && new Set(tree.values()).size === tree.size);
    codes.set(id, tree);
  }
}

function checkScan(scan, codes, units, luma) {
  let pos = 0;
  let byte;
  let left = 0;
  function bit() {
    if (!left) {
      check(pos < scan.length);
      byte = scan[pos++];
      if (byte === 255) check(scan[pos++] === 0);
      left = 8;
    }
    return (byte >> --left) & 1;
  }
  function symbol(tree) {
    let key = 1;
    for (let n = 0; n < 16; ++n) {
      key = 2 * key + bit();
      const value = tree.get(key);
      if (value !== undefined) return value;
    }
    check(false);
  }
  function skip(n) {
    while (n-- > 0) bit();
  }
  for (let unit = 0; unit < units; ++unit) {
    for (let block = 0; block < luma + 2; ++block) {
      const chroma = block < luma ? 0 : 1;
      skip(symbol(codes.get(chroma)));
      for (let i = 1; i < 64;) {
        const value = symbol(codes.get(16 + chroma));
        if (!value) break;
        i += (value >> 4) + 1;
        check(i <= 64);
        skip(value & 15);
      }
    }
  }
  check(pos === scan.length);
  while (left) check(bit() === 1);
}

export function sanitizeShot(base64) {
  check(typeof base64 === 'string');
  fits(base64.length <= (maxBytes / 3) * 4);
  const bytes = Buffer.from(base64, 'base64');
  check(bytes.length > 4 && bytes.length <= maxBytes && bytes.toString('base64') === base64);
  check(bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9);
  const keep = [bytes.subarray(0, 2)];
  const quantizers = new Set();
  const codes = new Map();
  let units, luma;
  for (let pos = 2; pos + 4 <= bytes.length - 2;) {
    const start = pos;
    check(bytes[pos++] === 255);
    const type = bytes[pos++];
    const length = bytes.readUInt16BE(pos);
    check(length > 2 && pos + length <= bytes.length - 2);
    const data = bytes.subarray(pos + 2, pos + length);
    pos += length;
    // Discard all APP markers (including thumbnails, EXIF, ICC and XMP) and comments.
    if ((type >= 0xe0 && type <= 0xef) || type === 0xfe) continue;
    if (type === 0xdb) {
      check(data.length % 65 === 0);
      for (let i = 0; i < data.length; i += 65) {
        check(data[i] <= 1 && !quantizers.has(data[i]) && !data.subarray(i + 1, i + 65).includes(0));
        quantizers.add(data[i]);
      }
    } else if (type === 0xc4) {
      tables(data, codes);
    } else if (type === 0xc0) {
      check(!units && data.length === 15 && data[0] === 8 && data[5] === 3 && data[6] === 1);
      const h = data.readUInt16BE(1),
        w = data.readUInt16BE(3);
      check(w && h && [0x11, 0x12, 0x21, 0x22].includes(data[7]));
      fits(w <= maxSide && h <= maxSide);
      check(data.subarray(8).equals(componentTail));
      const x = data[7] >> 4,
        y = data[7] & 15;
      units = Math.ceil(w / (x * 8)) * Math.ceil(h / (y * 8));
      luma = x * y;
    } else if (type === 0xda) {
      check(units && quantizers.size === 2 && codes.size === 4 && data.equals(scanHeader));
      checkScan(bytes.subarray(pos, -2), codes, units, luma);
      return Buffer.concat([...keep, bytes.subarray(start)]);
    } else check(false);
    keep.push(bytes.subarray(start, pos));
  }
  check(false);
}
