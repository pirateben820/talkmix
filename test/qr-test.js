// Proves that public/qr.js draws real QR codes (ISO/IEC 18004), without a camera.
// The reader below was written for this test alone and shares no code with qr.js: it finds the fixed patterns,
// reads and corrects the format information, takes the mask off, reads the bytes in their zigzag order, deals them
// back into blocks, checks every block's Reed-Solomon sums and reads the text back.
// Nothing is started, opened or sent anywhere: it only calls qr.js.
const fs = require('fs'), path = require('path'), vm = require('vm');
const QR_FILE = path.join(__dirname, '..', 'public', 'qr.js');
const QR = require(QR_FILE);

const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };

// ---------- known answers, typed in from the standard's tables (not worked out by any code here) ----------
const FORMAT_M = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
  '100010111111001', '100000011001110', '100111110010111', '100101010100000'];   // level M, masks 0 to 7
const BLOCKS_M = { 1: [1, 16, 10], 2: [1, 28, 16], 3: [1, 44, 26], 4: [2, 32, 18], 5: [2, 43, 24], 6: [4, 27, 16] };   // blocks, data, error correction
const MAX_BYTES_M = { 1: 14, 2: 26, 3: 42, 4: 62, 5: 84, 6: 106 };               // byte mode, level M
const SPARE_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7 };                       // squares left over after the last byte
// Two published worked examples (version 1, level M): 16 data bytes followed by their 10 error-correction bytes.
const RS_EXAMPLES = {
  'the standard\'s own example, "01234567"': [0x10, 0x20, 0x0C, 0x56, 0x61, 0x80, 0xEC, 0x11, 0xEC, 0x11, 0xEC, 0x11, 0xEC, 0x11, 0xEC, 0x11,
    0xA5, 0x24, 0xD4, 0xC1, 0xED, 0x36, 0xC7, 0x87, 0x2C, 0x55],
  'the well-known "HELLO WORLD" example': [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17,
    196, 35, 39, 119, 235, 215, 231, 226, 93, 23],
};

// ---------- the reader ----------
// GF(256) without tables: multiply bit by bit, folding back with x^8+x^4+x^3+x^2+1.
function gmul(a, b) {
  let p = 0;
  for (; b; b >>= 1) { if (b & 1) p ^= a; a <<= 1; if (a & 0x100) a ^= 0x11D; }
  return p;
}
// A block is good when it gives 0 at the first n powers of 2 (taken as a polynomial, first byte = highest power).
function syndromes(block, n) {
  const out = [];
  for (let i = 0, root = 1; i < n; i++, root = gmul(root, 2)) out.push(block.reduce((acc, c) => gmul(acc, root) ^ c, 0));
  return out;
}

// Format information: the 32 valid 15-bit words, built by long division on the bit strings.
function bchWord(five) {                                       // five: '00000'..'11111'
  const gen = '10100110111', work = (five + '0000000000').split('').map(Number);
  for (let i = 0; i < 5; i++) if (work[i]) for (let j = 0; j < gen.length; j++) work[i + j] ^= +gen[j];
  return five + work.slice(5).join('');
}
const xorBits = (a, b) => a.split('').map((c, i) => c ^ b[i]).join('');
const FORMAT_WORDS = [];
for (let d = 0; d < 32; d++) FORMAT_WORDS.push(xorBits(bchWord(d.toString(2).padStart(5, '0')), '101010000010010'));
const distance = (a, b) => a.split('').filter((c, i) => c !== b[i]).length;
// Nearest valid word; the code can put right up to 3 wrong bits.
function readFormat(bits) {
  let best = null;
  FORMAT_WORDS.forEach((w, d) => { const n = distance(w, bits); if (!best || n < best.wrong) best = { level: d >> 3, mask: d & 7, wrong: n }; });
  if (best.wrong > 3) throw new Error('format information cannot be read (' + bits + ')');
  return best;
}

// Mask rules as the standard lists them, with i = row and j = column.
const MASK_RULES = [
  (i, j) => (i + j) % 2 === 0,
  (i, j) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => (i * j) % 2 + (i * j) % 3 === 0,
  (i, j) => ((i * j) % 2 + (i * j) % 3) % 2 === 0,
  (i, j) => ((i + j) % 2 + (i * j) % 3) % 2 === 0,
];

const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
const ALIGN = ['11111', '10001', '10101', '10001', '11111'];

// The two places the 15 format bits are written, first bit of the string first. Each entry is [row, column].
function formatPlaces(size) {
  const a = [], b = [];
  for (const col of [0, 1, 2, 3, 4, 5, 7, 8]) a.push([8, col]);
  for (const row of [7, 5, 4, 3, 2, 1, 0]) a.push([row, 8]);
  for (let row = size - 1; row >= size - 7; row--) b.push([row, 8]);
  for (let col = size - 8; col < size; col++) b.push([8, col]);
  return [a, b];
}

// Reads a code. Throws with the reason when anything is not as the standard says.
// opts.lenient: put up with (and report) wrong format bits instead of refusing them.
function read(q, opts) {
  const size = q.size, g = q.rows, lenient = opts && opts.lenient;
  const version = (size - 17) / 4;
  if (!BLOCKS_M[version]) throw new Error('size ' + size + ' is not a version 1 to 6 code');
  if (!Array.isArray(g) || g.length !== size) throw new Error('rows is not ' + size + ' long');
  for (const row of g) {
    if (!Array.isArray(row) || row.length !== size) throw new Error('a row is not ' + size + ' long');
    for (const c of row) if (c !== 0 && c !== 1) throw new Error('a square is neither 0 nor 1: ' + c);
  }
  const at = (row, col) => row >= 0 && col >= 0 && row < size && col < size ? g[row][col] : -1;

  // the three corner squares, each with a light border on its inner sides
  for (const [name, r0, c0] of [['top left', 0, 0], ['top right', 0, size - 7], ['bottom left', size - 7, 0]]) {
    for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++)
      if (at(r0 + r, c0 + c) !== +FINDER[r][c]) throw new Error(name + ' corner square is wrong at row ' + (r0 + r) + ', column ' + (c0 + c));
    for (let k = -1; k <= 7; k++) for (const [r, c] of [[r0 - 1, c0 + k], [r0 + 7, c0 + k], [r0 + k, c0 - 1], [r0 + k, c0 + 7]])
      if (at(r, c) === 1) throw new Error(name + ' corner square has no light border at row ' + r + ', column ' + c);
  }
  // the two dotted lines
  for (let k = 8; k <= size - 9; k++) {
    if (g[6][k] !== (k % 2 ? 0 : 1)) throw new Error('dotted line across is wrong at column ' + k);
    if (g[k][6] !== (k % 2 ? 0 : 1)) throw new Error('dotted line down is wrong at row ' + k);
  }
  // the small square (version 2 and up) and the always-dark square
  if (version > 1) for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++)
    if (g[size - 9 + r][size - 9 + c] !== +ALIGN[r][c]) throw new Error('small square is wrong at row ' + (size - 9 + r) + ', column ' + (size - 9 + c));
  if (g[size - 8][8] !== 1) throw new Error('the always-dark square is light');

  // format information, both copies
  const copies = formatPlaces(size).map(places => places.map(([r, c]) => g[r][c]).join(''));
  const formats = copies.map(readFormat);
  if (!lenient && (formats[0].wrong || formats[1].wrong)) throw new Error('format information has wrong bits: ' + copies.join(' and '));
  if (formats[0].mask !== formats[1].mask || formats[0].level !== formats[1].level) throw new Error('the two format copies disagree');
  if (formats[0].level !== 0) throw new Error('error correction level is not M');
  const mask = formats[0].mask;

  // squares that never carry data
  const fixed = (row, col) => (row <= 8 && col <= 8) || (row <= 8 && col >= size - 8) || (row >= size - 8 && col <= 8) ||
    row === 6 || col === 6 || (version > 1 && Math.abs(row - (size - 7)) <= 2 && Math.abs(col - (size - 7)) <= 2);

  // zigzag: pairs of columns from the right edge, up the first pair, down the next, the right square of a pair first
  const bits = [];
  let col = size - 1, row = size - 1, step = -1;
  while (col > 0) {
    if (col === 6) col--;                                      // the dotted line's column is skipped whole
    for (; ;) {
      for (const c of [col, col - 1]) if (!fixed(row, c)) bits.push(g[row][c] ^ (MASK_RULES[mask](row, c) ? 1 : 0));
      if (row + step < 0 || row + step >= size) break;
      row += step;
    }
    step = -step; col -= 2;
  }
  const [blockCount, dataPer, ecPer] = BLOCKS_M[version], total = blockCount * (dataPer + ecPer);
  if (bits.length !== total * 8 + SPARE_BITS[version]) throw new Error('found ' + bits.length + ' data squares, expected ' + (total * 8 + SPARE_BITS[version]));
  if (bits.slice(total * 8).some(b => b)) throw new Error('the spare squares after the last byte are not empty');
  const stream = [];
  for (let k = 0; k < total; k++) stream.push(parseInt(bits.slice(k * 8, k * 8 + 8).join(''), 2));

  // deal the bytes back into their blocks and check each one
  const blocks = [];
  for (let b = 0; b < blockCount; b++) blocks.push([]);
  stream.forEach((byte, k) => {
    if (k < blockCount * dataPer) blocks[k % blockCount].push(byte);
    else blocks[(k - blockCount * dataPer) % blockCount].push(byte);
  });
  blocks.forEach((block, b) => {
    if (block.length !== dataPer + ecPer) throw new Error('block ' + b + ' has ' + block.length + ' bytes');
    if (syndromes(block, ecPer).some(s => s)) throw new Error('block ' + (b + 1) + ' of ' + blockCount + ' fails its Reed-Solomon check');
  });

  // the message: mode 0100, 8-bit count, the bytes, 0000, then fill bytes EC 11 EC 11 ...
  const data = [].concat(...blocks.map(block => block.slice(0, dataPer)));
  const dataBits = data.map(byte => byte.toString(2).padStart(8, '0')).join('');
  if (dataBits.slice(0, 4) !== '0100') throw new Error('mode is ' + dataBits.slice(0, 4) + ', not byte mode');
  const count = parseInt(dataBits.slice(4, 12), 2);
  if (count > MAX_BYTES_M[version]) throw new Error('count ' + count + ' does not fit version ' + version);
  const bytes = [];
  for (let k = 0; k < count; k++) bytes.push(parseInt(dataBits.slice(12 + k * 8, 20 + k * 8), 2));
  if (dataBits.slice(12 + count * 8, 16 + count * 8) !== '0000') throw new Error('no end marker after the text');
  const fill = data.slice(count + 2);
  fill.forEach((byte, k) => { if (byte !== (k % 2 ? 0x11 : 0xEC)) throw new Error('fill byte ' + k + ' is ' + byte.toString(16)); });
  return { version, mask, bytes, text: Buffer.from(bytes).toString('utf8'), formatCopies: copies, formatWrong: formats[0].wrong + formats[1].wrong };
}

// ---------- the test's own scoring of a finished code (the four rules), to check the choice of mask ----------
function score(rows) {
  const n = rows.length, lines = [];
  for (let a = 0; a < n; a++) { lines.push(rows[a].join('')); lines.push(rows.map(r => r[a]).join('')); }
  let total = 0, dark = 0;
  for (const s of lines) {
    for (const run of s.match(/0{5,}|1{5,}/g) || []) total += 3 + run.length - 5;
    const padded = '0000' + s + '0000';                        // the margin around the code is light
    for (let i = padded.indexOf('1011101'); i >= 0; i = padded.indexOf('1011101', i + 1))
      if (padded.slice(i - 4, i) === '0000' || padded.slice(i + 7, i + 11) === '0000') total += 40;
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++)
    if (rows[r][c] + rows[r][c + 1] + rows[r + 1][c] + rows[r + 1][c + 1] in { 0: 1, 4: 1 }) total += 3;
  rows.forEach(r => r.forEach(c => { dark += c; }));
  let k = 0;
  while ((k + 1) * 5 * n * n <= Math.abs(100 * dark - 50 * n * n)) k++;
  return total + 10 * k;
}

// ---------- helpers ----------
const smallest = len => [1, 2, 3, 4, 5, 6].find(v => len <= MAX_BYTES_M[v]);
const sample = (len, seed) => {                                // printable text that differs from length to length
  let s = '';
  for (let k = 0; k < len; k++) s += String.fromCharCode(0x20 + (seed * 31 + k * 7 + (k * k) % 13) % 95);
  return s;
};
const copyOf = q => ({ size: q.size, rows: q.rows.map(r => r.slice()) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Makes a code and reads it back; returns '' when all is right, else what went wrong.
function roundTrip(text, opts, want) {
  try {
    const q = QR.make(text, opts), r = read(q);
    const bytes = [...Buffer.from(text, 'utf8')];
    if (!same(r.bytes, bytes)) return 'read back ' + JSON.stringify(r.text);
    if (want && want.version && r.version !== want.version) return 'version ' + r.version + ', expected ' + want.version;
    if (want && want.mask != null && r.mask !== want.mask) return 'mask ' + r.mask + ', expected ' + want.mask;
    if (q.version !== r.version || q.mask !== r.mask) return 'qr.js says version ' + q.version + ' mask ' + q.mask + ', the code says ' + r.version + ' and ' + r.mask;
    return '';
  } catch (e) { return e.message; }
}
// Runs a list of cases under one name; shows the first one that fails.
function group(name, cases) {
  let bad = 0, first = '';
  for (const c of cases) { const err = c.run(); if (err) { bad++; if (!first) first = c.label + ': ' + err; } }
  check(name, !bad && cases.length > 0, bad ? bad + ' of ' + cases.length + ' failed, first ' + first : cases.length + ' codes');
}
const throwsLong = fn => { try { fn(); return false; } catch (e) { return /too long/i.test(e.message); } };

const ADDRESS = 'http://192.168.1.100:38918/#123456';
const ALL_PRINTABLE = Array.from({ length: 95 }, (_, k) => String.fromCharCode(0x20 + k)).join('');

// ---------- 1. the reader's own parts, against the known answers ----------
check('reader: format words for level M match the standard\'s table', same(FORMAT_WORDS.slice(0, 8), FORMAT_M), FORMAT_WORDS.slice(0, 8).filter((w, m) => w !== FORMAT_M[m]).length + ' differ');
{
  let n = 0, wrong = 0;                                        // every word with every way of spoiling up to 3 bits
  FORMAT_WORDS.forEach((w, d) => {
    for (let a = -1; a < 15; a++) for (let b = a; b < 15; b++) for (let c = b; c < 15; c++) {
      if ((a >= 0 && a === b) || (b >= 0 && b === c)) continue;
      const bits = w.split('').map((ch, k) => k === a || k === b || k === c ? 1 - ch : +ch).join('');
      const r = readFormat(bits); n++;
      if (r.level * 8 + r.mask !== d || r.wrong !== distance(w, bits)) wrong++;
    }
  });
  check('reader: format information is put right with up to 3 wrong bits', wrong === 0 && n > 15000, n + ' tries, ' + wrong + ' wrong');
}
for (const [name, block] of Object.entries(RS_EXAMPLES)) {
  const s = syndromes(block, 10);
  check('reader: Reed-Solomon check accepts ' + name, s.every(x => x === 0), s.join(' '));
  const spoiled = block.slice(); spoiled[5] ^= 0x40;
  check('reader: Reed-Solomon check refuses it with one bit changed', syndromes(spoiled, 10).some(x => x));
}

// ---------- 2. a typical address ----------
{
  let q = null, r = null, err = '';
  try { q = QR.make(ADDRESS); r = read(q); } catch (e) { err = e.message; }
  check('the phone address reads back', r && r.text === ADDRESS, err || (r.text + ', version ' + r.version + ', mask ' + r.mask));
  check('the phone address fits a version 3 code, 29 squares wide, no margin included', q && q.size === 29 && q.rows.length === 29 && r && r.version === 3, q && String(q.size));
  check('the same text always gives the same code', q && same(q.rows, QR.make(ADDRESS).rows));
}

// ---------- 3. every length ----------
{
  const cases = [];
  for (let len = 0; len <= 106; len++) cases.push({ label: len + ' bytes', run: () => roundTrip(sample(len, len), null, { version: smallest(len) }) });
  group('every length from 0 to 106 reads back, in the smallest version that fits', cases);
}
for (let v = 1; v <= 6; v++) {
  const cases = [];
  for (let len = 1; len <= MAX_BYTES_M[v]; len++) cases.push({ label: len + ' bytes', run: () => roundTrip(sample(len, v + len), { version: v }, { version: v }) });
  group('version ' + v + ' (' + BLOCKS_M[v][0] + ' x ' + BLOCKS_M[v][1] + '+' + BLOCKS_M[v][2] + ' bytes): every length from 1 to ' + MAX_BYTES_M[v] + ' reads back', cases);
}

// ---------- 4. every character, other alphabets ----------
{
  const cases = [{ label: 'all 95 at once', run: () => roundTrip(ALL_PRINTABLE) }];
  for (let k = 0; k < 95; k++) {
    const ch = String.fromCharCode(0x20 + k);
    cases.push({ label: 'one ' + JSON.stringify(ch), run: () => roundTrip(ch) });
    cases.push({ label: '40 x ' + JSON.stringify(ch), run: () => roundTrip(ch.repeat(40)) });
    cases.push({ label: 'window at ' + k, run: () => roundTrip((ALL_PRINTABLE + ALL_PRINTABLE).slice(k, k + 60)) });
  }
  group('every byte value from 0x20 to 0x7E reads back', cases);
  const texts = ['caf\u00e9 na\u00efve \u00fc\u00f1', '\u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8', '\u{1F600} \u{1F3A4} ok', '\u{1F600}'.repeat(26)];
  group('accents, Japanese and emoji read back (stored as UTF-8)', texts.map(t => ({ label: t, run: () => roundTrip(t) })));
}

// ---------- 5. every mask ----------
{
  const texts = [ADDRESS, 'A', sample(14, 3), sample(26, 4), sample(62, 5), sample(84, 6), sample(106, 7), ALL_PRINTABLE];
  for (let m = 0; m < 8; m++) {
    const cases = texts.map((t, k) => ({ label: 'text ' + k, run: () => roundTrip(t, { mask: m }, { mask: m }) }));
    for (let v = 1; v <= 6; v++) cases.push({ label: 'version ' + v, run: () => roundTrip(sample(9, v), { mask: m, version: v }, { mask: m, version: v }) });
    cases.push({ label: 'format bits', run: () => { const f = read(QR.make(ADDRESS, { mask: m })).formatCopies; return f[0] === FORMAT_M[m] && f[1] === FORMAT_M[m] ? '' : 'drawn as ' + f.join(' and ') + ', the standard says ' + FORMAT_M[m]; } });
    group('mask ' + m + ' forced: reads back, and both format copies are ' + FORMAT_M[m], cases);
  }
  const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(m => JSON.stringify(QR.make(ADDRESS, { mask: m }).rows));
  check('the 8 masks give 8 different codes', new Set(eight).size === 8);
  // the mask picked without help must be the one with the lowest score, by this test's own count of the four rules
  let n = 0, bad = '';
  for (const t of texts.concat(Array.from({ length: 40 }, (_, k) => sample(1 + (k * 13) % 106, k + 50)))) {
    const scores = [0, 1, 2, 3, 4, 5, 6, 7].map(m => score(QR.make(t, { mask: m }).rows));
    const lowest = scores.indexOf(Math.min(...scores)), q = QR.make(t);
    n++;
    if (!bad && (q.mask !== lowest || !same(q.rows, QR.make(t, { mask: lowest }).rows))) bad = JSON.stringify(t) + ': picked mask ' + q.mask + ', scores ' + scores.join(' ');
  }
  check('the mask picked is the one with the lowest penalty score (all four rules)', !bad, bad || n + ' texts');
}

// ---------- 6. the reader does notice damage (so the passes above mean something) ----------
{
  const q = QR.make(ADDRESS), size = q.size;
  const inFixed = (row, col) => (row <= 8 && col <= 8) || (row <= 8 && col >= size - 8) || (row >= size - 8 && col <= 8) || row === 6 || col === 6 ||
    (Math.abs(row - (size - 7)) <= 2 && Math.abs(col - (size - 7)) <= 2);
  let data = 0, dataCaught = 0, fixedN = 0, fixedCaught = 0;
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) {
    const d = copyOf(q); d.rows[row][col] ^= 1;
    let caught = false;
    try { read(d); } catch { caught = true; }
    if (inFixed(row, col)) { fixedN++; if (caught) fixedCaught++; } else { data++; if (caught) dataCaught++; }
  }
  check('reader refuses the code when any one data square is flipped', data === 567 && dataCaught === data, dataCaught + ' of ' + data);
  check('reader refuses the code when any one fixed square is flipped', fixedCaught === fixedN, fixedCaught + ' of ' + fixedN);
  // 3 wrong bits in each format copy: still readable, and counted
  const d = copyOf(q), [a, b] = formatPlaces(size);
  for (const [row, col] of [a[0], a[7], a[14], b[2], b[6], b[9]]) d.rows[row][col] ^= 1;
  let r = null, err = '';
  try { r = read(d, { lenient: true }); } catch (e) { err = e.message; }
  check('reader still reads the code with 3 wrong bits in each format copy', r && r.text === ADDRESS && r.formatWrong === 6, err || String(r.formatWrong));
}

// ---------- 7. limits and plain mistakes ----------
check('106 bytes fit and 107 do not', roundTrip('x'.repeat(106)) === '' && throwsLong(() => QR.make('x'.repeat(107))) && QR.MAX_BYTES === 106);
check('a text that is too long gets a clear error', (() => { try { QR.make('x'.repeat(300)); } catch (e) { return /too long/.test(e.message) && /300/.test(e.message) && /106/.test(e.message); } return false; })());
check('length is counted in bytes, not characters', throwsLong(() => QR.make('\u{1F600}'.repeat(27))) && roundTrip('\u{1F600}'.repeat(26)) === '');
check('a forced version that is too small is refused', throwsLong(() => QR.make('x'.repeat(15), { version: 1 })) && roundTrip('x'.repeat(14), { version: 1 }) === '');
{
  const q = QR.make(ADDRESS);
  check('the result is { size, rows } with only 0 and 1', q.size === q.rows.length && q.rows.every(r => r.length === q.size && r.every(c => c === 0 || c === 1)));
}

// ---------- 8. in a page ----------
{
  let err = '', ok = false, names = [];
  try {
    const page = { window: {} };                               // a page has window and no module or require
    vm.createContext(page);
    vm.runInContext(fs.readFileSync(QR_FILE, 'utf8'), page, { filename: 'qr.js' });
    names = Object.keys(page);
    const q = page.window.TalkMixQR.make(ADDRESS);
    ok = q.size === 29 && same(q.rows, QR.make(ADDRESS).rows);
  } catch (e) { err = e.message; }
  check('in a page it defines window.TalkMixQR and draws the same code', ok, err);
  check('in a page it adds no other global names', same(names, ['window']), names.join(' '));
}

const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
