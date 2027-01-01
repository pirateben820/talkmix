'use strict';
// TalkMix app window: the mixer itself (Web Audio) and the UI.
//
//   mic ──────────────► micGain ───────────────────────┐
//   pads ──► padBus ──┬► padSend ──────────────────────┤
//                     └► padMon ───┐                   ├► master ► limiter ► gate ► "send" device (virtual cable)
//   music ► musicBus ─┬► musicSend ┼───────────────────┤
//                     └► musicMon ─┤                   │
//   program tap ──────► tapGain ───┼───────────────────┘
//                                  └► monBus ► second context ► "listen" device (your headphones)

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const gain = level => level * level;                     // slider level (0..1.5) to linear gain
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SEND_TRIM = 0.877;                                  // undoes the limiter's built-in make-up gain (+1.1 dB)
const VIRTUAL = /cable|voicemeeter|vb-audio|virtual/i;
const BLUETOOTH = /\(bluetooth\)|hands-free/i;            // a headset's own microphone: opening it drops the headphones to call quality
const COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#3e63dd', '#8e4ec6', '#d6409f'];
const APP_NAMES = { firefox: 'Firefox', chrome: 'Chrome', brave: 'Brave', spotify: 'Spotify', vlc: 'VLC' };
const ENGINE_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);
const DRAG = 'application/x-talkmix';

let S = null;                 // settings + library, owned by the server
const A = { playing: new Map(), buffers: new Map(), padGen: {}, inputs: [], outputs: [], perm: null, micErr: null, cur: null, stopGen: 0, tapGen: 0, audioOk: true };

// ---------- server talk ----------
// The server tells this window, and nobody else, a key (see connectEvents). The window shows it with its
// requests; the three things only the window may do (fetch a program's sound, report the devices in use,
// "Fix it") are refused without it.
const keyHead = () => (A.key ? { 'X-TalkMix-Key': A.key } : {});
async function api(path, body) {
  const r = await fetch(path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, keyHead()), body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
const pending = {};
let patchTimer = null;
function setPath(obj, path, value) { const [a, b] = path.split('.'); obj[a][b] = value; }
function getPath(obj, path) { const [a, b] = path.split('.'); return obj[a][b]; }
function patch(path, value) {
  setPath(S, path, value);
  pending[path] = value;
  applyAudio();
  if (!patchTimer) patchTimer = setTimeout(flushPatch, 70);
}
// Sends what is waiting to be saved, now. Gives a promise that settles once the server has answered the last save.
let patchSent = Promise.resolve();
function flushPatch() {
  clearTimeout(patchTimer); patchTimer = null;
  if (!Object.keys(pending).length) return patchSent;
  const set = Object.assign({}, pending);
  for (const k of Object.keys(pending)) delete pending[k];
  return patchSent = api('/api/patch', { set }).catch(e => toast(e.message));
}
function onState(s) {
  for (const [k, v] of Object.entries(pending)) setPath(s, k, v);   // keep what the user is dragging right now
  S = s;
  applyAudio();
  render();
  route();
  syncTap();
  nowSoon();      // the loaded song may have been taken out of the deck (nothing is sent when nothing changed)
}
let toastTimer;
// stay: the message is kept until the next one comes (for work that can take longer than four seconds)
function toast(msg, stay) {
  const t = $('#toast'); t.hidden = false; t.textContent = msg;      // shown first, then filled: a screen reader reads out what changes in it
  clearTimeout(toastTimer); toastTimer = stay ? null : setTimeout(() => { t.hidden = true; }, 4000);
}

// ---------- audio graph ----------
async function buildGraph() {
  let ctx;
  try { ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000, sinkId: { type: 'none' } }); }
  catch { ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 }); }
  A.ctx = ctx;
  const G = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
  A.mic = G(0); A.padBus = G(1); A.musicBus = G(1); A.tapG = G(0);
  A.padSend = G(0); A.padMon = G(0); A.musicSend = G(0); A.musicMon = G(0);
  A.master = G(1); A.gate = G(0); A.monBus = G(1);
  A.lim = ctx.createDynamicsCompressor();
  A.lim.threshold.value = -2; A.lim.knee.value = 0; A.lim.ratio.value = 20; A.lim.attack.value = 0.002; A.lim.release.value = 0.12;

  A.mic.connect(A.master);
  A.padBus.connect(A.padSend).connect(A.master);
  A.padBus.connect(A.padMon).connect(A.monBus);
  A.musicBus.connect(A.musicSend).connect(A.master);
  A.musicBus.connect(A.musicMon).connect(A.monBus);
  A.tapG.connect(A.master);
  A.master.connect(A.lim).connect(A.gate).connect(ctx.destination);

  const AN = src => { const a = ctx.createAnalyser(); a.fftSize = 1024; src.connect(a); return a; };
  A.anMic = AN(A.mic); A.anSend = AN(A.lim); A.anMon = AN(A.monBus);

  // what you hear goes out on a second device through its own context
  A.monDest = ctx.createMediaStreamDestination();
  A.monBus.connect(A.monDest);
  A.monCtx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
  A.monSrc = A.monCtx.createMediaStreamSource(A.monDest.stream);      // kept: an unreferenced node can be collected while the context is paused
  A.monSrc.connect(A.monCtx.destination);

  A.musicEl = $('#music');
  ctx.createMediaElementSource(A.musicEl).connect(A.musicBus);

  await ctx.audioWorklet.addModule('/tap-worklet.js');
  A.tap = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
  A.tap.connect(A.tapG);

  // Keep both contexts running. The browser pauses one when its output device vanishes or
  // the PC sleeps; nobody is looking at this window then, so resume without a click (at
  // most once a second) and only ask for a click if that keeps failing.
  let badSince = 0, again = null;
  const check = () => {
    if (A.dead) return;
    const ok = ctx.state === 'running' && A.monCtx.state === 'running';
    clearTimeout(again);
    if (ok) { badSince = 0; A.audioRan = true; $('#startOverlay').hidden = true; }
    else {
      if (ctx.state !== 'running') ctx.resume().catch(() => { });
      if (A.monCtx.state !== 'running') A.monCtx.resume().catch(() => { });
      badSince = badSince || Date.now();
      if (Date.now() - badSince > 2500) $('#startOverlay').hidden = false;
      again = setTimeout(check, 1000);
    }
    if (ok !== A.audioOk) { A.audioOk = ok; renderStatus(); }
  };
  A.checkAudio = check;
  ctx.onstatechange = check; A.monCtx.onstatechange = check;
  // a device that failed: forget what was set, so the next routing pass sets it again
  ctx.onerror = () => { A.sendId = undefined; route(); };
  A.monCtx.onerror = () => { A.monId = undefined; route(); };
  $('#startBtn').onclick = () => { ctx.resume(); A.monCtx.resume(); };
  check();
}
function applyAudio() {
  if (!A.ctx || !S) return;
  const t = A.ctx.currentTime;
  // A short ramp so changes do not click, then the value is set outright. The second
  // step matters: Chrome does not run (and then discards) a scheduled ramp on a channel
  // that is silent, which would leave the old level in place for the next sound.
  const set = (node, v) => {
    const p = node.gain;
    if (p._goal === v) return;
    p._goal = v;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); p.linearRampToValueAtTime(v, t + 0.02);
    clearTimeout(p._settle);
    p._settle = setTimeout(() => { p.cancelScheduledValues(0); p.value = v; }, 50);
  };
  set(A.mic, S.mic.muted ? 0 : gain(S.mic.vol));
  set(A.padSend, gain(S.pads.send)); set(A.padMon, gain(S.pads.mon));
  set(A.musicSend, gain(S.music.send)); set(A.musicMon, gain(S.music.mon));
  set(A.tapG, S.tap.on ? gain(S.tap.send) : 0);
}

// ---------- devices ----------
async function refreshDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  const real = d => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label;
  A.inputs = all.filter(d => d.kind === 'audioinput' && real(d));
  A.outputs = all.filter(d => d.kind === 'audiooutput' && real(d));
  const def = k => (all.find(d => d.kind === k && d.deviceId === 'default') || {}).label || '';
  A.defaultIn = def('audioinput').replace(/^Default - /, '');
  A.defaultOut = def('audiooutput').replace(/^Default - /, '');
}
const isNone = saved => !!saved && saved.id === 'none';
const pick = (list, saved) => saved && (list.find(d => d.deviceId === saved.id) || list.find(d => d.label === saved.label));
const named = (list, name) => name && list.find(d => d.label === name || d.label.startsWith(name));
function chooseMic() {
  if (isNone(S.devices.mic)) return null;                 // "No microphone"
  const saved = pick(A.inputs, S.devices.mic);
  if (saved) return saved;
  const usable = A.inputs.filter(d => !VIRTUAL.test(d.label));
  // No microphone chosen: use the Windows default one, and then stay on it. While TalkMix's
  // cable is the Windows default microphone, "the default" is the one from before that.
  const kept = usable.find(d => d.deviceId === A.autoMicId);
  if (kept) return kept;
  const name = VIRTUAL.test(A.defaultIn) ? S.rt.prevMic : A.defaultIn;
  // A Bluetooth headset's own microphone is the last resort (see BLUETOOTH above).
  const calm = usable.filter(d => !BLUETOOTH.test(d.label));
  const auto = named(calm, name) || calm[0] || named(usable, name) || usable[0] || null;
  A.autoMicId = auto ? auto.deviceId : null;
  return auto;
}
function chooseSend() {
  if (isNone(S.devices.send)) return null;
  return pick(A.outputs, S.devices.send) || A.outputs.find(d => /cable input/i.test(d.label) && !/16ch/i.test(d.label)) || null;
}
const chooseMon = () => pick(A.outputs, S.devices.mon) || null;      // null = Windows default

function dropMic() {
  if (A.micStream) { for (const t of A.micStream.getTracks()) { t.onended = t.onmute = t.onunmute = null; t.stop(); } A.micStream = null; }
  if (A.micSrc) { try { A.micSrc.disconnect(); } catch { } A.micSrc = null; }
}
let routeChain = Promise.resolve();
function route() { routeChain = routeChain.then(doRoute).catch(e => console.warn('route', e)); return routeChain; }
async function doRoute() {
  if (!S || !A.ctx || A.dead) return;
  // microphone: opened again only when the choice changed or the one in use has stopped
  const mic = A.perm === false ? null : chooseMic();
  const micKey = mic ? mic.deviceId + '|' + S.mic.ns : '';
  const ended = !!A.micStream && A.micStream.getAudioTracks().every(t => t.readyState === 'ended');
  if (micKey !== A.micKey || ended) {
    A.micKey = micKey;
    dropMic();
    A.micErr = null;
    if (mic) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: mic.deviceId }, echoCancellation: false, autoGainControl: false, noiseSuppression: !!S.mic.ns } });
        A.micStream = stream;
        A.micSrc = A.ctx.createMediaStreamSource(stream);
        A.micSrc.connect(A.mic);
        A.micLabel = mic.label;
        A.micRetry = 0;
        const track = stream.getAudioTracks()[0];
        // the microphone stopped by itself (unplugged, Windows privacy switch, driver reset): open it again
        track.onended = () => { if (A.micStream === stream) { dropMic(); A.micKey = undefined; renderStatus(); setTimeout(route, 500); } };
        track.onmute = track.onunmute = () => renderStatus();
      } catch (e) {
        A.micErr = e.name; A.micKey = undefined;
        if (e.name === 'NotAllowedError' || e.name === 'SecurityError') A.perm = false;
        else if ((A.micRetry = (A.micRetry || 0) + 1) <= 5) setTimeout(route, 2000);       // not ready yet: try a few more times
      }
    }
  }
  // where the mix is sent
  const send = chooseSend();
  const sendId = send ? send.deviceId : 'none';
  if (sendId !== A.sendId) {
    try {
      if (A.ctx.setSinkId) await A.ctx.setSinkId(send ? send.deviceId : { type: 'none' });
      A.gate.gain.value = send ? SEND_TRIM : 0;
      A.sendId = sendId; A.sendLabel = send ? send.label : '';
    } catch (e) { A.gate.gain.value = 0; A.sendId = null; A.sendLabel = ''; toast('Could not open ' + (send ? send.label : 'that device')); }
  }
  // where you listen
  const mon = chooseMon();
  const monId = mon ? mon.deviceId : '';
  if (monId !== A.monId) {
    try { if (A.monCtx.setSinkId) await A.monCtx.setSinkId(monId); A.monId = monId; }
    catch { A.monId = null; }
  }
  A.monLabel = mon ? mon.label : A.defaultOut;
  if (A.checkAudio) A.checkAudio();          // both contexts now point at devices that exist: make sure they run
  renderStatus();
}
async function initDevices() {
  // Only open a microphone to ask for permission when permission has not been given yet:
  // "the Windows default one" can be a Bluetooth headset, and opening it switches it to call quality.
  let perm = 'prompt';
  try {
    const st = await navigator.permissions.query({ name: 'microphone' });
    perm = st.state;
    st.onchange = async () => { if (st.state === 'granted' && A.perm !== true) { A.perm = true; A.micErr = null; A.micKey = undefined; await refreshDevices().catch(() => { }); route(); } };
  } catch { }
  if (perm === 'granted') A.perm = true;
  else {
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); A.perm = true; }
    catch (e) { A.perm = !(e.name === 'NotAllowedError' || e.name === 'SecurityError'); A.micErr = e.name; }   // only a refusal counts as "blocked"
  }
  await refreshDevices();
  // Devices came or went. Routing only changes what needs to change, so a monitor waking up
  // or a controller being plugged in does not interrupt the microphone.
  navigator.mediaDevices.addEventListener('devicechange', async () => { await refreshDevices().catch(() => { }); A.micRetry = 0; route(); });
  await route();
}

// ---------- pads ----------
function loadPad(id) {
  if (!A.buffers.has(id)) {
    const p = fetch('/api/file?id=' + id).then(r => { if (!r.ok) throw new Error('missing file'); return r.arrayBuffer(); }).then(b => A.ctx.decodeAudioData(b));
    p.catch(() => A.buffers.delete(id));
    A.buffers.set(id, p);
  }
  return A.buffers.get(id);
}
function stopPad(id) {
  A.padGen[id] = (A.padGen[id] || 0) + 1;      // also cancels this pad if it is still loading
  const p = A.playing.get(id);
  if (!p) return;
  A.playing.delete(id);
  try { p.src.onended = null; p.src.stop(); } catch { }
  markPad(id, false);
}
function stopAll() { A.stopGen++; for (const id of [...A.playing.keys()]) stopPad(id); }
async function playPad(id) {
  const pad = S.pads.items.find(p => p.id === id);
  if (!pad) return;
  const el = padEl(id);
  stopPad(id);                                   // pressing a pad again restarts it
  const all = A.stopGen, mine = A.padGen[id];
  let buf;
  try { if (el) el.classList.add('loading'); buf = await loadPad(id); }
  catch { toast('Could not play "' + pad.name + '". The file is missing or not a sound.'); return; }
  finally { if (el) el.classList.remove('loading'); }
  if (all !== A.stopGen || mine !== A.padGen[id]) return;      // stopped (or pressed again) while it was loading
  const src = A.ctx.createBufferSource(); src.buffer = buf;
  const g = A.ctx.createGain(); g.gain.value = gain(pad.vol == null ? 1 : pad.vol);
  src.connect(g).connect(A.padBus);
  src.onended = () => { if (A.playing.get(id) && A.playing.get(id).src === src) { A.playing.delete(id); markPad(id, false); } };
  src.start();
  A.playing.set(id, { src, g, dur: buf.duration });
  markPad(id, true, buf.duration);
}
const padEl = id => $(`.pad[data-id="${id}"]`);
function markPad(id, on, dur) {
  const el = padEl(id);
  if (!el) return;
  el.classList.remove('playing');
  if (on) { void el.offsetWidth; el.style.setProperty('--d', dur + 's'); el.classList.add('playing'); }
}

// ---------- music ----------
const fmt = s => { if (!isFinite(s)) return '0:00'; s = Math.floor(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function playTrack(id) {
  const t = S.music.items.find(x => x.id === id);
  if (!t) return;
  A.cur = id;
  A.musicEl.src = '/api/file?id=' + id;
  A.musicEl.play().catch(() => { });
  renderMusic();
}
function musicToggle() {
  if (!A.cur) { if (S.music.items[0]) playTrack(S.music.items[0].id); return; }
  if (A.musicEl.paused) A.musicEl.play().catch(() => { }); else A.musicEl.pause();
}
function musicStep(dir, auto) {
  const items = S.music.items;
  if (!items.length) return;
  let i = items.findIndex(x => x.id === A.cur);
  if (S.music.shuffle && items.length > 1) { let j; do { j = Math.floor(Math.random() * items.length); } while (j === i); i = j; }
  else {
    i += dir;
    if (i >= items.length) { if (auto && !S.music.repeat) { A.musicEl.pause(); A.musicEl.currentTime = 0; return; } i = 0; }
    if (i < 0) i = items.length - 1;
  }
  playTrack(items[i].id);
}
// What is playing, for the phone remote. The server is told which song is loaded, whether it is paused, where in
// the song it is and how long the song is (POST /api/now): an id and three plain values, never a name or a path.
// The server keeps that in memory and gives it to paired phones only. It is sent when something changes (a song is
// loaded, play, pause, a jump inside the song, the length becomes known, the song ends or is removed), several
// changes within a quarter of a second as one report, and once more every 15 seconds while a song is loaded, so a
// report that went wrong is put right. One report is on its way at a time: what changed meanwhile is sent when it
// has come back, and one that failed is sent again. A new connection to the server sends it afresh (the server
// forgets what the connection before it said).
//   sent = what the server was last told (null = nothing it can be relied on to know), at = when, on this page's clock
//   n = how many reports were sent (the tests count them)
const NOW = { sent: null, at: 0, busy: false, again: false, timer: null, n: 0 };
function nowState() {
  const m = A.musicEl, id = A.cur && S && S.music.items.some(x => x.id === A.cur) ? A.cur : '';
  if (!id) return { id: '', paused: true, pos: 0, dur: 0 };
  const secs = v => typeof v === 'number' && isFinite(v) && v > 0 ? Math.min(36000, Math.round(v * 100) / 100) : 0;
  return { id, paused: m.paused, pos: secs(m.currentTime), dur: secs(m.duration) };
}
// the server already knows this: the same song, paused or not, the same length, and the place it works out for itself
function nowKnown(now) {
  const s = NOW.sent;
  if (!s || s.id !== now.id || s.paused !== now.paused || s.dur !== now.dur) return false;
  const where = s.paused ? s.pos : s.pos + (performance.now() - NOW.at) / 1000;
  return Math.abs((s.dur > 0 ? Math.min(where, s.dur) : where) - now.pos) < 0.7;
}
function nowSoon(ms) { if (!NOW.timer) NOW.timer = setTimeout(nowSend, ms || 250); }
function nowSend(always) {
  clearTimeout(NOW.timer); NOW.timer = null;
  if (A.dead || !A.key || A.lostAt || !S) return;      // not connected: the next connection sends it (see the "key" message)
  if (NOW.busy) { NOW.again = true; return; }
  const now = nowState();
  if (always !== true && nowKnown(now)) return;
  NOW.busy = true; NOW.again = false; NOW.n++;
  const at = performance.now();
  api('/api/now', now).then(() => { NOW.sent = now; NOW.at = at; return 250; }, () => { NOW.sent = null; return 1000; })      // failed: once more, a second later
    .then(wait => { NOW.busy = false; if (NOW.again || !NOW.sent) nowSoon(wait); });
}

// ---------- program tap ----------
function syncTap() {
  const want = S.tap.on ? S.tap.app : null;
  if (want === A.tapApp) return;
  A.tapApp = want;
  const gen = ++A.tapGen;                     // ends any loop that is still running or sleeping
  if (A.tapAbort) { A.tapAbort.abort(); A.tapAbort = null; }
  A.tap.port.postMessage('reset');
  if (want) tapLoop(want, gen);
}
async function tapLoop(app, gen) {
  while (A.tapGen === gen) {
    // The server gives out the sound of one program only: the one its settings say is switched on. A choice
    // made a moment ago may not have been saved yet, so it is saved first, and only then is the sound asked for.
    await flushPatch();
    if (A.tapGen !== gen) break;
    const ac = A.tapAbort = new AbortController();
    try {
      // the request names the program, so it cannot start the capture of the previous choice
      const r = await fetch('/api/tap?app=' + encodeURIComponent(app), { signal: ac.signal, cache: 'no-store', headers: keyHead() });
      if (!r.ok || !r.body) throw new Error('tap ' + r.status);      // an error reply is not sound
      A.tap.port.postMessage('reset');
      const reader = r.body.getReader();
      let left = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (A.tapGen !== gen) { ac.abort(); break; }
        let bytes = value;
        if (left.length) { const j = new Uint8Array(left.length + value.length); j.set(left); j.set(value, left.length); bytes = j; }
        const usable = bytes.length - (bytes.length % 8);
        left = bytes.slice(usable);
        if (usable) {
          const f = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usable));
          A.tap.port.postMessage(f, [f.buffer]);
        }
      }
    } catch { /* aborted or server gone */ }
    if (A.tapGen === gen) await sleep(1000);
  }
}

// ---------- rendering ----------
function render() {
  for (const el of $$('input[type=range][data-path]')) {
    const v = Math.round(getPath(S, el.dataset.path) * 100);
    if (!el.matches(':active')) el.value = v;
    el.nextElementSibling.textContent = el.value + '%';
  }
  const mm = $('#micMute'); mm.setAttribute('aria-pressed', S.mic.muted); mm.textContent = S.mic.muted ? 'Muted' : 'Mute';
  const mb = $('#muteBtn'); mb.hidden = isNone(S.devices.mic); mb.dataset.muted = S.mic.muted; mb.textContent = S.mic.muted ? 'Unmute my mic' : 'Mute my mic';      // the same switch, always in sight
  $('#tapOn').checked = S.tap.on;
  const app = APP_NAMES[S.tap.app] || S.tap.app;
  $('#tapName').textContent = app;
  $('#tapStatus').textContent = !S.tap.on ? 'off' : S.rt.tap === 'attached' ? 'you hear it as normal' : S.rt.tap === 'waiting' ? app + ' is not running' : S.rt.tap === 'error' ? 'could not capture it: switch off and on' : 'connecting…';
  $('#mShuffle').setAttribute('aria-pressed', S.music.shuffle);
  $('#mRepeat').setAttribute('aria-pressed', S.music.repeat);
  renderPads(); renderFolds(); renderMusic(); renderStatus(); renderPhone();
  if (asked && !S[asked.kind].items.some(x => x.id === asked.id)) $('#dlgDel').close();      // it went while the question was open
}
const isMissing = id => Array.isArray(S.missing) && S.missing.includes(id);
// Nothing is removed without this question: only a starter sound can be brought back later. "Keep it" has the
// focus, so Enter and Escape both keep it. The second half of a double click can land on "Remove", which is why a
// press in the first half second is not counted.
const DEL_WAIT = 500;
let asked = null;          // what the open question is about: { kind, id, go, at }
function askRemove(kind, id, go) {
  const item = S[kind].items.find(x => x.id === id), dlg = $('#dlgDel');
  if (!item || dlg.open) return;
  asked = { kind, id, go, at: performance.now() };
  $('#delTitle').textContent = kind === 'music' ? 'Remove this song?' : 'Remove this pad?';
  $('#delText').textContent = '"' + item.name + (item.starter ? '" will be removed, with any changes you made to it.' : '" will be gone for good. This cannot be undone.');
  $('#delNote').textContent = item.starter ? 'It comes with TalkMix: "Add the starter sounds" under "Devices & setup" brings it back as it was at first.'
    : 'If TalkMix made its own copy of the sound, that copy is deleted too. A file you have somewhere else is not touched.';
  dlg.showModal();
}
function wireAskRemove() {
  const dlg = $('#dlgDel');
  $('#delNo').onclick = () => dlg.close();
  $('#delYes').onclick = () => {
    if (!asked || performance.now() - asked.at < DEL_WAIT) return $('#delNo').focus();
    const { kind, id, go } = asked;
    dlg.close();
    go();
    api('/api/remove', { kind, id }).catch(x => toast(x.message));
  };
  dlg.querySelector('form').addEventListener('submit', e => e.preventDefault());
  dlg.addEventListener('close', () => { if (!dlg.open) asked = null; });
}
let padSig = '';
function renderPads() {
  const sig = JSON.stringify([S.pads.items, S.rt.hotkeyFail, S.missing]);
  if (sig === padSig) return;
  padSig = sig;
  const grid = $('#padGrid');
  grid.textContent = '';
  if (!S.pads.items.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'No pads yet. Press "Add sounds" or drop sound files here.'; d.append(starterOffer()); grid.append(d); }
  $('#padHint').hidden = !S.pads.items.length;      // nothing to click or drag yet
  for (const p of S.pads.items) {
    const el = document.createElement('div');
    el.className = 'pad'; el.dataset.id = p.id; el.tabIndex = 0; el.setAttribute('role', 'button'); el.draggable = true;
    el.style.setProperty('--c', p.color || COLORS[0]);
    if (isMissing(p.id)) { el.classList.add('missing'); el.title = 'The sound file for this pad is missing'; }
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.name;
    const hk = document.createElement('span'); hk.className = 'hk'; hk.textContent = p.hotkey ? p.hotkey.label : '';
    if (p.hotkey && S.rt.hotkeyFail.includes('pad:' + p.id)) { hk.classList.add('fail'); hk.title = 'This hotkey could not be set. Another program may already use it.'; }
    const ed = document.createElement('button'); ed.className = 'edit'; ed.textContent = '✎'; ed.setAttribute('aria-label', 'Edit ' + p.name);
    const pr = document.createElement('i'); pr.className = 'prog';
    el.append(nm, hk, ed, pr);
    grid.append(el);
    const pl = A.playing.get(p.id);
    if (pl) { el.style.setProperty('--d', pl.dur + 's'); el.classList.add('playing'); }
  }
  for (const id of A.buffers.keys()) if (!S.pads.items.some(p => p.id === id)) A.buffers.delete(id);
  filterPads();
}
// Search: a pad stays in sight when its name has every typed word. Never saved.
const padWords = () => $('#padSearch').value.toLowerCase().split(/\s+/).filter(Boolean);
const PAD_HINT = $('#padHint').textContent;
function filterPads() {
  const words = padWords();
  const pads = $$('.pad', $('#padGrid'));
  let shown = 0;
  for (const el of pads) {
    const name = $('.nm', el).textContent.toLowerCase();
    el.hidden = !words.every(w => name.includes(w));
    el.draggable = !words.length;            // moving pads in a filtered list would scramble the saved order
    if (!el.hidden) shown++;
  }
  const none = $('#padNone');
  none.hidden = !words.length || shown > 0 || !pads.length;      // with no pads at all, "No pads yet" already says it
  none.textContent = none.hidden ? '' : 'No sound called "' + $('#padSearch').value.trim() + '".';
  // the tip under the pads must not offer dragging while it is switched off
  const hint = words.length ? 'Enter plays the first sound found. Escape clears the search. Pads cannot be moved while you search.' : PAD_HINT;
  if ($('#padHint').textContent !== hint) $('#padHint').textContent = hint;
}
// "Who hears what" and "Music" fold away. The choice is remembered in this browser.
const FOLDS = { mixer: ['#mixer', '#foldMixer', '#mixerBody'], music: ['#musicCard', '#foldMusic', '#musicBody'] };
const foldNow = {};          // how each card is right now; localStorage only loads and saves it
function isFolded(name) {
  if (name in foldNow) return foldNow[name];
  let saved = null;
  try { saved = localStorage.getItem('talkmix.fold.' + name); } catch { }
  if (saved === '1' || saved === '0') return foldNow[name] = saved === '1';
  if (name !== 'music') return false;
  // Never chosen: Music is folded until it has songs. Once it has opened it stays open for
  // as long as this window runs, so it does not fold shut when the last song is removed.
  if (!S || !S.music.items.length) return true;
  return foldNow.music = false;
}
function setFold(name, folded) {
  foldNow[name] = folded;
  try { localStorage.setItem('talkmix.fold.' + name, folded ? '1' : '0'); } catch { }      // storage blocked or full: the click still works
  renderFolds();
  if (A.musicEl && S) renderMusic();
}
function renderFolds() {
  for (const [name, [card, btn, body]] of Object.entries(FOLDS)) {
    const folded = isFolded(name);
    $(card).classList.toggle('folded', folded);
    $(btn).setAttribute('aria-expanded', !folded);
    $(body).hidden = folded;
  }
}
let musicSig = '';
function renderMusic() {
  const sig = JSON.stringify([S.music.items, A.cur, S.missing]);
  if (sig !== musicSig) {
    musicSig = sig;
    const ol = $('#trackList'); ol.textContent = '';
    for (const t of S.music.items) {
      const li = document.createElement('li'); li.dataset.id = t.id; li.draggable = true; if (t.id === A.cur) li.className = 'cur';
      if (isMissing(t.id)) { li.classList.add('missing'); li.title = 'The file for this song is missing'; }
      const tn = document.createElement('span'); tn.className = 'tn'; tn.textContent = t.name;
      const rm = document.createElement('button'); rm.textContent = '✕'; rm.setAttribute('aria-label', 'Remove ' + t.name);
      li.append(tn, rm); ol.append(li);
    }
    $('#musicHint').hidden = S.music.items.length > 0;
    $('#musicNone').hidden = S.music.items.length > 0;
  }
  const cur = S.music.items.find(x => x.id === A.cur);
  $('#mTitle').textContent = cur ? cur.name : 'Nothing playing';
  $('#mPlay').textContent = A.musicEl.paused ? '▶' : '⏸';
  $('#mPlay').setAttribute('aria-label', A.musicEl.paused ? 'Play' : 'Pause');
  // folded away: the song and a play/pause button stay in sight, so music can always be stopped
  $('#miniNow').hidden = !(cur && isFolded('music'));
  $('#miniTitle').textContent = cur ? cur.name : '';
  $('#miniPlay').textContent = $('#mPlay').textContent;
  $('#miniPlay').setAttribute('aria-label', A.musicEl.paused ? 'Play' : 'Pause');
}
function renderStatus() {
  if (!S || !A.ctx) return;
  const cm = $('#chipMic'), cs = $('#chipSend'), cd = $('#chipDef'), ct = $('#chipTap'), b = $('#banner');
  const noMic = isNone(S.devices.mic);
  const track = A.micStream && A.micStream.getAudioTracks()[0];
  const micOk = !!track && track.readyState === 'live';
  const silent = micOk && track.muted;
  const down = S.mic.vol < 0.02;               // the "Your voice" slider is at the bottom: as good as muted
  cm.className = 'chip ' + (noMic ? '' : micOk ? (S.mic.muted || silent || down ? 'warn' : 'ok') : 'bad');
  cm.textContent = noMic ? 'No microphone (your choice)' : micOk ? (silent ? 'Mic is silent: ' : 'Mic: ') + A.micLabel
    : A.perm === false ? 'Microphone blocked' : A.perm === null ? 'Microphone…' : 'No microphone';
  const sending = !!A.sendId && A.sendId !== 'none';
  const virtual = sending && VIRTUAL.test(A.sendLabel);
  cs.className = 'chip ' + (!A.audioOk ? 'bad' : virtual ? 'ok' : 'warn');
  cs.textContent = !A.audioOk ? 'Audio paused' : sending ? 'Sending to: ' + A.sendLabel : 'Not sending to anyone yet';
  const isCable = sending && /cable input/i.test(A.sendLabel);
  cd.hidden = !isCable;
  cd.className = 'chip ' + (S.rt.defmic ? 'ok' : 'warn');
  cd.textContent = S.rt.defmic ? 'Windows microphone: TalkMix' : 'In your app, pick the microphone "CABLE Output"';
  cd.title = S.rt.defmic ? 'While TalkMix is open, apps that use the default microphone hear the mix. Your normal microphone comes back when you close TalkMix.' : '';
  // the sound of a whole program is going out: say so where it cannot be missed
  const app = APP_NAMES[S.tap.app] || S.tap.app;
  ct.hidden = !S.tap.on;
  ct.className = 'chip ' + (S.rt.tap === 'attached' ? 'live' : 'warn');
  ct.textContent = S.rt.tap === 'attached' ? app + ' is going out to them' : app + ' sound: ' + (S.rt.tap === 'waiting' ? 'not running' : S.rt.tap === 'error' ? 'could not capture' : 'connecting…');

  // The yellow box is only for the two things the status line below does not say. Everything
  // else is said once, in the status line, so the same trouble is not told twice in other words.
  let msg = '';
  if (virtual && A.sendLabel === (A.monLabel || A.defaultOut)) msg = 'The virtual microphone is also where you listen, so the "You hear" levels go out to other people as well. Change "Play pads and music for you on" in "Devices & setup".';
  else if (micOk && BLUETOOTH.test(A.micLabel)) msg = 'Your microphone is the one in your Bluetooth headphones, so Windows keeps them in call quality while TalkMix is open. If you have another microphone, pick it in "Devices & setup".';
  b.hidden = !msg; b.textContent = msg; b.className = 'banner';
  // The one line under the header, worst news first: can they hear me?
  let st = 'bad', line, fix = false;
  const other = S.rt.defmicNow && S.rt.defmicNow !== S.rt.defmic ? S.rt.defmicNow : '';     // Windows is on another microphone
  const farEnd = isCable ? 'the microphone "CABLE Output"' : 'TalkMix\'s virtual microphone';
  if (A.refused) line = REFUSED_MSG;
  else if (A.lostAt && Date.now() - A.lostAt > 5000) line = 'TalkMix has stopped working. Start TalkMix again; this window picks up by itself.';
  else if (!A.audioOk) line = A.audioRan ? 'Sound is paused. TalkMix is starting it again.' : 'Sound has not started yet. Click this window to start it.';
  else if (A.perm === false) line = 'TalkMix is not allowed to use your microphone, so nobody can hear your voice. Click the padlock or camera icon at the top of this window, allow the microphone, then reopen TalkMix.';
  else if (A.perm === null || A.sendId === undefined) line = 'Starting…';
  else if (!noMic && !micOk) line = A.micErr ? 'Your microphone could not be opened, so nobody can hear your voice. Another program may be holding it. Pick another one in "Devices & setup".' : A.micKey ? 'Getting your microphone ready…' : 'No microphone found, so nobody can hear your voice.';
  else if (!sending) line = isNone(S.devices.send) ? 'TalkMix is set to send nowhere, so nobody can hear it. See "Devices & setup".' : A.sendId === null ? 'The virtual microphone could not be opened, so nobody can hear TalkMix.' : 'VB-CABLE is not installed, so nobody can hear TalkMix. Pads and music still play for you. See "Devices & setup".';
  else if (!virtual) line = '"' + A.sendLabel + '" is not a virtual microphone, so nobody can hear TalkMix and your voice is playing on it. Change "Send the mix to" in "Devices & setup".';
  else if (S.devices.autoMic !== false && (other || S.rt.defmicErr)) {
    st = 'warn'; fix = true;
    line = other ? 'Windows switched to the microphone "' + other + '", so apps set to "Default" do not hear TalkMix.' : 'TalkMix could not make itself the Windows default microphone. Press "Fix it", or pick ' + farEnd + ' in your voice app.';
  }
  else if (!noMic && (S.mic.muted || silent || down)) {
    st = 'warn';
    line = S.mic.muted ? 'Your voice is muted. Friends still hear pads and music.'
      : silent ? 'Your microphone is silent. It may be switched off on the headset or in Windows.'
        : 'Your voice is turned all the way down. Friends still hear pads and music.';
  }
  else if (S.rt.hotkeyFail.length) { st = 'warn'; line = 'A hotkey could not be set. Another program may already use it.'; }
  else {
    st = 'ok';
    const also = [];
    if (S.tap.on && S.rt.tap === 'attached') also.push(app);
    if (!A.musicEl.paused && S.music.send > 0) also.push('music');
    line = noMic ? 'Friends can hear your pads and music (no microphone is chosen)' : 'Friends can hear you';
    // Only while TalkMix really is the Windows default microphone does an app left on "Default"
    // hear it. Otherwise say which microphone the app must use (the chip beside it says the same).
    if (!S.rt.defmic) line += ', if your voice app uses ' + farEnd;
    line += also.length ? '. Also going out: ' + also.join(' and ') + '.' : '.';
  }
  if (!A.dead) setStatus(st, line, fix);
  // tell the server (and so the Firefox add-on) what is really in use
  const status = JSON.stringify({ mic: micOk ? A.micLabel : '', send: sending && A.audioOk ? A.sendLabel : '' });
  if (status !== A.lastStatus && !A.lostAt) { A.lastStatus = status; api('/api/status', JSON.parse(status)).catch(() => { A.lastStatus = null; }); }
}
function setStatus(state, text, fix) {
  const el = $('#statusLine');
  if (el.dataset.state !== state) el.dataset.state = state;
  if (el.textContent !== text) el.textContent = text;       // only when it changes, so a screen reader says it once
  $('#statusFix').hidden = !fix;
  const now = $('#helpNow');                                // the same sentence heads the "Not heard?" checklist
  now.parentNode.dataset.state = state; now.textContent = text;
}
// "Fix it" and "Fix my microphone": make TalkMix the Windows default microphone again.
function fixMic() {
  const say = msg => { toast(msg); $('#helpNote').textContent = msg; };
  if (!A.sendId || A.sendId === 'none' || !VIRTUAL.test(A.sendLabel || '')) return say('TalkMix is not sending into a virtual cable yet, so Windows has nothing to switch to. See "Devices & setup".');
  if (S.devices.autoMic === false) { patch('devices.autoMic', true); return say('Switched on "Make TalkMix the Windows default microphone while it is open".'); }
  api('/api/fix-mic').then(j => say(!j.wanted ? 'That did not work. In your voice app, pick the microphone "CABLE Output" yourself.'
    : j.already ? 'TalkMix already is the Windows default microphone, so that is not the cause. ' + ($('#dlgHelp').open ? 'Check steps 2 and 3 above.' : 'Press "Not heard?" for what else to check.')
      : 'Asked Windows to use TalkMix as the default microphone again.')).catch(e => say(e.message));
}
// What the browser reports for the way in (microphone) and the way out (mixing and output buffer).
// No number is shown unless the mix is really going out and the browser reports both parts of
// the way out. The microphone's own delay is added when the browser reports it; the small
// print says whether it was.
const DELAY_REST = ' The virtual cable and your voice app add their own on top.';
function delayInfo() {
  const c = A.ctx, na = why => ({ text: 'not available', note: why });
  if (!c || isNone(S.devices.mic)) return na('No microphone is chosen, so there is no voice to delay.');
  const track = A.micStream && A.micStream.getAudioTracks()[0];
  if (!track || track.readyState !== 'live') return na('Your microphone is not open.');
  if (!A.sendId || A.sendId === 'none') return na('TalkMix is not sending anywhere right now.');
  const pos = v => typeof v === 'number' && isFinite(v) && v > 0;
  if (!pos(c.baseLatency) || !pos(c.outputLatency)) return na('This browser does not report it.');
  const lat = track.getSettings ? track.getSettings().latency : NaN;
  const secs = c.baseLatency + c.outputLatency + (pos(lat) ? lat : 0);
  return {
    text: 'about ' + Math.round(secs * 1000) + ' ms (estimate)',
    note: (pos(lat) ? 'Counts your microphone and TalkMix\'s own mixing.' : 'Counts TalkMix\'s own mixing only: your microphone does not report its own delay.') + DELAY_REST,
  };
}
const delayText = () => delayInfo().text;
function showDelay() { const d = delayInfo(); $('#sDelay').textContent = d.text; $('#sDelayNote').textContent = d.note; }
function meters() {
  const buf = new Float32Array(1024);
  const level = an => { an.getFloatTimeDomainData(buf); let p = 0; for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > p) p = v; } return p; };
  const pct = p => p < 0.001 ? 0 : Math.max(0, Math.min(100, (20 * Math.log10(p) + 60) / 60 * 100));
  A.levels = () => ({ mic: level(A.anMic), send: level(A.anSend), mon: level(A.anMon), far: A.anFar ? level(A.anFar) : null });
  const els = [[$('#mMic'), A.anMic], [$('#mSend'), A.anSend], [$('#mMon'), A.anMon], [$('#mHelp'), A.anSend]];
  const far = $('#mFar');
  const tick = () => {
    if (A.dead) return;
    for (const [el, an] of els) el.style.width = pct(level(an)) + '%';
    if (A.anFar) far.style.width = pct(level(A.anFar)) + '%';
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- checking what the other side gets ----------
// Records five seconds of exactly what is being sent, then plays it back in your ears only.
async function hearTest() {
  const btns = [$('#hearBtn'), $('#helpHear')];          // the same button is also in "Not heard?"
  const show = (text, busy) => { for (const b of btns) { b.textContent = text; b.disabled = busy; } };
  if (A.hearing) return;
  A.hearing = true; show('Hear what they hear', true);
  const reset = () => { A.hearing = false; show('Hear what they hear', false); };
  try {
    const dest = A.ctx.createMediaStreamDestination();
    A.lim.connect(dest);
    const rec = new MediaRecorder(dest.stream), chunks = [];
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    rec.start();
    for (let s = 5; s > 0; s--) { show('Recording: talk or play a pad (' + s + ')', true); await sleep(1000); }
    rec.stop(); await stopped;
    A.lim.disconnect(dest);
    const buf = await A.monCtx.decodeAudioData(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer());
    const src = A.monCtx.createBufferSource(); src.buffer = buf;
    src.connect(A.monCtx.destination);          // your ears only: never back into the mix
    show('Playing it back…', true);
    src.onended = reset;
    src.start();
    A.lastHear = { seconds: buf.duration };
  } catch (e) { reset(); toast('The test could not run: ' + e.message); }
}
// While "Devices & setup" is open: listen on the far end of the cable, to show that sound arrives.
function closeFar() {
  if (A.farStream) { A.farStream.getTracks().forEach(t => t.stop()); A.farStream = null; }
  if (A.farSrc) { try { A.farSrc.disconnect(); } catch { } A.farSrc = null; }
  A.anFar = null;
  $('#mFar').style.width = '0';
}
async function openFar() {
  closeFar();
  const row = $('#farRow');
  const name = VIRTUAL.test(A.sendLabel || '') ? A.sendLabel.replace(/\binput\b/i, 'Output') : '';
  const dev = name && name !== A.sendLabel && named(A.inputs, name);
  row.hidden = !dev;
  if (!dev) return;
  $('#farName').textContent = dev.label;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (!$('#dlgSettings').open) { stream.getTracks().forEach(t => t.stop()); return; }
    A.farStream = stream;
    A.farSrc = A.ctx.createMediaStreamSource(stream);
    const an = A.ctx.createAnalyser(); an.fftSize = 1024;
    A.farSrc.connect(an);
    A.anFar = an;
  } catch { row.hidden = true; }
}

// ---------- phone remote (in "Devices & setup") ----------
// The server runs it; this only shows what the server says: the address, the pairing code, the
// same two as a square code for the phone's camera, and the phones that are paired.
const PHONE_HOW = 'On your phone, open the camera and point it at the square, or type the address and the code. Your phone must be on the same Wi-Fi as this PC.';
const PHONE_HOW_TYPED = 'On your phone, open the browser and type the address, then the code. Your phone must be on the same Wi-Fi as this PC.';
// Draws the square code. False when it could not be made (qr.js missing or failed): the
// address and the code are then shown as text only.
function drawQr(text) {
  const cv = $('#phoneQr');
  try {
    const q = window.TalkMixQR.make(text), n = q.size + 8;       // 4 light squares of margin on every side, or cameras do not find the code
    const dpr = window.devicePixelRatio || 1, m = Math.ceil(180 * dpr / n);      // whole screen pixels per square (sharp edges), at least 180 px across
    cv.width = cv.height = m * n;
    cv.style.width = cv.style.height = m * n / dpr + 'px';
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);     // always dark on white, whatever the window's colours
    g.fillStyle = '#000';
    q.rows.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + 4) * m, (y + 4) * m, m, m); }));
    cv.dataset.modules = q.size;
    return true;
  } catch (e) { console.warn('square code', e); return false; }
}
const PHONE_PAUSED = {
  wait: 'Someone typed wrong codes, so pairing is paused for a few minutes. To pair a phone now, press "New code".',
  stop: 'Wrong codes were typed again and again, so pairing is paused. To pair a phone, press "New code". If that was not you, someone on your Wi-Fi is guessing: switch the phone remote off.',
};
// "last used", so phones that are no longer in use (or are not yours) can be told from the one in your hand
function phoneUsed(t) {
  if (!t) return 'not used yet';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'last used today';
  return 'last used ' + d.toLocaleDateString(undefined, Object.assign({ day: 'numeric', month: 'short' }, d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }));
}
const phoneSig = { qr: '', qrOk: false, addrs: '', devices: '', show: false };      // what is on show, so nothing is built again without a change
function renderPhone() {
  const ph = S.phone, now = S.rt.phone;
  if (!ph || !now) return;
  const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  $('#phoneOn').checked = !!ph.on;
  $('#phoneBox').hidden = !ph.on;
  if (!ph.on) return;
  const live = !!now.url && !!now.code;
  set($('#phoneErr'), now.err || ''); $('#phoneErr').hidden = !now.err;
  $('#phoneWait').hidden = live || !!now.err;
  $('#phoneLive').hidden = !live;
  set($('#phonePaused'), PHONE_PAUSED[now.paused] || ''); $('#phonePaused').hidden = !PHONE_PAUSED[now.paused];
  const reveal = phoneSig.show && (live || !!now.err);
  if (live) {
    set($('#phoneUrl'), now.url); set($('#phoneCode'), now.code);
    const sig = now.url + '#' + now.code + ' ' + (window.devicePixelRatio || 1);
    if (sig !== phoneSig.qr) { phoneSig.qr = sig; phoneSig.qrOk = drawQr(now.url + '#' + now.code); }
    $('#phoneQr').hidden = !phoneSig.qrOk;
    set($('#phoneHow'), phoneSig.qrOk ? PHONE_HOW : PHONE_HOW_TYPED);
  } else phoneSig.qr = '';
  // "Network": only when this PC is on more than one home network
  const addrs = Array.isArray(now.addrs) ? now.addrs : [];
  $('#phoneAddrRow').hidden = addrs.length < 2;
  const asig = JSON.stringify([addrs, ph.addr]);
  if (asig !== phoneSig.addrs) {
    phoneSig.addrs = asig;
    const sel = $('#phoneAddr'); sel.textContent = '';
    sel.append(new Option(addrs.length ? 'Automatic (' + addrs[0].name + ')' : 'Automatic', ''));
    for (const a of addrs) sel.append(new Option(a.name + ' (' + a.addr + ')', a.addr));
    sel.value = addrs.some(a => a.addr === ph.addr) ? ph.addr : '';
  }
  const dsig = JSON.stringify(ph.devices);
  if (dsig !== phoneSig.devices) {
    phoneSig.devices = dsig;
    const ul = $('#phoneList'); ul.textContent = '';
    for (const d of ph.devices) {
      const li = document.createElement('li'); li.dataset.id = d.id;
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = d.name;
      const when = document.createElement('span'); when.className = 'when';
      when.textContent = 'paired ' + new Date(d.added).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + phoneUsed(d.used);
      const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'tiny'; rm.textContent = 'Remove'; rm.setAttribute('aria-label', 'Remove ' + d.name);
      li.append(nm, when, rm); ul.append(li);
    }
    if (!ph.devices.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'No phone is paired yet.'; ul.append(li); }
  }
  // Just switched on: the square, the code and what to do are taller than what is left of the dialog, so
  // they are brought into view, once (half a square is no use to a camera).
  if (reveal) { phoneSig.show = false; $('#phoneSec').scrollIntoView({ block: 'nearest' }); }
}
function wirePhone() {
  $('#phoneOn').onchange = e => { phoneSig.show = e.target.checked; patch('phone.on', e.target.checked); renderPhone(); };
  $('#phoneNewCode').onclick = () => api('/api/phone/new-code').catch(x => toast(x.message));
  $('#phoneAddr').onchange = e => patch('phone.addr', e.target.value);
  // "Remove": that phone's buttons stop working at once; it can be paired again with a new code
  $('#phoneList').addEventListener('click', e => {
    const li = e.target.closest('li');
    if (li && li.dataset.id && e.target.closest('button')) api('/api/phone/remove', { id: li.dataset.id }).catch(x => toast(x.message));
  });
}

// ---------- hotkey capture ----------
const NUMPAD_VK = { NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111 };
// Which keys may be a hotkey. The same two lines as in server.js (explained there), so the window never
// offers a key the server then refuses.
const typingKey = vk => (vk >= 48 && vk <= 90) || vk === 32 || vk === 13 || vk === 8 || vk === 9 || (vk >= 186 && vk <= 226) || (vk >= 33 && vk <= 46) || vk === 20 || vk === 144 || vk === 93;
const neverKey = vk => vk === 1 || vk === 2 || (vk >= 4 && vk <= 6) || vk === 27 || (vk >= 16 && vk <= 18) || vk === 91 || vk === 92 || (vk >= 160 && vk <= 165);
let capture = null;                 // the one capture in progress, if any
function cancelCapture() {
  if (!capture) return;
  const c = capture; capture = null;
  c.cleanup(); c.done(undefined);
}
function captureHotkey(btn, done) {
  cancelCapture();
  btn.classList.add('listening'); btn.textContent = 'Press the keys…';
  const onKey = e => {
    e.preventDefault(); e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return;      // AltGraph: the right Alt key of many keyboards, it only goes with another key
    capture = null; cleanup();
    if (e.key === 'Escape') return done(undefined);
    const mods = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.shiftKey ? 4 : 0) | (e.metaKey ? 8 : 0);
    // The numpad reports arrows and Home/End while NumLock is off: register the number key itself.
    const np = /^Numpad(\d)$/.exec(e.code);
    const vk = np ? 96 + +np[1] : NUMPAD_VK[e.code] || e.keyCode;
    if (!(vk > 0 && vk < 256) || neverKey(vk)) { toast('That key cannot be used as a hotkey. Pick another key.'); return done(undefined); }
    if (typingKey(vk) && !(mods & 0b1011)) { toast('That key is used for typing or moving around. Add Ctrl or Alt, or use a numpad or F key.'); return done(undefined); }
    if (np && !e.getModifierState('NumLock')) toast('Numpad hotkeys only work while NumLock is on.');
    const name = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.code.startsWith('Numpad') ? 'Num ' + e.code.slice(6) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const label = [(mods & 2) && 'Ctrl', (mods & 1) && 'Alt', (mods & 4) && 'Shift', (mods & 8) && 'Win', name].filter(Boolean).join('+');
    done({ mods, vk, label });
  };
  const cleanup = () => { window.removeEventListener('keydown', onKey, true); btn.removeEventListener('blur', cancelCapture); btn.classList.remove('listening'); };
  window.addEventListener('keydown', onKey, true);
  btn.addEventListener('blur', cancelCapture);
  capture = { cleanup, done };
}

// ---------- starter sounds ----------
// The sounds and songs that come with TalkMix. A button for them is offered where a list is empty, and it is
// always under "Devices & setup". One press adds the ones that are not in the deck, sounds and songs together;
// one that is there is never added a second time.
function starterOffer() {
  const line = document.createElement('span'); line.className = 'starteroffer';
  const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost starterBtn'; b.textContent = 'Add the starter sounds';
  line.append('TalkMix comes with a few sounds and songs to try.', b);
  return line;
}
let starterBusy = false;
async function addStarter() {
  if (starterBusy) return;          // a second press while the first is still at work adds nothing
  starterBusy = true;
  const from = document.activeElement;
  const say = (msg, stay) => { toast(msg, stay); $('#starterNote').textContent = msg; };
  // On a slow PC the sounds can take a while to make: the message stays until the answer is there, and the
  // buttons are marked as busy for a screen reader.
  const busy = on => { for (const b of document.querySelectorAll('.starterBtn')) { if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy'); } };
  say('Adding the starter sounds…', true);
  busy(true);
  try {
    const j = await api('/api/starter');
    const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
    const parts = [];
    if (j.pads) parts.push(count(j.pads, 'sound', 'sounds'));
    if (j.music) parts.push(count(j.music, 'song', 'songs'));
    if (j.pads && $('#padSearch').value) { $('#padSearch').value = ''; filterPads(); }      // or the new pads could be filtered out of sight
    if (j.music) setFold('music', false);      // show where the songs went
    say(parts.length ? 'Added ' + parts.join(' and ') + '.' : 'The starter sounds are all here already.');
    // A button pressed in an empty list goes away with that list. The keyboard then goes on at the first pad,
    // unless something else was picked meanwhile.
    if (parts.length && from instanceof Element && from.matches('.starterBtn') && from.closest('.empty')) {
      const gone = () => !from.isConnected || !!from.closest('[hidden]');
      for (let i = 0; i < 40 && !gone(); i++) await sleep(50);      // the new sounds arrive with the server's next news
      if (gone() && (document.activeElement === document.body || document.activeElement === from)) ($('#padGrid .pad') || $('#padAdd')).focus();
    }
  } catch (e) { say(e.message); }
  busy(false);
  starterBusy = false;
}
function wireStarter() {
  $('#musicNone').append('No songs yet.', starterOffer());
  document.addEventListener('click', e => { if (e.target instanceof Element && e.target.closest('.starterBtn')) addStarter(); });
}

// ---------- uploads ----------
async function upload(files, kind) {
  if (kind === 'music' && files.length) setFold('music', false);      // show where the songs go
  if (kind !== 'music' && files.length && $('#padSearch').value) { $('#padSearch').value = ''; filterPads(); }      // or the new pad could be filtered out of sight
  let ok = 0;
  for (const f of files) {
    toast(`Adding ${f.name}…`);
    try {
      const r = await fetch(`/api/upload?kind=${kind}&name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Upload failed');
      ok++;
    } catch (e) { toast(f.name + ': ' + e.message); await sleep(1500); }
  }
  if (ok) toast(`Added ${ok} ${kind === 'music' ? (ok === 1 ? 'song' : 'songs') : (ok === 1 ? 'pad' : 'pads')}.`);
}
let pickKind = 'pads';
const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const isOurs = e => !!e.dataTransfer && [...e.dataTransfer.types].includes(DRAG);
function wireUploads() {
  const fp = $('#filePick');
  $('#padAdd').onclick = () => { pickKind = 'pads'; fp.click(); };
  $('#musicAdd').onclick = () => { pickKind = 'music'; fp.click(); };
  fp.onchange = () => { upload([...fp.files], pickKind); fp.value = ''; };
  for (const [sel, kind] of [['#pads', 'pads'], ['#musicCard', 'music']]) {
    const card = $(sel);
    card.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); card.classList.add('drop'); });
    card.addEventListener('dragleave', () => card.classList.remove('drop'));
    card.addEventListener('drop', e => { card.classList.remove('drop'); if (!hasFiles(e)) return; e.preventDefault(); upload([...e.dataTransfer.files], kind); });
  }
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
}
// Drag a pad onto another pad, or a song onto another song, to put it in that place.
// "off" (optional) says when moving is not allowed right now.
function wireReorder(container, kind, itemSel, off) {
  const clear = () => { for (const x of $$('.over', container)) x.classList.remove('over'); };
  container.addEventListener('dragstart', e => {
    const el = e.target.closest && e.target.closest(itemSel);
    if (!el || (off && off())) return;
    e.dataTransfer.setData(DRAG, JSON.stringify({ kind, id: el.dataset.id }));
    e.dataTransfer.effectAllowed = 'move';
  });
  container.addEventListener('dragover', e => {
    if (!isOurs(e)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    clear();
    const el = e.target.closest(itemSel); if (el) el.classList.add('over');
  });
  container.addEventListener('dragleave', e => { if (!container.contains(e.relatedTarget)) clear(); });
  container.addEventListener('dragend', clear);
  container.addEventListener('drop', e => {
    if (!isOurs(e)) return;
    e.preventDefault(); clear();
    let d; try { d = JSON.parse(e.dataTransfer.getData(DRAG)); } catch { return; }
    const el = e.target.closest(itemSel);
    if (!el || d.kind !== kind || d.id === el.dataset.id || (off && off())) return;
    const to = S[kind].items.findIndex(x => x.id === el.dataset.id);      // it takes the place of the one it is dropped on
    if (to >= 0) api('/api/move', { kind, id: d.id, to }).catch(x => toast(x.message));
  });
}

// ---------- controls ----------
function wire() {
  for (const el of $$('input[type=range][data-path]')) {
    el.addEventListener('input', () => { el.nextElementSibling.textContent = el.value + '%'; patch(el.dataset.path, el.value / 100); });
  }
  $('#micMute').onclick = $('#muteBtn').onclick = () => patch('mic.muted', !S.mic.muted);
  $('#tapOn').onchange = e => { patch('tap.on', e.target.checked); syncTap(); render(); };
  $('#padStop').onclick = stopAll;
  $('#hearBtn').onclick = hearTest;
  // Escape empties the search first; with nothing typed it stops all sounds. "/" or Ctrl+F go to the search.
  const search = $('#padSearch');
  window.addEventListener('keydown', e => {
    if ($('dialog[open]')) return;
    const t = e.target, key = e.key || '';
    const typing = t !== search && !!t.matches && t.matches('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable]');
    if (key === 'Escape') {
      const filtering = padWords().length > 0;      // spaces alone filter nothing
      if (search.value) { search.value = ''; filterPads(); }
      if (filtering) e.preventDefault(); else stopAll();
    }
    else if (!typing && ((key === '/' && t !== search && !e.ctrlKey && !e.altKey && !e.metaKey) || (key.toLowerCase() === 'f' && e.ctrlKey && !e.altKey && !e.shiftKey))) { e.preventDefault(); search.focus(); search.select(); }
  });
  search.addEventListener('input', filterPads);
  search.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = padWords().length ? $('#padGrid .pad:not([hidden])') : null;      // Enter plays the first sound found
    if (first) playPad(first.dataset.id);
  });
  $('#foldMixer').onclick = () => setFold('mixer', !isFolded('mixer'));
  $('#foldMusic').onclick = () => setFold('music', !isFolded('music'));
  $('#miniPlay').onclick = musicToggle;
  $('#statusFix').onclick = fixMic;
  $('#helpBtn').onclick = () => { $('#helpNote').textContent = ''; $('#dlgHelp').showModal(); };
  $('#helpFix').onclick = fixMic;
  $('#helpHear').onclick = hearTest;

  const grid = $('#padGrid');
  grid.addEventListener('click', e => {
    const pad = e.target.closest('.pad'); if (!pad) return;
    if (e.target.closest('.edit')) openPadDialog(pad.dataset.id); else playPad(pad.dataset.id);
  });
  grid.addEventListener('contextmenu', e => { const pad = e.target.closest('.pad'); if (pad) { e.preventDefault(); stopPad(pad.dataset.id); } });
  grid.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('pad')) { e.preventDefault(); playPad(e.target.dataset.id); } });
  wireReorder(grid, 'pads', '.pad', () => padWords().length > 0);

  const m = A.musicEl;
  $('#mPlay').onclick = musicToggle;
  $('#mNext').onclick = () => musicStep(1);
  $('#mPrev').onclick = () => { if (m.currentTime > 3) m.currentTime = 0; else musicStep(-1); };
  $('#mShuffle').onclick = () => { patch('music.shuffle', !S.music.shuffle); render(); };
  $('#mRepeat').onclick = () => { patch('music.repeat', !S.music.repeat); render(); };
  const seek = $('#mSeek');
  m.addEventListener('timeupdate', () => { if (!seek.matches(':active') && m.duration) seek.value = m.currentTime / m.duration * 1000; $('#mCur').textContent = fmt(m.currentTime); $('#mDur').textContent = fmt(m.duration); });
  seek.addEventListener('input', () => { if (m.duration) m.currentTime = seek.value / 1000 * m.duration; });
  m.addEventListener('ended', () => musicStep(1, true));
  m.addEventListener('play', renderMusic); m.addEventListener('pause', renderMusic);
  m.addEventListener('play', renderStatus); m.addEventListener('pause', renderStatus);      // the status line says when music is going out
  m.addEventListener('playing', () => { A.musicFails = 0; });
  // what is playing, for the phone remote (see nowSend): told when it changes, and every 15 seconds while a song is loaded
  for (const what of ['loadstart', 'emptied', 'durationchange', 'play', 'playing', 'pause', 'waiting', 'seeked', 'ended', 'error']) m.addEventListener(what, () => nowSoon());
  setInterval(() => { if (A.cur) nowSend(true); }, 15000);
  // a song that cannot be played (file moved, unknown format) must not stop the music: go on to the next
  m.addEventListener('error', () => {
    if (!A.cur) return;
    toast('That song could not be played. Its file may have been moved.');
    A.musicFails = (A.musicFails || 0) + 1;
    if (A.musicFails < S.music.items.length) musicStep(1, true);
  });
  const list = $('#trackList');
  list.addEventListener('dblclick', e => { const li = e.target.closest('li'); if (li && !e.target.closest('button')) playTrack(li.dataset.id); });
  list.addEventListener('click', e => {
    const li = e.target.closest('li'); if (!li || !e.target.closest('button')) return;
    const id = li.dataset.id;
    askRemove('music', id, () => { if (id === A.cur) { A.cur = null; m.pause(); m.removeAttribute('src'); m.load(); } });
  });
  wireReorder(list, 'music', 'li');

  // pad dialog
  const dlg = $('#dlgPad');
  let edit = null, copyTimer = null;
  window.openPadDialog = id => {
    const p = S.pads.items.find(x => x.id === id); if (!p) return;
    edit = { id, color: p.color, hotkey: p.hotkey };
    $('#pName').value = p.name; $('#pVol').value = Math.round((p.vol == null ? 1 : p.vol) * 100);
    $('#pHot').textContent = p.hotkey ? p.hotkey.label : 'None';
    clearTimeout(copyTimer); $('#pCopy').textContent = 'Copy';
    const sw = $('#pColors'); sw.textContent = '';
    for (const c of COLORS) {
      const b = document.createElement('button'); b.type = 'button'; b.style.setProperty('--c', c); b.setAttribute('aria-label', 'Colour ' + c); b.setAttribute('aria-pressed', c === p.color);
      b.onclick = () => { edit.color = c; for (const x of sw.children) x.setAttribute('aria-pressed', x === b); };
      sw.append(b);
    }
    dlg.showModal();
  };
  const savePad = () => { api('/api/pad', { id: edit.id, name: $('#pName').value, color: edit.color, vol: $('#pVol').value / 100, hotkey: edit.hotkey }).catch(x => toast(x.message)); dlg.close(); };
  $('#pHot').onclick = () => captureHotkey($('#pHot'), h => { if (h && dlg.open) edit.hotkey = h; $('#pHot').textContent = edit.hotkey ? edit.hotkey.label : 'None'; });
  $('#pHotClear').onclick = () => { cancelCapture(); edit.hotkey = null; $('#pHot').textContent = 'None'; };
  $('#pSave').onclick = savePad;
  $('#pCancel').onclick = () => dlg.close();
  dlg.querySelector('form').addEventListener('submit', e => { e.preventDefault(); savePad(); });      // Enter in the name field saves
  wireAskRemove();
  $('#pDelete').onclick = () => { cancelCapture(); askRemove('pads', edit.id, () => { stopPad(edit.id); dlg.close(); }); };      // "Keep it" leads back to this window, with what was typed still in it
  dlg.addEventListener('close', cancelCapture);
  // "Copy": what a button tool (Stream Deck, Macro Deck…) on this PC must send to play this pad.
  // The pad goes by the name in the box above, tidied the way the server tidies it on Save. If
  // another pad has the same name it goes by its id instead, because a name plays the first pad that has it.
  const tidyName = s => String(s || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Sound';
  const padCmdText = () => {
    const name = tidyName($('#pName').value), low = name.toLowerCase();
    const twin = S.pads.items.some(x => x.id !== edit.id && x.name.trim().toLowerCase() === low);
    return ['Address: http://127.0.0.1:' + location.port + '/api/cmd', 'Method: POST', 'Header: Content-Type: application/json',
      'Body: ' + JSON.stringify(twin ? { type: 'play', id: edit.id } : { type: 'play', name })].join('\n');
  };
  $('#pCopy').onclick = async () => {
    const text = padCmdText(), btn = $('#pCopy');
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch {      // the browser said no: the older way, through a text box that is selected and copied
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0';
      dlg.append(ta); ta.focus(); ta.select();
      try { ok = document.execCommand('copy'); } catch { }
      ta.remove(); btn.focus();
    }
    if (!ok) return toast('Could not copy. The steps are in the README, under "Control TalkMix from other tools".');
    btn.textContent = 'Copied';
    clearTimeout(copyTimer); copyTimer = setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  };

  // settings dialog
  const sd = $('#dlgSettings');
  // "extra" are [value, text] choices; "groups" are [heading or '', devices]
  const fill = (sel, extra, groups, cur) => {
    sel.textContent = '';
    for (const [v, t] of extra) sel.append(new Option(t, v));
    for (const [label, list] of groups) {
      if (!list.length) continue;
      let into = sel;
      if (label) { into = document.createElement('optgroup'); into.label = label; sel.append(into); }
      for (const d of list) into.append(new Option(d.label, d.deviceId));
    }
    sel.value = cur;
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
  };
  const curValue = (saved, list) => !saved ? '' : saved.id === 'none' ? 'none' : (pick(list, saved) || { deviceId: '' }).deviceId;
  $('#btnSettings').onclick = async () => {
    await refreshDevices().catch(() => { });
    const auto = chooseSend();
    const mics = A.inputs.filter(d => !VIRTUAL.test(d.label));
    const virt = A.outputs.filter(d => VIRTUAL.test(d.label)), plain = A.outputs.filter(d => !VIRTUAL.test(d.label));
    fill($('#sMic'), [['', 'Automatic (the Windows default microphone)'], ['none', 'No microphone (pads, music and program sound only)']], [['', mics]], curValue(S.devices.mic, mics));
    fill($('#sSend'), [['', 'Automatic' + (!S.devices.send && auto ? ' (' + auto.label + ')' : ' (the virtual cable)')], ['none', 'Nowhere (off)']],
      [['Virtual microphones', virt], ['Ordinary speakers: other people will NOT hear these', plain]], curValue(S.devices.send, A.outputs));
    fill($('#sMon'), [['', 'Windows default' + (A.defaultOut ? ' (' + A.defaultOut + ')' : '')]],
      [['', plain], ['Virtual microphones: not for listening', virt]], curValue(S.devices.mon, A.outputs));
    $('#sNs').checked = S.mic.ns;
    showDelay();
    $('#sAuto').checked = S.devices.autoMic !== false;
    const app = $('#sApp'); if (![...app.options].some(o => o.value === S.tap.app)) app.append(new Option(S.tap.app, S.tap.app)); app.value = S.tap.app;
    $('#sHot').textContent = S.hotkeys.stopAll ? S.hotkeys.stopAll.label : 'None';
    $('#starterNote').textContent = '';
    sd.showModal();
    openFar();
  };
  sd.addEventListener('close', () => { cancelCapture(); closeFar(); });
  const devPatch = async (path, sel) => {
    const o = sel.selectedOptions[0];
    if (path === 'devices.mic') A.autoMicId = null;
    patch(path, sel.value === '' ? null : { id: sel.value, label: o.textContent });
    await route();
    showDelay();
    if (sd.open) openFar();
  };
  $('#sMic').onchange = e => devPatch('devices.mic', e.target);
  $('#sSend').onchange = e => devPatch('devices.send', e.target);
  $('#sMon').onchange = e => devPatch('devices.mon', e.target);
  $('#sNs').onchange = e => { patch('mic.ns', e.target.checked); route().then(showDelay); };
  $('#sAuto').onchange = e => patch('devices.autoMic', e.target.checked);
  $('#sApp').onchange = e => { patch('tap.app', e.target.value); syncTap(); render(); };
  $('#sHot').onclick = () => captureHotkey($('#sHot'), h => { if (h && sd.open) patch('hotkeys.stopAll', h); $('#sHot').textContent = S.hotkeys.stopAll ? S.hotkeys.stopAll.label : 'None'; });
  $('#sHotClear').onclick = () => { cancelCapture(); patch('hotkeys.stopAll', null); $('#sHot').textContent = 'None'; };
  wirePhone();
  wireStarter();
  wireUploads();
}
function onCmd(c) {
  if (c.type === 'play') playPad(c.id);
  else if (c.type === 'stopPad') stopPad(c.id);
  else if (c.type === 'stopAll') stopAll();
  else if (c.type === 'music') {
    // an action this window does not know does nothing (it must never be taken for "previous")
    if (c.action === 'toggle') musicToggle();
    else if (c.action === 'next') musicStep(1);
    else if (c.action === 'prev') musicStep(-1);
    else if (c.action === 'play' && typeof c.id === 'string') playTrack(c.id);      // that song, from its start; an id that is not a song (any more) does nothing
  }
}

// ---------- start-up, and the link to the server ----------
async function boot() {
  await buildGraph();
  wire();
  applyAudio(); render(); meters();
  await initDevices();
  syncTap();
  // for the tests only (test/e2e.js and others drive the window through this); TalkMix itself never uses it
  window.__tm = { A, state: () => S, playPad, stopAll, playTrack, patch, route, renderStatus, renderPhone, delayText, now: NOW };
}
function shutDownMixer() {
  A.dead = true;
  A.tapGen++; if (A.tapAbort) A.tapAbort.abort();
  stopAll(); dropMic(); closeFar();
  try { A.musicEl.pause(); } catch { }
  try { A.ctx.close(); A.monCtx.close(); } catch { }
}
// The server decides who is the mixer. The audio is only built once it has accepted this
// window: if another mixer is already connected (another browser, another profile) it
// answers "dup" and this page waits, asking again every couple of seconds.
let phase = 0;        // 0 = not accepted yet, 1 = starting up, 2 = running
// The server answers, but does not take this page for TalkMix's own window. It tells its window by a cookie
// it hands out when the page is opened; a browser or privacy tool that throws cookies away leaves this page
// a stranger. Say so, instead of "Starting..." for ever. (A cut-down answer, without "app", is what a stranger gets.)
const REFUSED_MSG = 'This window cannot connect to TalkMix. Close it and start TalkMix again. If it stays like this, your browser is blocking cookies for this page.';
function checkRefused() {
  fetch('/api/state', { cache: 'no-store' }).then(r => r.json()).then(j => {
    if (A.dead || (j && j.app === 'talkmix')) return;
    A.refused = true; $('#dupOverlay').hidden = true;
    setStatus('bad', REFUSED_MSG);
  }).catch(() => { });
}
function connectEvents() {
  const es = A.es = new EventSource('/api/events?role=engine&id=' + ENGINE_ID);
  // The window's key: a new one with every connection, sent ahead of everything else. What was refused for
  // want of it (the report of the devices in use) is sent again.
  es.addEventListener('key', e => { A.key = JSON.parse(e.data).key; A.lastStatus = null; NOW.sent = null; if (phase === 2) { renderStatus(); nowSoon(); } });
  es.addEventListener('state', e => {
    const s = JSON.parse(e.data);
    A.lostAt = 0; A.refused = false;
    if (phase === 2) return onState(s);
    S = s;
    renderFolds();          // Music opens here if it has songs and was never folded by hand
    if (phase === 1) return;
    phase = 1; $('#dupOverlay').hidden = true; setStatus('bad', 'Starting…');
    boot().then(() => {
      phase = 2; onState(S);
      const n = S.rt.keysDropped;
      if (n) toast((n === 1 ? 'One hotkey was' : n + ' hotkeys were') + ' removed: the key is needed for typing. Set ' + (n === 1 ? 'it' : 'them') + ' again with Ctrl or Alt added.');
    }).catch(x => { console.error(x); toast('TalkMix could not start: ' + x.message); });
  });
  es.addEventListener('cmd', e => { if (phase === 2) onCmd(JSON.parse(e.data)); });
  es.addEventListener('note', e => { const t = JSON.parse(e.data).text; if (typeof t === 'string' && t) toast(t); });
  es.addEventListener('dup', () => {
    $('#dupOverlay').hidden = false; setStatus('bad', 'TalkMix is already open in another window. Use that one.');
    if (phase !== 0) { es.close(); shutDownMixer(); }      // another mixer took over while this one was cut off
  });
  es.onopen = () => { A.lostAt = 0; A.lastStatus = null; renderStatus(); };
  es.onerror = () => {
    if (A.dead) return;
    if (!A.lostAt) A.lostAt = Date.now();
    setTimeout(renderStatus, 5200);
    if (es.readyState === 2) {     // it gave up: start over
      checkRefused();
      setTimeout(() => { if (!A.dead && A.es === es) connectEvents(); }, 2000);
    }
  };
}

// One mixer per PC: a second window would double every sound. A second window in the same
// browser waits its turn here and takes over when the first one goes away.
let started = false;
// TalkMix never runs inside a frame on another page: its buttons could be covered up and clicked through.
// (The server also tells browsers not to show it in a frame; this is for a browser that does not listen.)
const FRAMED = window.top !== window.self;
if (FRAMED) document.documentElement.hidden = true;
renderFolds();          // folds as they were left, before anything else is known
const waitNote = setTimeout(() => { if (!started && !FRAMED) { $('#dupOverlay').hidden = false; setStatus('bad', 'TalkMix is already open in another window. Use that one.'); } }, 500);
if (!FRAMED) navigator.locks.request('talkmix-engine', () => {
  started = true; clearTimeout(waitNote); $('#dupOverlay').hidden = true; setStatus('bad', 'Starting…');
  connectEvents();
  return new Promise(() => { });
});
