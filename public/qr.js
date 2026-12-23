'use strict';
// TalkMix QR code maker: turns a short text (the phone page's address) into the grid of dark and light squares.
// No libraries. Follows ISO/IEC 18004: byte mode, error correction level M, versions 1 to 6 (up to 106 bytes).
//
//   TalkMixQR.make('http://192.168.1.100:38918/#123456')  ->  { size, rows, version, mask }
//
// rows[y][x] is 1 for a dark square and 0 for a light one. The light margin around the code is NOT included:
// whoever draws it must leave 4 light squares free on every side, or cameras will not find the code.
// Works in the page (window.TalkMixQR) and in Node (require), which is how test/qr-test.js checks it.
(function () {
  // Level M, per version 1..6: [data bytes per block, error-correction bytes per block, blocks]. All blocks of a version have the same size.
  const BLOCKS = [null, [16, 10, 1], [28, 16, 1], [44, 26, 1], [32, 18, 2], [43, 24, 2], [27, 16, 4]];
  const MAX_VERSION = 6;
  const capacity = v => BLOCKS[v][0] * BLOCKS[v][2] - 2;       // the mode (4 bits) and the length (8 bits) take up 2 bytes

  // ---------- Reed-Solomon over GF(256), field polynomial x^8+x^4+x^3+x^2+1 ----------
  const EXP = new Uint8Array(510), LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; }
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  // The n error-correction bytes of a block: the remainder of data(x)·x^n divided by (x-a^0)(x-a^1)...(x-a^(n-1)).
  function ecBytes(data, n) {
    let gen = [1];                                             // highest power first
    for (let i = 0; i < n; i++) {
      const next = new Array(gen.length + 1).fill(0);
      gen.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); });
      gen = next;
    }
    const rem = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ rem.shift(); rem.push(0);
      for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f);
    }
    return rem;
  }

  // ---------- text -> the full list of bytes stored in the code ----------
  function utf8(text) {
    const out = [];
    for (const ch of String(text)) {                           // for..of keeps a character stored as two halves together
      let c = ch.codePointAt(0);
      if (c >= 0xD800 && c <= 0xDFFF) c = 0xFFFD;              // a lone half is not a character
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | c >> 6, 0x80 | c & 63);
      else if (c < 0x10000) out.push(0xE0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
      else out.push(0xF0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
    }
    return out;
  }
  function codewords(bytes, v) {
    const [dataPer, ecPer, count] = BLOCKS[v], total = dataPer * count;
    const bits = [];
    const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push(value >> i & 1); };
    put(4, 4); put(bytes.length, 8);                           // mode "bytes", then how many
    bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, total * 8 - bits.length));              // end marker
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xEC; data.length < total; pad ^= 0xEC ^ 0x11) data.push(pad);   // fill bytes: EC, 11, EC, 11 ...
    const blocks = [], ecs = [];
    for (let b = 0; b < count; b++) { blocks.push(data.slice(b * dataPer, (b + 1) * dataPer)); ecs.push(ecBytes(blocks[b], ecPer)); }
    const out = [];                                            // the blocks are dealt out a byte at a time, data first
    for (let i = 0; i < dataPer; i++) blocks.forEach(d => out.push(d[i]));
    for (let i = 0; i < ecPer; i++) ecs.forEach(e => out.push(e[i]));
    return out;
  }

  // ---------- the fixed parts every code has ----------
  // fixed[y][x] is true for the squares that never carry data.
  function frame(v) {
    const size = 17 + 4 * v, rows = [], fixed = [];
    for (let y = 0; y < size; y++) { rows.push(new Array(size).fill(0)); fixed.push(new Array(size).fill(false)); }
    const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { rows[y][x] = dark ? 1 : 0; fixed[y][x] = true; } };
    const ring = (dx, dy) => Math.max(Math.abs(dx), Math.abs(dy));
    // the three big corner squares, each with its light border (rings 2 and 4 from the middle are light)
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, ring(dx, dy) !== 2 && ring(dx, dy) !== 4);
    // the two dotted lines between them
    for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
    // the small square near the fourth corner (not in version 1)
    if (v > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(size - 7 + dx, size - 7 + dy, ring(dx, dy) !== 1);
    // room for the two copies of the format information, filled in by drawFormat
    for (let i = 0; i < 9; i++) { if (!fixed[8][i]) set(i, 8, 0); if (!fixed[i][8]) set(8, i, 0); }
    for (let i = 0; i < 8; i++) { set(size - 1 - i, 8, 0); set(8, size - 1 - i, 0); }
    set(8, size - 8, 1);                                       // one square that is always dark
    return { size, rows, fixed };
  }

  // 15 bits: level M (00) and the mask number, 10 check bits (BCH, generator 10100110111), then XOR 101010000010010.
  function formatBits(mask) {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = rem << 1 ^ (rem >> 9) * 0x537;
    return (mask << 10 | rem) ^ 0x5412;
  }
  function drawFormat(rows, mask) {
    const bits = formatBits(mask), bit = i => bits >> i & 1, size = rows.length;
    for (let i = 0; i <= 5; i++) rows[i][8] = bit(i);          // first copy, around the top left corner square
    rows[7][8] = bit(6); rows[8][8] = bit(7); rows[8][7] = bit(8);
    for (let i = 9; i < 15; i++) rows[8][14 - i] = bit(i);
    for (let i = 0; i < 8; i++) rows[8][size - 1 - i] = bit(i);          // second copy, split over the other two corners
    for (let i = 8; i < 15; i++) rows[size - 15 + i][8] = bit(i);
  }

  // The 8 masks: which squares get flipped (x across, y down).
  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x, y) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => ((x / 3 | 0) + (y / 2 | 0)) % 2 === 0,
    (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
    (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
  ];

  // How hard a finished grid is for a camera to read; lower is better. The four rules of the standard:
  //   1. 5 or more squares of one colour in a line: 3 points, plus 1 for each square beyond 5
  //   2. each 2x2 patch of one colour: 3 points
  //   3. dark-light-3 dark-light-dark with 4 light squares before or after it (looks like a corner square): 40 points
  //      (squares past the edge count as light: the margin is light)
  //   4. 10 points for every full 5% the share of dark squares is away from half
  function penalty(rows) {
    const n = rows.length;
    let score = 0, dark = 0;
    const line = get => {
      const at = i => i >= 0 && i < n ? get(i) : 0;
      let run = 1;
      for (let i = 1; i <= n; i++) {
        if (i < n && get(i) === get(i - 1)) run++;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      for (let i = 0; i + 7 <= n; i++) {
        if (!(at(i) && !at(i + 1) && at(i + 2) && at(i + 3) && at(i + 4) && !at(i + 5) && at(i + 6))) continue;
        const before = !(at(i - 1) || at(i - 2) || at(i - 3) || at(i - 4)), after = !(at(i + 7) || at(i + 8) || at(i + 9) || at(i + 10));
        if (before || after) score += 40;
      }
    };
    for (let a = 0; a < n; a++) { line(i => rows[a][i]); line(i => rows[i][a]); }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const c = rows[y][x];
      dark += c;
      if (x + 1 < n && y + 1 < n && c === rows[y][x + 1] && c === rows[y + 1][x] && c === rows[y + 1][x + 1]) score += 3;
    }
    return score + Math.floor(Math.abs(dark * 2 - n * n) * 10 / (n * n)) * 10;
  }

  // opts is for the test only: { version: 1..6 } uses exactly that size, { mask: 0..7 } skips the choice of mask.
  function make(text, opts) {
    const o = opts || {}, bytes = utf8(text);
    let v = o.version || 1;
    if (!BLOCKS[v]) throw new Error('QR code version must be 1 to ' + MAX_VERSION + '.');
    if (o.mask != null && !MASKS[o.mask]) throw new Error('QR code mask must be 0 to 7.');
    if (!o.version) while (v < MAX_VERSION && bytes.length > capacity(v)) v++;      // the smallest code that fits
    if (bytes.length > capacity(v)) throw new Error('This text is too long for the QR code: it is ' + bytes.length + ' bytes and ' + capacity(v) + ' is the most that fits.');

    // lay the bytes in two-wide columns from the bottom right corner, going up, then down, and so on
    const { size, rows, fixed } = frame(v), cw = codewords(bytes, v);
    let n = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;                              // the upright dotted line has a column to itself
      const up = (right + 1 & 2) === 0;
      for (let step = 0; step < size; step++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = up ? size - 1 - step : step;
        if (fixed[y][x]) continue;
        rows[y][x] = n < cw.length * 8 ? cw[n >> 3] >> (7 - (n & 7)) & 1 : 0;       // the few squares left over stay light
        n++;
      }
    }

    let best = null;
    for (let m = 0; m < 8; m++) {
      if (o.mask != null && m !== +o.mask) continue;
      const out = rows.map((row, y) => row.map((c, x) => !fixed[y][x] && MASKS[m](x, y) ? c ^ 1 : c));
      drawFormat(out, m);
      const score = penalty(out);
      if (!best || score < best.score) best = { size, rows: out, version: v, mask: m, score };
    }
    delete best.score;
    return best;
  }

  const api = { make, MAX_BYTES: capacity(MAX_VERSION) };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TalkMixQR = api;
})();
