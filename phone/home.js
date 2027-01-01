'use strict';
// What a phone's browser asks for when TalkMix's phone page is put on the Home screen: one small file that
// names the app (the "web app manifest") and four pictures of its icon.
// The pictures are made here, by code. No picture file comes with TalkMix. They show what public\icon.svg
// shows: a white microphone on TalkMix's blue.
// Everything in here is fixed. It is the same on every PC and says nothing about this one: no name, no
// address, no version, nothing of the deck and nothing about pairing.
const zlib = require('zlib');

const BLUE = [0x4f, 0x8c, 0xff];        // the blue of public\icon.svg, and of the buttons on the page
const DARK = '#111317';                 // the page's background

// ---- the drawing, in the 64 by 64 units of public\icon.svg ----
// Each shape is known by how far a point is from its edge (below 0 = inside). That gives smooth edges at any
// size without drawing the picture larger first.
// a box with round corners: middle (cx, cy), half its width and height (hx, hy), corner radius r
function box(x, y, cx, cy, hx, hy, r) {
  const qx = Math.abs(x - cx) - (hx - r), qy = Math.abs(y - cy) - (hy - r);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}
// a straight line from (ax, ay) to (bx, by)
function line(x, y, ax, ay, bx, by) {
  const px = x - ax, py = y - ay, dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  const ex = px - t * dx, ey = py - t * dy;
  return Math.sqrt(ex * ex + ey * ey);
}
// The microphone: its body, the bow under it, the stem and the foot. The three lines are 4 wide with round ends.
function mic(x, y) {
  const body = box(x, y, 32, 24, 7, 14, 7);
  const ax = x - 32, ay = y - 31;         // the bow is the lower half of a circle of radius 15 around (32, 31)
  const bow = ay >= 0 ? Math.abs(Math.sqrt(ax * ax + ay * ay) - 15) : Math.sqrt(Math.min((ax - 15) * (ax - 15), (ax + 15) * (ax + 15)) + ay * ay);
  return Math.min(body, bow - 2, line(x, y, 32, 46, 32, 54) - 2, line(x, y, 23, 54, 41, 54) - 2);
}
const cover = d => Math.max(0, Math.min(1, 0.5 - d));      // how much of one pixel a shape covers, from its distance in pixels

// One picture, as red, green, blue and "how solid" for every pixel.
//   whole = false: the blue plate with round corners, as in icon.svg; outside it the picture is clear.
//   whole = true:  blue from edge to edge, with the microphone in the middle at "zoom" of its size. Phones cut
//                  such a picture to their own shape (a circle, a rounded square), so the sign keeps away from the edge.
function draw(size, whole, zoom) {
  const out = Buffer.alloc(size * size * 4), u = 64 / size;      // u = one pixel, in units of the drawing
  const my = whole ? 33 : 32;             // the sign reaches from 10 to 56: 33 is its own middle
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * u, y = (j + 0.5) * u, at = (j * size + i) * 4;
      const white = cover(mic(32 + (x - 32) / zoom, my + (y - 32) / zoom) * zoom / u);
      out[at] = Math.round(BLUE[0] + (255 - BLUE[0]) * white);
      out[at + 1] = Math.round(BLUE[1] + (255 - BLUE[1]) * white);
      out[at + 2] = Math.round(BLUE[2] + (255 - BLUE[2]) * white);
      out[at + 3] = whole ? 255 : Math.round(255 * cover(box(x, y, 32, 32, 32, 32, 14) / u));
    }
  }
  return out;
}

// ---- a PNG file from those pixels ----
const CRC = new Int32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c; }
function crc(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}
function png(size, pixels) {
  const row = size * 4, raw = Buffer.alloc(size * (row + 1));      // every line starts with a 0: "these are the pixels as they are"
  for (let j = 0; j < size; j++) pixels.copy(raw, j * (row + 1) + 1, j * row, (j + 1) * row);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4);
  head[8] = 8; head[9] = 6;               // 8 bits a colour; red, green, blue and "how solid"
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- what is served ----
// The manifest. Every address in it starts with "/": it stays on the server the page came from, whatever
// that server's address is. start_url is the page itself, with no pairing code.
const MANIFEST = {
  name: 'TalkMix',
  short_name: 'TalkMix',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: DARK,
  theme_color: DARK,
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
const DAY = 'max-age=86400';            // a picture may be kept for a day: it only changes with TalkMix itself

// Makes all five, once. Gives { '/address': { type, keep, body } }: the content type, how long a browser may
// keep it (the Cache-Control header), and the bytes.
exports.files = () => ({
  '/app.webmanifest': { type: 'application/manifest+json', keep: 'no-cache', body: Buffer.from(JSON.stringify(MANIFEST), 'utf8') },
  '/icon-192.png': { type: 'image/png', keep: DAY, body: png(192, draw(192, false, 1)) },
  '/icon-512.png': { type: 'image/png', keep: DAY, body: png(512, draw(512, false, 1)) },
  // cut to a circle by many phones: the sign stays inside the middle four fifths
  '/icon-maskable-512.png': { type: 'image/png', keep: DAY, body: png(512, draw(512, true, 0.8)) },
  // for an iPhone's Home screen, which rounds the corners itself and wants no clear pixels
  '/apple-touch-icon.png': { type: 'image/png', keep: DAY, body: png(180, draw(180, true, 0.9)) },
});
