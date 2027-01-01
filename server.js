'use strict';
// TalkMix server. No npm packages: Node's standard library only.
// It keeps the settings and sound library, serves the app window's page, feeds it
// the tapped program's sound, runs the global hotkeys, and answers the Firefox add-on
// (a short list of requests and no more: see extRequest).
// The audio itself is mixed in the app window (public/app.js).
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync, execFile } = require('child_process');
const { pipeline } = require('stream');

// Last resort: one bad stream or dead helper must not take the mixer's backend down.
process.on('uncaughtException', e => { try { console.error('uncaught', e); } catch { } });

const PORT = +process.env.TALKMIX_PORT || 38917;
const HOST = '127.0.0.1';
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.TALKMIX_DATA || path.join(process.env.APPDATA || os.homedir(), 'TalkMix');
const LIB = path.join(DATA, 'library');
const STATE_FILE = path.join(DATA, 'state.json');
const HELPER = process.env.TALKMIX_HELPER || path.join(ROOT, 'bin', 'tmhelper.exe');
// Every start of the native helper goes through here. Tests point TALKMIX_HELPER at a small
// script that stands in for it; a script is run with Node itself.
const helperCmd = args => /\.js$/i.test(HELPER) ? [process.execPath, [HELPER, ...args]] : [HELPER, args];
const NO_WINDOW = !!process.env.TALKMIX_NO_WINDOW;
const KEEP_ALIVE = !!process.env.TALKMIX_KEEP_ALIVE;
const NO_DEFMIC = !!process.env.TALKMIX_NO_DEFMIC;        // tests: never touch the Windows default microphone
const NO_STARTER = process.env.TALKMIX_NO_STARTER === '1';   // tests: a first start does not add the starter sounds by itself
const DEFMIC_FILE = path.join(DATA, 'defmic.json');
const DEFMIC_CHECK_MS = Math.max(100, +process.env.TALKMIX_DEFMIC_CHECK_MS || 5000);   // how often the default microphone is looked at
const HELPER_WAIT_MS = Math.max(200, +process.env.TALKMIX_HELPER_WAIT_MS || 4000);     // a helper that has not answered by then is ended
// Phone remote (off unless switched on in the window): a second, much smaller server for a phone on the home Wi-Fi.
// A copy of TalkMix that was moved without its "phone" folder must still start: only the phone remote is then missing.
let phoneNet = null;
try { phoneNet = require('./phone/addr'); } catch (e) { console.error('phone remote: phone\\addr.js not found', e.message); }
// The page as an app on the phone's Home screen: its manifest and its icon (made by code, see phone\home.js)
let phoneHome = null;
try { phoneHome = require('./phone/home'); } catch (e) { console.error('phone remote: phone\\home.js not found', e.message); }
const PHONE_PORT = +process.env.TALKMIX_PHONE_PORT || PORT + 1;     // 38918, the one after TalkMix's own
// Tests: listen on this address and nowhere else ('' = not told: pick the home network; null = told one it must not use).
const PHONE_HOST = phoneNet ? phoneNet.fixedHost(process.env.TALKMIX_PHONE_HOST, NO_WINDOW) : null;
// Tests: a made-up list of networks to choose from, in the shape of os.networkInterfaces(). It is only looked at
// when the address to listen on is fixed as well (above), so the choosing can be tried without touching a real network.
let PHONE_NETS = null;
if (PHONE_HOST && process.env.TALKMIX_PHONE_NETS) try { const n = JSON.parse(process.env.TALKMIX_PHONE_NETS); if (n && typeof n === 'object') PHONE_NETS = n; } catch { }
const PHONE_CODE_MS = Math.max(200, +process.env.TALKMIX_PHONE_CODE_MS || 5 * 60000);   // how long a pairing code works
const PHONE_MAX = 8;                                       // paired phones at most
const NO_WINDOW_MSG = "TalkMix's window is not open, so nothing was played.";

const AUDIO_EXT = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.webm': 'audio/webm', '.mp4': 'audio/mp4' };
const STATIC_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#3e63dd', '#8e4ec6', '#d6409f'];

// ---------- state ----------
function defaults() {
  return {
    v: 1,
    devices: { mic: null, send: null, mon: null, autoMic: true },   // mic/send/mon each {id,label} or null
    mic: { vol: 1, muted: false, ns: false },
    pads: { send: 0.8, mon: 0.6, items: [] },                // item {id,name,file,color,vol,hotkey}
    music: { send: 0.5, mon: 0.5, shuffle: false, repeat: false, items: [] }, // item {id,name,file}
    tap: { on: false, send: 0.6, app: 'firefox' },
    hotkeys: { stopAll: null },
    // addr '' = automatic; net = the network it was switched on for, {name,subnet} or null (set by the server only);
    // device {id,name,hash,added,used}, hash = SHA-256 of that phone's token, used = when it last asked for anything (0 = never)
    phone: { on: false, addr: '', net: null, devices: [] },
  };
}
fs.mkdirSync(LIB, { recursive: true });
let state = defaults();      // replaced by loadState() once the validators below exist

// not saved. mic/send = what the window is really using; defmic = the cable microphone while
// it is the Windows default; prevMic = the microphone that was the default before that;
// defmicNow = the microphone Windows is really using, as last seen ('' = not looked yet)
// phone = the phone remote as it is right now: url it is reached at ('' = not running), the
// pairing code on show, this PC's home-network addresses [{addr,name}], what is wrong, if anything, and
// paused: '' or, after wrong codes, 'wait' (pairing is shut for some minutes) or 'stop' (until "New code" is pressed)
// keysDropped = how many hotkeys of the settings file were taken out at this start (see mergeState)
const rt = { tap: 'off', engines: 0, hotkeyFail: [], keysDropped: 0, mic: '', send: '', defmic: '', prevMic: '', defmicErr: '', defmicNow: '',
  phone: { url: '', code: '', addrs: [], err: '', paused: '' } };
let saveTimer = null;
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  const tmp = STATE_FILE + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(state, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.copyFileSync(STATE_FILE, STATE_FILE + '.bak'); } catch { }     // the last good copy
  fs.renameSync(tmp, STATE_FILE);
}
// ids of pads and songs whose sound file is gone (checked at most every few seconds)
let missAt = 0, missList = [];
// The part of a paired phone's GET /deck that only changes when the deck does (pads, songs, which songs have lost
// their file), kept as finished text: '' = make it again when it is next asked for. See deckPart.
let deckText = '';
function missingIds() {
  const now = Date.now();
  if (now - missAt > 4000) {
    missAt = now;
    missList = [...state.pads.items, ...state.music.items].filter(x => !fs.existsSync(x.file)).map(x => x.id);
    deckText = '';
  }
  return missList;
}
// Which song the window has loaded, as the window last reported it (POST /api/now): { id, paused, pos, dur, at },
// or null for none. pos and dur are seconds (dur 0 = not known), at = this program's own clock when the report came.
// It is kept in memory only and told to paired phones only (GET /deck on the phone server): it is not in the
// settings file, not in /api/state and not in the news, and no news is sent when it changes.
let nowPlay = null;
const NOW_MAX = 36000;      // the latest second a report may name
function changed() {
  missAt = 0;
  deckText = '';
  if (nowPlay && !state.music.items.some(x => x.id === nowPlay.id)) nowPlay = null;      // that song was removed
  if (!saveTimer) saveTimer = setTimeout(() => { try { saveNow(); } catch (e) { console.error('save failed', e.message); } }, 400);
  syncHotkeys();
  broadcast('state', view());
}
// What the window is told. A paired phone's hash stays in here: only id, name and the two dates go out.
const view = () => Object.assign({ app: 'talkmix' }, state, {
  phone: { on: state.phone.on, addr: state.phone.addr, devices: state.phone.devices.map(d => ({ id: d.id, name: d.name, added: d.added, used: d.used })) },
  rt, missing: missingIds(),
});
// What a browser add-on is told: the fields TalkMix's own add-on reads (firefox-addon/background.js and
// popup.js), and not one more. No file paths, no device names (only whether the mix is going out at all:
// the add-on asks no more of rt.send than "is it empty"), no network addresses, nothing about phones, no
// pairing code, no hotkeys.
const extView = () => ({
  tap: { on: state.tap.on, send: state.tap.send, app: state.tap.app },
  rt: { engines: rt.engines, send: rt.send ? 'on' : '', tap: rt.tap },
  pads: { items: state.pads.items.map(p => ({ id: p.id, name: p.name, color: p.color })) },
});

// ---------- events to the app window ----------
const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.res.write(msg);
}
// Four things are for TalkMix's own window and nobody else: the sound of the tapped program, the report
// of which devices are in use (it decides the Windows default microphone), the report of which song is
// playing (it is what paired phones are shown), and "Fix it". The window proves itself with a key. The key
// is made new for every mixer connection and told to that connection only (there is one mixer at a time),
// so a program or add-on that merely can reach this port does not have it.
let winKey = '';              // '' = no window is connected
const sha256 = s => crypto.createHash('sha256').update(String(s), 'utf8').digest();
const fromWindow = req => { const k = req.headers['x-talkmix-key']; return !!winKey && typeof k === 'string' && crypto.timingSafeEqual(sha256(k), sha256(winKey)); };
const WINDOW_ONLY = { error: 'Only TalkMix\'s own window can do that.' };
// How TalkMix's own page is told from a browser add-on that asks the same things: a cookie. It is handed out
// when the page itself is opened in a browser (a real page load, see pageLoad), never in reply to a request
// that code makes, and the browser then sends it with everything the page asks for. Code cannot read it
// (HttpOnly) or write the header it travels in, and a page in a frame on another site does not send it
// (SameSite=Strict). The value is kept in the data folder, so a window that is still open when TalkMix is
// started again (after a crash) keeps working.
const PAGE_KEY_FILE = path.join(DATA, 'page.key');
const PAGE_COOKIE = 'talkmix_' + PORT;      // cookies are shared by every port of 127.0.0.1: the name says whose it is
let pageKey = '';
try { const t = fs.readFileSync(PAGE_KEY_FILE, 'utf8').trim(); if (/^[0-9a-f]{48}$/.test(t)) pageKey = t; } catch { }
if (!pageKey) { pageKey = crypto.randomBytes(24).toString('hex'); try { fs.writeFileSync(PAGE_KEY_FILE, pageKey); } catch (e) { console.error('page key not saved', e.message); } }
const hasPageCookie = req => String(req.headers.cookie || '').split(';').some(c => {
  const i = c.indexOf('=');
  return i > 0 && c.slice(0, i).trim() === PAGE_COOKIE && crypto.timingSafeEqual(sha256(c.slice(i + 1).trim()), sha256(pageKey));
});
const MAX_LISTENERS = 16;     // connections that only listen for news (the window's own is not counted)
let exitTimer = null, hadEngine = false;
function engineCountChanged() {
  rt.engines = [...clients].filter(c => c.engine).length;
  if (!rt.engines) { rt.mic = ''; rt.send = ''; winKey = ''; nowPlay = null; }      // no window: no song is loaded
  syncDefMic();
  if (rt.engines > 0) { hadEngine = true; clearTimeout(exitTimer); exitTimer = null; }
  else if (hadEngine) armExit(6000);      // window closed
  broadcast('state', view());
}
// The window's browser holds this file for as long as it runs; Windows removes it when the
// browser exits, however it exits. (No such file when TalkMix runs in an ordinary browser tab.)
const windowAlive = () => { try { return fs.existsSync(path.join(DATA, 'window-profile', 'lockfile')); } catch { return false; } };
function armExit(ms) {
  clearTimeout(exitTimer);
  if (KEEP_ALIVE) { exitTimer = null; return; }
  exitTimer = setTimeout(function tick() {
    if (rt.engines) return;
    // The window lost its connection but is still open (the PC slept and woke, or the page is
    // reloading): it reconnects by itself, so do not quit underneath it.
    if (hadEngine && windowAlive()) { exitTimer = setTimeout(tick, 5000); return; }
    shutdown();
  }, ms);
}
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  clearTimeout(dmCheck); clearTimeout(dmStart);
  clearInterval(phoneTick); clearTimeout(lockTimer); stopPhone();
  try { if (saveTimer) saveNow(); } catch { }
  if (hk) try { hk.kill(); } catch { }
  for (const t of taps) try { t.kill(); } catch { }
  if (!dm) return process.exit(0);
  // give the Windows default microphone back before leaving
  dm.once('exit', () => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
  try { dm.stdin.end(); } catch { process.exit(0); }
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);

// ---------- validation ----------
const num = (lo, hi) => v => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
const bool = v => typeof v === 'boolean';
const dev = v => v === null || (v && typeof v.id === 'string' && v.id.length < 300 && typeof v.label === 'string' && v.label.length < 300 && Object.keys(v).length === 2);
// A hotkey is taken away from every other program for as long as TalkMix runs. So the keys people type and
// move around with need Ctrl, Alt or Win beside them: the window's own rule (hotkey capture in public/app.js),
// repeated here because not every request comes from the window. The two rules below are the same two lines
// as in public/app.js (test/gate-test.js compares them key by key).
//   typingKey  needs Ctrl, Alt or Win: letters, digits, Space, Enter, Backspace, Tab, the arrows and their
//              block (33-46), every punctuation key of every keyboard layout (186-226: 226 is the extra
//              key beside the left Shift on many European keyboards, 223 the ` key of British ones), Caps Lock (20),
//              Num Lock (144) and the menu key (93).
//   neverKey   cannot be a hotkey at all: mouse buttons (1, 2, 4, 5, 6), Esc, and the Shift, Ctrl, Alt and
//              Win keys themselves. (3 is not a mouse button: it is what Ctrl+Pause sends.)
// Free to use alone, on purpose: F1 to F24, the numpad, Pause, Scroll Lock and the media keys. Nobody types
// with those, and they are what people pick for a soundboard. (mods: Alt 1, Ctrl 2, Shift 4, Win 8)
const typingKey = vk => (vk >= 48 && vk <= 90) || vk === 32 || vk === 13 || vk === 8 || vk === 9 || (vk >= 186 && vk <= 226) || (vk >= 33 && vk <= 46) || vk === 20 || vk === 144 || vk === 93;
const neverKey = vk => vk === 1 || vk === 2 || (vk >= 4 && vk <= 6) || vk === 27 || (vk >= 16 && vk <= 18) || vk === 91 || vk === 92 || (vk >= 160 && vk <= 165);
const hotkey = v => v === null || (!!v && typeof v === 'object' && Number.isInteger(v.mods) && v.mods >= 0 && v.mods <= 15 && Number.isInteger(v.vk) && v.vk > 0 && v.vk < 256 && typeof v.label === 'string' && v.label.length < 40 &&
  !neverKey(v.vk) && !(typingKey(v.vk) && !(v.mods & 0b1011)));
const HOTKEY_MSG = 'That key cannot be used as a hotkey. Pick another key, or add Ctrl or Alt.';
const PATCHABLE = {
  'mic.vol': num(0, 1.5), 'mic.muted': bool, 'mic.ns': bool,
  'pads.send': num(0, 1.5), 'pads.mon': num(0, 1.5),
  'music.send': num(0, 1.5), 'music.mon': num(0, 1.5), 'music.shuffle': bool, 'music.repeat': bool,
  'tap.on': bool, 'tap.send': num(0, 1.5),
  'tap.app': v => typeof v === 'string' && /^[\w .+-]{1,40}$/.test(v) && !/^msedge(\.exe)?$/i.test(v),
  'devices.mic': dev, 'devices.send': dev, 'devices.mon': dev, 'devices.autoMic': bool,
  'hotkeys.stopAll': hotkey,
  'phone.on': bool,
  'phone.addr': v => v === '' || (typeof v === 'string' && !!phoneNet && phoneNet.isPrivateV4(v)),      // '' = choose by itself
};
// the check for one setting, or null. Own keys only: "constructor" and "toString" are not settings.
const patchRule = k => Object.prototype.hasOwnProperty.call(PATCHABLE, k) ? PATCHABLE[k] : null;
// a phone's name, as the phone gave it or as the settings file holds it: plain, one line, short
const phoneName = s => String(typeof s === 'string' ? s : '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Phone';
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Sound';
const newId = () => crypto.randomBytes(6).toString('hex');
// A pad or a song that came from the starter set carries "starter": the key of that starter sound (see the
// "starter" folder). It is how TalkMix knows which ones are in the deck. Short, and small letters, digits and dashes only.
const STARTER_KEY = /^[a-z0-9-]{1,40}$/;
const findItem = id => state.pads.items.find(p => p.id === id) || state.music.items.find(p => p.id === id);
const inLib = file => path.resolve(file).toLowerCase().startsWith(LIB.toLowerCase() + path.sep);

// Settings from disk. A file that cannot be read is set aside (never silently overwritten)
// and the last good copy is used instead; odd shapes are repaired.
let keysDropped = 0;         // hotkeys in the settings file that today's rule refuses: taken out, and the window says so once
function mergeState(saved) {
  const d = defaults(), fresh = defaults();
  keysDropped = 0;
  for (const k of Object.keys(d)) {
    if (typeof d[k] === 'object' && saved[k] && typeof saved[k] === 'object' && !Array.isArray(saved[k])) Object.assign(d[k], saved[k]);
  }
  const okItem = x => x && typeof x === 'object' && typeof x.id === 'string' && typeof x.file === 'string' && typeof x.name === 'string';
  for (const kind of ['pads', 'music']) d[kind].items = Array.isArray(d[kind].items) ? d[kind].items.filter(okItem) : [];
  // the starter mark is kept only when it is a key as TalkMix writes them; anything else is dropped (the sound stays)
  for (const x of [...d.pads.items, ...d.music.items]) if ('starter' in x && !(typeof x.starter === 'string' && STARTER_KEY.test(x.starter))) delete x.starter;
  for (const p of d.pads.items) {
    if (p.hotkey === undefined || !hotkey(p.hotkey)) { if (p.hotkey) keysDropped++; p.hotkey = null; }
    if (!num(0, 1.5)(p.vol)) p.vol = 1;
    if (!/^#[0-9a-f]{6}$/i.test(p.color || '')) p.color = COLORS[0];
  }
  for (const [k, ok] of Object.entries(PATCHABLE)) {
    const [a, b] = k.split('.');
    if (ok(d[a][b])) continue;
    if (k === 'hotkeys.stopAll' && d[a][b]) keysDropped++;
    d[a][b] = fresh[a][b];
  }
  // a paired phone from the file: the hash must be a text of 64 hex digits (anything else, such as a list
  // holding one, would trip up every token check), and nothing of it is taken over unchecked or at any length
  const okPhone = x => x && typeof x === 'object' && typeof x.id === 'string' && x.id.length > 0 && x.id.length <= 64 && typeof x.name === 'string' &&
    typeof x.hash === 'string' && /^[0-9a-f]{64}$/.test(x.hash) && num(0, 1e14)(x.added);
  d.phone.devices = (Array.isArray(d.phone.devices) ? d.phone.devices.filter(okPhone) : []).slice(0, PHONE_MAX)
    .map(x => ({ id: x.id, name: phoneName(x.name), hash: x.hash, added: x.added, used: num(0, 1e14)(x.used) ? x.used : 0 }));
  const n = d.phone.net;
  d.phone.net = n && typeof n === 'object' && typeof n.name === 'string' && n.name.length <= 200 && typeof n.subnet === 'string' && /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(n.subnet) ? { name: n.name, subnet: n.subnet } : null;
  d.phone = { on: d.phone.on, addr: d.phone.addr, net: d.phone.net, devices: d.phone.devices };      // and nothing else that the file may hold
  d.v = 1;
  d.tap.on = false;          // sending a program's sound is switched on by hand, each time TalkMix starts
  return d;
}
function loadState() {
  for (const f of [STATE_FILE, STATE_FILE + '.bak']) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }       // not there yet
    try {
      const saved = JSON.parse(text);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('not settings');
      return mergeState(saved);
    } catch {
      try { fs.renameSync(f, path.join(DATA, `state.unreadable-${Date.now()}.json`)); } catch { }
    }
  }
  return defaults();
}
// A first start: this data folder has no settings file, no backup of one, and no settings file that was set aside
// because it could not be read (loadState() above gives such a file the name state.unreadable-<time>.json and
// leaves it in the folder). So a deck whose settings were lost that way is an existing deck, not a first
// start: at this start and at every later one.
function firstStart() {
  if (fs.existsSync(STATE_FILE) || fs.existsSync(STATE_FILE + '.bak')) return false;
  try { return !fs.readdirSync(DATA).some(f => /^state\.unreadable-\d+\.json$/.test(f)); } catch { return false; }
}
const FIRST_START = firstStart();      // looked at before the settings are read
state = loadState();
rt.keysDropped = keysDropped;

function addItem(kind, name, file) {
  const item = { id: newId(), name: cleanName(name), file };
  if (kind === 'pads') { item.color = COLORS[state.pads.items.length % COLORS.length]; item.vol = 1; item.hotkey = null; }
  state[kind].items.push(item);
  return item;
}

// ---------- starter set ----------
// The sounds and songs a new deck begins with. They are not shipped as sound files: the code in the "starter"
// folder makes them, here on this PC, and they are then kept in the library like any sound that was added.
// addStarter() adds every starter sound that is not in the deck (no pad and no song carries its key) and gives
// back how many came: { pads, music }. One that is there is never added a second time; one that was removed
// comes back. One that is there but has lost its sound file gets a new file: the pad or song stays as it is
// (its place, name, colour and hotkey) and is counted too. Either all of this is done or, when something goes
// wrong, none of it: the deck is only changed after every file is written. Two calls never run at the same
// time (the second would add them twice).
let starterBusy = Promise.resolve();
function addStarter() {
  const run = starterBusy.then(addStarterNow);
  starterBusy = run.catch(() => { });
  return run;
}
async function addStarterNow() {
  const starter = require('./starter');      // loaded when first needed: a copy without the folder still starts
  const all = starter.list(), known = new Set(all.map(e => e.key));
  const have = new Set([...state.pads.items, ...state.music.items].map(x => x.starter));
  const want = all.filter(e => !have.has(e.key));
  // in the deck, but the sound file is gone: [the list it is in, the pad or song]
  const lost = ['pads', 'music'].flatMap(kind => state[kind].items.filter(x => known.has(x.starter) && !fs.existsSync(x.file)).map(x => [kind, x]));
  const added = { pads: 0, music: 0 };
  if (!want.length && !lost.length) return added;
  const keys = [...want.map(e => e.key), ...lost.map(([, x]) => x.starter)];      // one file each, in this order
  const files = [];
  try {
    const wavs = await makeStarter([...new Set(keys)]);
    for (const key of keys) {
      const file = path.join(LIB, newId() + '.wav');
      files.push(file);
      await fs.promises.writeFile(file, wavs.get(key));
    }
  } catch (err) {
    for (const f of files) try { fs.unlinkSync(f); } catch { }      // nothing half-made stays behind
    throw err;
  }
  want.forEach((e, i) => {
    const item = addItem(e.kind, e.name, files[i]);
    item.starter = e.key;
    if (e.kind === 'pads' && /^#[0-9a-f]{6}$/i.test(e.color || '')) item.color = e.color;
    added[e.kind]++;
  });
  lost.forEach(([kind, x], i) => {
    const file = files[want.length + i];
    if (!state[kind].items.includes(x)) { try { fs.unlinkSync(file); } catch { } return; }      // removed while its sound was being made
    x.file = file;
    added[kind]++;
  });
  changed();
  return added;
}
// What the page is told when the starter sounds could not be added. Plain words, and never a folder path
// (the details go to the console).
function starterError(e) {
  const head = 'The starter sounds could not be added. ';
  if ((e && e.code === 'MODULE_NOT_FOUND') || !fs.existsSync(path.join(ROOT, 'starter', 'index.js'))) return head + 'The "starter" folder of TalkMix is missing or not complete. Put it back next to server.js, then try again.';
  if (e && typeof e.syscall === 'string') return head + 'Check that the disk is not full, then try again.';      // a file could not be written
  return head + 'Something went wrong while they were made. Close TalkMix, start it again, then try once more.';
}
// Makes the sounds in a thread of their own (starter/index.js run as a worker), so this server goes on carrying
// sound meanwhile. Resolves to a Map from key to the finished .wav file.
function makeStarter(keys) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const wavs = new Map();
    const w = new Worker(path.join(ROOT, 'starter', 'index.js'), { workerData: { starterKeys: keys } });
    w.on('message', m => { if (m && typeof m.key === 'string' && m.wav) wavs.set(m.key, Buffer.from(m.wav.buffer, m.wav.byteOffset, m.wav.byteLength)); });
    w.on('error', reject);
    w.on('exit', () => keys.every(k => wavs.has(k)) ? resolve(wavs) : reject(new Error('the starter sounds were not all made')));
  });
}

// ---------- global hotkeys (native helper) ----------
let hk = null, hkSig = '', hkMap = new Map(), hkRetries = 0;
function syncHotkeys() {
  const want = [];
  for (const p of state.pads.items) if (p.hotkey) want.push({ key: 'pad:' + p.id, cmd: { type: 'play', id: p.id }, mods: p.hotkey.mods, vk: p.hotkey.vk });
  if (state.hotkeys.stopAll) want.push({ key: 'stopAll', cmd: { type: 'stopAll' }, mods: state.hotkeys.stopAll.mods, vk: state.hotkeys.stopAll.vk });
  const sig = JSON.stringify(want.map(w => [w.key, w.mods, w.vk]));
  if (sig === hkSig) return;
  hkSig = sig;
  rt.hotkeyFail = [];
  if (!want.length) { if (hk) { try { hk.stdin.end(); } catch { } hk = null; } return; }
  if (!hk) {
    if (!fs.existsSync(HELPER)) { rt.hotkeyFail = want.map(w => w.key); return; }
    const child = hk = spawn(...helperCmd(['hotkeys']), { windowsHide: true });
    child.stdin.on('error', () => { });
    let buf = '';
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const [word, n] = buf.slice(0, i).trim().split(' '); buf = buf.slice(i + 1);
        const w = hkMap.get(+n);
        if (!w) continue;
        if (word === 'hit') broadcast('cmd', w.cmd);
        else if (word === 'fail') { rt.hotkeyFail.push(w.key); broadcast('state', view()); }
      }
    });
    // if the helper dies (ended in Task Manager, a crash), start it again a few times
    const gone = () => {
      if (hk !== child) return;
      hk = null; hkSig = '';
      if (closing || hkRetries++ >= 5) return;
      setTimeout(() => { if (!closing) { syncHotkeys(); broadcast('state', view()); } }, 1000);
    };
    child.on('exit', gone);
    child.on('error', gone);
    setTimeout(() => { if (hk === child) hkRetries = 0; }, 30000);
  }
  hkMap = new Map();
  hk.stdin.write('clear\n');
  want.forEach((w, i) => { hkMap.set(i + 1, w); hk.stdin.write(`reg ${i + 1} ${w.mods} ${w.vk}\n`); });
}

// ---------- Windows default microphone (native helper) ----------
// While the window is really sending into a virtual cable, the cable's recording end is
// made the Windows default microphone, so any app left on "Default" hears the mix. The
// helper puts the old default back when its stdin closes, which also happens if this
// process is killed. defmic.json is the fallback for when the helper is killed too.
// Windows can still move the default to another microphone by itself (a USB or Bluetooth
// one is plugged in). So while the cable is held, checkDefMic looks every few seconds and
// takes the default back; if Windows keeps undoing that, it stops and says so.
let dm = null, dmName = '', dmTimer = null;
let dmId = '', dmHeld = '', dmCheck = null, dmRetake = false, dmLost = [], dmGaveUp = false, dmStart = null;
function wantedDefMic() {
  if (NO_DEFMIC || closing || !state.devices.autoMic || !rt.engines) return '';
  if (!/cable|voicemeeter|vb-audio|virtual/i.test(rt.send) || !/\binput\b/i.test(rt.send)) return '';
  return rt.send.replace(/\binput\b/i, 'Output');    // "CABLE Input (...)" is heard on "CABLE Output (...)"
}
function syncDefMic() {
  clearTimeout(dmTimer);
  const want = wantedDefMic();
  if (want === dmName) return;
  // letting go waits a moment, so a window reload or a device reshuffle does not flip it back and forth
  if (!want && !closing) { dmTimer = setTimeout(applyDefMic, 1500); return; }
  applyDefMic();
}
function applyDefMic() {
  const want = wantedDefMic();
  if (want === dmName) return;
  if (dm) { endHold(dm); return; }     // its exit handler calls back in here
  dmName = want;
  if (!want || !fs.existsSync(HELPER)) return;
  const child = dm = spawn(...helperCmd(['defmic', 'hold', want, rt.mic || '']), { windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => { });
  const prev = ['-', '-', '-'];
  let buf = '', prevName = '', clean = false;
  child.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const f = buf.slice(0, i).replace(/\r$/, '').split('\t'); buf = buf.slice(i + 1);
      if (f[0] === 'prev') { prev[+f[1]] = f[2]; if (f[1] === '0') prevName = f[3] || ''; }
      else if (f[0] === 'held') {
        try { fs.writeFileSync(DEFMIC_FILE, JSON.stringify({ cable: want, prev })); } catch { }
        clearTimeout(dmStart);
        dmId = f[1] || ''; dmHeld = f[2] || want; dmRetake = false; dmGaveUp = false;
        rt.defmic = dmHeld; rt.defmicNow = dmHeld; rt.prevMic = prevName; rt.defmicErr = '';
        broadcast('state', view());
        armDefMicCheck();
      }
      else if (f[0] === 'restored') clean = true;
      else if (f[0].startsWith('error')) { rt.defmicErr = f[0].slice(6); broadcast('state', view()); }
    }
  });
  // A helper that never says "held" (it hangs) must not leave the window believing the cable
  // is the default microphone: end it and say so. "Fix it" tries again. (Twice the usual wait:
  // the first start after the PC boots can be slow, and a helper that is only slow must be left alone.)
  clearTimeout(dmStart);
  dmStart = setTimeout(() => {
    if (dm !== child || dmId || closing) return;
    rt.defmicErr = 'Windows did not answer';
    console.error('default microphone: the helper did not answer, ending it');
    try { child.kill(); } catch { }
  }, HELPER_WAIT_MS * 2);
  child.on('error', () => { });
  child.on('exit', () => {
    if (dm !== child) return;
    dm = null; dmName = ''; dmId = ''; dmHeld = '';
    clearTimeout(dmCheck); clearTimeout(dmStart); clearTimeout(child.endTimer);
    if (clean) try { fs.unlinkSync(DEFMIC_FILE); } catch { }
    // taking the default back is a hold that ends and a new one that starts straight away:
    // the window is not told "let go" in between, only if no new hold follows
    const retake = dmRetake; dmRetake = false;
    const letGo = () => { rt.defmic = ''; rt.prevMic = ''; rt.defmicNow = ''; };
    if (closing) return letGo();
    if (!retake) { letGo(); broadcast('state', view()); }
    if (!rt.defmicErr) applyDefMic();
    if (retake && !dm) { letGo(); broadcast('state', view()); }
  });
}
function armDefMicCheck() {
  clearTimeout(dmCheck);
  if (NO_DEFMIC || closing || !dm || !dmId) return;
  dmCheck = setTimeout(checkDefMic, DEFMIC_CHECK_MS);
}
// Tells the helper that is holding the default microphone to let go (it puts the old one back
// and exits). One that has not gone after a few seconds is ended, so what waits for its exit
// (a new hold, or letting go) is never stuck behind it.
function endHold(child) {
  try { child.stdin.end(); } catch { }
  if (!child.endTimer) child.endTimer = setTimeout(() => { if (dm === child) try { child.kill(); } catch { } }, HELPER_WAIT_MS);
}
// Read-only: asks the helper which microphone Windows is using right now, and calls back with
// { default: {id, name}, communications: {id, name} }, or with null when there is no answer
// worth acting on (the helper hung and was ended, could not start, or a lookup came back empty).
function lookDefMic(cb) {
  let called = false;
  const done = (err, out) => {
    if (called) return;
    called = true;
    let now = null;
    if (!err) {
      const seen = {};
      for (const line of String(out).split(/\r?\n/)) { const f = line.split('\t'); if (f[0] === 'default') seen[f[1]] = { id: f[2] || '', name: f[3] || '' }; }
      // an empty id is a lookup that failed, not "Windows switched to another microphone"
      if (seen.default && seen.communications && seen.default.id && seen.communications.id) now = seen;
    }
    try { cb(now); } catch (e) { console.error('defmic look', e.message); }
  };
  try { execFile(...helperCmd(['defmic', 'list']), { windowsHide: true, timeout: HELPER_WAIT_MS }, done); }
  catch (e) { done(e, ''); }
}
function checkDefMic() {
  const child = dm;
  if (NO_DEFMIC || closing || !child || !dmId) return;
  // Setting just switched off (the hold ends in a moment and takes this timer with it), or a
  // take-back is under way: do not look now, but keep the timer going. If the setting comes
  // back on before the hold has ended, the same hold goes on and must still be watched.
  if (!state.devices.autoMic || dmRetake) return armDefMicCheck();
  lookDefMic(now => {
    if (closing || dm !== child || !dmId) return;      // that hold has ended meanwhile
    if (now && state.devices.autoMic && !dmRetake) defMicSeen(now);
    armDefMicCheck();
  });
}
function defMicSeen(now) {
  // apps left on "Default" use one of these two
  const other = [now.default, now.communications].find(d => d.id !== dmId);
  if (!other) {
    // the cable is (still, or again) the default
    if (dmGaveUp || rt.defmicNow !== dmHeld) { dmGaveUp = false; rt.defmic = dmHeld; rt.defmicNow = dmHeld; rt.defmicErr = ''; broadcast('state', view()); }
    return;
  }
  const name = other.name || 'another microphone';
  if (dmGaveUp) { if (rt.defmicNow !== name) { rt.defmicNow = name; broadcast('state', view()); } return; }
  const t = Date.now();
  dmLost = dmLost.filter(x => t - x < 60000);
  dmLost.push(t);
  if (dmLost.length > 3) {
    // Windows undid it more than three times in a minute: stop fighting and say so
    dmGaveUp = true;
    rt.defmic = ''; rt.defmicNow = name; rt.defmicErr = 'Windows keeps switching to "' + name + '"';
    console.error('default microphone: giving up, ' + rt.defmicErr);
    broadcast('state', view());
    return;
  }
  retakeDefMic();
}
// Takes the Windows default microphone again, the same way a fresh hold does: the helper
// that is holding lets go, and its exit handler starts a new one. The new one reports what
// Windows had chosen meanwhile, and that becomes the microphone to go back to on close.
function retakeDefMic() {
  if (!dm) return applyDefMic();
  dmRetake = true;
  endHold(dm);
}
// "Fix it" in the window: forget the error and make the cable the default microphone again.
// Letting go and taking again puts apps on the real microphone for a moment, so that is only
// done when the cable is not the default right now. Calls back with { wanted, already }:
// wanted = TalkMix is meant to be the default microphone, already = it was, nothing was changed.
function fixDefMic(cb) {
  const forget = () => { dmLost = []; dmGaveUp = false; rt.defmicErr = ''; };
  const child = dm;
  if (!child || !dmId) {
    // no hold to look at: start one if one is wanted (one that is just starting is left to it)
    forget();
    if (!child) applyDefMic();
    broadcast('state', view());
    return cb({ wanted: !!wantedDefMic() && !!dm, already: false });      // no helper running after that: it could not be started
  }
  lookDefMic(now => {
    forget();
    const same = dm === child && !!dmId && !closing;
    const onCable = same && !!now && now.default.id === dmId && now.communications.id === dmId;
    if (onCable) { rt.defmic = dmHeld; rt.defmicNow = dmHeld; }
    else if (same) retakeDefMic();           // lost, or no answer: take it again
    else if (!dm) applyDefMic();             // that hold ended while we looked
    broadcast('state', view());
    cb({ wanted: !!wantedDefMic(), already: onCable });
  });
}
// A copy of TalkMix that died without cleaning up left the cable as the default microphone.
function recoverDefMic() {
  if (NO_DEFMIC || !fs.existsSync(DEFMIC_FILE) || !fs.existsSync(HELPER)) return;
  try {
    const j = JSON.parse(fs.readFileSync(DEFMIC_FILE, 'utf8'));
    const ids = [0, 1, 2].map(i => (Array.isArray(j.prev) && typeof j.prev[i] === 'string' && j.prev[i]) || '-');
    if (typeof j.cable === 'string') spawnSync(...helperCmd(['defmic', 'restore', j.cable, ...ids]), { windowsHide: true, timeout: 8000 });
  } catch { }
  try { fs.unlinkSync(DEFMIC_FILE); } catch { }
}

// ---------- program sound tap (native helper) ----------
const taps = new Set();
function serveTap(req, res, app) {
  // the program the user chose, and only while "send a program's sound" is switched on: nothing else is ever captured
  if (!state.tap.on || app !== state.tap.app) return send(res, 403, 'forbidden');
  if (!fs.existsSync(HELPER)) return send(res, 500, { error: 'helper missing' });
  const child = spawn(...helperCmd(['tap', app]), { windowsHide: true });
  child.app = app;
  child.stdin.on('error', () => { });
  taps.add(child);
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  child.stdout.pipe(res);
  child.stderr.on('data', d => {
    const last = d.toString().trim().split(/\r?\n/).pop() || '';
    const s = last.startsWith('attached') ? 'attached' : last.startsWith('waiting') ? 'waiting' : 'error';
    if (taps.has(child) && rt.tap !== s) { rt.tap = s; broadcast('state', view()); }
  });
  const done = () => {
    if (!taps.delete(child)) return;
    try { child.kill(); } catch { }
    if (!taps.size) { rt.tap = 'off'; broadcast('state', view()); }
    res.end();
  };
  req.on('close', done); child.on('exit', done); child.on('error', done);
}

// ---------- app window ----------
function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean);
  const cands = [];
  for (const p of pf) {
    cands.push(path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    const core = path.join(p, 'Microsoft', 'EdgeCore');
    try {
      const vers = fs.readdirSync(core).filter(v => /^\d+\./.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of vers) cands.push(path.join(core, v, 'msedge.exe'));
    } catch { }
    cands.push(path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
  return cands.find(c => fs.existsSync(c));
}
let lastOpen = 0;
function openWindow() {
  if (NO_WINDOW) return;
  lastOpen = Date.now();
  const exe = findBrowser();
  const url = `http://${HOST}:${PORT}/`;
  if (!exe) { const c = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => { }); c.unref(); return; }
  const win = spawn(exe, [
    `--app=${url}`, `--user-data-dir=${path.join(DATA, 'window-profile')}`, '--window-size=1180,820',
    '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ], { detached: true, stdio: 'ignore' });
  win.on('error', () => { });
  win.unref();
}

// ---------- http ----------
function send(res, code, body, headers) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, Object.assign({ 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store' }, headers));
  res.end(data);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new Error('json expected');
  const j = JSON.parse((await readBody(req, 1 << 20)).toString('utf8') || '{}');
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('json object expected');
  return j;
}
function serveFile(req, res, file, type, more) {
  fs.stat(file, (err, st) => {
    // Whoever asked may be gone by now (a song that was skipped at once, a phone that taps song after song). Then no
    // file is opened at all: a file opened for nobody would stay open for good, and after some thousands of them
    // TalkMix could open no file any more (no sound, no saving) until it is started again.
    if (res.destroyed || !req.socket || req.socket.destroyed) return;
    if (err || !st.isFile()) return send(res, 404, 'not found');
    // pipeline: a read error ends the response instead of the server, and a skipped song closes its file. If the
    // asker went away in this very moment, pipeline() refuses with an error of its own: the file is closed here then.
    const out = part => { const f = fs.createReadStream(file, part); try { pipeline(f, res, () => { }); } catch { f.destroy(); } };
    const head = Object.assign({ 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }, more);
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      let start = m[1] ? +m[1] : st.size - +m[2];
      let end = m[1] && m[2] ? +m[2] : st.size - 1;
      if (start < 0) start = 0;
      if (end >= st.size) end = st.size - 1;
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, Object.assign(head, { 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 }));
      return out({ start, end });
    }
    res.writeHead(200, Object.assign(head, { 'Content-Length': st.size }));
    out();
  });
}

// Only the app's own page, programs on this PC and browser add-ons get past here. What an add-on may do
// after that is a short list of its own (extRequest); a foreign website gets nothing.
const SELF = [`http://${HOST}:${PORT}`, `http://localhost:${PORT}`];
const EXT_PATHS = ['/api/state', '/api/patch', '/api/cmd', '/api/show'];      // all an add-on may ask for
function gate(req, res) {
  const host = req.headers.host || '';
  if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) { send(res, 403, 'forbidden'); return false; }
  const origin = req.headers.origin;
  const ext = !!origin && origin.startsWith('moz-extension://');
  if (origin && !ext && !SELF.includes(origin)) { send(res, 403, 'forbidden'); return false; }
  if (ext) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Access-Control-Allow-Headers', 'content-type'); res.setHeader('Vary', 'Origin'); }
  // a browser's question "may I send this?": yes for the add-on's own requests, no for everything else
  if (req.method === 'OPTIONS') { res.writeHead(ext && EXT_PATHS.includes(String(req.url).split('?')[0]) ? 204 : 403); res.end(); return false; }
  return true;
}
// A page being opened in a browser, in a tab or window of its own: the address was typed, a link was followed,
// the page was reloaded. Not a frame inside another page, and not a request made by code.
const pageLoad = req => req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
// Who is asking? Looked at once per request, after gate() let it in.
//   'ext'  a browser add-on. Firefox writes "Origin: moz-extension://..." on what an add-on POSTs. On what an
//          add-on GETs from an address it was given access to, Firefox writes no Origin and marks the request
//          "same-origin", exactly as it marks the requests of TalkMix's own page. The difference is the
//          page's cookie (see hasPageCookie), or our own Origin on what the page POSTs. The address the
//          request says it comes from (Referer) is NOT looked at: an add-on with access to this address
//          can write any Referer it likes. Edge and Chrome mark an add-on's request "none", the same as an
//          address typed by hand; but only the typed address is a page being opened.
//   'web'  some other website. A picture, sound, script or link tag that points here sends no Origin, but
//          the browser marks it "cross-site" (or "same-site").
//   'own'  TalkMix's own page; a program on this PC that is not a browser (a button tool, TalkMix.exe, a
//          test: no such marks at all); or the address typed into a browser by hand.
// What this cannot stop: an add-on that was given access to this address (or to all websites) can open
// TalkMix's page in a tab of its own browser and work through that page, or rewrite its own requests.
// Nothing a server reads off a request can tell that from the real window. The README says so.
function asker(req) {
  const origin = req.headers.origin;                     // after gate(): none, our own, or an add-on's
  if (origin && origin.startsWith('moz-extension://')) return 'ext';
  const site = req.headers['sec-fetch-site'];
  if (!site) return 'own';
  const opened = pageLoad(req);
  if (site === 'none') return opened ? 'own' : 'ext';
  if (site !== 'same-origin') return 'web';
  return origin || opened || hasPageCookie(req) ? 'own' : 'ext';
}
// ---------- what a browser add-on may do ----------
// This is the whole list, and it is exactly what TalkMix's own add-on does (firefox-addon/background.js and
// popup.js; that add-on's requests are fixed, so this list cannot get shorter):
//   GET  /api/state                                     a cut-down answer, see extView
//   POST /api/patch  {"set":{"tap.app":"firefox","tap.on":true}}     switch "send Firefox sound" on
//                    {"set":{"tap.on":false}}                        ... and off
//                    {"set":{"tap.send":0 to 1.5}}                   how loud they hear it
//   POST /api/cmd    {"type":"play","id":"<pad id>"}  or  {"type":"stopAll"}
//   POST /api/show   open TalkMix's window
// Everything else is refused. The server cannot tell TalkMix's add-on from any other add-on in the same
// browser (an add-on's address is a random id, different on every PC), so whatever is on this list, every
// add-on can do: it must stay this short.
async function extRequest(req, res, p) {
  if (req.method === 'GET' && p === '/api/state') return send(res, 200, extView());
  if (req.method === 'POST' && EXT_PATHS.includes(p) && p !== '/api/state') {
    const body = await readJson(req);
    if (p === '/api/show') return send(res, ...showWindow());
    if (p === '/api/cmd') {
      if (body.type === 'stopAll') return send(res, ...runCmd({ type: 'stopAll' }, false));
      if (body.type === 'play' && typeof body.id === 'string') return send(res, ...runCmd({ type: 'play', id: body.id }, false));
    } else {
      const set = body.set && typeof body.set === 'object' && !Array.isArray(body.set) ? body.set : {};
      const keys = Object.keys(set).sort().join();
      const ok = (keys === 'tap.app,tap.on' && set['tap.app'] === 'firefox' && set['tap.on'] === true) || (keys === 'tap.on' && set['tap.on'] === false) || keys === 'tap.send';
      if (ok) {
        const was = state.tap.on, r = applyPatch(set);
        // every add-on in the browser can do this, so the window says when one has
        if (r[0] === 200 && !was && state.tap.on) broadcast('note', { text: 'A browser add-on switched on "send Firefox sound". Friends now hear what Firefox plays.' });
        return send(res, ...r);
      }
    }
  }
  send(res, 403, WINDOW_ONLY);
}
// Settings changed by a request: all of them are checked first, then all are applied. Returns [status, reply].
function applyPatch(set) {
  for (const [k, v] of Object.entries(set)) {
    const ok = patchRule(k);
    if (!ok || !ok(v)) return [400, { error: ok === hotkey ? HOTKEY_MSG : 'bad value for ' + k }];
  }
  for (const [k, v] of Object.entries(set)) { const [a, b] = k.split('.'); state[a][b] = v; }
  if ('devices.autoMic' in set) { rt.defmicErr = ''; dmLost = []; syncDefMic(); }
  // a capture of a program that is no longer the chosen one, or is switched off, must not go on
  if ('tap.app' in set || 'tap.on' in set) for (const t of [...taps]) if (!state.tap.on || t.app !== state.tap.app) try { t.kill(); } catch { }
  if ('phone.on' in set || 'phone.addr' in set) { pinPhoneNet(); syncPhone(); }
  changed();
  return [200, { ok: true }];
}
// TalkMix.exe was started again while this copy is running, or "Open TalkMix" was pressed in the add-on.
function showWindow() {
  if (closing) return [200, { ok: false, closing: true }];     // on the way out: the caller starts a fresh copy
  if (rt.engines === 0) {
    armExit(30000);                                      // do not quit under the window that is about to open
    if (Date.now() - lastOpen > 15000) openWindow();     // unless one is already on its way
  }
  return [200, { ok: true, engines: rt.engines }];
}

// One command for the mixer window, from /api/cmd (the add-on, button tools) or from a paired
// phone. Returns [status, reply]. wide = the pad may also be given by its name or its position
// (local callers only; a phone only ever sends ids). What goes to the window always carries the id.
// Music: play or pause, next, previous, and "play this song from its start" (the song by its id, and only a song:
// a pad's id is not one). Nothing else of the music is a command: no jump inside a song, no level.
// A browser add-on is not let near the music commands at all: extRequest passes on "play a pad" and "stop all" only.
function runCmd(body, wide) {
  const t = body.type;
  let cmd;
  if (t === 'play' || t === 'stopPad') {
    const pads = state.pads.items;
    const given = ['id', 'name', 'slot'].filter(k => body[k] !== undefined && body[k] !== null);
    if (given.length !== 1 || (!wide && given[0] !== 'id')) return [400, { error: wide ? 'Give the pad as one of "id", "name" or "slot", not several.' : 'bad command' }];
    let pad;
    if (given[0] === 'id') pad = pads.find(x => x.id === body.id);
    else if (given[0] === 'name') {      // whole name, capitals do not matter; the first pad with that name wins
      const want = typeof body.name === 'string' ? body.name.trim().toLowerCase() : null;
      if (want !== null) pad = pads.find(x => x.name.trim().toLowerCase() === want);
    }
    else if (Number.isInteger(body.slot)) pad = pads[body.slot - 1];      // 1 = the first pad
    if (!pad) return [404, { error: 'no such pad' }];
    cmd = { type: t, id: pad.id };
  }
  else if (t === 'stopAll') cmd = { type: t };
  else if (t === 'music' && ['toggle', 'next', 'prev'].includes(body.action)) cmd = { type: t, action: body.action };
  else if (t === 'music' && body.action === 'play') {
    if (typeof body.id !== 'string') return [400, { error: 'bad command' }];
    if (!state.music.items.some(x => x.id === body.id)) return [404, { error: 'no such song' }];
    cmd = { type: t, action: 'play', id: body.id };
  }
  else return [400, { error: 'bad command' }];
  if (!rt.engines) return [409, { ok: false, error: NO_WINDOW_MSG }];      // no window is listening: say so instead of "ok"
  broadcast('cmd', cmd);
  return [200, { ok: true, engines: rt.engines }];
}

// ---------- phone remote ----------
// A second server, running only while "Use my phone as a button pad" is switched on. It listens
// on ONE address of the home network and knows twelve routes: the page, pair, pads, deck, cmd, set, unpair,
// and the five a phone's browser asks for by itself when the page is put on the Home screen (the manifest
// and four pictures of the icon: fixed bytes, see phone\home.js).
// Nothing of the server further down can be reached through it, and gate() is not loosened for it.
// A phone proves who it is with a token it got when it was paired with the code shown in the
// window; the token travels in a header of its own, which a foreign web page cannot send. The page and those
// five are given without it: a browser asks for them before pairing, and never sends that header with them.
const PHONE_LOCK_MS = Math.max(200, +process.env.TALKMIX_PHONE_LOCK_MS || 60000);   // pairing is refused this long after 5 wrong codes, twice as long the next time
const PHONE_LOCKS = 3;                  // the third time in a row it stays refused until "New code" is pressed in the window
const PHONE_PER_ADDR = 8;               // connections one device may hold at a time (64 for all of them together)
const PHONE_BODY = 2048;                // bytes a phone may send in one request
// Sent with every reply TalkMix makes on the phone remote, also with "forbidden" and "not found". (Node.js answers two
// broken kinds of request by itself, without these: one with no Host, and one with an "Expect" it does not know. No
// web page can make a browser send either.) The last one tells a browser not
// to hand the reply to any other website (as a picture, a script, or a request made blind). Without it such a site
// could tell an address that is there from one that is not, and so that this is TalkMix.
const PHONE_HEAD = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin' };
const NO_WINDOW_SET_MSG = "TalkMix's window is not open, so nothing was changed.";
// What a paired phone may change (POST /set), and how. This is the whole list, and it is a list of its own: the
// settings TalkMix's window may change (PATCHABLE) are not looked at here, so a setting added there is not opened
// to phones by that.
//   'switch'  the phone sends true or false
//   'step'    the phone sends the word "up" or "down", never a number: the server works out the new level itself
const PHONE_SET = { 'music.shuffle': 'switch', 'music.repeat': 'switch', 'music.send': 'step', 'music.mon': 'step' };
const phoneSetRule = k => typeof k === 'string' && Object.prototype.hasOwnProperty.call(PHONE_SET, k) ? PHONE_SET[k] : null;      // own keys only: "constructor" is not a setting
const PHONE_SET_MAX = 10, PHONE_SET_MS = 2000;      // changes that are let through in that time, for all phones together
let phoneSets = [];                                 // when the last ones were let through
// One step of a level, in whole hundredths (the window shows 0 to 150). Up: to the next ten, 100 at most; a level
// that is at 100 or was set higher at the PC is left as it is. Down: to the ten below, 0 at least.
//   57 -> up 60, down 50      130 -> up 130 (nothing), down 120      100 -> up 100, down 90      0 -> down 0
function phoneStep(level, word) {
  const n = Math.round(level * 100);
  const m = word === 'up' ? (n < 100 ? Math.min(100, (Math.floor(n / 10) + 1) * 10) : n) : Math.max(0, (Math.ceil(n / 10) - 1) * 10);
  return m === n ? level : m / 100;
}
// POST /set from a paired phone: { key, value }. Returns [status, reply]. Anything that is not exactly one of the
// four settings above with a value of its kind is refused, and then nothing is changed.
function phoneSet(body) {
  const rule = phoneSetRule(body.key), v = body.value;
  if (!rule || (rule === 'switch' ? typeof v !== 'boolean' : v !== 'up' && v !== 'down')) return [400, { error: 'bad setting' }];
  const [a, b] = body.key.split('.'), was = state[a][b];
  const next = rule === 'switch' ? v : phoneStep(was, v);
  if (!rt.engines) return [409, { ok: false, error: NO_WINDOW_SET_MSG }];
  if (next === was) return [200, { ok: true }];      // it is so already: no saving, and no news for the window
  // Every change is saved and told to the window in full, so only so many are let through, for all phones together.
  const now = Date.now();
  phoneSets = phoneSets.filter(x => now - x < PHONE_SET_MS && now >= x);
  if (phoneSets.length >= PHONE_SET_MAX) return [429, { error: 'Too many changes at once. Wait a moment, then try again.' }];
  phoneSets.push(now);
  const [code] = applyPatch({ [body.key]: next });      // the same way the window's own changes go, so the window hears of it as of any other
  return code === 200 ? [200, { ok: true }] : [400, { error: 'bad setting' }];
}
// GET /deck for a paired phone: everything its page shows, in one answer.
//   { open, pads: [{id,name,color}], songs: [{id,name}], missing: [ids of songs whose file is gone],
//     music: { id, paused, pos, dur, send, mon, shuffle, repeat } }
// Every field is picked by name: no file name, no path, no pad level, no hotkey, no device.
// It reads what is in memory and nothing else: no file is looked at (the list of missing files is the one that is
// kept anyway, as old as it is), the window is not asked, and no news is sent. (One thing beside it does both, as it
// always did for /pads: the "last used" stamp of a phone, in phoneDevice, at a phone's first request and then at most
// once in ten minutes. That is saved and told to the window like any change.)
// The pads and songs are made into text once and kept until the deck changes (changed() and missingIds() empty
// deckText); only "open" and "music" are worked out for each request.
function deckPart() {
  if (!deckText) {
    const songs = new Set(state.music.items.map(x => x.id));
    deckText = '"pads":' + JSON.stringify(state.pads.items.map(p => ({ id: p.id, name: p.name, color: p.color }))) +
      ',"songs":' + JSON.stringify(state.music.items.map(x => ({ id: x.id, name: x.name }))) +
      ',"missing":' + JSON.stringify(missList.filter(id => songs.has(id)));
  }
  return deckText;
}
// The song that is loaded, for a phone. The place in the song is worked out here, at the moment of the answer: where
// the window said it was, plus the time since then while it plays, and never past the end. So the phone needs no
// clock that agrees with this PC's. dur 0 = the length is not known (then there is no end to stop at).
function nowView() {
  const n = nowPlay;
  if (!n || !rt.engines || !state.music.items.some(x => x.id === n.id)) return { id: '', paused: true, pos: 0, dur: 0 };
  let pos = n.paused ? n.pos : n.pos + Math.max(0, performance.now() - n.at) / 1000;
  pos = Math.min(pos, n.dur > 0 ? n.dur : NOW_MAX);
  return { id: n.id, paused: n.paused, pos: Math.round(pos * 10) / 10, dur: Math.round(n.dur * 10) / 10 };
}
const deckJson = () => '{"open":' + (rt.engines > 0) + ',' + deckPart() + ',"music":' +
  JSON.stringify(Object.assign(nowView(), { send: state.music.send, mon: state.music.mon, shuffle: state.music.shuffle, repeat: state.music.repeat })) + '}';
// The page is read once and served from memory: one document, its one <style> and one <script>
// allowed by their hashes and nothing else (no other script, no framing). The only files it may load are
// the manifest and pictures this same server gives out ('self'): its Home screen icon.
let PHONE_PAGE = null, PHONE_CSP = '';
try {
  const html = fs.readFileSync(path.join(ROOT, 'phone', 'page.html'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');   // browsers hash it with plain line ends
  const hash = tag => { const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html); return m ? `'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'` : "'none'"; };
  PHONE_CSP = `default-src 'none'; script-src ${hash('script')}; style-src ${hash('style')}; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  PHONE_PAGE = Buffer.from(html, 'utf8');
} catch (e) { console.error('phone remote: page not found', e.message); }

// The manifest and the icon's pictures, by route. Made once, when the phone remote first starts, and kept.
let PHONE_OPEN = null;
function phoneOpen() {
  if (!PHONE_OPEN) {
    const by = {};
    // (if the drawing ever failed, the phone remote would still run: the five would then be answered with "not found")
    try { const made = phoneHome.files(); for (const p of Object.keys(made)) by['GET ' + p] = made[p]; } catch (e) { console.error('phone remote: the Home screen icon could not be made', e.message); }
    PHONE_OPEN = by;
  }
  return PHONE_OPEN;
}

let mainUp = false, phoneSrv = null, phoneTick = null, phoneAgain = null;
let codeUntil = 0, codeTimer = null, pairBad = 0, pairLockUntil = 0, pairLocks = 0, lockTimer = null;
// A fresh pairing code: 6 digits, shown only in the window. It works once, and for five minutes.
function newPhoneCode() {
  clearTimeout(codeTimer);
  const old = rt.phone.code;
  do rt.phone.code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); while (rt.phone.code === old);
  codeUntil = Date.now() + PHONE_CODE_MS;
  codeTimer = setTimeout(() => { if (phoneSrv && rt.phone.url) { newPhoneCode(); broadcast('state', view()); } }, PHONE_CODE_MS);
}
// Five wrong codes in a row (counted for everybody together): pairing shuts, and the code on show is replaced.
// It opens again by itself after a minute, then after two; the third time it stays shut until someone at the PC
// presses "New code". So a device on the network gets 15 guesses at a 6-digit code, not 5 a minute for ever,
// and the window says that it is happening (rt.phone.paused).
function lockPairing(now) {
  pairBad = 0; pairLocks++;
  clearTimeout(lockTimer);
  if (pairLocks >= PHONE_LOCKS) { pairLockUntil = Infinity; rt.phone.paused = 'stop'; }
  else {
    const ms = PHONE_LOCK_MS * 2 ** (pairLocks - 1);
    pairLockUntil = now + ms; rt.phone.paused = 'wait';
    lockTimer = setTimeout(() => { rt.phone.paused = ''; broadcast('state', view()); }, ms);
  }
  newPhoneCode();
  broadcast('state', view());
}
// a phone paired with the right code, or "New code" was pressed at the PC: pairing is open, and the count starts again
function unlockPairing() { clearTimeout(lockTimer); pairBad = 0; pairLocks = 0; pairLockUntil = 0; rt.phone.paused = ''; }
function stopPhone() {
  const s = phoneSrv; phoneSrv = null;
  clearTimeout(codeTimer); clearTimeout(phoneAgain); codeUntil = 0;
  rt.phone.url = ''; rt.phone.code = '';
  if (!s) return;
  try { s.close(); } catch { }
  for (const k of s.socks) try { k.destroy(); } catch { }     // off means off now, also for a phone that is connected
}
// Brings the phone server in line with the switch and with the PC's network: start, stop, or
// move to another address. Called when the main server is up, when the setting changes, and
// every few seconds while it is on (Wi-Fi can come, go or get a new address while TalkMix runs).
function syncPhone() {
  const was = JSON.stringify(rt.phone);
  clearInterval(phoneTick); phoneTick = null;
  if (!state.phone.on || !mainUp || closing) { stopPhone(); rt.phone.addrs = []; rt.phone.err = ''; }
  else {
    phoneTick = setInterval(syncPhone, 15000);
    if (!phoneNet || !PHONE_PAGE || !phoneHome) { stopPhone(); rt.phone.addrs = []; rt.phone.err = 'A TalkMix file is missing (the "phone" folder), so the phone remote cannot start.'; }
    else if (PHONE_HOST === null) { stopPhone(); rt.phone.addrs = []; rt.phone.err = 'TALKMIX_PHONE_HOST is not an address the phone remote may use.'; }
    else {
      // Only on the network it was switched on for (state.phone.net): on any other one it stays shut and says so.
      const pick = phoneFixed() || phoneNet.pickOnNet(phoneNets(), state.phone.addr, state.phone.net);
      if (pick.addr && PHONE_HOST) pick.addr = PHONE_HOST;      // a test start: whatever was chosen, listen on the one address it named
      rt.phone.addrs = pick.addrs;
      if (!pick.addr) { stopPhone(); rt.phone.err = pick.err; }
      else if (!phoneSrv || phoneSrv.addr !== pick.addr) { stopPhone(); startPhone(pick.addr, false); }
    }
  }
  if (JSON.stringify(rt.phone) !== was) broadcast('state', view());
}
const phoneNets = () => { if (PHONE_NETS) return PHONE_NETS; try { return os.networkInterfaces(); } catch { return {}; } };
// a test start that names its one address and no made-up networks: there is nothing to choose
const phoneFixed = () => PHONE_HOST && !PHONE_NETS ? { addr: PHONE_HOST, addrs: [{ addr: PHONE_HOST, name: 'test' }], err: '' } : null;
// The user used the switch, or picked under "Network": the network this PC is on at that moment is the one
// the phone remote may use from then on. It is kept with the settings, so TalkMix starting again or Wi-Fi
// dropping out does not move the phone remote to a network with another interface name or address range.
// (A network is known only by those two: see pickOnNet in phone/addr.js for the limit of that.)
function pinPhoneNet() {
  state.phone.net = null;
  if (!state.phone.on || !phoneNet || phoneFixed() || PHONE_HOST === null) return;
  const nets = phoneNets(), pick = phoneNet.pickAddr(nets, state.phone.addr);
  if (pick.addr) state.phone.net = phoneNet.netOf(nets, pick.addr);
}
function startPhone(addr, again) {
  phoneOpen();      // the icon is drawn before the first phone asks for it
  const srv = phoneSrv = http.createServer({ maxHeaderSize: 8192, connectionsCheckingInterval: 5000 }, (req, res) => phoneRequest(srv, req, res));
  srv.addr = addr; srv.self = `${addr}:${PHONE_PORT}`; srv.socks = new Set(); srv.per = new Map();
  srv.headersTimeout = 8000; srv.requestTimeout = 10000; srv.keepAliveTimeout = 4000; srv.maxConnections = 64;   // a stuck or greedy client cannot hold it up
  srv.on('connection', k => {
    // one device may hold a few connections, not all 64: else it could shut every phone out by sitting on them
    const from = String(k.remoteAddress), n = (srv.per.get(from) || 0) + 1;
    if (n > PHONE_PER_ADDR) { try { k.destroy(); } catch { } return; }
    srv.per.set(from, n); srv.socks.add(k);
    k.on('close', () => { srv.socks.delete(k); const m = srv.per.get(from) - 1; if (m > 0) srv.per.set(from, m); else srv.per.delete(from); });
  });
  srv.on('clientError', (e, k) => { try { k.destroy(); } catch { } });
  srv.on('error', e => {
    if (phoneSrv !== srv) return;
    const was = JSON.stringify(rt.phone);
    stopPhone();
    // switched off and on again within a moment: the port may not be free yet, so one more try before saying so
    if (e.code === 'EADDRINUSE' && !again) { phoneAgain = setTimeout(() => { if (!phoneSrv && state.phone.on && mainUp && !closing) startPhone(addr, true); }, 400); return; }
    rt.phone.err = e.code === 'EADDRINUSE' ? `Another program is using port ${PHONE_PORT}, so the phone remote cannot start.`
      : e.code === 'EADDRNOTAVAIL' ? 'This PC is not on a home network.' : `Windows did not let the phone remote start. Close TalkMix and open it again. (${e.code || e.message})`;
    if (JSON.stringify(rt.phone) !== was) broadcast('state', view());
  });
  srv.listen(PHONE_PORT, addr, () => {       // this one address only, never all of them
    if (phoneSrv !== srv) return;
    rt.phone.url = `http://${srv.self}/`; rt.phone.err = '';
    newPhoneCode();
    broadcast('state', view());
  });
}
function psend(res, code, body, headers) {
  const page = Buffer.isBuffer(body);
  const data = page ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');      // a text is JSON that is finished already (deckJson)
  res.writeHead(code, Object.assign({ 'Content-Type': page ? 'text/html; charset=utf-8' : 'application/json', 'Content-Length': data.length,
    'Content-Security-Policy': page ? PHONE_CSP : "default-src 'none'; frame-ancestors 'none'" }, PHONE_HEAD, headers));
  res.end(data);
}
// the paired phone this request comes from, or null. Tokens are compared as hashes, in constant time.
function phoneDevice(req) {
  const t = req.headers['x-talkmix-token'];
  if (typeof t !== 'string' || !/^[0-9a-f]{64}$/.test(t)) return null;
  const h = sha256(t);
  let found = null;
  for (const d of state.phone.devices) if (crypto.timingSafeEqual(h, Buffer.from(d.hash, 'hex'))) found = d;
  // "last used", for the list in the window (which shows the day): noted every ten minutes at most, so a
  // phone that asks every few seconds does not keep the settings file and the window busy
  if (found && Date.now() - found.used > 600000) { found.used = Date.now(); changed(); }
  return found;
}
// What a phone sent: a small JSON object. Resolves to the object, or to the status to refuse with.
function phoneBody(req) {
  return new Promise(resolve => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return resolve(403);
    if (+req.headers['content-length'] > PHONE_BODY) return resolve(413);
    const chunks = []; let size = 0, done = false;
    req.on('data', c => { if (done) return; size += c.length; if (size > PHONE_BODY) { done = true; resolve(413); } else chunks.push(c); });
    req.on('end', () => {
      if (done) return;
      done = true;
      try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(j && typeof j === 'object' && !Array.isArray(j) ? j : 400); } catch { resolve(400); }
    });
    req.on('error', () => { if (!done) { done = true; resolve(400); } });
  });
}
function phonePair(body, res) {
  const now = Date.now();
  if (now < pairLockUntil) return psend(res, 429, { error: pairLockUntil === Infinity ? 'Too many wrong codes. Press "New code" in TalkMix on your PC, then use that code.' : 'Too many wrong codes. Wait a few minutes, then use the new code shown in TalkMix.' });
  const given = typeof body.code === 'string' ? body.code : '';
  const right = !!rt.phone.code && now < codeUntil && crypto.timingSafeEqual(sha256(given), sha256(rt.phone.code));
  if (!right) {
    // wrong codes are counted for everybody together, and the reply never says how close it was
    if (++pairBad >= 5) lockPairing(now);
    return psend(res, 403, { error: 'That code is not right. Type the code shown in TalkMix on your PC.' });
  }
  if (state.phone.devices.length >= PHONE_MAX) {
    // this reply gives away that the code was right, so that code is spent too
    newPhoneCode(); broadcast('state', view());
    return psend(res, 403, { error: `${PHONE_MAX} phones are already paired. Remove one in TalkMix on your PC, then use the new code shown there.` });
  }
  const token = crypto.randomBytes(32).toString('hex');
  state.phone.devices.push({ id: newId(), name: phoneName(body.name), hash: sha256(token).toString('hex'), added: now, used: 0 });   // the token itself is never kept
  unlockPairing();
  newPhoneCode();       // a code works once
  changed();
  psend(res, 200, { token });
}
async function phoneRequest(srv, req, res) {
  try {
    // The gate, before any route. Only a browser that was pointed at this exact address gets
    // further: a web page elsewhere (wrong Origin), a name that was made to point here (wrong
    // Host) and every permission question a browser asks for another site (OPTIONS) are refused.
    const no = (code, error, headers) => psend(res, code, { error }, headers);
    if (srv !== phoneSrv || req.headers.host !== srv.self) return no(403, 'forbidden');
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== 'http://' + srv.self) return no(403, 'forbidden');
    if (req.method === 'OPTIONS') return no(403, 'forbidden');
    // the path exactly as it was sent (never tidied up, so "/x/../pads" is not "/pads")
    const route = req.method + ' ' + String(req.url).split('?')[0];
    if (route === 'GET /') return psend(res, 200, PHONE_PAGE);
    // The Home screen's five: the manifest and the icon. They are the same bytes for everybody and say nothing about
    // this PC, the deck or pairing, so no token is asked for (a browser fetches them by itself and cannot send one).
    // Another site may not use them. A request the browser marks as another site's is refused here; but to a plain
    // http address on the home network browsers send no such mark, so there it is the header sent with every reply
    // (PHONE_HEAD: "not for another website") that keeps them from it.
    if (['GET /app.webmanifest', 'GET /icon-192.png', 'GET /icon-512.png', 'GET /icon-maskable-512.png', 'GET /apple-touch-icon.png'].includes(route)) {
      const f = phoneOpen()[route], from = req.headers['sec-fetch-site'];
      if (!f) return no(404, 'not found');
      if (from && from !== 'same-origin' && from !== 'none') return no(403, 'forbidden');
      return psend(res, 200, f.body, { 'Content-Type': f.type, 'Cache-Control': f.keep, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
    }
    if (!['POST /pair', 'GET /pads', 'GET /deck', 'POST /cmd', 'POST /set', 'POST /unpair'].includes(route)) return no(404, 'not found');
    const sfs = req.headers['sec-fetch-site'];          // browsers that send it say where the request was made
    if (sfs && sfs !== 'same-origin') return no(403, 'forbidden');
    const dev = route === 'POST /pair' ? null : phoneDevice(req);
    if (route !== 'POST /pair' && !dev) return no(401, 'This phone is not paired.');
    let body = {};
    if (req.method === 'POST') {
      body = await phoneBody(req);
      if (body === 413) { req.resume(); return no(413, 'too large', { Connection: 'close' }); }
      if (typeof body === 'number') return no(body, 'bad request');
      if (srv !== phoneSrv) return no(403, 'forbidden');      // switched off while the request came in
      if (dev && !state.phone.devices.includes(dev)) return no(401, 'This phone is not paired.');      // removed while the request came in
    }
    if (route === 'POST /pair') return phonePair(body, res);
    if (route === 'GET /pads') return psend(res, 200, { open: rt.engines > 0, pads: state.pads.items.map(p => ({ id: p.id, name: p.name, color: p.color })) });
    if (route === 'GET /deck') return psend(res, 200, deckJson());
    if (route === 'POST /cmd') { const [code, reply] = runCmd(body, false); return psend(res, code, code === 200 ? { ok: true } : reply); }
    if (route === 'POST /set') return psend(res, ...phoneSet(body));
    // POST /unpair: this phone forgets TalkMix, and TalkMix forgets this phone
    const i = state.phone.devices.indexOf(dev);
    if (i >= 0) { state.phone.devices.splice(i, 1); changed(); }
    psend(res, 200, { ok: true });
  } catch (e) {
    if (!res.headersSent) psend(res, 400, { error: 'bad request' });
    else res.end();
  }
}

let uploadHeld = 0;                         // bytes of the uploads that are coming in right now, as announced
const UPLOAD_HELD_MAX = 800 << 20;          // two of the largest files
const server = http.createServer(async (req, res) => {
  try {
    if (!gate(req, res)) return;
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const p = url.pathname;
    const who = asker(req);
    // Requests a web page sneaks in (a picture, sound, script or link tag) carry no Origin, so gate() does
    // not see them; but the browser marks them as coming from another site. None of them gets an answer.
    if (who === 'web' && p.startsWith('/api/')) return send(res, 403, 'forbidden');
    // A browser add-on gets its short list and nothing else, not even the page's own files. (A request that
    // only looks like an add-on's, with no Origin to say so, may still load the page's files: they are no secret.)
    if (who === 'ext' && (p.startsWith('/api/') || req.headers.origin)) return await extRequest(req, res, p);

    if (req.method === 'GET') {
      if (p === '/api/state') return send(res, 200, view());
      if (p === '/api/events') {
        const engine = url.searchParams.get('role') === 'engine';
        // a few programs may listen for news, not any number of them (each one is a connection held open)
        if (!engine && [...clients].filter(x => !x.engine).length >= MAX_LISTENERS) return send(res, 503, 'too many listeners');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        const c = { res, engine, id: String(url.searchParams.get('id') || '').slice(0, 64) };
        if (engine) {
          // One mixer only, whatever browser it runs in: a second one would double every sound.
          // The same window coming back (same id) replaces its old connection; any other is
          // told to wait and asks again by itself.
          const other = [...clients].find(x => x.engine);
          // (it is taken off the list at once: its connection is ended here, and news written to it after that would be an error)
          if (other && c.id && other.id === c.id) { other.engine = false; clients.delete(other); try { other.res.end(); } catch { } }
          else if (other) { res.write('retry: 2000\nevent: dup\ndata: {}\n\n'); return res.end(); }
          winKey = crypto.randomBytes(24).toString('hex');      // the accepted mixer, and nobody else, is told the window's key
          res.write(`event: key\ndata: ${JSON.stringify({ key: winKey })}\n\n`);
        }
        clients.add(c);
        if (engine) nowPlay = null;  // what the mixer before it said was playing is forgotten: this one reports for itself
        res.write(`retry: 1000\nevent: state\ndata: ${JSON.stringify(view())}\n\n`);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => { clearInterval(ping); clients.delete(c); if (engine) engineCountChanged(); });
        if (c.engine) engineCountChanged();
        return;
      }
      if (p === '/api/file') {
        const item = findItem(url.searchParams.get('id'));
        if (!item) return send(res, 404, 'not found');
        return serveFile(req, res, item.file, AUDIO_EXT[path.extname(item.file).toLowerCase()] || 'application/octet-stream');
      }
      // the sound of a program: for TalkMix's own window only (it shows the key it was told), see serveTap for the rest
      if (p === '/api/tap') return fromWindow(req) ? serveTap(req, res, url.searchParams.get('app')) : send(res, 403, 'forbidden');
      // static page files. Another website may link to TalkMix's page (it then opens in a tab of its own), but
      // it gets none of the files for a tag of its own: a picture or script tag would tell it TalkMix is running.
      if (who === 'web' && !pageLoad(req)) return send(res, 403, 'forbidden');
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.join(PUBLIC, rel);
      const type = STATIC_TYPES[path.extname(file).toLowerCase()];
      if (!type || !file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found');
      // never inside a frame on another page: its buttons could be covered up and clicked through
      const more = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" };
      // the page itself, being opened in a browser: from here on the browser shows this cookie with what the page asks
      // (Windows also finds the file as INDEX.HTML)
      if (rel.toLowerCase() === 'index.html' && pageLoad(req)) more['Set-Cookie'] = `${PAGE_COOKIE}=${pageKey}; Path=/; HttpOnly; SameSite=Strict`;
      return serveFile(req, res, file, type, more);
    }

    if (req.method !== 'POST') return send(res, 405, 'method not allowed');

    if (p === '/api/upload') {
      const kind = url.searchParams.get('kind') === 'music' ? 'music' : 'pads';
      const raw = String(url.searchParams.get('name') || '');
      const rawExt = path.extname(raw), ext = rawExt.toLowerCase();     // before the name is shortened
      // The window sends the file itself. A form on a web page can only send these three kinds, and a browser
      // too old to mark where a request comes from would let such a form through: so they are refused.
      if (/^\s*(multipart\/form-data|application\/x-www-form-urlencoded|text\/plain)\b/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'Send the sound file itself, not a web form.' }, { Connection: 'close' });
      if (!AUDIO_EXT[ext]) return send(res, 400, { error: 'That file type is not supported. Use mp3, wav, ogg, m4a, flac or opus.' });
      const LIMIT = 400 << 20;
      if (+req.headers['content-length'] > LIMIT) return send(res, 413, { error: 'That file is too big (the limit is 400 MB).' }, { Connection: 'close' });
      // A file is held in memory until it is whole, so only so much may be on its way in at one time
      // (the window sends one file after the other). A request that does not say its size counts as the largest.
      const room = +req.headers['content-length'] || LIMIT;
      if (uploadHeld + room > UPLOAD_HELD_MAX) return send(res, 503, { error: 'Too many files are being added at once. Wait a moment and try again.' }, { Connection: 'close' });
      uploadHeld += room;
      let body;
      try { body = await readBody(req, LIMIT); } finally { uploadHeld -= room; }
      if (!body.length) return send(res, 400, { error: 'empty file' });
      const id = newId();
      const file = path.join(LIB, id + ext);
      fs.writeFileSync(file, body);
      const item = addItem(kind, path.basename(raw, rawExt), file);
      changed();
      return send(res, 200, { ok: true, id: item.id });
    }

    const body = await readJson(req);

    if (p === '/api/patch') return send(res, ...applyPatch(body.set && typeof body.set === 'object' ? body.set : {}));
    if (p === '/api/pad') {
      const pad = state.pads.items.find(x => x.id === body.id);
      if (!pad) return send(res, 404, { error: 'no such pad' });
      // a hotkey that is refused is refused out loud, and then nothing of the request is saved
      if ('hotkey' in body && !hotkey(body.hotkey)) return send(res, 400, { error: HOTKEY_MSG });
      if ('name' in body) pad.name = cleanName(body.name);
      if ('color' in body && /^#[0-9a-f]{6}$/i.test(body.color)) pad.color = body.color;
      if ('vol' in body && num(0, 1.5)(body.vol)) pad.vol = body.vol;
      if ('hotkey' in body) pad.hotkey = body.hotkey;
      changed();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/remove') {
      const kind = body.kind === 'music' ? 'music' : 'pads';
      const i = state[kind].items.findIndex(x => x.id === body.id);
      if (i < 0) return send(res, 404, { error: 'not found' });
      const [item] = state[kind].items.splice(i, 1);
      // only a file inside TalkMix's own library folder is ever deleted (a settings file edited by hand may name others)
      if (inLib(item.file) && !findItem(item.id)) fs.unlink(item.file, () => { });
      changed();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/starter') {      // "Add the starter sounds": the ones that are not in the deck come (back), none comes twice
      let n;
      try { n = await addStarter(); }
      catch (e) { console.error('starter sounds not added:', e.message); return send(res, 500, { error: starterError(e) }); }
      return send(res, 200, { ok: true, pads: n.pads, music: n.music });
    }
    if (p === '/api/move') {
      const kind = body.kind === 'music' ? 'music' : 'pads';
      const items = state[kind].items;
      const i = items.findIndex(x => x.id === body.id);
      if (i < 0 || !Number.isInteger(body.to)) return send(res, 400, { error: 'bad move' });
      const [item] = items.splice(i, 1);
      items.splice(Math.max(0, Math.min(items.length, body.to)), 0, item);
      changed();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/cmd') return send(res, ...runCmd(body, true));
    if (p === '/api/phone/remove') {      // "Remove" next to a paired phone: its token stops working at once
      const i = state.phone.devices.findIndex(d => d.id === body.id);
      if (i < 0) return send(res, 404, { error: 'not found' });
      state.phone.devices.splice(i, 1);
      changed();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/phone/new-code') {    // "New code": the one on show stops working
      if (!phoneSrv || !rt.phone.url) return send(res, 400, { error: 'The phone remote is switched off.' });
      unlockPairing();      // pressed by the person at the PC: pairing is open again, also after wrong codes
      newPhoneCode();
      broadcast('state', view());
      return send(res, 200, { ok: true });
    }
    // The next two decide which microphone Windows uses, on the word of the request (device names): so only
    // the window is believed, and it shows its key. A program that can merely reach this port is refused.
    if ((p === '/api/status' || p === '/api/fix-mic') && !fromWindow(req)) return send(res, 403, WINDOW_ONLY);
    // What is playing: { id, paused, pos, dur }. For paired phones only (see nowPlay), and believed from the window
    // only, with its key: any other program could otherwise make the phones show what it likes. Nothing but these
    // four is read, no name and no path among them. The id counts only when it is the id of a song in the deck;
    // anything else means "no song is loaded". No news is sent and nothing is saved.
    if (p === '/api/now') {
      if (!fromWindow(req)) return send(res, 403, WINDOW_ONLY);
      if (typeof body.paused !== 'boolean') return send(res, 400, { error: 'bad report' });
      const secs = v => typeof v === 'number' && isFinite(v) && v >= 0 && v <= NOW_MAX ? v : 0;
      const id = typeof body.id === 'string' && state.music.items.some(x => x.id === body.id) ? body.id : '';
      const dur = secs(body.dur), pos = secs(body.pos);
      nowPlay = id ? { id, paused: body.paused, pos: dur > 0 && pos > dur ? dur : pos, dur, at: performance.now() } : null;
      return send(res, 200, { ok: true });
    }
    if (p === '/api/status') {   // the window reports which devices it actually opened
      const str = v => typeof v === 'string' ? v.slice(0, 200) : '';
      const mic = str(body.mic), sendTo = str(body.send);
      if (mic !== rt.mic || sendTo !== rt.send) { rt.mic = mic; rt.send = sendTo; rt.defmicErr = ''; syncDefMic(); broadcast('state', view()); }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/fix-mic') {  // "Fix it" / "Fix my microphone": take the Windows default microphone again
      return fixDefMic(r => send(res, 200, Object.assign({ ok: true }, r)));
    }
    if (p === '/api/show') return send(res, ...showWindow());
    send(res, 404, 'not found');
  } catch (e) {
    if (!res.headersSent) send(res, 400, { error: e.message });
    else res.end();
  }
});

server.on('error', e => {
  if (e.code !== 'EADDRINUSE') { console.error(e); process.exit(1); }
  // The port is taken. If that is TalkMix, ask it to show its window and leave.
  // If it is some other program, leave with code 3 so TalkMix.exe can say so.
  const quit = code => { process.exitCode = code; setTimeout(() => process.exit(code), 50); };
  const probe = http.get({ host: HOST, port: PORT, path: '/api/state', timeout: 2500 }, r1 => {
    let t = '';
    r1.on('data', d => { if (t.length < (4 << 20)) t += d; });
    r1.on('end', () => {
      let mine = false;
      try { mine = JSON.parse(t).app === 'talkmix'; } catch { }
      if (!mine) return quit(3);
      const r = http.request({ host: HOST, port: PORT, path: '/api/show', method: 'POST', headers: { 'Content-Type': 'application/json' } }, r2 => {
        let b = '';
        r2.on('data', d => { b += d; });
        r2.on('end', () => {
          let leaving = false;
          try { leaving = JSON.parse(b).closing === true; } catch { }
          if (leaving && listenTries++ < 5) setTimeout(listen, 1500); else quit(0);    // that copy is closing: take over from it
        });
      });
      r.on('error', () => { if (listenTries++ < 5) setTimeout(listen, 1000); else quit(1); });
      r.end('{}');
    });
  });
  probe.on('timeout', () => probe.destroy(new Error('timeout')));
  probe.on('error', () => quit(3));
});
let listenTries = 0;
const listen = () => server.listen(PORT, HOST);
server.once('listening', () => {
  console.log(`TalkMix on http://${HOST}:${PORT}/  data in ${DATA}`);
  recoverDefMic();
  syncHotkeys();
  mainUp = true; syncPhone();
  armExit(60000);            // nothing ever connected: do not linger forever
  let opened = false;
  const open = () => {
    if (opened) return;
    opened = true;
    // TalkMix.exe sets this when a TalkMix window is still open from a copy that died: that
    // window reconnects by itself within a second or two, so only open a new one if it does not.
    if (process.env.TALKMIX_EXPECT_WINDOW) setTimeout(() => { if (!rt.engines) openWindow(); }, 3500);
    else openWindow();
  };
  // A first start (see firstStart): the starter sounds are added once, unasked, and the window opens when they
  // are there, so it never shows an empty deck first. The settings are saved at once; from then on this data
  // folder is an existing deck, and no later start adds anything by itself. If they cannot be made, TalkMix
  // starts without them and says why on the console; and the window never waits longer than 15 seconds for them.
  // (Looked at once more here: only the copy that got the port goes on, and another copy may have just closed.)
  if (FIRST_START && !NO_STARTER && firstStart()) {
    // The window is on its way from this moment. If TalkMix.exe is started a second time before the sounds are
    // there, or "Open TalkMix" is pressed in the add-on, showWindow() must not open a window of its own.
    lastOpen = Date.now();
    const late = setTimeout(open, 15000);
    // A save that fails (another program holds the file for a moment, the disk is full) is not a failure to add
    // the sounds, and it is tried again a few times: with no settings file on disk the next start would count as
    // a first start once more and add a second set.
    const saveFirst = left => {
      try { saveNow(); }
      catch (e) { console.error('save failed', e.message); if (left > 0) saveTimer = setTimeout(saveFirst, 2000, left - 1); }
    };
    addStarter().then(() => saveFirst(5), e => console.error('starter sounds not added:', e.message)).then(() => { clearTimeout(late); open(); });
  }
  else open();
});
listen();
