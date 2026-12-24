'use strict';
// The starter songs for the music player.
//
// Every song in this file is original. It was written as code by the TalkMix authors. There are no
// samples and no recordings in it, and it is not based on any existing tune. The notes are in the
// small tables below, and the sound of every instrument is worked out from them when make() runs.
//
// Each song is stereo, 32000 samples per second. It has a start and an end, because the music player
// plays a song once and then goes on to the next one: after the last bar comes one closing chord
// on the home note of the song, and it is left to ring out and fade.
// The same bytes come out on every run: the only chance in here is noise(seed) from wav.js, and the
// waves are built with plain arithmetic.
const { toWav, noise } = require('./wav');

const RATE = 32000;
const END = RATE * 4;         // after the last bar: the closing chord and its ring, four seconds
const FADE_OUT = RATE * 2;    // over the last two of them the sound fades to nothing
const ROOM = RATE * 2;        // spare room behind that, for notes and echoes that are still going
const LEAD_IN = 800;          // the first beat comes 25 ms after the start of the file
const LOUD = 0.135;           // every song gets the same average level, so none is louder than another
const KNEE = 0.5, TOP = 0.85; // the few samples above KNEE are bent over softly and can never reach TOP

// ---------------------------------------------------------------- waves

// One turn of a sine wave as a table. It is built by repeating one small turn with plain
// arithmetic, so that every PC gets exactly the same numbers.
const TAB = 2048, MASK = TAB - 1;
const SINE = new Float32Array(TAB + 1);
{
  const x = 2 * Math.PI / TAB, x2 = x * x;
  const sn = x * (1 - x2 / 6 * (1 - x2 / 20 * (1 - x2 / 42)));       // sine of the small turn
  const cs = 1 - x2 / 2 * (1 - x2 / 12 * (1 - x2 / 30));             // cosine of the small turn
  let a = 0, b = 1;
  for (let i = 0; i < TAB; i++) { SINE[i] = a; const t = a * cs + b * sn; b = b * cs - a * sn; a = t; }
}
// A wave made of a few overtones. levels[0] is the base tone, levels[1] the tone twice as high, and
// so on. Few and soft overtones keep a voice mild and stop high notes from sounding harsh.
function wave(levels) {
  const t = new Float32Array(TAB + 1);
  for (let h = 0; h < levels.length; h++) {
    const lv = levels[h];
    if (lv) for (let i = 0; i < TAB; i++) t[i] += lv * SINE[(i * (h + 1)) & MASK];
  }
  let peak = 0;
  for (let i = 0; i < TAB; i++) peak = Math.max(peak, Math.abs(t[i]));
  for (let i = 0; i < TAB; i++) t[i] /= peak;
  t[TAB] = t[0];
  return t;
}
const TRI    = wave([1, 0, -1 / 9, 0, 1 / 25, 0, -1 / 49]);              // chip bass
const SQUARE = wave([1, 0, 1 / 3, 0, 1 / 5, 0, 1 / 7, 0, 1 / 9]);        // hollow chip tone
const PULSE  = wave([1, 0.71, 0.33, 0, -0.2, -0.24, -0.14, 0, 0.11]);    // thin, bright chip lead
const SOFT   = wave([1, 0.4, 0.2, 0.11, 0.07, 0.04]);                    // pad
const KEYS   = wave([1, 0.35, 0.12, 0.1, 0.04]);                         // mellow electric piano
const PLUCK  = wave([1, 0.5, 0.3, 0.18, 0.1, 0.06, 0.03]);               // soft guitar
const FLUTE  = wave([1, 0.3, 0.1, 0.03]);                                // breathy lead
const SUB    = wave([1, 0.45, 0.2, 0.08]);                               // round bass

// The pitch of every MIDI note in Hz. Note 69 is the A above middle C, 440 Hz.
const HZ = new Float64Array(128);
{
  const semi = 1.0594630943592953;        // one semitone up
  HZ[69] = 440;
  for (let m = 70; m < 128; m++) HZ[m] = HZ[m - 1] * semi;
  for (let m = 68; m >= 0; m--) HZ[m] = HZ[m + 1] / semi;
}

// ---------------------------------------------------------------- notes as text

const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midi(name) {                     // 'C4' is 60, also 'F#3' and 'Bb2'
  let m = STEPS[name[0]], i = 1;
  if (name[i] === '#') { m++; i++; } else if (name[i] === 'b') { m--; i++; }
  return m + 12 * (Number(name.slice(i)) + 1);
}
// One bar of a melody: 'E5:2 G5:2 -:4 ...' means E5 for two 16th notes, G5 for two, then a rest of
// four. Gives [[position in the bar, length, MIDI note], ...], both counted in 16th notes.
function line(text) {
  const out = [];
  let pos = 0;
  for (const tok of text.split(' ')) {
    const [name, len] = tok.split(':');
    if (name !== '-') out.push([pos, Number(len), midi(name)]);
    pos += Number(len);
  }
  return out;
}
// Fills in a song table: the chord of every bar, with its bass note and chord notes as numbers.
// song.ends is the ending: [the closing chord, the note the melody comes to rest on].
function prepare(song) {
  const chord = name => {
    const [root, notes] = song.chords[name];
    return { name, root: midi(root), notes: notes.split(' ').map(midi) };
  };
  song.prog = song.bars.split(' ').filter(w => w !== '|');
  song.chord = song.prog.map(chord);
  song.tune = song.lead.map(line);
  song.home = chord(song.ends[0]);
  song.rest = midi(song.ends[1]);
  return song;
}
const fifth = root => (root >= 45 ? root - 5 : root + 7);   // the fifth of a bass note, kept low

// ---------------------------------------------------------------- instruments

// Adds one note to a track. at, len, att, fall and rel are in samples.
// The level rises in `att`, then falls towards `hold` (a share of the full level) at the speed
// `fall`, and after `len` it fades out in `rel`. `vib` adds a slow, slight waver to the pitch.
function tone(out, at, len, hz, tab, amp, att, fall, hold, rel, vib) {
  len = Math.round(len);
  const inc = hz * TAB / RATE, n = len + rel, k = 1 - 1 / fall, ia = 1 / att, ir = 1 / rel;
  const wob = 5.5 * TAB / RATE;
  let ph = 0, lf = 0, d = 1 - hold, e = 0, f = inc;
  for (let i = 0, o = at; i < n; i++, o++) {
    if (i < att) e = i * ia; else { d *= k; e = hold + d; }
    if (i >= len) e *= (n - i) * ir;
    const j = ph | 0;
    out[o] += (tab[j] + (tab[j + 1] - tab[j]) * (ph - j)) * e * amp;
    if (vib) {
      lf += wob; if (lf >= TAB) lf -= TAB;
      f = inc * (1 + vib * (i < 6400 ? i / 6400 : 1) * SINE[lf | 0]);
    }
    ph += f; if (ph >= TAB) ph -= TAB;
  }
}
// How much a simple filter lets through per sample for a corner at `hz`.
function pole(hz) { const w = 2 * Math.PI * hz / RATE; return w / (1 + w); }
function level(smp) {                     // loudest point becomes 1, and the end fades to nothing
  let peak = 0;
  const n = smp.length;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(smp[i]));
  for (let i = 0; i < n; i++) smp[i] *= (i > n - 96 ? (n - i) / 96 : 1) / peak;
  return smp;
}
// A drum made of noise. hold: how many samples each random number is kept (more sounds rougher,
// like an old game console). low and high: the band that is let through, in Hz. fall: how fast it
// dies away, in ms. rise: a soft start, in samples.
function burst(seed, ms, hold, low, high, fall, rise) {
  const n = ms * RATE / 1000 | 0, out = new Float32Array(n), rnd = noise(seed);
  const a = pole(low), b = pole(high), k = 1 - 1000 / (fall * RATE);
  let v = 0, lo = 0, hi = 0, e = 1;
  for (let i = 0; i < n; i++) {
    if (i % hold === 0) v = rnd();
    hi += b * (v - hi);                   // nothing above `high` ...
    lo += a * (hi - lo);
    out[i] = (hi - lo) * e * (i < rise ? i / rise : 1);     // ... and nothing below `low`
    e *= k;
  }
  return out;
}
// A kick drum: a sine that drops from `from` Hz to `to` Hz within `drop` ms and dies away in `fall` ms.
function thump(ms, from, to, drop, fall) {
  const n = ms * RATE / 1000 | 0, out = new Float32Array(n);
  const k1 = 1 - 1000 / (drop * RATE), k2 = 1 - 1000 / (fall * RATE);
  let ph = 0, d = 1, e = 1;
  for (let i = 0; i < n; i++) {
    out[i] = SINE[ph | 0] * e * (i < 48 ? i / 48 : 1);
    ph += (to + (from - to) * d) * TAB / RATE; if (ph >= TAB) ph -= TAB;
    d *= k1; e *= k2;
  }
  return level(out);
}
// A snare or rim click: a noise burst with a short tone under it.
function crack(noisePart, hz, amount, fall) {
  tone(noisePart, 0, noisePart.length - 200, hz, SINE, amount, 8, fall, 0, 190, 0);
  return level(noisePart);
}
let KIT = null;
function drums() {                        // all drum sounds, made once
  return KIT || (KIT = {
    chipKick:  thump(170, 170, 50, 22, 60),
    chipSnare: crack(burst(11, 150, 4, 700, 6500, 38, 1), 210, 0.25, 700),
    chipHat:   level(burst(12, 45, 1, 6000, 11000, 9, 1)),
    softKick:  thump(260, 105, 44, 30, 85),
    softSnare: crack(burst(21, 210, 2, 500, 5000, 55, 24), 172, 0.2, 1100),
    softHat:   level(burst(22, 60, 1, 5000, 9000, 14, 16)),
    roundKick: thump(160, 120, 52, 20, 50),
    rim:       crack(burst(31, 50, 1, 1200, 5000, 7, 1), 830, 0.35, 260),
    shaker:    level(burst(32, 80, 1, 4500, 10000, 20, 190)),
  });
}

// ---------------------------------------------------------------- putting a song together

// The empty tracks of a song. `mid` is heard in the middle (the bass), `left` and `right` are the two
// sides, and `lead` is the melody, which gets its low-pass and echo in finish().
// at(bar, pos) is the sample where the 16th note `pos` of a bar starts. With swing, every second
// 16th note comes a little late. The bar after the last one (bar number `count`) is where the
// closing chord goes.
function setup(song, swing) {
  const step = RATE * 15 / song.bpm, count = song.prog.length;
  const n = Math.round(step * 16 * count), size = n + END + ROOM;
  return {
    step, n, count,
    mid: new Float32Array(size), left: new Float32Array(size), right: new Float32Array(size),
    lead: new Float32Array(size),
    at: (bar, pos) => Math.round((bar * 16 + pos + (pos & 1 ? swing : 0)) * step),
  };
}
// One bar of a drum, written as 16 signs: . nothing, - very soft, x normal, X strong.
const HIT = { '.': 0, '-': 0.4, 'x': 0.75, 'X': 1 };
function beat(s, bar, pattern, smp, gainLeft, gainRight) {
  const n = smp.length, L = s.left, R = s.right;
  for (let p = 0; p < 16; p++) {
    const v = HIT[pattern[p]];
    if (!v) continue;
    const gl = v * gainLeft, gr = v * gainRight;
    for (let i = 0, o = s.at(bar, p); i < n; i++, o++) { L[o] += smp[i] * gl; R[o] += smp[i] * gr; }
  }
}
// Mixes the tracks into the finished file.
//   fx.cut   the melody is low-passed at this many Hz
//   fx.echo  time between echoes of the melody, in 16th notes; they jump from one side to the other
//   fx.back  how much of each echo comes back as the next one;  fx.wet  how loud the echoes are
//   fx.dryLeft, fx.dryRight   where the melody sits
function finish(s, fx) {
  const { n, mid, left, right, lead } = s, size = left.length;
  const c = pole(fx.cut);
  let lp = 0;
  for (let i = 0; i < size; i++) { lp += c * (lead[i] - lp); lead[i] = lp; }
  const gap = Math.round(fx.echo * s.step), echo = new Float32Array(size), back2 = fx.back * fx.back;
  for (let i = gap; i < 2 * gap; i++) echo[i] = lead[i - gap];
  for (let i = 2 * gap; i < size; i++) echo[i] = lead[i - gap] + back2 * echo[i - 2 * gap];
  const wetLeft = fx.wet, wetRight = fx.wet * fx.back;
  for (let i = 0; i < gap; i++) { left[i] += mid[i] + lead[i] * fx.dryLeft; right[i] += mid[i] + lead[i] * fx.dryRight; }
  for (let i = gap; i < size; i++) {
    const m = mid[i], d = lead[i];
    left[i] += m + d * fx.dryLeft + echo[i] * wetLeft;                 // echoes 1, 3, 5 ...
    right[i] += m + d * fx.dryRight + echo[i - gap] * wetRight;        // echoes 2, 4, 6 ...
  }
  // No offset from zero, the same average level for every song, and no sample near full scale:
  // short peaks (a kick together with a bass note) are rounded off instead of cut. The offset and
  // the level are measured over the bars of the song, not over the closing chord that fades away.
  let sumLeft = 0, sumRight = 0;
  for (let i = 0; i < n; i++) { sumLeft += left[i]; sumRight += right[i]; }
  const offLeft = sumLeft / n, offRight = sumRight / n;
  let power = 0;
  for (let i = 0; i < n; i++) {
    const a = left[i] - offLeft, b = right[i] - offRight;
    power += a * a + b * b;
  }
  const g = LOUD / Math.sqrt(power / (2 * n)), room = TOP - KNEE;
  const total = LEAD_IN + n + END;
  const outLeft = new Float32Array(total), outRight = new Float32Array(total);
  for (let i = 0, o = LEAD_IN; o < total; i++, o++) {
    let a = (left[i] - offLeft) * g, b = (right[i] - offRight) * g;
    if (a > KNEE) a = KNEE + (a - KNEE) * room / (room + a - KNEE);
    else if (a < -KNEE) a = -KNEE + (a + KNEE) * room / (room - a - KNEE);
    if (b > KNEE) b = KNEE + (b - KNEE) * room / (room + b - KNEE);
    else if (b < -KNEE) b = -KNEE + (b + KNEE) * room / (room - b - KNEE);
    outLeft[o] = a;
    outRight[o] = b;
  }
  // The 25 ms before the first beat glide from zero to where the sound begins, so there is no click.
  for (let o = 0; o < LEAD_IN; o++) { const f = o / LEAD_IN; outLeft[o] = outLeft[LEAD_IN] * f; outRight[o] = outRight[LEAD_IN] * f; }
  // The end fades slowly: gently at first, then down to nothing at the last sample.
  for (let i = 0; i < FADE_OUT; i++) {
    const f = i / FADE_OUT, e = total - 1 - i;
    outLeft[e] *= f * f; outRight[e] *= f * f;
  }
  return toWav([outLeft, outRight], RATE);
}

// ---------------------------------------------------------------- song 1: Button Parade

// Bouncy game-console tune. 150 beats per minute, C major, 32 bars and a closing chord (55 seconds).
// Parts: A (8 bars), A again with busier hi-hats and the melody doubled an octave lower,
// B (8 bars, calmer, starts on A minor), then A once more, and one last C chord that rings out.
//   lead   a thin pulse wave plays the melody, with an echo. In the B part it turns into a rounder square.
//   arp    a square wave runs up the notes of the chord in 16th notes, jumping from side to side.
//   bass   a triangle wave bounces between the bass note and its octave in 8th notes.
//   drums  kick, snare and hi-hat made of rough noise.
const PARADE_A = [
  'E5:2 G5:2 C6:3 A5:1 G5:2 E5:2 -:2 D5:2',
  'C5:2 E5:2 A5:3 G5:1 E5:2 C5:2 -:2 E5:2',
  'F5:2 A5:2 C6:2 D6:2 C6:3 A5:1 F5:2 A5:2',
  'G5:3 B5:1 D6:2 B5:2 G5:2 D5:2 G5:4',
  'E5:2 G5:2 C6:3 A5:1 G5:2 E5:2 G5:2 C6:2',
  'B5:3 G5:1 E5:2 G5:2 B5:2 D6:2 B5:4',
  'A5:2 C6:2 F5:2 A5:2 C6:3 D6:1 E6:2 C6:2',
];
const PARADE = prepare({
  key: 'button-parade', name: 'Button Parade', bpm: 150, scale: 'C D E F G A B',
  chords: {            // name: [bass note, notes of the chord from low to high]
    C:  ['C2', 'C4 E4 G4 C5'],
    Am: ['A2', 'A3 C4 E4 A4'],
    F:  ['F2', 'A3 C4 F4 A4'],
    G:  ['G2', 'B3 D4 G4 B4'],
    Em: ['E2', 'B3 E4 G4 B4'],
    Dm: ['D2', 'A3 D4 F4 A4'],
  },
  bars: 'C Am F G C Em F G | C Am F G C Em F G | Am F C G Am F Dm G | C Am F G C Em F G',
  ends: ['C', 'E5'],
  lead: [
    ...PARADE_A, 'D6:3 B5:1 G5:2 B5:2 D6:2 G5:2 B5:2 D5:2',
    ...PARADE_A, 'D6:3 B5:1 G5:2 B5:2 D6:2 E6:2 D6:2 B5:2',     // runs up into the B part
    'A5:6 C6:2 E6:4 D6:2 C6:2',
    'C6:6 A5:2 F5:4 G5:2 A5:2',
    'G5:6 E5:2 G5:4 C6:4',
    'B5:6 D6:2 B5:4 G5:2 B5:2',
    'A5:6 C6:2 E6:4 G6:2 E6:2',
    'F6:6 E6:2 C6:4 A5:4',
    'D6:4 F6:2 D6:2 A5:4 D6:4',
    'B5:2 D6:2 G6:4 F6:2 D6:2 B5:2 G5:2',
    ...PARADE_A, 'D6:3 B5:1 G5:2 B5:2 D6:2 B5:2 G5:2 F5:2',     // the F falls to the E that the song ends on
  ],
  // Bass of one bar. Calm half of the B part: quarter notes. Everywhere else: octave bounce.
  bass(bar) {
    const r = this.chord[bar].root;
    if (bar >= 16 && bar < 20) return [[0, 4, r], [4, 4, r], [8, 4, r + 7], [12, 4, r]];
    return [0, 12, 0, 12, 0, 12, 7, 12].map((up, i) => [i * 2, 2, r + up]);
  },
});
function playParade() {
  const song = PARADE, s = setup(song, 0), q = s.step, kit = drums();
  for (let bar = 0; bar < s.count; bar++) {
    const part = bar >> 3, calm = part === 2, lastOfPart = (bar & 7) === 7;
    const notes = song.chord[bar].notes;

    for (const [pos, len, m] of song.bass(bar)) tone(s.mid, s.at(bar, pos), len * q * 0.8, HZ[m], TRI, 0.135, 40, 5000, 0.7, 400, 0);

    if (calm) {
      // B part: the arp slows down to 8th notes and a quiet held chord lies under it.
      const order = [0, 2, 1, 3, 0, 2, 1, 3];
      for (let p = 0; p < 8; p++) {
        const hz = HZ[notes[order[p]]], at = s.at(bar, p * 2), near = p & 1 ? s.right : s.left, far = p & 1 ? s.left : s.right;
        tone(near, at, q * 1.7, hz, SQUARE, 0.085, 30, 2600, 0.2, 500, 0);
        tone(far, at, q * 1.7, hz, SQUARE, 0.02, 30, 2600, 0.2, 500, 0);
      }
      for (let j = 0; j < 3; j++) {
        const hz = HZ[notes[j]], at = s.at(bar, 0);
        tone(s.left, at, q * 15.5, hz * 1.003, SOFT, 0.03, 1500, 20000, 0.85, 3000, 0);
        tone(s.right, at, q * 15.5, hz * 0.997, SOFT, 0.03, 1500, 20000, 0.85, 3000, 0);
      }
    } else {
      for (let p = 0; p < 16; p++) {
        const hz = HZ[notes[p & 3]], at = s.at(bar, p), near = p & 1 ? s.right : s.left, far = p & 1 ? s.left : s.right;
        tone(near, at, q * 0.85, hz, SQUARE, 0.135, 24, 1300, 0.15, 300, 0);
        tone(far, at, q * 0.85, hz, SQUARE, 0.03, 24, 1300, 0.15, 300, 0);
      }
    }

    for (const [pos, len, m] of song.tune[bar]) {
      const at = s.at(bar, pos);
      tone(s.lead, at, len * q * 0.9, HZ[m], calm ? SQUARE : PULSE, calm ? 0.15 : 0.2, 48, 7000, 0.72, 600, 0);
      if (part === 1 || part === 3) tone(s.lead, at, len * q * 0.9, HZ[m - 12], TRI, 0.075, 48, 7000, 0.72, 600, 0);  // octave below
    }

    if (calm) {
      beat(s, bar, bar < 20 ? 'x.........x.....' : 'x.....x...x.....', kit.chipKick, 0.31, 0.31);
      beat(s, bar, lastOfPart ? '........x...x-xX' : '........x.......', kit.chipSnare, 0.26, 0.26);
      beat(s, bar, bar < 20 ? 'x...x...x...x.x.' : 'x.x.x.x.x.x.x.x.', kit.chipHat, 0.13, 0.08);
    } else {
      beat(s, bar, 'x.....x.x.......', kit.chipKick, 0.31, 0.31);
      beat(s, bar, lastOfPart ? '....x.......x.xX' : '....x.......x...', kit.chipSnare, 0.26, 0.26);
      beat(s, bar, part === 0 ? 'x.X.x.X.x.X.x.X.' : 'x-X-x-X-x-X-x-X-', kit.chipHat, 0.13, 0.08);
    }
  }
  // The ending: kick, snare and hi-hat together, the chord run up once and left to ring, and the
  // melody comes to rest on E with the octave below it.
  const end = s.count, home = song.home;
  tone(s.mid, s.at(end, 0), q * 14, HZ[home.root], TRI, 0.135, 40, 30000, 0.4, 48000, 0);
  for (let p = 0; p < 4; p++) {
    const hz = HZ[home.notes[p]], at = s.at(end, p), near = p & 1 ? s.right : s.left, far = p & 1 ? s.left : s.right;
    tone(near, at, q * 14, hz, SQUARE, 0.085, 24, 24000, 0.25, 48000, 0);
    tone(far, at, q * 14, hz, SQUARE, 0.03, 24, 24000, 0.25, 48000, 0);
  }
  tone(s.lead, s.at(end, 0), q * 14, HZ[song.rest], PULSE, 0.2, 48, 24000, 0.5, 48000, 0);
  tone(s.lead, s.at(end, 0), q * 14, HZ[song.rest - 12], TRI, 0.075, 48, 24000, 0.5, 48000, 0);
  beat(s, end, 'X...............', kit.chipKick, 0.31, 0.31);
  beat(s, end, 'x...............', kit.chipSnare, 0.26, 0.26);
  beat(s, end, 'X...............', kit.chipHat, 0.13, 0.08);
  return finish(s, { cut: 5500, echo: 3, back: 0.4, wet: 0.24, dryLeft: 0.92, dryRight: 1 });
}

// ---------------------------------------------------------------- song 2: Lamplight Drift

// Calm and slow, for late evenings. 75 beats per minute with a lazy swing, E flat major, 16 bars and a closing chord (55 seconds).
// Parts: A (bars 1 to 8, the chords step down), B (bars 9 to 16, starts on C minor and climbs back),
// and one last E flat chord that rings out.
//   pad    soft held chords, three slightly out-of-tune layers spread from left to right.
//   keys   a mellow electric piano plays the melody, with a long echo, and adds two quiet chords per bar.
//   bass   a round, deep tone on the bass note of each chord.
//   drums  soft kick, muffled snare on beats 2 and 4, quiet hi-hat.
const DRIFT = prepare({
  key: 'lamplight-drift', name: 'Lamplight Drift', bpm: 75, scale: 'Eb F G Ab Bb C D',
  chords: {
    Abmaj7: ['Ab2', 'Ab3 C4 Eb4 G4'],
    Gm7:    ['G2',  'G3 Bb3 D4 F4'],
    Fm7:    ['F2',  'F3 Ab3 C4 Eb4'],
    Ebmaj7: ['Eb2', 'Eb3 G3 Bb3 D4'],
    Eb69:   ['Eb2', 'Eb3 G3 Bb3 C4'],      // E flat without the D: for the bars where the melody rests on E flat, which a D right under it would rub against
    Cm7:    ['C3',  'G3 Bb3 C4 Eb4'],
    Bb7sus: ['Bb2', 'Ab3 Bb3 Eb4 F4'],
    Bb11:   ['Bb2', 'Ab3 C4 Eb4 F4'],
  },
  bars: 'Abmaj7 Gm7 Fm7 Ebmaj7 Abmaj7 Gm7 Fm7 Eb69 | Cm7 Fm7 Bb7sus Eb69 Cm7 Fm7 Abmaj7 Bb11',
  ends: ['Eb69', 'G5'],
  lead: [
    '-:2 G5:2 Eb5:4 C5:2 Eb5:6',
    'D5:6 F5:2 Bb4:8',
    '-:2 C5:2 Eb5:2 F5:2 Ab5:4 G5:2 Eb5:2',
    'Bb4:8 -:4 Bb4:2 C5:2',
    'Eb5:6 G5:2 C6:6 Bb5:2',
    'Bb5:4 G5:2 F5:2 D5:8',
    '-:2 Ab4:2 C5:2 Eb5:2 G5:6 F5:2',
    'Eb5:10 -:6',
    'G5:3 Bb5:3 C6:6 Bb5:2 G5:2',
    'Ab5:3 F5:3 Eb5:6 C5:4',
    'F5:3 Ab5:3 Bb5:6 Ab5:2 F5:2',
    'G5:8 -:4 Eb5:2 F5:2',
    'G5:3 Bb5:3 Eb6:6 D6:2 C6:2',
    'C6:3 Ab5:3 F5:6 G5:2 Ab5:2',
    'C6:6 Bb5:2 G5:4 Eb5:4',
    'F5:6 Eb5:2 C5:4 Bb4:2 F5:2',                       // the F steps up to the G that the song ends on
  ],
  bass(bar) {
    const r = this.chord[bar].root;
    return [[0, 6, r], [10, 3, r], [14, 2, fifth(r)]];
  },
});
function playDrift() {
  const song = DRIFT, s = setup(song, 0.18), q = s.step, kit = drums();
  for (let bar = 0; bar < s.count; bar++) {
    const second = bar >= 8, last = bar === s.count - 1;
    const notes = song.chord[bar].notes;

    for (const [pos, len, m] of song.bass(bar)) tone(s.mid, s.at(bar, pos), len * q * 0.9, HZ[m], SUB, 0.19, 160, 16000, 0.55, 2400, 0);

    for (const m of notes) {
      const hz = HZ[m], at = s.at(bar, 0);
      tone(s.mid, at, q * 15, hz, SOFT, 0.04, 7000, 40000, 0.8, 22000, 0);
      tone(s.left, at, q * 15, hz * 1.0035, SOFT, 0.06, 7000, 40000, 0.8, 22000, 0);
      tone(s.right, at, q * 15, hz * 0.9965, SOFT, 0.06, 7000, 40000, 0.8, 22000, 0);
    }
    for (const pos of [6, 11]) {
      for (let j = 1; j < 4; j++) {
        const hz = HZ[notes[j] + 12], at = s.at(bar, pos) + j * 130;
        tone(s.left, at, q * 2, hz, KEYS, 0.07, 60, 6000, 0.1, 3000, 0);
        tone(s.right, at, q * 2, hz, KEYS, 0.03, 60, 6000, 0.1, 3000, 0);
      }
    }

    for (const [pos, len, m] of song.tune[bar]) tone(s.lead, s.at(bar, pos), len * q * 0.95, HZ[m], KEYS, 0.26, 70, 11000, 0.22, 3200, 0);

    beat(s, bar, bar & 1 ? 'x......-..x.....' : 'x.........x.....', kit.softKick, 0.32, 0.32);
    beat(s, bar, last ? '....x.......x.--' : '....x.......x...', kit.softSnare, 0.24, 0.24);
    beat(s, bar, second ? 'x.x.x.x-x.x.x.x-' : 'x.x.x.x.x.x.x.x-', kit.softHat, 0.14, 0.2);
  }
  // The ending: one soft kick, the pad and the bass hold the E flat chord, the piano plays it once
  // more, and the melody comes to rest on G.
  const end = s.count, home = song.home, at = s.at(end, 0);
  tone(s.mid, at, q * 9, HZ[home.root], SUB, 0.19, 160, 30000, 0.5, 30000, 0);
  for (const m of home.notes) {
    const hz = HZ[m];
    tone(s.mid, at, q * 9, hz, SOFT, 0.034, 7000, 40000, 0.8, 40000, 0);
    tone(s.left, at, q * 9, hz * 1.0035, SOFT, 0.05, 7000, 40000, 0.8, 40000, 0);
    tone(s.right, at, q * 9, hz * 0.9965, SOFT, 0.05, 7000, 40000, 0.8, 40000, 0);
  }
  for (let j = 1; j < 4; j++) {
    const hz = HZ[home.notes[j] + 12];
    tone(s.left, at + j * 260, q * 6, hz, KEYS, 0.07, 60, 12000, 0.1, 20000, 0);
    tone(s.right, at + j * 260, q * 6, hz, KEYS, 0.03, 60, 12000, 0.1, 20000, 0);
  }
  tone(s.lead, at, q * 8, HZ[song.rest], KEYS, 0.23, 70, 16000, 0.2, 24000, 0);
  beat(s, end, 'x...............', kit.softKick, 0.32, 0.32);
  return finish(s, { cut: 4000, echo: 3, back: 0.45, wet: 0.3, dryLeft: 1, dryRight: 0.9 });
}

// ---------------------------------------------------------------- song 3: Lobby Lemonade

// Light bossa groove, the friendly kind of waiting music. 120 beats per minute, D major, 24 bars and a closing chord (52 seconds).
// Parts: A (8 bars), B (8 bars, starts on G and walks down), A again with a small bell on top,
// and one last D chord that rings out.
//   guitar  soft plucked chords in a bossa rhythm, strummed, a little to the left.
//   flute   a breathy tone with a slight waver plays the melody, with an echo.
//   bass    bass note and fifth in the usual bossa pattern.
//   drums   round kick with the bass, rim clicks, and a shaker in 8th notes on the right.
//   pad     quiet held chords, only in the B part.
const LOBBY_A = [
  'A5:6 B5:2 -:2 F#5:4 E5:2',
  'D5:6 E5:2 -:2 A5:4 F#5:2',
  'G5:4 B5:2 D6:6 B5:2 G5:2',
  'E5:6 G5:2 -:2 C#5:2 E5:2 G5:2',
  'A5:6 C#6:2 -:2 E6:4 C#6:2',
  'D#6:4 B5:2 A5:6 F#5:2 A5:2',
];
const LOBBY = prepare({
  key: 'lobby-lemonade', name: 'Lobby Lemonade', bpm: 120, scale: 'D E F# G A B C#',
  chords: {
    Dmaj9:  ['D2',  'F#3 A3 C#4 E4'],
    Bm7:    ['B2',  'A3 B3 D4 F#4'],
    Em9:    ['E2',  'G3 B3 D4 F#4'],
    A9:     ['A2',  'G3 B3 C#4 E4'],
    'F#m7': ['F#2', 'A3 C#4 E4 F#4'],
    B7:     ['B2',  'A3 B3 D#4 F#4'],     // the one chord from outside the key
    Gmaj9:  ['G2',  'F#3 A3 B3 D4'],
  },
  bars: 'Dmaj9 Bm7 Em9 A9 F#m7 B7 Em9 A9 | Gmaj9 F#m7 Em9 A9 Gmaj9 F#m7 Em9 A9 | Dmaj9 Bm7 Em9 A9 F#m7 B7 Em9 A9',
  ends: ['Dmaj9', 'F#5'],
  lead: [
    ...LOBBY_A, 'G5:6 E5:2 -:2 B5:4 A5:2', 'G5:4 E5:2 C#5:6 -:4',
    'B5:2 D6:2 F#6:8 E6:2 D6:2',
    'C#6:2 E6:2 A5:8 -:4',
    'B5:2 D6:2 E6:8 D6:2 B5:2',
    'C#6:6 A5:2 G5:4 E5:4',
    'D5:2 G5:2 B5:8 A5:2 G5:2',
    'A5:2 C#6:2 E6:8 F#6:2 E6:2',
    'D6:6 B5:2 G5:6 E5:2',
    'E5:2 G5:2 A5:2 C#6:2 E6:4 -:4',
    ...LOBBY_A, 'G5:6 B5:2 -:2 D6:4 B5:2', 'A5:4 G5:2 E5:6 C#5:2 E5:2',     // the E steps up to the F sharp that the song ends on
  ],
  bass(bar) {
    const r = this.chord[bar].root, f = fifth(r);
    return [[0, 6, r], [6, 2, f], [8, 6, f], [14, 2, r]];
  },
});
function playLobby() {
  const song = LOBBY, s = setup(song, 0), q = s.step, kit = drums();
  for (let bar = 0; bar < s.count; bar++) {
    const part = bar >> 3, lastOfPart = (bar & 7) === 7;
    const notes = song.chord[bar].notes;

    for (const [pos, len, m] of song.bass(bar)) tone(s.mid, s.at(bar, pos), len * q * 0.8, HZ[m], SUB, 0.19, 60, 7000, 0.35, 900, 0);

    // Guitar: three chords per bar, each strummed from the lowest string up.
    for (const pos of (bar & 1 ? [2, 8, 12] : [0, 6, 12])) {
      for (let j = 0; j < 4; j++) {
        const hz = HZ[notes[j]], at = s.at(bar, pos) + j * 210, len = pos === 12 ? q * 3 : q * 1.6;
        tone(s.left, at, len, hz, PLUCK, 0.15, 32, 6000, 0.12, 1400, 0);
        tone(s.right, at, len, hz, PLUCK, 0.08, 32, 6000, 0.12, 1400, 0);
      }
    }
    if (part === 1) {
      for (const m of notes) {
        const hz = HZ[m], at = s.at(bar, 0);
        tone(s.left, at, q * 15, hz * 1.003, SOFT, 0.04, 5000, 30000, 0.8, 9000, 0);
        tone(s.right, at, q * 15, hz * 0.997, SOFT, 0.04, 5000, 30000, 0.8, 9000, 0);
      }
    }

    for (const [pos, len, m] of song.tune[bar]) {
      const at = s.at(bar, pos);
      tone(s.lead, at, len * q * 0.92, HZ[m], FLUTE, 0.175, 700, 9000, 0.75, 1800, 0.0035);
      if (part === 2) tone(s.lead, at, q * 2, HZ[m + 12], KEYS, 0.045, 30, 3500, 0, 1500, 0);     // small bell
    }

    beat(s, bar, 'x.....-.x.....-.', kit.roundKick, 0.3, 0.3);
    beat(s, bar, lastOfPart ? '....x.....x...x.' : (bar & 1 ? '....x.....x.....' : 'x.....x.....x...'), kit.rim, 0.19, 0.26);
    beat(s, bar, '-.x.-.x.-.x.-.x.', kit.shaker, 0.11, 0.22);
  }
  // The ending: one kick with the bass, the D chord strummed slowly and left to ring, and the
  // flute comes to rest on F sharp with the small bell on top.
  const end = s.count, home = song.home, at = s.at(end, 0);
  tone(s.mid, at, q * 12, HZ[home.root], SUB, 0.19, 60, 30000, 0.3, 44000, 0);
  for (let j = 0; j < 4; j++) {
    const hz = HZ[home.notes[j]];
    tone(s.left, at + j * 420, q * 12, hz, PLUCK, 0.125, 32, 26000, 0.12, 44000, 0);
    tone(s.right, at + j * 420, q * 12, hz, PLUCK, 0.065, 32, 26000, 0.12, 44000, 0);
  }
  tone(s.lead, at, q * 11, HZ[song.rest], FLUTE, 0.16, 700, 30000, 0.5, 44000, 0.0035);
  tone(s.lead, at, q * 2, HZ[song.rest + 12], KEYS, 0.045, 30, 3500, 0, 1500, 0);
  beat(s, end, 'x...............', kit.roundKick, 0.3, 0.3);
  return finish(s, { cut: 4500, echo: 3, back: 0.35, wet: 0.24, dryLeft: 0.9, dryRight: 1 });
}

// ---------------------------------------------------------------- the list

const SONGS = [[PARADE, playParade], [DRIFT, playDrift], [LOBBY, playLobby]];
module.exports = SONGS.map(([song, play]) => ({ key: song.key, name: song.name, make: play }));

// For tests and for the curious: the written notes of a song, bar by bar (all notes as MIDI numbers,
// positions and lengths in 16th notes). Not part of the list above.
Object.defineProperty(module.exports, 'score', {
  value(key) {
    const found = SONGS.find(([song]) => song.key === key);
    if (!found) return null;
    const song = found[0];
    return {
      key: song.key, name: song.name, bpm: song.bpm, scale: song.scale.split(' '),
      bars: song.chord.map((ch, bar) => ({ chord: ch.name, root: ch.root, notes: ch.notes.slice(), bass: song.bass(bar), lead: song.tune[bar] })),
      ending: { chord: song.home.name, root: song.home.root, notes: song.home.notes.slice(), lead: song.rest },
    };
  },
});
