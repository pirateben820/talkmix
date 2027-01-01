'use strict';
// The starter set: the sounds and songs a new TalkMix begins with (the "starter" folder), how they get into the
// deck (once, at a first start, and again with "Add the starter sounds"), and who may ask for them.
//   node test\starter-test.js
// Its own port (38991), throwaway data folders, no window. Nothing is played: the sounds are only made as bytes,
// written to files and checked by numbers. The last part opens TalkMix's page in a hidden, muted browser (Edge or
// Brave) and presses the new button there; without such a browser that part is skipped and the test says so.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const util = require('./util');

const PORT = 38991, PPORT = 38992;
const ROOT = path.join(__dirname, '..'), SERVER = path.join(ROOT, 'server.js');
const starter = require(path.join(ROOT, 'starter'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-starter-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await sleep(50); } return -1; };
const J = x => JSON.stringify(x);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + String(detail).slice(0, 300) + ']' : '')); };

// ---- requests ----
function request(method, p, opt) {
  opt = opt || {};
  return new Promise(resolve => {
    let done = false;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { q.destroy(); } catch { } resolve(r); };
    const q = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({}, opt.headers), agent: false }, res => {
      const chunks = [];
      const out = () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { } finish({ status: res.statusCode, text, json }); };
      res.on('data', c => chunks.push(c)); res.on('end', out); res.on('error', out);
    });
    q.on('error', () => finish({ status: 0, text: '', json: null }));
    const timer = setTimeout(() => finish({ status: 0, text: '', json: null }), opt.wait || 60000);
    q.end(opt.body);
  });
}
const get = (p, headers) => request('GET', p, { headers, wait: 5000 });
const post = (p, obj, headers) => request('POST', p, { body: J(obj || {}), headers: Object.assign({ 'Content-Type': 'application/json' }, headers) });
const state = async () => (await get('/api/state')).json;       // as a program on this PC sees it: everything
const press = headers => post('/api/starter', {}, headers);     // what "Add the starter sounds" sends

// ---- servers: one at a time, each on a data folder of its own choice ----
let server = null;
async function start(dir, env, nodeWords) {
  const e = Object.assign({}, process.env, { TALKMIX_PORT: String(PORT), TALKMIX_PHONE_PORT: String(PPORT), TALKMIX_PHONE_HOST: '127.0.0.1', TALKMIX_DATA: dir,
    TALKMIX_NO_WINDOW: '1', TALKMIX_KEEP_ALIVE: '1', TALKMIX_NO_DEFMIC: '1', TALKMIX_HELPER: path.join(tmp, 'no-helper-here.exe'), APPDATA: tmp });      // no helper, no window, nothing of this PC in reach
  delete e.TALKMIX_NO_STARTER;      // a first start as a new user has it, unless the test says otherwise
  Object.assign(e, env);
  const s = server = spawn(process.execPath, [...(nodeWords || []), SERVER], { env: e, stdio: util.OWN_STDIO, windowsHide: true });
  s.gone = false; s.on('exit', () => { s.gone = true; });
  if (!(await util.ownPort(s, PORT))) throw new Error(util.portBusy(PORT));
  if (await until(async () => (await get('/api/state')).status === 200, 8000) < 0) throw new Error('the test server did not start');
}
// Ends the server once what it holds is on disk (ending it by force would lose a save that is still waiting).
async function stop(dir, saved) {
  const s = server;
  if (!s) return;
  if (saved !== false) {
    const want = await state();
    if (want) await until(() => { try { const d = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); return J([d.pads.items, d.music.items]) === J([want.pads.items, want.music.items]); } catch { return false; } }, 4000);
  }
  try { s.kill(); } catch { }
  await until(() => s.gone, 5000);
  await until(async () => !(await util.listening(PORT)), 5000);
  server = null;
}
const libFiles = dir => { try { return fs.readdirSync(path.join(dir, 'library')).sort(); } catch { return []; } };
const inLibrary = (dir, file) => path.dirname(path.resolve(file)).toLowerCase() === path.join(dir, 'library').toLowerCase();

// ---- a .wav file, read by numbers ----
function readWav(buf) {
  const word = (at, text) => buf.toString('latin1', at, at + 4) === text;
  if (buf.length < 46 || !word(0, 'RIFF') || !word(8, 'WAVE') || !word(12, 'fmt ') || !word(36, 'data')) return null;
  const w = { format: buf.readUInt16LE(20), channels: buf.readUInt16LE(22), rate: buf.readUInt32LE(24), bits: buf.readUInt16LE(34), dataLen: buf.readUInt32LE(40) };
  w.whole = buf.readUInt32LE(4) === buf.length - 8 && buf.readUInt32LE(16) === 16 && w.format === 1 && w.bits === 16 && buf.readUInt16LE(32) === w.channels * 2 &&
    buf.readUInt32LE(28) === w.rate * w.channels * 2 && w.dataLen === buf.length - 44 && w.channels > 0 && w.dataLen % (w.channels * 2) === 0;
  if (!w.whole) return w;
  const n = w.dataLen / 2, per = w.rate * w.channels * 5;      // per = the samples in five seconds
  let peak = 0, sum = 0, dc = 0, block = 0, quiet = 1;
  for (let i = 0; i < n; i++) {
    const v = buf.readInt16LE(44 + i * 2) / 32768;
    if (v > peak) peak = v; else if (-v > peak) peak = -v;
    sum += v * v; dc += v; block += v * v;
    if ((i + 1) % per === 0) { quiet = Math.min(quiet, Math.sqrt(block / per)); block = 0; }      // the quietest whole five seconds
  }
  w.seconds = n / w.channels / w.rate; w.peak = peak; w.rms = Math.sqrt(sum / n); w.dc = Math.abs(dc / n); w.quiet = quiet;
  w.edge = Math.max(...[0, 1, n - 2, n - 1].map(i => Math.abs(buf.readInt16LE(44 + i * 2) / 32768)));      // the very first and last samples: no click
  const last = Math.min(n, Math.round(w.rate / 2) * w.channels);      // the last half second
  let end = 0; for (let i = n - last; i < n; i++) { const v = buf.readInt16LE(44 + i * 2) / 32768; end += v * v; }
  w.end = Math.sqrt(end / last);
  return w;
}

// ---- the hidden browser (only for the last part) ----
function findBrowser() {
  const { ProgramFiles: a, 'ProgramFiles(x86)': b, LOCALAPPDATA: l } = process.env;
  const c = [];
  for (const p of [b, a].filter(Boolean)) {
    c.push(path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) c.push(path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe')); } catch { }
  }
  if (l) c.push(path.join(l, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
  return c.find(x => fs.existsSync(x));
}
// No window (headless) and no sound out of the PC (--mute-audio), a made-up microphone, a throwaway profile inside tmp.
async function openPage(exe, url) {
  const profile = path.join(tmp, 'profile');
  spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--window-size=1180,820', url], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    await sleep(250);
    try {
      const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(profile)}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej));
      const pg = list.find(t => t.type === 'page' && t.url.startsWith(url));
      if (pg) wsUrl = pg.webSocketDebuggerUrl;
    } catch { }
  }
  if (!wsUrl) throw new Error('the hidden browser did not start');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('could not reach the hidden browser')); });
  let seq = 0; const waiters = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data), w = m.id && waiters.get(m.id); if (w) { waiters.delete(m.id); clearTimeout(w.timer); w.ok(m); } };
  const cdp = (method, params) => new Promise((ok, bad) => {
    const id = ++seq, timer = setTimeout(() => { waiters.delete(id); bad(new Error('the hidden browser did not answer: ' + method)); }, 30000);
    waiters.set(id, { ok, timer });
    try { ws.send(J({ id, method, params })); } catch (e) { clearTimeout(timer); waiters.delete(id); bad(e); }
  });
  const ev = async (expr, asUser) => {
    const m = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: !!asUser });
    if (!m.result || m.result.exceptionDetails) throw new Error(J(m.result ? m.result.exceptionDetails.exception : m.error));
    return m.result.result.value;
  };
  return { ev, cdp, close: () => { try { ws.close(); } catch { } } };
}

(async () => {
  let browser = false;
  try {
    if (await util.listening(PORT)) { console.log(`Port ${PORT} is in use. Close what uses it, then run this again.`); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } process.exit(1); }

    // ================= the sounds themselves =================
    const LIST = starter.list(), PADS = LIST.filter(e => e.kind === 'pads'), SONGS = LIST.filter(e => e.kind === 'music');
    const sounds = require(path.join(ROOT, 'starter', 'sounds.js')), songs = require(path.join(ROOT, 'starter', 'songs.js'));
    const keys = LIST.map(e => e.key);
    check('list(): the sounds for the pads first, then the songs, in the order of sounds.js and songs.js; every key is short and plain and there once; pads have a colour, songs have none',
      PADS.length > 0 && SONGS.length > 0 && J(keys) === J([...sounds.map(s => s.key), ...songs.map(s => s.key)]) && J(LIST.map(e => e.kind)) === J([...PADS.map(() => 'pads'), ...SONGS.map(() => 'music')]) &&
      new Set(keys).size === keys.length && keys.every(k => /^[a-z0-9-]{1,40}$/.test(k)) && LIST.every(e => typeof e.name === 'string' && e.name.trim() === e.name && e.name.length > 0 && e.name.length <= 24) &&
      PADS.every(e => /^#[0-9a-f]{6}$/.test(e.color) && J(Object.keys(e).sort()) === '["color","key","kind","name"]') && SONGS.every(e => J(Object.keys(e).sort()) === '["key","kind","name"]') &&
      J(PADS.map(e => [e.name, e.color])) === J(sounds.map(s => [s.name, s.color])) && J(SONGS.map(e => e.name)) === J(songs.map(s => s.name)),
      PADS.length + ' sounds, ' + SONGS.length + ' songs: ' + LIST.map(e => e.name).join(', '));

    const t0 = Date.now();
    const made = new Map(LIST.map(e => [e.key, starter.make(e.key)]));
    const tookMs = Date.now() - t0;
    const info = new Map(LIST.map(e => [e.key, readWav(made.get(e.key))]));
    const line = e => { const w = info.get(e.key); return !w ? e.key + ' no wav' : !w.whole ? e.key + ' broken' : `${e.key} ${w.channels}ch ${w.rate}Hz ${w.seconds.toFixed(2)}s peak ${w.peak.toFixed(3)} rms ${w.rms.toFixed(3)}`; };
    const want = e => e.kind === 'pads' ? { channels: 1, rate: 44100, min: 0.2, max: 5 } : { channels: 2, rate: 32000, min: 20, max: 180 };
    const formatBad = LIST.filter(e => { const w = info.get(e.key), x = want(e); return !Buffer.isBuffer(made.get(e.key)) || !w || !w.whole || w.channels !== x.channels || w.rate !== x.rate; });
    check('every starter sound is a whole .wav file (16-bit, not packed): the sounds for the pads in mono at 44100 Hz, the songs in stereo at 32000 Hz', formatBad.length === 0, formatBad.length ? 'wrong: ' + formatBad.map(line).join('; ') : PADS.map(line).join('; '));
    const lengthBad = LIST.filter(e => { const w = info.get(e.key), x = want(e); return !w || !w.whole || !(w.seconds >= x.min && w.seconds <= x.max); });
    const total = [...made.values()].reduce((n, b) => n + b.length, 0);
    check('lengths are sane: a pad sound lasts 0.2 to 5 seconds, a song 20 seconds to 3 minutes, and the whole set stays under 32 MB', lengthBad.length === 0 && total < (32 << 20),
      (lengthBad.length ? 'wrong: ' + lengthBad.map(line).join('; ') + '; ' : '') + (total / 1048576).toFixed(1) + ' MB in all, made in ' + tookMs + ' ms');
    const loudBad = LIST.filter(e => { const w = info.get(e.key); return !w || !w.whole || !(w.peak < 0.9) || !(w.rms > 0.03) || !(w.dc < 0.01) || !(w.edge < 0.02) || (e.kind === 'music' && !(w.quiet > 0.02)); });
    check('levels: no sound reaches 0.9 of full scale, none is silent (and no song has five silent seconds), none sits off centre, and each starts and ends at zero', loudBad.length === 0,
      loudBad.length ? 'wrong: ' + loudBad.map(line).join('; ') : SONGS.map(line).join('; '));
    // the music player plays a song once and goes on to the next: a song must come to an end, not be cut off at full level
    const cutOff = SONGS.filter(e => { const w = info.get(e.key); return !w || !w.whole || !(w.end < w.rms / 20); });
    check('every song fades out at its end: its last half second is far quieter than the song (it is not cut off in the middle of the music)', cutOff.length === 0,
      SONGS.map(e => { const w = info.get(e.key); return e.key + ' ' + (w && w.whole ? 'last half second ' + w.end.toFixed(4) + ' against ' + w.rms.toFixed(3) : 'no wav'); }).join('; '));
    const again = LIST.filter(e => sha(starter.make(e.key)) !== sha(made.get(e.key)));
    let unknown = ''; try { starter.make('no-such-sound'); unknown = 'made something'; } catch (e) { unknown = 'refused'; }
    const direct = [...sounds, ...songs].filter(s => sha(s.make()) !== sha(made.get(s.key)));
    check('made twice, every sound comes out byte for byte the same; make() gives what sounds.js and songs.js give, and refuses a key that is not on the list', again.length === 0 && direct.length === 0 && unknown === 'refused',
      (again.length ? 'differ: ' + again.map(e => e.key).join() : 'all the same') + ', unknown key ' + unknown);

    // what a deck holds, reduced to what must match the list
    const deckOf = s => [s.pads.items.map(x => [x.starter, x.name, x.color]), s.music.items.map(x => [x.starter, x.name])];
    const WHOLE = J([PADS.map(e => [e.key, e.name, e.color]), SONGS.map(e => [e.key, e.name])]);
    const rightBytes = (dir, s) => [...s.pads.items, ...s.music.items].filter(x => !x.starter || !inLibrary(dir, x.file) || !/\.wav$/.test(x.file) || !fs.existsSync(x.file) || sha(fs.readFileSync(x.file)) !== sha(made.get(x.starter)));

    // ================= a first start =================
    const A = path.join(tmp, 'first');
    await start(A);
    const waited = await until(async () => { const s = await state(); return !!s && s.pads.items.length + s.music.items.length >= LIST.length; }, 40000);
    let s = await state();
    check('a first start on an empty data folder adds exactly the starter set, unasked: every sound as a pad and every song in the music list, in order, with its name and colour',
      waited >= 0 && J(deckOf(s)) === WHOLE && s.pads.items.every(x => x.vol === 1 && x.hotkey === null && /^[0-9a-f]{12}$/.test(x.id)) && new Set([...s.pads.items, ...s.music.items].map(x => x.id)).size === LIST.length,
      waited < 0 ? 'the sounds never came: ' + s.pads.items.length + ' pads, ' + s.music.items.length + ' songs' : 'there after ' + waited + ' ms');
    let bad = rightBytes(A, s);
    const savedAtOnce = (() => { try { const d = JSON.parse(fs.readFileSync(path.join(A, 'state.json'), 'utf8')); return J(deckOf(d)) === WHOLE; } catch { return false; } })();
    check('their files are in the library folder, one each and no other, and hold byte for byte what make() gives; the settings are saved at once', bad.length === 0 && libFiles(A).length === LIST.length && savedAtOnce,
      bad.length ? 'wrong: ' + bad.map(x => x.name).join() : libFiles(A).length + ' files, settings ' + (savedAtOnce ? 'saved' : 'NOT saved'));
    const idsBefore = J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]);
    let r = await press();
    s = await state();
    check('"Add the starter sounds" with all of them there: the answer says nothing was added, and nothing was', r.status === 200 && J(r.json) === '{"ok":true,"pads":0,"music":0}' && J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]) === idsBefore && libFiles(A).length === LIST.length, r.status + ' ' + r.text);

    // ================= removing, and getting them back =================
    const gonePad = s.pads.items[1], others = s.pads.items.filter(x => x !== gonePad).map(x => x.id);
    r = await post('/api/remove', { kind: 'pads', id: gonePad.id });
    const fileGone = await until(() => !fs.existsSync(gonePad.file), 3000);
    const afterRemove = await state();
    const r2 = await press();
    s = await state();
    const back = s.pads.items[s.pads.items.length - 1];
    check('removing a starter sound removes its file, like any sound; the button then brings back exactly that one (as the last pad, a new file, the same name, colour and bytes) and touches no other',
      r.status === 200 && fileGone >= 0 && afterRemove.pads.items.length === PADS.length - 1 && libFiles(A).length === LIST.length && J(r2.json) === '{"ok":true,"pads":1,"music":0}' && s.pads.items.length === PADS.length &&
      back.starter === gonePad.starter && back.name === gonePad.name && back.color === gonePad.color && back.id !== gonePad.id && back.file !== gonePad.file && J(s.pads.items.slice(0, -1).map(x => x.id)) === J(others) &&
      rightBytes(A, s).length === 0 && s.music.items.length === SONGS.length, 'file ' + (fileGone >= 0 ? 'gone' : 'STILL THERE') + ', answer ' + r2.text + ', back: ' + (back && back.starter));
    await post('/api/remove', { kind: 'pads', id: s.pads.items[0].id }); await post('/api/remove', { kind: 'pads', id: s.pads.items[2].id }); await post('/api/remove', { kind: 'music', id: s.music.items[0].id });
    r = await press(); const r3 = await press();
    s = await state();
    const sorted = x => J([x[0].slice().sort(), x[1].slice().sort()]);
    check('two sounds and a song removed: one press brings back those three, a second press straight after adds nothing', J(r.json) === '{"ok":true,"pads":2,"music":1}' && J(r3.json) === '{"ok":true,"pads":0,"music":0}' &&
      sorted(deckOf(s).map(l => l.map(J))) === sorted(JSON.parse(WHOLE).map(l => l.map(J))) && rightBytes(A, s).length === 0 && await until(() => libFiles(A).length === LIST.length, 3000) >= 0, r.text + ' then ' + r3.text);
    for (const x of s.pads.items.slice(0, 3)) await post('/api/remove', { kind: 'pads', id: x.id });
    await post('/api/remove', { kind: 'music', id: s.music.items[0].id });
    const both = await Promise.all([press(), press(), press()]);
    s = await state();
    const sum = k => both.reduce((n, x) => n + (x.json ? x.json[k] : NaN), 0);
    check('three presses at the same moment: together they add the missing ones once, never a second copy', both.every(x => x.status === 200) && sum('pads') === 3 && sum('music') === 1 && s.pads.items.length === PADS.length && s.music.items.length === SONGS.length &&
      new Set(s.pads.items.map(x => x.starter)).size === PADS.length && new Set(s.music.items.map(x => x.starter)).size === SONGS.length && await until(() => libFiles(A).length === LIST.length, 3000) >= 0, both.map(x => x.text).join(' '));
    const renamed = s.pads.items[0];
    await post('/api/pad', { id: renamed.id, name: 'My own name for it', color: '#123456' });
    r = await press();
    s = await state();
    check('a starter sound that was renamed and recoloured is still that sound: it is not added again', J(r.json) === '{"ok":true,"pads":0,"music":0}' && s.pads.items.length === PADS.length && s.pads.items[0].name === 'My own name for it' && s.pads.items[0].color === '#123456' && s.pads.items[0].starter === renamed.starter, r.text);

    // ================= a starter sound whose file is gone =================
    const lostPad = s.pads.items[0], lostSong = s.music.items[s.music.items.length - 1];      // the pad is the one that was renamed and recoloured
    await post('/api/pad', { id: lostPad.id, hotkey: { mods: 2, vk: 121, label: 'Ctrl+F10' } });
    const orderWas = J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]);
    fs.unlinkSync(lostPad.file); fs.unlinkSync(lostSong.file);      // deleted by hand, behind TalkMix's back
    r = await press(); const r5 = await press();
    s = await state();
    const padNow = s.pads.items[0], songNow = s.music.items[s.music.items.length - 1];
    check('a starter pad and a starter song whose files were deleted by hand: the button gives each its sound back (a new file, the same bytes) and leaves the pad as it was (its place, name, colour and hotkey); a second press adds nothing',
      J(r.json) === '{"ok":true,"pads":1,"music":1}' && J(r5.json) === '{"ok":true,"pads":0,"music":0}' && J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]) === orderWas &&
      padNow.name === 'My own name for it' && padNow.color === '#123456' && !!padNow.hotkey && padNow.hotkey.label === 'Ctrl+F10' && padNow.starter === lostPad.starter && padNow.file !== lostPad.file && songNow.file !== lostSong.file && songNow.name === lostSong.name &&
      rightBytes(A, s).length === 0 && libFiles(A).length === LIST.length && Array.isArray(s.missing) && s.missing.length === 0, r.text + ' then ' + r5.text + ', missing: ' + J(s.missing));
    await post('/api/pad', { id: lostPad.id, hotkey: null });

    // ================= who may ask =================
    // one is missing now, so a request that got through would add it
    const missing = s.pads.items[3];
    await post('/api/remove', { kind: 'pads', id: missing.id });
    const holds = async () => { const x = await state(); return x.pads.items.length === PADS.length - 1 && x.music.items.length === SONGS.length && !x.pads.items.some(p => p.starter === missing.starter); };
    const EXT = { Origin: 'moz-extension://11111111-2222-3333-4444-555555555555' };
    const ext = [await press(EXT), await press(Object.assign({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, EXT)),
      await press({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }), await press({ 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }),
      await request('OPTIONS', '/api/starter', { headers: Object.assign({ 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }, EXT) })];
    check('a browser add-on is refused (its Origin on the request; no Origin but the marks a browser puts on an add-on\'s request; its question beforehand): 403 each time, and nothing is added',
      ext.every(x => x.status === 403) && await holds(), ext.map(x => x.status).join(' '));
    const web = [await press({ Origin: 'https://example.com', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }), await press({ Origin: 'https://example.com' }),
      await press({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'empty' }), await press({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'empty' }),
      await press({ Origin: 'null' }), await request('POST', '/api/starter', { body: '{}', headers: { Host: 'example.com' } })];
    const form = [await request('POST', '/api/starter', { body: '{}', headers: { 'Content-Type': 'text/plain' } }), await request('POST', '/api/starter', { body: 'a=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }), await get('/api/starter')];
    check('a web page is refused (another site\'s Origin with "cross-site"; either mark alone; a name that only points here): 403 each time. What a web form can send, and a plain GET, add nothing either',
      web.every(x => x.status === 403) && form.every(x => x.status >= 400 && x.status < 500) && await holds(), web.map(x => x.status).join(' ') + ' | form and GET ' + form.map(x => x.status).join(' '));
    const page = await press({ Origin: `http://127.0.0.1:${PORT}`, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
    s = await state();
    check('TalkMix\'s own page (its own Origin, as its browser marks the request) is let through and gets the missing one back', page.status === 200 && J(page.json) === '{"ok":true,"pads":1,"music":0}' && s.pads.items.length === PADS.length && s.pads.items.some(p => p.starter === missing.starter), page.status + ' ' + page.text);

    // ================= starting again =================
    await post('/api/remove', { kind: 'music', id: s.music.items[1].id });      // the deck is one song short when it is started again
    await until(() => libFiles(A).length === LIST.length - 1, 3000);
    const before = await state();
    await stop(A);
    await start(A);
    await sleep(1500);      // a start that added something would have done so by now ...
    s = await state();
    const filesThen = libFiles(A).length;
    r = await press();      // ... and if it were still at it, this press would wait for it and find nothing left to add
    check('started again: every pad and song is as it was, with its starter mark, and the song that was removed is not brought back by a start (only a first start adds anything by itself): the button, pressed after it, is what brings that one song back',
      J([s.pads.items, s.music.items]) === J([before.pads.items, before.music.items]) && s.music.items.length === SONGS.length - 1 && s.pads.items.every(x => PADS.some(e => e.key === x.starter)) && filesThen === LIST.length - 1 &&
      J(r.json) === '{"ok":true,"pads":0,"music":1}', s.pads.items.length + ' pads, ' + s.music.items.length + ' songs, then the button: ' + r.text);
    await stop(A);
    // the settings file, edited by hand: marks that are not a key as TalkMix writes them
    const file = path.join(A, 'state.json'), disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    const odd = ['Not A Key', 42, 'x'.repeat(41), '', null, ['ding'], 'ding/../x'];
    disk.pads.items.forEach((x, i) => { if (i < odd.length) x.starter = odd[i]; });
    const kept = disk.pads.items.slice(odd.length).map(x => x.starter);
    fs.writeFileSync(file, J(disk));
    await start(A);
    s = await state();
    check('a settings file edited by hand: a starter mark that is not a short key of small letters, digits and dashes is dropped, the pad itself stays, and good marks are kept',
      s.pads.items.length === PADS.length && s.pads.items.slice(0, odd.length).every(x => !('starter' in x)) && J(s.pads.items.slice(odd.length).map(x => x.starter)) === J(kept) && J(s.pads.items.map(x => x.id)) === J(disk.pads.items.map(x => x.id)),
      J(s.pads.items.map(x => x.starter === undefined ? '-' : x.starter)));
    await stop(A, false);

    // ================= no first start =================
    const B = path.join(tmp, 'switched-off');
    await start(B, { TALKMIX_NO_STARTER: '1' });
    await sleep(2500);
    s = await state();
    check('TALKMIX_NO_STARTER=1 (what the other tests start their servers with): a first start adds nothing', s.pads.items.length === 0 && s.music.items.length === 0 && libFiles(B).length === 0 && !fs.existsSync(path.join(B, 'state.json')), s.pads.items.length + ' pads, ' + s.music.items.length + ' songs, ' + libFiles(B).length + ' files');
    // while the whole set is being made, the server must go on answering: it carries live sound in real use
    let slowest = 0, asked = 0, making = true;
    const watch = (async () => { while (making) { const t = Date.now(); await get('/api/state'); slowest = Math.max(slowest, Date.now() - t); asked++; await sleep(10); } })();
    const tPress = Date.now();
    r = await press();
    const pressMs = Date.now() - tPress;
    making = false; await watch;
    s = await state();
    check('the button on an empty deck adds the whole set, and the files hold the same bytes as on the first start (made in another run of the program)',
      r.status === 200 && J(r.json) === J({ ok: true, pads: PADS.length, music: SONGS.length }) && J(deckOf(s)) === WHOLE && rightBytes(B, s).length === 0 && libFiles(B).length === LIST.length, r.text + ' in ' + pressMs + ' ms');
    check('while the sounds are being made the server keeps answering (they are made beside it, not in its way)', asked >= 3 && slowest < 400, asked + ' answers meanwhile, the slowest after ' + slowest + ' ms');
    await stop(B);

    const C = path.join(tmp, 'existing'), own = path.join(tmp, 'my-own-sound.wav');
    fs.mkdirSync(C, { recursive: true }); fs.writeFileSync(own, made.get(PADS[0].key));
    const mine = { v: 1, pads: { send: 0.8, mon: 0.6, items: [{ id: 'aa0000000001', name: 'My own sound', file: own, color: '#e5484d', vol: 1, hotkey: null }] } };
    fs.writeFileSync(path.join(C, 'state.json'), J(mine));
    await start(C);
    await sleep(2500);
    s = await state();
    r = await press();      // had the start added anything, or were it still adding, this press would not be the one that adds the whole set
    const untouched = s.pads.items.length === 1 && s.pads.items[0].name === 'My own sound' && !('starter' in s.pads.items[0]) && s.music.items.length === 0 && J(r.json) === J({ ok: true, pads: PADS.length, music: SONGS.length }) && libFiles(C).length === LIST.length;
    await stop(C, false);
    const D = path.join(tmp, 'backup-only');
    fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(path.join(D, 'state.json.bak'), J(mine));
    await start(D);
    await sleep(2500);
    s = await state();
    check('a data folder that already has a settings file (or only the backup of one) is an existing deck: a start adds nothing to it',
      untouched && s.pads.items.length === 1 && s.pads.items[0].name === 'My own sound' && s.music.items.length === 0 && libFiles(D).length === 0, 'with a settings file: ' + (untouched ? 'untouched' : 'CHANGED') + '; with the backup only: ' + s.pads.items.length + ' pad, ' + s.music.items.length + ' songs');

    // ================= when a file cannot be written =================
    const lib = path.join(D, 'library');
    fs.rmSync(lib, { recursive: true, force: true }); fs.writeFileSync(lib, 'not a folder');      // every write into the library now fails
    r = await press();
    s = await state();
    const failed = r.status === 500 && !!r.json && typeof r.json.error === 'string' && /could not be added/.test(r.json.error) && /disk is not full/.test(r.json.error) && !r.text.includes(tmp) && s.pads.items.length === 1 && s.music.items.length === 0 && fs.statSync(lib).isFile();
    fs.rmSync(lib, { force: true }); fs.mkdirSync(lib);
    const r4 = await press();
    s = await state();
    check('when the files cannot be written the button says so in plain words, and the deck is left exactly as it was (nothing half-made); once the folder is back, a press adds the whole set',
      failed && J(r4.json) === J({ ok: true, pads: PADS.length, music: SONGS.length }) && s.pads.items.length === PADS.length + 1 && s.music.items.length === SONGS.length && libFiles(D).length === LIST.length, r.status + ' ' + r.text + ' | then ' + r4.text);
    await stop(D);

    // ================= a settings file that cannot be read =================
    // TalkMix sets such a file aside (state.unreadable-<time>.json) and starts with an empty deck. That deck is an
    // existing one, not a new one: no start adds the starter set to it, the first after the damage or any later one.
    const setAside = dir => fs.readdirSync(dir).filter(f => /^state\.unreadable-\d+\.json$/.test(f)).length;
    const told = [];
    let brokenOk = true;
    for (const [name, where, text] of [['cut-off', 'state.json', '{"v":1,"pads":{"items":[{"id":"aa00'], ['backup-only', 'state.json.bak', 'null']]) {
      const F = path.join(tmp, 'broken-' + name);
      fs.mkdirSync(F, { recursive: true }); fs.writeFileSync(path.join(F, where), text);
      const seen = [];
      for (let n = 1; n <= 2; n++) {
        await start(F);
        await sleep(2500);
        s = await state();
        seen.push(s.pads.items.length + '+' + s.music.items.length + ' with ' + libFiles(F).length + ' files');
        if (n === 2) { r = await press(); seen.push('the button: ' + r.text); }      // firm, as above: only the button adds them
        await stop(F, n === 2 ? undefined : false);
      }
      brokenOk = brokenOk && seen[0] === '0+0 with 0 files' && seen[1] === '0+0 with 0 files' && J(r.json) === J({ ok: true, pads: PADS.length, music: SONGS.length }) && libFiles(F).length === LIST.length && setAside(F) === 1;
      told.push(where + ' ' + name + ': ' + seen.join(', then ') + ', set aside: ' + setAside(F));
    }
    check('a settings file that cannot be read (cut off in the middle; or only a backup that holds no settings) is set aside, and the deck counts as an existing one at that start and at the next: neither adds the starter set, the button does', brokenOk, told.join(' | '));

    // ================= the first save fails =================
    // A program started before TalkMix's code (node --require) makes the first writing of the settings file fail
    // once, as a file held by another program would. The sounds are there all the same, the save is tried again,
    // and the next start is then no first start: it adds no second set.
    const G = path.join(tmp, 'save-fails'), pre = path.join(tmp, 'save-fails-once.js'), mark = path.join(tmp, 'save-failed.txt');
    fs.writeFileSync(pre, `const fs = require('fs'), real = fs.openSync; let done = false;
fs.openSync = function (p, ...rest) {
  if (!done && /state\\.json\\.tmp$/.test(String(p))) { done = true; fs.writeFileSync(process.env.STARTER_TEST_MARK, '1'); const e = new Error('EBUSY: resource busy or locked, open'); e.code = 'EBUSY'; throw e; }
  return real.call(this, p, ...rest);
};`);
    await start(G, { STARTER_TEST_MARK: mark }, ['--require', pre]);
    const cameG = await until(async () => { const x = await state(); return !!x && x.pads.items.length + x.music.items.length >= LIST.length; }, 40000);
    const onDisk = () => { try { return J(deckOf(JSON.parse(fs.readFileSync(path.join(G, 'state.json'), 'utf8')))) === WHOLE; } catch { return false; } };
    const savedLater = await until(onDisk, 15000);
    const bit = fs.existsSync(mark);
    s = await state();
    const idsG = J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]);
    await stop(G);
    await start(G);
    await sleep(2500);
    s = await state();
    r = await press();
    check('the first save of a first start fails once: the starter set is in the deck all the same, the settings are saved a little later, and the next start adds no second set (the same pads and songs, one file each)',
      cameG >= 0 && bit && savedLater >= 0 && J(deckOf(s)) === WHOLE && J([s.pads.items.map(x => x.id), s.music.items.map(x => x.id)]) === idsG && libFiles(G).length === LIST.length && J(r.json) === '{"ok":true,"pads":0,"music":0}',
      'the save was made to fail: ' + (bit ? 'yes' : 'NO') + ', saved after ' + savedLater + ' ms more, after the next start: ' + s.pads.items.length + ' pads, ' + s.music.items.length + ' songs, ' + libFiles(G).length + ' files');
    await stop(G);

    // ================= the page =================
    const exe = findBrowser();
    if (!exe) console.log('SKIP the page in a hidden browser: no Edge or Brave was found on this PC, so the button itself was not pressed');
    else {
      const E = path.join(tmp, 'page');
      await start(E, { TALKMIX_NO_STARTER: '1' });
      browser = true;
      const { ev, cdp } = await openPage(exe, `http://127.0.0.1:${PORT}/`);
      const look = () => ev(`(() => { const q = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)], seen = e => !!e && e.offsetParent !== null, a = document.activeElement; return {
        pads: all('#padGrid .pad').map(e => [e.querySelector('.nm').textContent, e.style.getPropertyValue('--c')]), songs: all('#trackList li .tn').map(e => e.textContent),
        padsEmpty: (q('#padGrid .empty') || { textContent: '' }).textContent, padOffer: seen(q('#padGrid .empty .starterBtn')), musicNone: seen(q('#musicNone')) ? q('#musicNone').textContent : '', musicOffer: seen(q('#musicNone .starterBtn')),
        folded: q('#musicBody').hidden, toast: q('#toast').hidden ? '' : q('#toast').textContent, note: q('#starterNote').textContent, setup: q('#dlgSettings').open, setupBtn: seen(q('#dlgSettings .starterBtn')),
        focus: !a ? '' : a.classList.contains('pad') ? 'pad ' + all('#padGrid .pad').indexOf(a) : a.classList.contains('starterBtn') ? 'starter button' : a.id || a.tagName,
        tab: all('.starterBtn').every(b => b.tagName === 'BUTTON' && b.tabIndex === 0 && !b.disabled && b.textContent === 'Add the starter sounds'),
        quiet: !!window.__tm && window.__tm.A.playing.size === 0 && (!window.__tm.A.musicEl || window.__tm.A.musicEl.paused) }; })()`);
      const ready = await until(async () => { try { return (await look()).padOffer; } catch { return false; } }, 30000);
      let v = await look();
      const emptyPads = ready >= 0 && /^No pads yet\./.test(v.padsEmpty) && /TalkMix comes with a few sounds and songs to try\./.test(v.padsEmpty) && v.padOffer && v.pads.length === 0 && v.tab;
      await ev(`document.getElementById('foldMusic').click()`, true);      // Music is folded while it has no songs
      v = await look();
      check('the page with an empty deck: under "No pads yet" and under "No songs yet" there is one line with the button "Add the starter sounds", and it can be reached with the keyboard',
        emptyPads && !v.folded && /^No songs yet\./.test(v.musicNone) && v.musicOffer && v.songs.length === 0 && v.tab, J([v.padsEmpty, v.musicNone]));
      // pressed with the keyboard: Tab-order focus on the button, then Enter
      await ev(`document.querySelector('#padGrid .empty .starterBtn').focus()`);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      const came = await until(async () => { const x = await look(); return x.pads.length === PADS.length && x.songs.length === SONGS.length && /^Added/.test(x.toast); }, 30000);
      await sleep(400);
      v = await look();
      const said = `Added ${PADS.length} sounds and ${SONGS.length} songs.`;
      check('Enter on that button adds the sounds and the songs in one go: the pads show their names and colours, the songs are listed, the page says "' + said + '", and the keyboard goes on at the first pad',
        came >= 0 && J(v.pads) === J(PADS.map(e => [e.name, e.color])) && J(v.songs) === J(SONGS.map(e => e.name)) && v.toast === said && v.padsEmpty === '' && v.musicNone === '' && !v.folded && v.focus === 'pad 0',
        'toast: ' + v.toast + ' | focus: ' + v.focus + ' | ' + v.pads.length + ' pads, ' + v.songs.length + ' songs');
      await ev(`document.getElementById('btnSettings').click()`, true);
      await until(async () => (await look()).setup, 8000);
      v = await look();
      const inSetup = v.setup && v.setupBtn && v.note === '' && v.tab;
      await ev(`document.querySelector('#dlgSettings .starterBtn').click()`, true);
      await until(async () => /already/.test((await look()).note), 15000);
      v = await look();
      const allHere = v.note === 'The starter sounds are all here already.' && v.toast === v.note && v.pads.length === PADS.length && v.songs.length === SONGS.length;
      s = await state();
      await post('/api/remove', { kind: 'pads', id: s.pads.items[4].id });
      await until(async () => (await look()).pads.length === PADS.length - 1, 5000);
      await ev(`document.querySelector('#dlgSettings .starterBtn').click()`, true);
      await until(async () => /^Added/.test((await look()).note), 15000);
      v = await look();
      check('"Devices & setup" keeps the button for later: with everything there it says "The starter sounds are all here already.", and after one sound was removed it says "Added 1 sound." and that pad is back',
        inSetup && allHere && v.note === 'Added 1 sound.' && v.pads.length === PADS.length && v.pads[v.pads.length - 1][0] === PADS[4].name && v.songs.length === SONGS.length && v.setup, 'first: ' + (allHere ? 'all here' : 'WRONG') + ' | then: ' + v.note);
      const ask = () => ev(`['delTitle', 'delText', 'delNote'].map(id => document.getElementById(id).textContent).concat(document.getElementById('dlgDel').open).join(' | ')`);
      const back = ' | It comes with TalkMix: "Add the starter sounds" under "Devices & setup" brings it back as it was at first. | true';
      await ev(`document.getElementById('dlgSettings').close(); document.querySelector('#trackList li button').click()`);
      const askSong = await ask();
      await ev(`document.getElementById('delNo').click(); openPadDialog(window.__tm.state().pads.items[0].id); document.getElementById('pDelete').click()`);
      const askPad = await ask();
      await ev(`document.getElementById('delNo').click(); document.getElementById('dlgPad').close()`);
      v = await look();
      check('removing a starter sound asks first and says how it comes back, not that it is gone for good; "Keep it" keeps both',
        askSong === 'Remove this song? | "' + SONGS[0].name + '" will be removed, with any changes you made to it.' + back && askPad === 'Remove this pad? | "' + PADS[0].name + '" will be removed, with any changes you made to it.' + back && v.pads.length === PADS.length && v.songs.length === SONGS.length, askSong + ' / ' + askPad);
      check('nothing was played in all of this: no pad is sounding and the music player never started', v.quiet === true);
    }
  } catch (e) { check('test run', false, e.stack || e.message); }
  if (server && !server.gone) { const s = server; try { s.kill(); } catch { } await until(() => s.gone, 4000); }
  if (browser) util.killBrowsers(tmp);
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
