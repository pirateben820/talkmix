'use strict';
// The starter sounds for the pads.
// Every sound in this file is made by the code in this file, written by the TalkMix authors.
// There are no samples and no recordings: nothing is loaded from a sound file, and nothing is copied from a game,
// a film, a show, a product or a song. The code below is where each sound comes from.
// All sounds are mono, 44100 samples per second, and come out the same on every run (no clock, no Math.random).
const { toWav, noise } = require('./wav');

const RATE = 44100, TAU = Math.PI * 2;
const samples = seconds => Math.round(seconds * RATE);
// Multiply a number by this once per sample and it fades to about a third in that many seconds.
const fadeStep = seconds => Math.exp(-1 / (seconds * RATE));

// ---------------------------------------------------------------------------------------------------- building blocks

// A sawtooth wave: bright and buzzy, the usual start for brass and horns. The two "if" lines round off the jump
// in the wave a little, so high notes do not get a gritty digital edge. Call it once per sample with the pitch in Hz.
function sawOsc(start) {
  let p = start || 0;
  return hz => {
    const dt = hz / RATE;
    p += dt; if (p >= 1) p -= 1;
    let v = 2 * p - 1;
    if (p < dt) { const t = p / dt; v -= t + t - t * t - 1; }
    else if (p > 1 - dt) { const t = (p - 1) / dt; v -= t * t + t + t + 1; }
    return v;
  };
}
// A pulse wave: a saw minus the same saw a little later. width 0.5 is a hollow square wave, a small width is a
// thin, nasal buzz with sharp peaks.
function pulseOsc(width, start) {
  const a = sawOsc(start || 0), b = sawOsc(((start || 0) + width) % 1);
  return hz => (a(hz) - b(hz)) * 0.5;
}
// A tone filter that can be moved while it runs. run(x, hz, q) takes one sample and gives back the filter itself:
// .low is the sound with everything above hz taken off, .high is what is above hz, .band is the part around hz.
// A higher q makes the part around hz ring.
function filter() {
  let a = 0, b = 0, forHz = 0, forQ = 0, k = 0, a1 = 0, a2 = 0, a3 = 0;
  const f = { low: 0, band: 0, high: 0 };
  f.run = (x, hz, q) => {
    if (hz !== forHz || q !== forQ) {                 // the filter's numbers are worked out again only when it moves
      forHz = hz; forQ = q;
      const g = Math.tan(Math.PI * Math.min(hz, RATE * 0.45) / RATE);
      k = 1 / q; a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    const v3 = x - b, v1 = a1 * a + a2 * v3, v2 = b + a2 * a + a3 * v3;
    a = 2 * v1 - a; b = 2 * v2 - b;
    f.low = v2; f.band = v1; f.high = x - k * v1 - v2;
    return f;
  };
  return f;
}
// A small room: four echo loops of different lengths, then two stages that smear the echoes into a soft tail.
// mix is how much room is added, tail is about how many seconds it rings.
function room(x, mix, tail) {
  const wet = new Float32Array(x.length);
  for (const d of [1103, 1259, 1399, 1523]) {
    const line = new Float32Array(d), back = Math.pow(0.001, d / RATE / tail);
    let dull = 0;
    for (let i = 0, j = 0; i < x.length; i++) {
      const y = line[j];
      dull += 0.5 * (y - dull);                       // every trip round the room loses some treble
      line[j] = x[i] + dull * back; wet[i] += y * 0.25;
      if (++j === d) j = 0;
    }
  }
  for (const d of [241, 83]) {
    const line = new Float32Array(d);
    for (let i = 0, j = 0; i < x.length; i++) {
      const z = line[j], y = z - 0.5 * wet[i];
      line[j] = wet[i] + 0.5 * y; wet[i] = y;
      if (++j === d) j = 0;
    }
  }
  for (let i = 0; i < x.length; i++) x[i] += mix * wet[i];
  return x;
}
// The loudness of the loudest 0.4 seconds of a sound (the "RMS", a kind of average size of the wave).
function loudest(x) {
  const w = Math.min(x.length, samples(0.4));
  let sum = 0, best = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i] * x[i];
    if (i >= w) sum -= x[i - w] * x[i - w];
    if (i >= w - 1 && sum > best) best = sum;
  }
  return Math.sqrt(best / w);
}
function peakOf(x) { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; }

// Takes out any standing offset (a wave that sits a little above or below the middle) and rumble too low to hear.
function centre(x) {
  const keep = 1 - TAU * 20 / RATE;
  let before = 0, after = 0;
  for (let i = 0; i < x.length; i++) { const y = x[i] - before + keep * after; before = x[i]; after = y; x[i] = y; }
}
// The last step for every sound. It centres the wave, brings the loudest 0.4 seconds to the wanted loudness,
// rounds off peaks that would be too high (gently, like tape does, never by cutting them flat), and fades the
// first 2 ms and the last 10 ms so there is no click. The highest peak ends at 0.88 or lower.
const CEILING = 0.86, KNEE = 0.5;
function finish(x, loud) {
  const n = x.length;
  centre(x);
  for (let pass = 0; pass < 2; pass++) {
    const gain = loud / loudest(x);
    for (let i = 0; i < n; i++) {
      const v = x[i] * gain, a = Math.abs(v);
      x[i] = a <= KNEE ? v : Math.sign(v) * (KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
    }
  }
  centre(x);                                         // rounding one-sided peaks can push the wave off centre again
  const fadeIn = samples(0.002), fadeOut = samples(0.010);
  for (let i = 0; i < fadeIn; i++) x[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) x[n - 1 - i] *= i / fadeOut;
  const gain = Math.min(loud / loudest(x), 0.88 / peakOf(x));
  for (let i = 0; i < n; i++) x[i] *= gain;
  return toWav([x], RATE);
}

// One brass note, added into x. It is a sawtooth through a filter that opens as the player blows harder, which
// is what makes brass sound like brass: louder is also brighter. Some of the part right at the filter's edge is
// mixed back in for the blare. The note slides up into its pitch at the start.
//   at, len: start and length in seconds     pitch(t): Hz at t seconds into the note
//   bright(t): how many Hz the filter opens above the note at full breath
//   q: how much the filter rings (more = more "wah")
//   players: one number per player, how far each is out of tune (1 = exactly in tune). Without it, one player.
//   swell(t): extra loudness curve, optional
function brass(x, o) {
  const players = o.players || [1], tone = filter();
  const saws = players.map((p, k) => sawOsc(((o.phase || 0) + 0.05 * k) % 1));
  const first = samples(o.at), n = samples(o.len + 0.3);
  const riseStep = fadeStep(0.016), settleStep = fadeStep(0.12), scoopStep = fadeStep(0.025), endStep = fadeStep(0.03);
  let rise = 1, settle = 1, scoop = 1, held = 1;
  for (let i = 0; i < n && first + i < x.length; i++) {
    const t = i / RATE;
    if (t >= o.len) held *= endStep;                  // the player stops blowing
    const blow = (1 - rise) * (0.8 + 0.2 * settle) * held * (o.swell ? o.swell(t) : 1);
    const hz = o.pitch(t) * (1 - 0.025 * scoop);
    rise *= riseStep; settle *= settleStep; scoop *= scoopStep;
    let v = 0;
    for (let k = 0; k < saws.length; k++) v += saws[k](hz * players[k]);
    tone.run(v, Math.min(9000, hz + o.bright(t) * blow * blow), o.q || 1);
    x[first + i] += (tone.low + 0.6 * tone.band) * blow * o.level;
  }
}
// One drum skin, added into x: a sine wave whose pitch falls quickly from one note to a lower one while it fades.
function thump(x, at, from, to, drop, ring, level) {
  const first = samples(at), n = samples(ring * 8);
  let turn = 0;
  for (let i = 0; i < n && first + i < x.length; i++) {
    const t = i / RATE;
    turn += (to + (from - to) * Math.exp(-t / drop)) / RATE;
    x[first + i] += Math.sin(TAU * turn) * Math.exp(-t / ring) * Math.min(1, t / 0.0007) * level;
  }
}
// One burst of hiss, added into x: noise with only the part between "from" Hz and "to" Hz kept, fading over
// "ring" seconds. This is the rattle of a snare, the click of a stick and the wash of a cymbal.
function burst(x, at, seed, from, to, ring, level) {
  const first = samples(at), n = samples(ring * 8), hiss = noise(seed), bottom = filter(), top = filter();
  for (let i = 0; i < n && first + i < x.length; i++) {
    const t = i / RATE;
    const v = top.run(bottom.run(hiss(), from, 0.7).high, to, 0.7).low;
    x[first + i] += v * Math.exp(-t / ring) * Math.min(1, t / 0.0005) * level;
  }
}

// ---------------------------------------------------------------------------------------------------- the eight sounds

// Ding: a small bright bell for "correct". Six pure tones at the uneven spacing of a struck metal bar. The high
// ones die away in a blink and the lowest rings on. Two of them sit very close together, which makes the ring
// shimmer. A tiny burst of hiss at the start is the hammer.
function ding() {
  const x = new Float32Array(samples(1.9));
  const note = 1480;
  const tones = [                                    // [pitch as a multiple of the note, loudness, fade time]
    [1, 1, 0.4], [1.0027, 0.25, 0.36], [2, 0.2, 0.22], [2.76, 0.7, 0.15], [5.4, 0.45, 0.07], [8.93, 0.25, 0.03],
  ];
  for (const [times, level, fade] of tones) {
    const step = TAU * note * times / RATE, shrink = fadeStep(fade), n = Math.min(x.length, samples(fade * 12));
    let size = level;
    for (let i = 0; i < n; i++) { x[i] += size * Math.sin(step * i); size *= shrink; }
  }
  const end = samples(0.3);
  for (let i = 0; i < end; i++) x[x.length - 1 - i] *= i / end;
  burst(x, 0, 11, 2500, 9000, 0.004, 0.8);
  return finish(room(x, 0.1, 0.7), 0.2);
}

// Wrong: a harsh low buzzer for "wrong answer". Two thin pulse waves about a semitone apart, so they grind
// against each other, pushed into soft distortion. It starts and stops almost at once, like a switch.
function buzzer() {
  const x = new Float32Array(samples(0.95));
  const one = pulseOsc(0.11, 0), two = pulseOsc(0.11, 0.4), soften = filter();
  const len = 0.8;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const on = Math.min(1, t / 0.004) * (t < len ? 1 : Math.exp(-(t - len) / 0.012));
    const sag = 1 - 0.012 * t;                       // the pitch sinks a touch, as if the buzzer is tired
    const both = one(120 * sag) + two(127.1 * sag);
    x[i] = Math.tanh(soften.run(both, 4200, 0.7).low) * on;
  }
  return finish(x, 0.33);
}

// Ta-da: a brass section plays a short chord, then a longer, higher one that resolves it (G major to C major,
// the most common ending in music). Every note is two brass voices slightly out of tune with each other, so it
// sounds like several players. The long chord gets a slow wobble in pitch after a moment, and a little room.
function tada() {
  const x = new Float32Array(samples(1.9));
  const chord = (at, len, notes, bright, level) => notes.forEach((note, k) => brass(x, {
    at: at + 0.004 * k, len, level, phase: k * 0.23 % 1, players: [0.9965, 1.0035],
    pitch: t => note * (1 + 0.004 * Math.min(1, Math.max(0, (t - 0.3) / 0.3)) * Math.sin(TAU * 5.3 * t)),
    bright: () => bright,
  }));
  chord(0.02, 0.1, [196, 246.94, 293.66, 392], 4600, 1);
  chord(0.26, 1.0, [261.63, 329.63, 392, 523.25, 659.26], 3800, 1);
  chord(0.26, 1.0, [130.81], 2200, 0.6);                    // one low note under the long chord, for weight
  return finish(room(x, 0.16, 0.9), 0.27);
}

// Ba-dum tss: the drum joke. "Ba" is a small tight drum with a snare rattle, "dum" is a deeper drum, and "tss"
// is a kick drum with a cymbal. The drums are sine waves that fall in pitch. The rattle and the cymbal are hiss
// with only one band of it kept, plus a few very high ringing tones for the metal of the cymbal.
function rimshot() {
  const x = new Float32Array(samples(1.75));
  thump(x, 0.01, 420, 260, 0.02, 0.045, 0.6);  burst(x, 0.01, 21, 700, 5000, 0.055, 1.8);     // ba
  thump(x, 0.17, 230, 140, 0.03, 0.09, 0.7);   burst(x, 0.17, 22, 400, 3000, 0.035, 1.8);     // dum
  thump(x, 0.44, 130, 50, 0.025, 0.1, 0.5);                                                   // tss: the kick
  burst(x, 0.44, 23, 800, 6000, 0.08, 1.7);                                                   //      the crash
  burst(x, 0.44, 24, 3500, 11000, 0.32, 0.7);                                                 //      the long wash
  const first = samples(0.44);
  [4130, 5390, 6740, 8210, 9770].forEach((hz, k) => {                                         //      the metal ring
    for (let i = 0; first + i < x.length; i++) {
      const t = i / RATE;
      x[first + i] += 0.05 * Math.sin(TAU * hz * t + k) * Math.exp(-t / 0.22) * Math.min(1, t / 0.001);
    }
  });
  return finish(room(x, 0.1, 0.5), 0.23);
}

// Air horn: one long blast. Three thin pulse waves at almost the same pitch, like a horn with three reeds that do
// not quite agree. Two filters add the honk of the horn's bell. The pitch climbs as the pressure comes on, shakes
// a little while it holds, and droops when the air runs out.
function airhorn() {
  const x = new Float32Array(samples(1.45));
  const reeds = [pulseOsc(0.085, 0), pulseOsc(0.085, 0.31), pulseOsc(0.085, 0.67)], tune = [1, 1.006, 0.9915];
  const honk = filter(), nose = filter(), top = filter(), shake = noise(5);
  const len = 1.15;
  let drift = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const air = Math.min(1, t / 0.02) * (t < len ? 1 : Math.exp(-(t - len) / 0.045));
    drift += 0.0008 * (shake() - drift);
    const hz = 455 * (0.9 + 0.1 * air) * (1 - 0.05 * Math.exp(-t / 0.03)) * (1 + 0.5 * drift);
    let v = 0;
    for (let k = 0; k < 3; k++) v += reeds[k](hz * tune[k]);
    v = Math.tanh(0.35 * v);
    v = 0.5 * v + 0.9 * honk.run(v, 1150, 3).band + 0.7 * nose.run(v, 3000, 4).band;
    x[i] = top.run(v, 8000, 0.7).low * air;
  }
  return finish(x, 0.235);
}

// Sad trombone: three falling "wah" notes for when something goes wrong. Each one is a brass note that sags in
// pitch while its filter opens and closes again, like a hand moving over the bell. The last note is long, slides
// down a long way and wobbles more and more as it goes.
function trombone() {
  const x = new Float32Array(samples(2.35));
  const wah = (at, len, note, fall) => brass(x, {
    at, len, level: 1, q: 2.2,
    pitch: t => note * Math.pow(2, -fall / 12 * Math.min(1, t / len)),
    bright: t => 250 + 2600 * (1 - Math.exp(-t / 0.03)) * Math.exp(-t / 0.16),
  });
  wah(0.02, 0.3, 293.66, 0.7);
  wah(0.42, 0.3, 261.63, 0.7);
  const len = 1.3;
  brass(x, {
    at: 0.82, len, level: 1, q: 2.2,
    pitch: t => {
      const u = Math.min(1, t / len);                 // 0 at the start of the note, 1 at its end
      return 220 * Math.pow(2, -4 / 12 * Math.pow(u, 1.6)) * (1 + 0.022 * u * Math.sin(TAU * 5.6 * t));
    },
    bright: t => 250 + 2400 * (1 - Math.exp(-t / 0.05)) * Math.exp(-t / 0.5),
    swell: t => 1 - 0.45 * Math.min(1, t / len),
  });
  return finish(room(x, 0.08, 0.5), 0.3);
}

// Boing: a cartoon spring. One tone that climbs slowly while its pitch and loudness wobble fast up and down, which
// is the "oi-oi-oing". The tone is a sine wave bent by a second sine wave, which gives it a twangy, rubbery
// edge at the start. A ringing filter that slides upward works like a mouth changing shape.
function boing() {
  const x = new Float32Array(samples(1.2));
  const mouth = filter();
  let turn = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const wobble = Math.sin(TAU * 11 * t);
    const hz = 140 * Math.pow(2, t) * (1 + 0.16 * Math.exp(-t / 0.6) * wobble);
    turn += hz / RATE;
    const twang = Math.sin(TAU * turn + (1.3 + 1.6 * Math.exp(-t / 0.4)) * Math.sin(TAU * turn));
    const v = 0.7 * twang + mouth.run(twang, 500 + 1300 * t, 3).band;
    x[i] = v * Math.min(1, t / 0.004) * Math.exp(-t / 0.5) * (1 + 0.3 * wobble) * Math.min(1, (1.2 - t) / 0.15);
  }
  return finish(x, 0.31);
}

// Laser: a toy ray gun "pew". Two square waves almost at the same pitch dive from very high to low in a fraction
// of a second. A ringing filter follows them down and gives the zap. A few fading echoes follow.
function laser() {
  const x = new Float32Array(samples(0.6));
  const one = pulseOsc(0.5, 0), two = pulseOsc(0.5, 0.25), zap = filter();
  const shot = samples(0.34);
  for (let i = 0; i < shot; i++) {
    const t = i / RATE;
    const hz = 170 + 3300 * Math.exp(-t / 0.075);
    const v = zap.run(one(hz) + 0.7 * two(hz * 1.007), 300 + 2.2 * hz, 3.5).low;
    x[i] = v * Math.min(1, t / 0.0015) * Math.exp(-t / 0.1) * Math.min(1, (0.34 - t) / 0.04);
  }
  const gap = samples(0.095);
  for (let i = gap; i < x.length; i++) x[i] += 0.33 * x[i - gap];
  return finish(x, 0.22);
}

// key: never changes later. name: what the pad shows. color: the colour of the pad. make(): the finished .wav file.
module.exports = [
  { key: 'ding',     name: 'Ding',         color: '#46a758', make: ding },
  { key: 'wrong',    name: 'Wrong',        color: '#e5484d', make: buzzer },
  { key: 'tada',     name: 'Ta-da',        color: '#b57a1e', make: tada },
  { key: 'rimshot',  name: 'Ba-dum tss',   color: '#12a594', make: rimshot },
  { key: 'airhorn',  name: 'Air horn',     color: '#f76b15', make: airhorn },
  { key: 'trombone', name: 'Sad trombone', color: '#3e63dd', make: trombone },
  { key: 'boing',    name: 'Boing',        color: '#d6409f', make: boing },
  { key: 'laser',    name: 'Laser',        color: '#8e4ec6', make: laser },
];
