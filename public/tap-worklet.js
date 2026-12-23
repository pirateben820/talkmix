// Plays the tapped program's sound (48 kHz stereo float chunks posted from the page)
// through a small ring buffer that keeps the delay short.
class TapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 48000;                 // frames (1 s)
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.read = 0; this.write = 0; this.count = 0; this.primed = false;
    this.port.onmessage = e => {
      if (e.data === 'reset') { this.count = 0; this.read = this.write; this.primed = false; return; }
      const d = e.data;               // interleaved Float32Array
      const frames = d.length >> 1;
      for (let i = 0; i < frames; i++) {
        this.l[this.write] = d[2 * i]; this.r[this.write] = d[2 * i + 1];
        this.write = (this.write + 1) % this.size;
      }
      this.count += frames;
      const max = 12000, target = 3600;   // over 250 ms queued: skip ahead to 75 ms
      if (this.count > max) { const drop = this.count - target; this.read = (this.read + drop) % this.size; this.count = target; }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0], n = out[0].length;
    if (!this.primed) { if (this.count < 2400) return true; this.primed = true; }
    if (this.count < n) { this.primed = false; return true; }
    const L = out[0], R = out[1] || out[0];
    for (let i = 0; i < n; i++) {
      L[i] = this.l[this.read]; R[i] = this.r[this.read];
      this.read = (this.read + 1) % this.size;
    }
    this.count -= n;
    return true;
  }
}
registerProcessor('tap', TapProcessor);
