'use strict';
// Turns sound made by code into the bytes of a .wav file (16-bit PCM). Used by sounds.js and songs.js.
//   channels: one Float32Array per channel (1 = mono, 2 = stereo), all the same length, values from -1 to 1
//   rate:     samples per second
// Values outside -1..1 are cut off at the edge, and anything that is not a number counts as silence.
function toWav(channels, rate) {
  const ch = channels.length, n = channels[0].length;
  const head = Buffer.alloc(44), data = Buffer.alloc(n * ch * 2);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(ch, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * ch * 2, 28); head.writeUInt16LE(ch * 2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1'); head.writeUInt32LE(data.length, 40);
  for (let i = 0, o = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 2) {
    let v = channels[c][i];
    if (!(v >= -1)) v = v < -1 ? -1 : 0;      // also catches NaN
    if (v > 1) v = 1;
    data.writeInt16LE(Math.round(v * 32767), o);
  }
  return Buffer.concat([head, data]);
}
// A row of numbers that looks random and is the same on every run and every PC (never Math.random:
// the same sound must come out every time).
function noise(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; };   // -1..1
}
module.exports = { toWav, noise };
