'use strict';
// Checks the phone remote and the "play by name" commands for button tools.
// Nothing real is touched and nothing shows on screen: the server runs on its own two ports
// with a throwaway data folder, the phone server is told to listen on 127.0.0.1 only
// (TALKMIX_PHONE_HOST), "the TalkMix window" is a plain connection made by this test, and
// "the phone" is this test's own requests plus one hidden (headless) browser: 320 px wide at first, and
// later set to four phone sizes for the page's two tabs (section 18c). For the page as an app on the Home screen a
// second hidden browser is started as an app window (no browser bar), with a pretended notch and gesture bar.
//   node test\phone-test.js
// TALKMIX_PHONE_SHOT=<file.png> also saves pictures of the phone page (each tab at each size) and the icon's pictures.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net'), crypto = require('crypto'), zlib = require('zlib');
const util = require('./util');
const phoneNet = require('../phone/addr');

const PORT = 38951, PPORT = 38952, LOCK_MS = 1500;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-phone-'));
const data = path.join(tmp, 'data');
const base = `http://127.0.0.1:${PORT}`, pbase = `http://127.0.0.1:${PPORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
// (a pairing code of the test server is never printed: a number of exactly six digits in what a check has to say is written as "a code")
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + String(detail).replace(/(?<![\d.])\d{6}(?![\d.])/g, 'a code') + ']' : '')); };
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await sleep(40); } return -1; };
const J = x => JSON.stringify(x);

// ---- requests ----
// eng = the stand-in for the TalkMix window (see engine() below). mark = how many commands it
// had been sent when the last request went out, so "the command this request caused" can be told
// from the ones before it.
let eng = null, mark = 0;
const setMark = () => { mark = eng ? eng.cmds.length : 0; };
function request(port, method, p, body, headers) {
  setMark();
  return new Promise(resolve => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: Object.assign({}, headers), agent: false }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks), text = buf.toString(); let json = null; try { json = JSON.parse(text); } catch { } resolve({ status: res.statusCode, headers: res.headers, text, json, buf }); });
      res.on('error', e => resolve({ status: 0, headers: {}, text: '', json: null, error: e.code }));
    });
    r.on('error', e => resolve({ status: 0, headers: {}, text: '', json: null, error: e.code }));
    r.end(body);
  });
}
const JSON_HEAD = { 'Content-Type': 'application/json' };
// the main server (what the window and button tools talk to)
const get = p => request(PORT, 'GET', p);
const post = (p, obj, headers) => request(PORT, 'POST', p, J(obj || {}), Object.assign({}, JSON_HEAD, headers));
const state = async () => (await get('/api/state')).json;
const patch = set => post('/api/patch', { set });
// the phone server. Every reply is looked at: none may carry an Access-Control header, all must say "do not keep" and "do not guess the type".
const seen = { n: 0, cors: 0, loose: 0, open: 0 };
async function ph(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({}, opt.headers);
  if (opt.token) headers['X-TalkMix-Token'] = opt.token;
  let body = opt.raw;
  if (opt.body !== undefined) { body = J(opt.body); headers['Content-Type'] = headers['Content-Type'] || 'application/json'; }
  const r = await request(PPORT, method, p, body, headers);
  if (r.status) {
    seen.n++;
    if (Object.keys(r.headers).some(h => /^access-control-/i.test(h))) seen.cors++;
    if (r.headers['cache-control'] !== 'no-store' || r.headers['x-content-type-options'] !== 'nosniff') seen.loose++;
    if (r.headers['cross-origin-resource-policy'] !== 'same-origin') seen.open++;      // "not for another website": on every reply, also a refusal
  }
  return r;
}
// What a phone's browser asks for by itself when the page is put on the Home screen: the manifest (the app's name
// and the list of its icons) and four pictures of the icon. A browser may keep them, so the ones that are given
// are asked for here and not through ph(), which wants "do not keep" of every reply. (Refusals go through ph().)
const HOME = ['/app.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png'];
const homeGet = (p, headers) => request(PPORT, 'GET', p, undefined, headers);
// "Remove this phone" on the page, both taps. The page does not take a second one within half a second of the first.
const LEAVE = `(async () => { const b = document.getElementById('forget'); b.click(); await new Promise(r => setTimeout(r, 700)); b.click(); return 1; })()`;
const sha256hex = b => crypto.createHash('sha256').update(b).digest('hex');
// Reads a PNG file with nothing but this code: its size and every pixel (red, green, blue, "how solid").
// ok false: it is not a sound PNG of that kind, and why says what is wrong.
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) { c ^= buf[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ -1) >>> 0; }
function readPng(buf) {
  const out = { ok: false, why: '', w: 0, h: 0, px: null, chunks: [] };
  if (!Buffer.isBuffer(buf) || buf.length < 57 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') { out.why = 'no PNG signature'; return out; }
  const idat = []; let at = 8, depth = 0, type = 0, lace = 0;
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at), name = buf.subarray(at + 4, at + 8).toString('latin1');
    if (at + 12 + len > buf.length) { out.why = 'the part "' + name + '" runs past the end'; return out; }
    if (crc32(buf.subarray(at + 4, at + 8 + len)) !== buf.readUInt32BE(at + 8 + len)) { out.why = 'wrong checksum in "' + name + '"'; return out; }
    const body = buf.subarray(at + 8, at + 8 + len);
    out.chunks.push(name);
    if (name === 'IHDR' && len === 13) { out.w = body.readUInt32BE(0); out.h = body.readUInt32BE(4); depth = body[8]; type = body[9]; lace = body[12]; }
    if (name === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  if (at !== buf.length || out.chunks[0] !== 'IHDR' || out.chunks[out.chunks.length - 1] !== 'IEND') { out.why = 'parts: ' + out.chunks.join(' '); return out; }
  if (depth !== 8 || type !== 6 || lace !== 0 || !out.w || !out.h) { out.why = 'not 8 bits a colour with "how solid": ' + [depth, type, lace, out.w, out.h].join(); return out; }
  let raw; try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch { out.why = 'the pixels cannot be unpacked'; return out; }
  const row = out.w * 4;
  if (raw.length !== out.h * (row + 1)) { out.why = 'not the stated number of pixels'; return out; }
  const px = Buffer.alloc(out.h * row);
  for (let y = 0; y < out.h; y++) {
    const f = raw[y * (row + 1)], src = y * (row + 1) + 1, dst = y * row;
    if (f > 4) { out.why = 'an unknown kind of line'; return out; }
    for (let i = 0; i < row; i++) {
      const a = i >= 4 ? px[dst + i - 4] : 0, b = y ? px[dst - row + i] : 0, c = i >= 4 && y ? px[dst - row + i - 4] : 0;
      let add = 0;
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + i] = (raw[src + i] + add) & 255;
    }
  }
  out.ok = true; out.px = px;
  return out;
}
// a request typed out by hand, for what Node's client will not send; gives the status of the reply (0: none)
const rawStatus = text => new Promise(res => {
  const k = net.connect(PPORT, '127.0.0.1'); let t = '';
  const done = () => { clearTimeout(timer); k.destroy(); const m = /^HTTP\/1\.[01] (\d{3})/.exec(t); res(m ? +m[1] : 0); };
  const timer = setTimeout(done, 3000);
  k.on('connect', () => k.write(text)); k.on('data', d => { t += d; }); k.on('close', done); k.on('error', done);
});
// a request whose body is sent in two halves, for "what if something changes while it is still coming in"
function halfRequest(head, firstHalf) {
  const k = net.connect(PPORT, '127.0.0.1'); let t = '';
  const closed = new Promise(res => k.on('close', res));
  k.on('data', d => { t += d; }); k.on('error', () => { });
  k.on('connect', () => k.write(head + firstHalf));
  return { finish: async rest => { k.write(rest); await Promise.race([closed, sleep(3000)]); k.destroy(); const m = /^HTTP\/1\.[01] (\d{3})/.exec(t); return m ? +m[1] : 0; } };
}
// what a listener on the main server's events is told about the state (a browser add-on, when headers name one;
// status = the server's answer to its asking: an add-on is turned away)
function listener(headers) {
  const l = { states: [], status: 0, req: null };
  l.req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: headers || {}, agent: false }, res => {
    l.status = res.statusCode;
    let buf = '';
    res.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block), dt = /^data: (.*)$/m.exec(block);
        if (ev && ev[1] === 'state' && dt) l.states.push(JSON.parse(dt[1]));
      }
    });
    res.on('error', () => { });
  });
  l.req.on('error', () => { });
  return l;
}
const portOpen = port => new Promise(res => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });
const code = async () => (await state()).rt.phone.code;
const pair = async name => ph('POST', '/pair', { body: { code: await code(), name: name || 'Test phone' } });
const hex64 = () => crypto.randomBytes(32).toString('hex');

// ---- stand-ins ----
function startServer(extra, script) {
  const env = Object.assign({}, process.env, { TALKMIX_PORT: String(PORT), TALKMIX_DATA: data, TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_KEEP_ALIVE: '1', TALKMIX_NO_DEFMIC: '1',
    TALKMIX_PHONE_HOST: '127.0.0.1', TALKMIX_PHONE_PORT: String(PPORT), TALKMIX_PHONE_LOCK_MS: String(LOCK_MS) }, extra);
  for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
  const s = spawn(process.execPath, [script || path.join(__dirname, '..', 'server.js')], { env, stdio: util.OWN_STDIO, windowsHide: true });
  s.gone = false; s.on('exit', () => { s.gone = true; });
  started = util.ownPort(s, PORT);
  return s;
}
let started = null;        // has the server started last got the port? (see util.ownPort)
const waitUp = async () => { if (!(await started)) throw new Error(util.portBusy(PORT)); if (await until(async () => (await get('/api/state')).status === 200, 8000) < 0) throw new Error('the test server did not start'); };
const stopServer = async s => { if (!s || s.gone) return; try { s.kill(); } catch { } await until(() => s.gone, 4000); };
// the TalkMix window: the mixer page's connection. Remembers every command it is sent, the key it is told
// (the window shows that key with its reports), and how many times it was sent the state (the "news").
function engine() {
  const e = { cmds: [], req: null, key: '', states: 0 };
  e.req = http.get(base + '/api/events?role=engine&id=phone-test', res => {
    let buf = '';
    res.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block), dt = /^data: (.*)$/m.exec(block);
        if (ev && ev[1] === 'cmd' && dt) e.cmds.push(JSON.parse(dt[1]));
        if (ev && ev[1] === 'key' && dt) e.key = JSON.parse(dt[1]).key;
        if (ev && ev[1] === 'state') e.states++;
      }
    });
    res.on('error', () => { });
  });
  e.req.on('error', () => { });
  // the first command that arrived since the last request was sent (null: none came)
  e.next = async () => { const n = mark; await until(() => e.cmds.length > n, 2000); return e.cmds.length > n ? e.cmds[n] : null; };
  return e;
}
const engines = async n => until(async () => (await state()).rt.engines === n, 3000);
function findEdge() {
  const { ProgramFiles: a, 'ProgramFiles(x86)': b, LOCALAPPDATA: l } = process.env;
  const c = [];
  for (const p of [b, a].filter(Boolean)) {
    c.push(path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) c.push(path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe')); } catch { }
  }
  if (l) c.push(path.join(l, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
  return c.find(x => fs.existsSync(x));
}
// The hidden browser that plays the phone: no window, no sound, a throwaway profile. With exe it is started first;
// without, the one that already runs on that profile is used again. Gives what is needed to drive its page:
//   cdp(method, params)  a DevTools command            ev(expression)  run JavaScript in the page, get its value
//   tap(expression)      the same, as a press whose command is then looked for (eng.next())
//   evUntil(expr, ms)    wait until it is true         shot(name)      a picture, only when TALKMIX_PHONE_SHOT names a file
//   violations           what the browser blocked      errors          what the page's own script threw
//   reqs                 every request the page sent: { method, path, body, at (seconds) }; no header is kept
//   on(event, fn)        be told of one kind of DevTools event (fn null: no longer)
// app = an address: the browser is started as an app window on it (hidden like the other), which is how a page
// opened from the Home screen as an app of its own looks to itself: no browser bar, "display-mode: standalone".
async function hiddenPhone(profile, exe, app) {
  if (exe) spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--mute-audio', '--no-first-run', '--no-default-browser-check', '--window-size=320,640', app ? '--app=' + app : 'about:blank'], { stdio: 'ignore' }).on('error', () => { });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    await sleep(250);
    try {
      const tabs = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(profile)}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej));
      const pg = tabs.find(t => t.type === 'page');
      if (pg) wsUrl = pg.webSocketDebuggerUrl;
    } catch { }
  }
  if (!wsUrl) throw new Error('the hidden browser did not start');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('could not reach the hidden browser')); });
  let seq = 0; const waiters = new Map(), violations = [], errors = [], reqs = [], told = {};
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
    else if (m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text)) violations.push(m.params.entry.text);
    else if (m.method === 'Runtime.exceptionThrown') errors.push(String((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text).slice(0, 200));
    else if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, path: m.params.request.url.replace(/^https?:\/\/[^/]+/, ''), body: m.params.request.postData || '', at: m.params.timestamp });
    else if (told[m.method]) told[m.method](m.params);
  };
  const cdp = (method, params) => new Promise(res => { const id = ++seq; waiters.set(id, res); ws.send(J({ id, method, params })); });
  const ev = async expr => { const m = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (!m.result || m.result.exceptionDetails) throw new Error('page: ' + J(m.result ? m.result.exceptionDetails.exception : m.error)); return m.result.result.value; };
  const tap = expr => { setMark(); return ev(expr); };      // a press on the phone page whose command is then looked for
  const evUntil = (expr, t) => until(async () => { try { return await ev(expr); } catch { return false; } }, t);
  const shot = async name => { const f = process.env.TALKMIX_PHONE_SHOT; if (!f) return; const pic = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f.replace(/\.png$/i, '') + '-' + name + '.png', Buffer.from(pic.result.data, 'base64')); };
  await cdp('Log.enable'); await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  return { ws, cdp, ev, tap, evUntil, shot, violations, errors, reqs, on: (name, fn) => { told[name] = fn; } };
}

// Settings as a TalkMix from before the phone remote left them: no "phone" at all.
// The names are written straight into the file, so the odd one is not tidied on the way in.
const PADS = [
  { id: 'aa0000000001', name: 'Airhorn', file: 'C:\\talkmix-test-nowhere\\airhorn.wav', color: '#e5484d', vol: 1, hotkey: null },
  { id: 'aa0000000002', name: 'Ba dum tss', file: 'C:\\talkmix-test-nowhere\\badum.wav', color: '#ffc53d', vol: 0.7, hotkey: null },
  { id: 'aa0000000003', name: 'airhorn', file: 'C:\\talkmix-test-nowhere\\second.wav', color: '#3e63dd', vol: 1, hotkey: null },
  { id: 'aa0000000004', name: '<b>Bold</b> & "quoted"', file: 'C:\\talkmix-test-nowhere\\odd.wav', color: '#46a758', vol: 1, hotkey: null },
];
// Songs, for the phone's Music tab. Their files are not there either: nothing is ever played in this test.
const SONGS = [
  { id: 'bb0000000001', name: 'Song one', file: 'C:\\talkmix-test-nowhere\\one.mp3' },
  { id: 'bb0000000002', name: '<i>Song</i> two & "more"', file: 'C:\\talkmix-test-nowhere\\two.mp3' },
  { id: 'bb0000000003', name: 'Song three', file: 'C:\\talkmix-test-nowhere\\three.mp3' },
];
const NO_WINDOW = "TalkMix's window is not open, so nothing was played.";
const NO_WINDOW_SET = "TalkMix's window is not open, so nothing was changed.";

(async () => {
  let server = null, edge = false, blocker = null, ws = null;
  try {
    // ---- 0. which address the phone remote picks (no server needed) ----
    const v4 = (address, internal) => ({ address, family: 'IPv4', internal: !!internal });
    const v6 = address => ({ address, family: 'IPv6', internal: false });
    const thisPc = { meshvpn0: [v4('10.99.0.12')], 'Wi-Fi': [v6('fe80::1'), v4('192.168.1.100')], 'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)] };
    let p = phoneNet.pickAddr(thisPc, '');
    check('address: "Wi-Fi" wins over the mesh network "meshvpn0", whatever the order', p.addr === '192.168.1.100' && J(p.addrs) === J([{ addr: '192.168.1.100', name: 'Wi-Fi' }, { addr: '10.99.0.12', name: 'meshvpn0' }]), J(p));
    p = phoneNet.pickAddr({ 'Wi-Fi': [v4('203.0.113.7')], Ethernet: [v4('8.8.8.8')], x: [v4('169.254.10.2')], y: [v4('100.64.1.2')], z: [v4('172.32.0.1')], lo: [v4('127.0.0.1', true)], w: [v4('192.168.1.5', true)] }, '');
    check('address: a public address is never used (no home network: nothing to listen on)', p.addr === '' && p.addrs.length === 0, J(p));
    p = phoneNet.pickAddr({ 'vEthernet (WSL (Hyper-V firewall))': [v4('172.20.0.1')], 'Ethernet 2': [v4('10.0.0.8')], 'Bluetooth Network Connection': [v4('192.168.44.1')] }, '');
    check('address: a real "Ethernet" wins over a virtual one and over Bluetooth', p.addr === '10.0.0.8' && p.addrs.length === 3 && p.addrs[0].name === 'Ethernet 2', J(p));
    const vpnNames = ['Tailscale', 'ZeroTier One [abc]', 'OpenVPN Wintun', 'NordLynx', 'Mullvad', 'CloudflareWARP', 'Hamachi', 'My VPN', 'tun0'];
    check('address: a VPN is known only by its name: the common ones are never picked by TalkMix itself, one called "Ethernet 2" is (the README says so)',
      vpnNames.every(n => phoneNet.pickAddr({ [n]: [v4('10.8.0.2')] }, '').addr === '' && phoneNet.pickAddr({ [n]: [v4('10.8.0.2')] }, '10.8.0.2').addr === '10.8.0.2') && phoneNet.pickAddr({ 'Ethernet 2': [v4('10.8.0.2')] }, '').addr === '10.8.0.2');
    check('address: known limit: another Wi-Fi with the same range as the remembered one is not told apart (the README says so)',
      phoneNet.pickOnNet({ 'Wi-Fi': [{ address: '192.168.1.23', family: 'IPv4', internal: false, cidr: '192.168.1.23/24' }] }, '', { name: 'Wi-Fi', subnet: '192.168.1.0/24' }).addr === '192.168.1.23');
    check('address: an address chosen by hand is used while the PC has it', phoneNet.pickAddr(thisPc, '10.99.0.12').addr === '10.99.0.12');
    check('address: one the PC no longer has falls back to automatic', phoneNet.pickAddr(thisPc, '192.168.50.9').addr === '192.168.1.100');
    check('address: only 10.x, 172.16-31.x and 192.168.x count as a home network',
      ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.1'].every(phoneNet.isPrivateV4) && !['172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '127.0.0.1', '0.0.0.0', '10.0.0', '10.0.0.256', '::1', '', '10.0.0.1 ', null].some(phoneNet.isPrivateV4));

    // The network it was switched on for is remembered, and it runs nowhere else. (Made-up lists, as Windows gives them.)
    const on = (address, bits) => ({ address, family: 'IPv4', internal: false, cidr: address + '/' + bits });
    const mesh = [on('10.99.0.12', 16)];
    const home = { meshvpn0: mesh, 'Wi-Fi': [v6('fe80::1'), on('192.168.1.100', 24)], 'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)] };
    const homeNet = phoneNet.netOf(home, '192.168.1.100'), meshNet = phoneNet.netOf(home, '10.99.0.12');
    check('address: the network is remembered by its name and its range', J(homeNet) === J({ name: 'Wi-Fi', subnet: '192.168.1.0/24' }) && J(meshNet) === J({ name: 'meshvpn0', subnet: '10.99.0.0/16' }) && phoneNet.netOf(home, '8.8.8.8') === null &&
      J(phoneNet.netOf({ w: [{ address: '172.20.1.5', family: 'IPv4', internal: false, netmask: '255.255.240.0' }] }, '172.20.1.5')) === J({ name: 'w', subnet: '172.20.0.0/20' }), J([homeNet, meshNet]));
    const meshOnly = { meshvpn0: mesh };       // Wi-Fi dropped out for a moment
    const lost = [phoneNet.pickAddr(meshOnly, ''), phoneNet.pickAddr(meshOnly, '192.168.1.100'), phoneNet.pickOnNet(meshOnly, '', homeNet), phoneNet.pickOnNet(meshOnly, '192.168.1.100', homeNet)];
    check('address: with Wi-Fi gone, the mesh network "meshvpn0" is not taken in its place', lost.every(x => x.addr === '' && x.err === 'This PC is not on a home network.' && x.addrs.length === 1), J(lost.map(x => x.addr)));
    const cafe = { meshvpn0: mesh, 'Wi-Fi': [on('10.20.5.77', 24)] };
    p = phoneNet.pickOnNet(cafe, '192.168.1.100', homeNet);
    check('address: on a Wi-Fi with another address range (a cafe, a hotel) it does not start, and says to switch it on again', p.addr === '' && p.err === 'This PC is on a different network. Switch the phone remote on again to use it here.' && p.addrs.length === 2 && phoneNet.pickOnNet(cafe, '', homeNet).addr === '', J(p));
    const cgn = { 'Wi-Fi': [on('100.64.3.9', 10)], meshvpn0: mesh };
    check('address: a Wi-Fi whose address is not a home one does not send it to "meshvpn0"', phoneNet.pickAddr(cgn, '').addr === '' && phoneNet.pickOnNet(cgn, '', homeNet).addr === '');
    check('address: the same network with a new address from the router is followed', phoneNet.pickOnNet({ meshvpn0: mesh, 'Wi-Fi': [on('192.168.1.140', 24)] }, '192.168.1.100', homeNet).addr === '192.168.1.140' && phoneNet.pickOnNet(home, '', homeNet).addr === '192.168.1.100' && phoneNet.pickOnNet(home, '192.168.1.100', homeNet).addr === '192.168.1.100');
    check('address: the same name with another range, the same range under another name, or no remembered network: not used',
      phoneNet.pickOnNet({ 'Wi-Fi': [on('192.168.0.100', 24)] }, '', homeNet).addr === '' && phoneNet.pickOnNet({ 'Wi-Fi': [on('192.168.1.100', 16)] }, '', homeNet).addr === '' && phoneNet.pickOnNet({ Ethernet: [on('192.168.1.50', 24)] }, '', homeNet).addr === '' &&
      phoneNet.pickOnNet(home, '', null).addr === '' && phoneNet.pickOnNet(home, '192.168.1.100', null).addr === '' && phoneNet.pickOnNet(home, '', undefined).addr === '');
    check('address: "meshvpn0" picked by hand is used, and then only that network', phoneNet.pickAddr(home, '10.99.0.12').addr === '10.99.0.12' && phoneNet.pickOnNet(home, '10.99.0.12', meshNet).addr === '10.99.0.12' && phoneNet.pickOnNet({ 'Wi-Fi': home['Wi-Fi'] }, '10.99.0.12', meshNet).addr === '');

    const safeNet = phoneNet.fixedHost('', true) === '127.0.0.1' && phoneNet.fixedHost(undefined, true) === '127.0.0.1' && phoneNet.fixedHost('', false) === '' && phoneNet.fixedHost('127.0.0.1', false) === '127.0.0.1' &&
      phoneNet.fixedHost('192.168.1.100', true) === '192.168.1.100' && ['0.0.0.0', '8.8.8.8', '::', 'localhost', '127.0.0.2', '*'].every(a => phoneNet.fixedHost(a, true) === null && phoneNet.fixedHost(a, false) === null);
    check('address: a copy started for a test listens on 127.0.0.1 unless told otherwise, and 0.0.0.0 or a public address is never accepted', safeNet);

    // ---- 1. a settings file that does not know the phone remote yet: it is off ----
    fs.mkdirSync(data, { recursive: true });
    const old = { v: 1, mic: { vol: 1, muted: false, ns: false }, pads: { send: 0.8, mon: 0.6, items: PADS }, music: { send: 0.5, mon: 0.5, shuffle: false, repeat: false, items: SONGS } };
    fs.writeFileSync(path.join(data, 'state.json'), J(old));
    check('this test\'s two ports are free', !(await portOpen(PORT)) && !(await portOpen(PPORT)));
    server = startServer();
    await waitUp();
    let s = await state();
    check('settings from before the phone remote load fine', s.pads.items.length === 4 && J(s.phone) === J({ on: false, addr: '', devices: [] }) && J(s.rt.phone) === J({ url: '', code: '', addrs: [], err: '', paused: '' }), J([s.phone, s.rt.phone]));
    check('off by default: nothing listens on the phone port', !(await portOpen(PPORT)));
    let r = await post('/api/phone/new-code');
    check('"new code" while it is off is refused', r.status === 400 && (await state()).rt.phone.code === '', r.status + ' ' + r.text);

    // ---- 2. button tools on the main server: honest reply, play by name or position ----
    r = await post('/api/cmd', { type: 'play', id: PADS[0].id });
    check('no window open: /api/cmd says so (409, ok false)', r.status === 409 && J(r.json) === J({ ok: false, error: NO_WINDOW }), r.status + ' ' + r.text);
    r = await post('/api/cmd', { type: 'stopAll' });
    const r2 = await post('/api/cmd', { type: 'music', action: 'next' });
    check('no window open: the same for "stop all" and music', r.status === 409 && r.json.ok === false && r2.status === 409, r.status + ' ' + r2.status);
    r = await post('/api/cmd', { type: 'play', id: 'nope' });
    check('no window open: an unknown pad is still "no such pad"', r.status === 404 && r.json.error === 'no such pad', r.status + ' ' + r.text);

    eng = engine();
    check('the stand-in window connects', await engines(1) >= 0);
    r = await post('/api/cmd', { type: 'play', id: PADS[1].id });
    let c = await eng.next();
    check('play by id reaches the window', r.status === 200 && r.json.ok === true && r.json.engines === 1 && J(c) === J({ type: 'play', id: PADS[1].id }), r.text + ' ' + J(c));
    r = await post('/api/cmd', { type: 'play', name: '  ba DUM tss ' });
    c = await eng.next();
    check('play by name: capitals and spaces around it do not matter, and the window gets the id', r.status === 200 && J(c) === J({ type: 'play', id: PADS[1].id }), r.text + ' ' + J(c));
    r = await post('/api/cmd', { type: 'play', name: 'AIRHORN' });
    c = await eng.next();
    check('play by name: of two pads with the same name the first one wins', r.status === 200 && c && c.id === PADS[0].id, J(c));
    r = await post('/api/cmd', { type: 'play', name: 'Air' });
    check('play by name: part of a name is not enough', r.status === 404 && r.json.error === 'no such pad', r.status + ' ' + r.text);
    r = await post('/api/cmd', { type: 'play', slot: 3 });
    c = await eng.next();
    check('play by position: 3 is the third pad', r.status === 200 && J(c) === J({ type: 'play', id: PADS[2].id }), r.text + ' ' + J(c));
    r = await post('/api/cmd', { type: 'stopPad', slot: 1 });
    c = await eng.next();
    const r3 = await post('/api/cmd', { type: 'stopPad', name: 'ba dum tss' });
    const c3 = await eng.next();
    check('"stop this pad" by position and by name', r.status === 200 && J(c) === J({ type: 'stopPad', id: PADS[0].id }) && r3.status === 200 && J(c3) === J({ type: 'stopPad', id: PADS[1].id }), J([c, c3]));
    let sent = eng.cmds.length;
    const bad = [];
    for (const b of [{ slot: 0 }, { slot: 5 }, { slot: -1 }, { slot: 1.5 }, { slot: '1' }, { name: 'No such sound' }, { name: '' }, { name: 7 }, { id: 'zz' }, { id: 5 }]) bad.push((await post('/api/cmd', Object.assign({ type: 'play' }, b))).status);
    check('a pad that is not there: 404, whichever way it was asked for', bad.every(x => x === 404), bad.join(' '));
    const two = [];
    for (const b of [{ id: PADS[0].id, name: 'Airhorn' }, { name: 'Airhorn', slot: 1 }, { id: PADS[0].id, slot: 1 }, { id: PADS[0].id, name: 'Airhorn', slot: 1 }, {}]) two.push((await post('/api/cmd', Object.assign({ type: 'play' }, b))).status);
    await sleep(200);
    check('two ways at once, or none: refused, and nothing is played', two.every(x => x === 400) && eng.cmds.length === sent, two.join(' ') + ', ' + (eng.cmds.length - sent) + ' commands sent');
    r = await post('/api/cmd', { type: 'music', action: 'toggle' });
    c = await eng.next();
    check('music and "stop all" work the same way', r.status === 200 && J(c) === J({ type: 'music', action: 'toggle' }) && (await post('/api/cmd', { type: 'stopAll' })).status === 200 && (await post('/api/cmd', { type: 'explode' })).status === 400);

    // ---- 3. switching it on ----
    const refused = [];
    for (const set of [{ 'phone.on': 'yes' }, { 'phone.on': 1 }, { 'phone.addr': '8.8.8.8' }, { 'phone.addr': 'wifi' }, { 'phone.addr': 5 }, { 'phone.devices': [] }, { 'phone.code': '111111' }]) refused.push((await patch(set)).status);
    check('only the switch and a home-network address can be set from the window', refused.every(x => x === 400) && !(await portOpen(PPORT)), refused.join(' '));
    r = await patch({ 'phone.on': true });
    let ms = await until(async () => !!(await state()).rt.phone.url, 4000);
    s = await state();
    check('switched on: it listens, and the window is told the address and a 6-digit code', r.status === 200 && ms >= 0 && s.phone.on === true && s.rt.phone.url === pbase + '/' && /^\d{6}$/.test(s.rt.phone.code) && s.rt.phone.err === '' && await portOpen(PPORT), J(s.rt.phone));

    // ---- 3b. a browser add-on is kept away from the phone remote (all it may do is a short list: test\gate-test.js) ----
    const EXT = { Origin: 'moz-extension://11111111-2222-3333-4444-555555555555' };
    const codeShown = s.rt.phone.code;
    const extSees = await request(PORT, 'GET', '/api/state', undefined, EXT);
    const extEv = listener(EXT), ownEv = listener();
    await until(() => extEv.status > 0 && ownEv.states.length > 0, 3000);
    const extDoes = [await post('/api/patch', { set: { 'phone.on': false } }, EXT), await post('/api/patch', { set: { 'phone.addr': '' } }, EXT), await post('/api/patch', { set: { 'mic.vol': 0.33, 'phone.on': false } }, EXT),
      await post('/api/phone/new-code', {}, EXT), await post('/api/phone/remove', { id: 'x' }, EXT)];
    const extOwn = await post('/api/patch', { set: { 'tap.send': 0.55 } }, EXT);       // what TalkMix's own add-on does: still allowed, and it makes the server tell every listener the state
    await until(() => ownEv.states.length > 1, 3000);
    s = await state();
    check('a browser add-on is told nothing about the phone remote (no pairing code, no address, no phones), in /api/state or later: it may not listen for news', extSees.status === 200 && !!extSees.json && extSees.json.phone === undefined && extSees.json.rt.phone === undefined &&
      !extSees.text.includes(codeShown) && !extSees.text.includes(pbase) && !/phone/i.test(extSees.text) && extEv.status === 403 && extEv.states.length === 0 && ownEv.states.length > 1 && ownEv.states.every(x => x.rt.phone.code === codeShown),
      extSees.status + ', listening: ' + extEv.status + ', ' + extEv.states.length + ' and ' + ownEv.states.length + ' messages');
    check('a browser add-on cannot switch the phone remote, move it, ask for a new code or remove a phone', extDoes.every(x => x.status === 403) && s.phone.on === true && s.rt.phone.code === codeShown && s.mic.vol !== 0.33 && await portOpen(PPORT), extDoes.map(x => x.status).join(' '));
    check('TalkMix\'s own add-on still gets what it uses', extOwn.status === 200 && extOwn.headers['access-control-allow-origin'] === EXT.Origin && s.tap.send === 0.55 && (await post('/api/cmd', { type: 'stopAll' }, EXT)).status === 200, String(extOwn.status));
    extEv.req.destroy(); ownEv.req.destroy();

    const page = await ph('GET', '/');
    const csp = page.headers['content-security-policy'] || '';
    check('the page is served', page.status === 200 && /^text\/html/.test(page.headers['content-type']) && /<title>TalkMix<\/title>/.test(page.text));
    check('the page: strict Content-Security-Policy', /^default-src 'none';/.test(csp) && /script-src 'sha256-[A-Za-z0-9+/=]{44}';/.test(csp) && /style-src 'sha256-[A-Za-z0-9+/=]{44}';/.test(csp) && /connect-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe|\*|https?:/.test(csp), csp);
    const inner = tag => { const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(page.text); return m ? m[1] : ''; };
    const sha = t => `'sha256-${crypto.createHash('sha256').update(t, 'utf8').digest('base64')}'`;
    check('the page: the two hashes in that policy are those of its own script and style', csp.includes(sha(inner('script'))) && csp.includes(sha(inner('style'))) && inner('script').length > 500 && !page.text.includes('\r'));
    check('the page: the other security headers', page.headers['cache-control'] === 'no-store' && page.headers['x-content-type-options'] === 'nosniff' && page.headers['referrer-policy'] === 'no-referrer' && page.headers['x-frame-options'] === 'DENY',
      J([page.headers['cache-control'], page.headers['x-content-type-options'], page.headers['referrer-policy'], page.headers['x-frame-options']]));
    // The only addresses the page names are the three in its head, for the phone's Home screen: the manifest and two
    // pictures of the icon. All three are on the server the page came from (they start with one "/").
    const hrefs = [...page.text.matchAll(/\bhref\s*=\s*"([^"]*)"/gi)].map(m => m[1]), links = [...page.text.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]);
    check('the page is one document: no outside file, one script, one style, no innerHTML; the only addresses it names are its manifest and two pictures of its icon, on its own server',
      !/\bsrc\s*=|url\(|@import|https?:\/\/|\bstyle\s*=/i.test(page.text) && page.text.split(/\bhref\s*=/i).length === 4 && J(hrefs) === J(['/app.webmanifest', '/icon-192.png', '/apple-touch-icon.png']) &&
      J(links) === J(['<link rel="manifest" href="/app.webmanifest">', '<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">', '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">']) &&
      page.text.split('<script').length === 2 && page.text.split('<style').length === 2 && !/innerHTML|insertAdjacentHTML|document\.write|\beval\(/.test(page.text), J(hrefs));
    // Exactly this policy, directive for directive. Two came with the Home screen: a manifest and pictures may be
    // fetched, from the page's own address only. Nothing else was loosened.
    check('the page: its policy is exactly: nothing by default; its own script and style by their hashes; requests, pictures and the manifest from its own address only; no base, no form, no framing',
      J(csp.replace(/'sha256-[A-Za-z0-9+/=]{44}'/g, 'HASH').split('; ')) === J(["default-src 'none'", 'script-src HASH', 'style-src HASH', "connect-src 'self'", "img-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]), csp);
    check('the page with something after a "?" is still the page', (await ph('GET', '/?x=1')).status === 200);

    // ---- 3c. what a phone's Home screen asks for: the manifest and the icon, given without a token ----
    // No phone is paired yet, and none of these requests carries a token: a browser asks for them by itself.
    const homeGot = {};
    for (const p of HOME) homeGot[p] = await homeGet(p);
    const man = homeGot['/app.webmanifest'];
    let M = null; try { M = JSON.parse(man.text); } catch { }
    M = M && typeof M === 'object' ? M : {};
    check('home screen: the manifest is served as a manifest, parses, and has exactly these members: name, short_name, start_url, scope, display, background_color, theme_color, icons',
      man.status === 200 && man.headers['content-type'] === 'application/manifest+json' && J(Object.keys(M)) === J(['name', 'short_name', 'start_url', 'scope', 'display', 'background_color', 'theme_color', 'icons']), man.status + ' ' + man.headers['content-type'] + ' ' + Object.keys(M));
    check('home screen: the app is called TalkMix, opens the page itself with no pairing code, stays inside the phone remote, asks to open without a browser bar, and has the page\'s colour',
      M.name === 'TalkMix' && M.short_name === 'TalkMix' && M.start_url === '/' && M.scope === '/' && M.display === 'standalone' && M.background_color === '#111317' && M.theme_color === '#111317' &&
      page.text.includes('<meta name="theme-color" content="#111317">') && page.text.includes('--bg: #111317;') && !/[#?]|\d{6}/.test(M.start_url + M.scope), J([M.name, M.short_name, M.start_url, M.scope, M.display, M.background_color, M.theme_color]));
    const WANT_ICONS = [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }];
    check('home screen: its icons are three pictures on this same server: 192 and 512 px for any shape, and one of 512 px that a phone may cut to its own shape ("maskable")', J(M.icons) === J(WANT_ICONS), J(M.icons));
    check('home screen: the page\'s head names the app and the icon for browsers that do not read the manifest',
      ['<meta name="application-name" content="TalkMix">', '<meta name="mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-title" content="TalkMix">', '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'].every(t => page.text.split(t).length === 2));
    // The pictures: read here pixel by pixel. size = what the manifest or the page's head says; whole = blue from edge to edge.
    const BLUE = [79, 140, 255, 255], WHITE = [255, 255, 255, 255];
    const picBad = [], picSay = [];
    for (const [p, size, whole] of [['/icon-192.png', 192, false], ['/icon-512.png', 512, false], ['/icon-maskable-512.png', 512, true], ['/apple-touch-icon.png', 180, true]]) {
      const g = homeGot[p], img = readPng(g.buf);
      if (process.env.TALKMIX_PHONE_SHOT && g.buf) fs.writeFileSync(process.env.TALKMIX_PHONE_SHOT.replace(/\.png$/i, '') + '-home' + p.replace('/', '-'), g.buf);
      if (g.status !== 200 || g.headers['content-type'] !== 'image/png') { picBad.push(p + ': ' + g.status + ' ' + g.headers['content-type']); continue; }
      if (!img.ok) { picBad.push(p + ': ' + img.why); continue; }
      if (img.w !== size || img.h !== size) picBad.push(p + ': ' + img.w + 'x' + img.h + ', not ' + size);
      if (J(img.chunks) !== J(['IHDR', 'IDAT', 'IEND'])) picBad.push(p + ': it holds more than a picture (' + img.chunks.join(' ') + ')');      // no text, no date, no program name
      const at = (fx, fy) => { const i = (Math.floor(fy * size) * size + Math.floor(fx * size)) * 4; return [...img.px.subarray(i, i + 4)]; };
      const colours = new Set(); let white = 0, clear = 0, solid = 0, far = 0;
      for (let i = 0; i < img.px.length; i += 4) {
        const r = img.px[i], gr = img.px[i + 1], b = img.px[i + 2], a = img.px[i + 3];
        colours.add((r << 24 | gr << 16 | b << 8 | a) >>> 0);
        if (a === 0) clear++; if (a === 255) solid++;
        if (a === 255 && r === 255 && gr === 255 && b === 255) white++;
        // how far from the middle is anything that is not the plain blue? (in parts of the picture's width)
        if (whole && !(r === 79 && gr === 140 && b === 255)) { const x = (i / 4) % size + 0.5 - size / 2, y = Math.floor(i / 4 / size) + 0.5 - size / 2; far = Math.max(far, Math.sqrt(x * x + y * y) / size); }
      }
      const n = size * size;
      // not one flat colour: the white microphone on TalkMix's blue, with smooth edges between the two
      if (colours.size < 20 || J(at(0.5, 0.38)) !== J(WHITE) || J(at(0.1, 0.5)) !== J(BLUE) || J(at(0.5, 0.93)) !== J(BLUE) || white < n * 0.08 || white > n * 0.3) picBad.push(p + ': not the white microphone on blue (' + colours.size + ' colours, ' + Math.round(white / n * 100) + '% white, ' + J([at(0.5, 0.38), at(0.1, 0.5)]) + ')');
      // for any shape: round corners with nothing in them. For a phone to cut: solid all over, and the microphone inside the middle four fifths (a circle of 0.4 of the width).
      if (whole ? solid !== n || J(at(0, 0)) !== J(BLUE) || far > 0.4 : at(0, 0)[3] !== 0 || at(0.999, 0.999)[3] !== 0 || clear < n * 0.02 || clear > n * 0.06 || solid < n * 0.9) picBad.push(p + ': wrong shape (' + (whole ? 'reaches ' + far.toFixed(3) + ' from the middle, ' + (n - solid) + ' pixels not solid' : clear + ' clear pixels of ' + n) + ')');
      picSay.push(p.slice(1) + ' ' + img.w + 'x' + img.h + ', ' + g.buf.length + ' bytes, ' + colours.size + ' colours' + (whole ? ', sign within ' + far.toFixed(2) : ''));
    }
    check('home screen: the four pictures are sound PNG files of the stated sizes (192, 512, 512, 180) that show the white microphone on TalkMix\'s blue, not one flat colour; two have clear round corners, and the two a phone cuts to its own shape are solid with the sign well inside', picBad.length === 0 && picSay.length === 4, picBad.join(' | ') || picSay.join(' | '));
    // what they are sent with
    const headBad = [];
    for (const p of HOME) {
      const h = homeGot[p].headers, keep = p === '/app.webmanifest' ? 'no-cache' : 'max-age=86400';
      if (h['cache-control'] !== keep || h['x-content-type-options'] !== 'nosniff' || h['referrer-policy'] !== 'no-referrer' || h['x-frame-options'] !== 'DENY' || h['content-security-policy'] !== "default-src 'none'; frame-ancestors 'none'" ||
        h['cross-origin-resource-policy'] !== 'same-origin' || +h['content-length'] !== homeGot[p].buf.length || Object.keys(h).some(k => /^access-control-|^set-cookie$|^etag$|^last-modified$|^server$|^x-powered-by$/i.test(k))) headBad.push(p + ' ' + J(h));
    }
    check('home screen: a browser may keep the pictures for a day and asks again for the manifest each time; all five say "do not guess the type", "not inside another page" and "not for another website", and carry no cookie, no Access-Control header and nothing that dates or names the server', headBad.length === 0, headBad.join(' | '));
    // they say nothing about this PC, this TalkMix or its deck
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const tells = [os.hostname(), '127.0.0.1', String(PPORT), String(PORT), pkg.version, await code(), 'Airhorn', 'pair', 'phone', 'Node', 'node'].filter(w => w && man.text.includes(w));
    check('home screen: the manifest says nothing about this PC or this TalkMix: no name of the PC, no address or port, no version, no code, no pad, nothing about pairing', tells.length === 0 && man.buf.length < 600, tells.join() || man.buf.length + ' bytes');
    // the gate is the page's own: the exact Host, no other website as the sender, no OPTIONS; and GET only
    const homeGate = [];
    const want = (what, got, status) => { if (got.status !== status) homeGate.push(what + ': ' + (got.status || got.error)); };
    for (const p of HOME) {
      for (const h of ['evil.example', `evil.example:${PPORT}`, `localhost:${PPORT}`, '127.0.0.1', `127.0.0.1:${PORT}`]) want(p + ' Host ' + h, await ph('GET', p, { headers: { Host: h } }), 403);
      for (const o of ['https://evil.example', `http://localhost:${PPORT}`, `http://127.0.0.1:${PORT}`, `https://127.0.0.1:${PPORT}`, 'null', 'moz-extension://abc']) want(p + ' Origin ' + o, await ph('GET', p, { headers: { Origin: o } }), 403);
      for (const f of ['cross-site', 'same-site']) want(p + ' marked ' + f, await ph('GET', p, { headers: { 'Sec-Fetch-Site': f } }), 403);
      want(p + ' OPTIONS', await ph('OPTIONS', p, { headers: { Origin: pbase, 'Access-Control-Request-Method': 'GET' } }), 403);
      for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) want(m + ' ' + p, await ph(m, p, m === 'HEAD' || m === 'DELETE' ? {} : { body: {} }), 404);
      want(p + ' with the page\'s own Origin', await homeGet(p, { Origin: pbase }), 200);
      for (const f of ['same-origin', 'none']) want(p + ' marked ' + f, await homeGet(p, { 'Sec-Fetch-Site': f }), 200);
      want(p + ' with a wrong token', await homeGet(p, { 'X-TalkMix-Token': hex64() }), 200);
      want(p + '?v=1', await homeGet(p + '?v=1'), 200);
    }
    const homeNoHost = await rawStatus('GET /icon-192.png HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n'), homeOldStyle = await rawStatus('GET /app.webmanifest HTTP/1.0\r\n\r\n');
    check('home screen: the five pass the same gate as the page (a wrong, empty or missing Host, a foreign Origin, a request marked as another website\'s and OPTIONS are refused), answer to GET only, and need no token',
      homeGate.length === 0 && homeNoHost === 403 && homeOldStyle === 403, homeGate.join(' | ') + ' empty Host ' + homeNoHost + ', no Host ' + homeOldStyle);
    // and nothing else came with them: no other spelling, no other size, none of the files a browser may try by itself
    const homeNear = [];
    for (const p of ['/app.webmanifest/', '/APP.WEBMANIFEST', '/App.webmanifest', '//app.webmanifest', '/x/../app.webmanifest', '/app.webmanifest/..', '/manifest.json', '/manifest.webmanifest', '/site.webmanifest', '/app.json',
      '/icon-192.PNG', '/icon-192.png/', '//icon-192.png', '/x/../icon-512.png', '/icon-512.png/..', '/icon-256.png', '/icon-1024.png', '/icon-maskable-192.png', '/icon.png', '/icon.svg', '/icon-192.svg', '/icon-192', '/icons/icon-192.png',
      '/apple-touch-icon', '/apple-touch-icon-precomposed.png', '/apple-touch-icon-180x180.png', '/favicon.ico', '/favicon.png', '/sw.js', '/service-worker.js', '/robots.txt', '/browserconfig.xml', '/.well-known/assetlinks.json', '/home.js', '/phone/home.js', '/addr.js'])
      homeNear.push([p, (await ph('GET', p)).status]);
    const homeLeak = homeNear.filter(x => x[1] !== 404);
    check('home screen: nothing else came with them: other spellings, other sizes and the files a browser may try by itself are not served (' + homeNear.length + ' tries, all 404)', homeLeak.length === 0, J(homeLeak));

    // To another website every reply of the phone remote looks the same: the page, the Home screen's five, an address
    // that is not there, a refusal. Each tells the browser not to hand it to another site, so such a site cannot tell
    // an address that exists from one that does not. (To a plain http address on the home network browsers send no
    // "this comes from another site" mark, so this header is all that stands between such a site and these replies.)
    const corp = [];
    for (const [what, method, p, opt, status] of [['the page', 'GET', '/', {}, 200], ['the page, asked for by another site as if it were a picture', 'GET', '/', { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' } }, 200],
      ['an address that is not there', 'GET', '/nope', {}, 404], ['a picture that is not there', 'GET', '/icon-256.png', {}, 404], ['the deck without a token', 'GET', '/deck', {}, 401], ['the pads with a wrong token', 'GET', '/pads', { token: hex64() }, 401],
      ['a wrong Host', 'GET', '/', { headers: { Host: 'evil.example' } }, 403], ['a foreign Origin', 'GET', '/icon-192.png', { headers: { Origin: 'https://evil.example' } }, 403],
      ['OPTIONS', 'OPTIONS', '/deck', { headers: { Origin: pbase, 'Access-Control-Request-Method': 'GET' } }, 403], ['a body that is no JSON', 'POST', '/pair', { raw: 'x', headers: { 'Content-Type': 'text/plain' } }, 403]]) {
      const g = await ph(method, p, opt);
      if (g.status !== status || g.headers['cross-origin-resource-policy'] !== 'same-origin') corp.push(what + ': ' + g.status + ' ' + g.headers['cross-origin-resource-policy']);
    }
    for (const p of HOME) { const g = await homeGet(p); if (g.headers['cross-origin-resource-policy'] !== 'same-origin') corp.push(p); }
    check('the gate: every kind of reply (the page, the Home screen\'s five, "not found", "not paired", "forbidden") tells the browser not to hand it to another website, so a website cannot tell an address of the phone remote that exists from one that does not', corp.length === 0, corp.join(' | '));

    // ---- 4. the gate ----
    const hosts = [];
    for (const h of ['evil.example', `evil.example:${PPORT}`, `localhost:${PPORT}`, '127.0.0.1', `127.0.0.1:${PORT}`, `127.0.0.1:${PPORT}.evil.example`, `127.0.0.1:${PPORT}0`]) hosts.push((await ph('GET', '/', { headers: { Host: h } })).status);
    // an empty Host, and none at all (an old-style request), written by hand: Node's own client always adds one
    const emptyHost = await rawStatus('GET / HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n'), noHost = await rawStatus('GET / HTTP/1.0\r\n\r\n');
    const rightHost = await rawStatus(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${PPORT}\r\nConnection: close\r\n\r\n`);
    check('a wrong Host name is refused, an empty or missing one too', hosts.every(x => x === 403) && emptyHost === 403 && noHost === 403 && rightHost === 200, hosts.join(' ') + ' | empty ' + emptyHost + ', none ' + noHost + ', right ' + rightHost);
    const origins = [];
    for (const o of ['https://evil.example', `http://evil.example:${PPORT}`, `http://localhost:${PPORT}`, `http://127.0.0.1:${PORT}`, `https://127.0.0.1:${PPORT}`, 'null', 'moz-extension://abc', `http://127.0.0.1:${PPORT}/`]) {
      origins.push((await ph('GET', '/', { headers: { Origin: o } })).status);
      origins.push((await ph('POST', '/pair', { headers: { Origin: o }, body: { code: '000000' } })).status);
    }
    check('a foreign Origin is refused, for the page and for pairing', origins.every(x => x === 403), origins.join(' '));
    check('the page\'s own Origin is let in', (await ph('GET', '/', { headers: { Origin: pbase } })).status === 200);
    const opts = [];
    for (const h of [{}, { Origin: pbase, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-talkmix-token' }, { Origin: 'moz-extension://abc', 'Access-Control-Request-Method': 'POST' }, { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' }])
      for (const pth of ['/', '/pads', '/deck', '/cmd', '/set', '/pair']) opts.push((await ph('OPTIONS', pth, { headers: h })).status);
    check('every OPTIONS request is refused', opts.every(x => x === 403), opts.join(' '));
    r = await ph('GET', '/pads', { headers: { 'Sec-Fetch-Site': 'cross-site' }, token: hex64() });
    check('a request a browser marks as coming from another site is refused', r.status === 403, String(r.status));

    // ---- 5. nothing of the main server is reachable through it ----
    const micVol = (await state()).mic.vol;
    const outside = [];
    for (const [m, pth, body] of [['GET', '/api/state'], ['POST', '/api/patch', { set: { 'mic.vol': 0.11 } }], ['POST', '/api/upload?kind=pads&name=x.wav', { a: 1 }], ['GET', '/api/file?id=' + PADS[0].id], ['POST', '/api/cmd', { type: 'stopAll' }],
      ['GET', '/api/events'], ['GET', '/api/events?role=engine&id=x'], ['GET', '/api/tap?app=firefox'], ['POST', '/api/phone/remove', { id: 'x' }], ['POST', '/api/phone/new-code', {}], ['POST', '/api/show', {}],
      ['GET', '/../server.js'], ['GET', '/..%2fserver.js'], ['GET', '/%2e%2e/server.js'], ['GET', '/x/../pads'], ['GET', '/pads/..'], ['GET', '/..\\server.js'], ['GET', '//pads'], ['GET', '/pads/'], ['GET', '/PADS'],
      ['GET', '/index.html'], ['GET', '/app.js'], ['GET', '/phone/page.html'], ['GET', '/page.html'], ['GET', '/favicon.ico'], ['GET', '/cmd'], ['GET', '/pair'], ['POST', '/', {}], ['POST', '/pads', {}], ['PUT', '/', {}], ['DELETE', '/pads'], ['HEAD', '/'],
      // the two addresses that came with the phone's Music tab are just as exact: the other method and every other spelling is not served
      ['POST', '/deck', {}], ['GET', '/deck/'], ['GET', '/DECK'], ['GET', '/Deck'], ['GET', '//deck'], ['GET', '/x/../deck'], ['GET', '/deck/..'], ['GET', '/deck.json'], ['PUT', '/deck', {}], ['DELETE', '/deck'], ['HEAD', '/deck'],
      ['GET', '/set'], ['POST', '/set/', { key: 'music.shuffle', value: true }], ['POST', '/SET', { key: 'music.shuffle', value: true }], ['POST', '//set', { key: 'music.shuffle', value: true }], ['PUT', '/set', { key: 'music.shuffle', value: true }], ['PATCH', '/set', { key: 'music.shuffle', value: true }],
      // and there is none for what is playing, for the songs alone, or for a jump inside a song
      ['POST', '/api/now', { id: SONGS[0].id, paused: false, pos: 1, dur: 2 }], ['POST', '/now', { id: SONGS[0].id, paused: false, pos: 1, dur: 2 }], ['GET', '/now'], ['GET', '/songs'], ['GET', '/music'], ['POST', '/seek', { pos: 1 }]])
      outside.push([m + ' ' + pth, (await ph(m, pth, { body, token: undefined })).status]);
    const leak = outside.filter(x => x[1] !== 404);
    s = await state();
    check('/api/state, /api/patch, /api/upload, /api/file, /api/cmd, /api/events, ".." paths and the rest are not served (' + outside.length + ' tries, all 404)', leak.length === 0 && s.mic.vol === micVol && s.rt.engines === 1 && s.pads.items.length === 4 && s.music.shuffle === false, J(leak));

    // ---- 6. no token, no entry ----
    const noTok = [];
    for (const t of [undefined, hex64(), 'abc', hex64().toUpperCase(), hex64() + '00', s.rt.phone.code]) {
      noTok.push((await ph('GET', '/pads', { token: t })).status);
      noTok.push((await ph('POST', '/cmd', { token: t, body: { type: 'stopAll' } })).status);
      noTok.push((await ph('POST', '/unpair', { token: t, body: {} })).status);
      noTok.push((await ph('GET', '/deck', { token: t })).status);
      noTok.push((await ph('POST', '/set', { token: t, body: { key: 'music.shuffle', value: true } })).status);
      noTok.push((await ph('POST', '/cmd', { token: t, body: { type: 'music', action: 'play', id: SONGS[0].id } })).status);
    }
    sent = eng.cmds.length; await sleep(150);
    check('/pads, /deck, /cmd, /set and /unpair without a token or with a wrong one are refused', noTok.every(x => x === 401) && eng.cmds.length === sent && (await state()).music.shuffle === false, noTok.join(' '));

    // ---- 7. pairing ----
    const code1 = await code();
    const near = code1.slice(0, 5) + ((+code1[5] + 1) % 10), far = String((+code1 + 500000) % 1000000).padStart(6, '0');
    const w1 = await ph('POST', '/pair', { body: { code: near, name: 'x' } }), w2 = await ph('POST', '/pair', { body: { code: far, name: 'x' } }), w3 = await ph('POST', '/pair', { body: { name: 'x' } });
    check('a wrong code is refused, and the reply does not say how close it was', w1.status === 403 && w2.status === 403 && w3.status === 403 && w1.text === w2.text && w2.text === w3.text && !/\d/.test(w1.text) && await code() === code1, w1.text);
    r = await ph('POST', '/pair', { body: { code: code1, name: ' My <b>phone</b>\u0007 ' + 'x'.repeat(100) } });
    const tokenA = r.json && r.json.token;
    check('the right code gives a token', r.status === 200 && /^[0-9a-f]{64}$/.test(tokenA || '') && J(Object.keys(r.json)) === J(['token']), r.status + ' ' + Object.keys(r.json || {}));
    const code2 = await code();
    r = await ph('POST', '/pair', { body: { code: code1, name: 'again' } });
    check('a code works once: a new one is on show and the used one is refused', /^\d{6}$/.test(code2) && code2 !== code1 && r.status === 403, code1 + ' -> ' + code2 + ', ' + r.status);
    await patch({ 'mic.vol': 0.9 });                       // any setting: must not hand out a new code
    check('other settings leave the code alone', await code() === code2);
    await sleep(700);                                      // settings are written to disk a moment later
    const st = await get('/api/state');
    const hashA = crypto.createHash('sha256').update(tokenA).digest('hex');
    const dev = st.json.phone.devices;
    check('the window sees the phone as id, name and the two dates only (paired, last used)', dev.length === 1 && J(Object.keys(dev[0]).sort()) === J(['added', 'id', 'name', 'used']) && Math.abs(dev[0].added - Date.now()) < 60000 && dev[0].used === 0, J(dev));
    check('the phone\'s name is tidied and cut short', dev[0].name.length <= 40 && !/[<>\u0000-\u001f]/.test(dev[0].name) && dev[0].name.startsWith('My b phone'), J(dev[0].name));
    check('/api/state holds no token and no hash', !st.text.includes(tokenA) && !st.text.includes(hashA) && !/"hash"|"token"/.test(st.text));
    const disk = fs.readFileSync(path.join(data, 'state.json'), 'utf8');
    check('the settings file keeps the hash, never the token', disk.includes(hashA) && !disk.includes(tokenA));
    // What the Home screen asks for is the same for everybody: a paired phone that sends its token gets the very bytes
    // that were given before any phone was paired. So they cannot tell whether a phone is paired, or which one asks.
    const homeSame = [];
    for (const p of HOME) { const g = await homeGet(p, { 'X-TalkMix-Token': tokenA, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile' }); if (g.status !== 200 || sha256hex(g.buf) !== sha256hex(homeGot[p].buf)) homeSame.push(p); }
    check('home screen: a paired phone gets the same five files, byte for byte, as were given before any phone was paired', homeSame.length === 0, homeSame.join());

    // ---- 8. what a paired phone gets, and can do ----
    r = await ph('GET', '/pads', { token: tokenA });
    const padKeys = r.json && Array.isArray(r.json.pads) ? r.json.pads.map(x => Object.keys(x).sort().join()) : [];
    check('/pads is {open, pads:[{id,name,color}]} and nothing more', r.status === 200 && J(Object.keys(r.json).sort()) === J(['open', 'pads']) && r.json.open === true && padKeys.length === 4 && padKeys.every(k => k === 'color,id,name') &&
      J(r.json.pads.map(x => x.id)) === J(PADS.map(x => x.id)) && r.json.pads[3].name === PADS[3].name && !/nowhere|\.wav|vol|hotkey|phone/i.test(r.text), r.text.slice(0, 200));
    const usedA = (await state()).phone.devices[0].used;
    check('the window is told when a phone was last used', Math.abs(usedA - Date.now()) < 60000, String(usedA));
    r = await ph('POST', '/cmd', { token: tokenA, body: { type: 'play', id: PADS[2].id } });
    c = await eng.next();
    check('a press on the phone reaches the window', r.status === 200 && J(r.json) === J({ ok: true }) && J(c) === J({ type: 'play', id: PADS[2].id }), r.text + ' ' + J(c));
    const kinds = [];
    for (const b of [{ type: 'stopPad', id: PADS[2].id }, { type: 'stopAll' }, { type: 'music', action: 'toggle' }, { type: 'music', action: 'next' }, { type: 'music', action: 'prev' }]) { r = await ph('POST', '/cmd', { token: tokenA, body: b }); kinds.push(r.status === 200 && J(await eng.next()) === J(b)); }
    check('the phone can also stop a pad, stop all, and do music play/pause, next, previous', kinds.every(Boolean), kinds.join(' '));
    sent = eng.cmds.length;
    const notAllowed = [];
    for (const b of [{ type: 'play', name: 'Airhorn' }, { type: 'play', slot: 1 }, { type: 'play', id: PADS[0].id, slot: 1 }, { type: 'play' }, { type: 'music', action: 'seek' }, { type: 'patch', set: { 'mic.muted': true } }, { type: 'state' }, {}])
      notAllowed.push((await ph('POST', '/cmd', { token: tokenA, body: b })).status);
    r = await ph('POST', '/cmd', { token: tokenA, body: { type: 'play', id: 'gone' } });
    const notJson = await ph('POST', '/cmd', { token: tokenA, raw: J({ type: 'stopAll' }), headers: { 'Content-Type': 'text/plain' } });
    const broken = await ph('POST', '/cmd', { token: tokenA, raw: '{"type":', headers: JSON_HEAD }), list = await ph('POST', '/cmd', { token: tokenA, raw: '[1]', headers: JSON_HEAD });
    await sleep(150);
    check('the phone cannot do anything else (by name, by position, other commands, not JSON)', notAllowed.every(x => x === 400) && r.status === 404 && notJson.status === 403 && broken.status === 400 && list.status === 400 && eng.cmds.length === sent,
      notAllowed.join(' ') + ' | ' + [r.status, notJson.status, broken.status, list.status].join(' '));

    // ---- 9. too much sent at once ----
    const big = J({ code: '000000', name: 'x'.repeat(3000) });
    const o1 = await ph('POST', '/pair', { raw: big, headers: JSON_HEAD });
    const o2 = await ph('POST', '/pair', { raw: big, headers: Object.assign({ 'Transfer-Encoding': 'chunked' }, JSON_HEAD) });
    const o3 = await ph('POST', '/cmd', { token: tokenA, raw: J({ type: 'stopAll', pad: 'x'.repeat(3000) }), headers: JSON_HEAD });
    const fits = await ph('POST', '/cmd', { token: tokenA, raw: J({ type: 'stopAll', pad: 'x'.repeat(1900) }), headers: JSON_HEAD });
    check('more than 2 KB is refused (with and without a stated length); just under is fine', o1.status === 413 && o2.status === 413 && o3.status === 413 && fits.status === 200 && await code() === code2, [o1.status || o1.error, o2.status || o2.error, o3.status || o3.error, fits.status].join(' '));

    // ---- 9b. one device cannot take all the connections ----
    const socks = [];
    await sleep(300);                                      // the requests before this have let go of their connections
    for (let i = 0; i < 12; i++) { const k = net.connect(PPORT, '127.0.0.1'); k.gone = false; k.on('close', () => { k.gone = true; }); k.on('error', () => { }); socks.push(k); await until(() => !k.connecting, 1000); }
    await sleep(300);
    const cut = socks.filter(k => k.gone).length;
    // "another device" is this PC's second own address, 127.0.0.2: the phone server sees a different sender
    const other = await new Promise(resolve => { const q = http.request({ host: '127.0.0.1', port: PPORT, path: '/', localAddress: '127.0.0.2', agent: false }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.on('error', e => resolve(e.code)); q.end(); });
    const same = await ph('GET', '/');
    const sameIcon = await homeGet('/icon-192.png'), sameMan = await homeGet('/app.webmanifest');
    for (const k of socks) k.destroy();
    await until(() => socks.every(k => k.gone), 2000); await sleep(200);
    const freed = await ph('GET', '/');
    check('one device can hold 8 connections and no more, and another device is still served meanwhile', cut === 4 && other === 200 && same.status === 0 && freed.status === 200, cut + ' of 12 cut, another device ' + other + ', the same device ' + (same.status || same.error) + ', afterwards ' + freed.status);
    check('home screen: the manifest and the icon count towards that same limit (a device that holds 8 connections gets neither), and are given again afterwards', sameIcon.status === 0 && sameMan.status === 0 && (await homeGet('/icon-192.png')).status === 200 && (await homeGet('/app.webmanifest')).status === 200,
      'icon ' + (sameIcon.status || sameIcon.error) + ', manifest ' + (sameMan.status || sameMan.error));

    // ---- 10. no window ----
    eng.req.destroy();
    await engines(0);
    r = await ph('POST', '/cmd', { token: tokenA, body: { type: 'play', id: PADS[0].id } });
    const padsOff = await ph('GET', '/pads', { token: tokenA });
    check('no window open: the phone is told so (409) and /pads says open false', r.status === 409 && J(r.json) === J({ ok: false, error: NO_WINDOW }) && padsOff.json.open === false && padsOff.json.pads.length === 4, r.status + ' ' + r.text);
    eng = engine();
    await engines(1);

    // ---- 11. wrong codes lock pairing ----
    r = await pair('Second phone');                        // a right code: the count of wrong ones starts again at 0
    const tokenB = r.json && r.json.token;
    const before = await code();
    const tries = [];
    for (let i = 0; i < 5; i++) tries.push((await ph('POST', '/pair', { body: { code: before === '123456' ? '654321' : '123456', name: 'guess' } })).status);
    const after = await code();
    r = await ph('POST', '/pair', { body: { code: after, name: 'right but locked' } });
    check('5 wrong codes: pairing is locked, even for the right code, and a new code is made', !!tokenB && tries.every(x => x === 403) && after !== before && /^\d{6}$/.test(after) && r.status === 429 && /wrong codes/.test(r.json.error) && (await state()).phone.devices.length === 2, tries.join(' ') + ' then ' + r.status + ', ' + before + ' -> ' + after);
    check('a paired phone keeps working while pairing is locked', (await ph('GET', '/pads', { token: tokenA })).status === 200);
    await sleep(LOCK_MS + 200);
    // the lock is over, and it starts counting again: four wrong ones do not lock
    for (let i = 0; i < 4; i++) await ph('POST', '/pair', { body: { code: 'nope', name: 'x' } });
    r = await pair('Third phone');
    const tokenC = r.json && r.json.token;
    check('after the wait the code on show pairs again, and 4 wrong codes do not lock', r.status === 200 && /^[0-9a-f]{64}$/.test(tokenC || '') && tokenC !== tokenA && tokenC !== tokenB, String(r.status));

    // ---- 11b. wrong codes again and again: the pause doubles, then pairing stays shut until "New code" is pressed ----
    const wrong5 = async () => { const c0 = await code(), out = []; for (let i = 0; i < 5; i++) out.push((await ph('POST', '/pair', { body: { code: c0 === '123456' ? '654321' : '123456', name: 'guess' } })).status); return out; };
    let guesses = await wrong5();                           // pause 1
    const paused1 = (await state()).rt.phone.paused;
    await sleep(LOCK_MS + 200);
    const open1 = (await state()).rt.phone.paused;
    guesses = guesses.concat(await wrong5());               // pause 2: twice as long
    await sleep(LOCK_MS + 200);
    const mid = await ph('POST', '/pair', { body: { code: await code(), name: 'right, but the pause is not over' } });
    const paused2 = (await state()).rt.phone.paused;
    await sleep(LOCK_MS);
    const open2 = (await state()).rt.phone.paused;
    check('the window is told while pairing is paused, and the second pause lasts twice as long', paused1 === 'wait' && open1 === '' && mid.status === 429 && paused2 === 'wait' && open2 === '' && guesses.every(x => x === 403), J([paused1, open1, mid.status, paused2, open2]));
    guesses = await wrong5();                               // the third time: shut until someone at the PC presses "New code"
    await sleep(LOCK_MS + 200);
    const shut = await ph('POST', '/pair', { body: { code: await code(), name: 'right, but shut' } });
    s = await state();
    check('the third time pairing stays shut, and the phone is told to use "New code"', guesses.every(x => x === 403) && shut.status === 429 && /wrong codes/.test(shut.json.error) && /New code/.test(shut.json.error) && s.rt.phone.paused === 'stop' && s.phone.devices.length === 3, shut.status + ' ' + shut.text + ' ' + s.rt.phone.paused);
    check('a paired phone keeps working while pairing is shut', (await ph('GET', '/pads', { token: tokenA })).status === 200);
    r = await post('/api/phone/new-code');
    const reopened = (await state()).rt.phone.paused;
    const extra = await pair('After new code');
    check('"New code" at the PC opens pairing again', r.status === 200 && reopened === '' && extra.status === 200 && /^[0-9a-f]{64}$/.test(extra.json.token || ''), r.status + ' "' + reopened + '" ' + extra.status);
    if (extra.json && extra.json.token) await ph('POST', '/unpair', { token: extra.json.token, body: {} });      // as before: three phones

    // ---- 12. "New code" and "Remove" in the window ----
    const c1 = await code();
    r = await post('/api/phone/new-code');
    const c2 = await code();
    check('"New code": the old one stops working', r.status === 200 && c2 !== c1 && /^\d{6}$/.test(c2) && (await ph('POST', '/pair', { body: { code: c1, name: 'old code' } })).status === 403, c1 + ' -> ' + c2);
    r = await post('/api/phone/new-code', {}, { Origin: 'https://evil.example' });
    const rr = await post('/api/phone/remove', { id: 'x' }, { Origin: 'https://evil.example' });
    const viaPhoneOrigin = await post('/api/phone/remove', { id: 'x' }, { Origin: pbase });
    check('a web site cannot ask for a new code or remove a phone, and neither can the phone page', r.status === 403 && rr.status === 403 && viaPhoneOrigin.status === 403 && await code() === c2, [r.status, rr.status, viaPhoneOrigin.status].join(' '));
    s = await state();
    const idB = s.phone.devices.find(d => d.name === 'Second phone').id;
    // a press from that phone is on its way (the first half has arrived) when "Remove" is pressed
    const pressB = J({ type: 'stopAll' });
    const half = halfRequest(`POST /cmd HTTP/1.1\r\nHost: 127.0.0.1:${PPORT}\r\nContent-Type: application/json\r\nContent-Length: ${pressB.length}\r\nX-TalkMix-Token: ${tokenB}\r\nConnection: close\r\n\r\n`, pressB.slice(0, 8));
    await sleep(250);
    sent = eng.cmds.length;
    r = await post('/api/phone/remove', { id: idB });
    const late = await half.finish(pressB.slice(8));
    await sleep(150);
    check('a press that was still on its way when its phone was removed is refused', r.status === 200 && late === 401 && eng.cmds.length === sent, 'answer ' + late + ', ' + (eng.cmds.length - sent) + ' commands reached the window');
    const gone = await ph('GET', '/pads', { token: tokenB }), goneCmd = await ph('POST', '/cmd', { token: tokenB, body: { type: 'stopAll' } });
    check('"Remove": that phone\'s token is refused at once, the others still work', r.status === 200 && gone.status === 401 && goneCmd.status === 401 && (await ph('GET', '/pads', { token: tokenA })).status === 200 && (await state()).phone.devices.length === 2 &&
      (await post('/api/phone/remove', { id: idB })).status === 404, [r.status, gone.status, goneCmd.status].join(' '));
    r = await ph('POST', '/unpair', { token: tokenC, body: {} });
    check('a phone can remove itself', r.status === 200 && (await ph('GET', '/pads', { token: tokenC })).status === 401 && (await state()).phone.devices.length === 1, String(r.status));

    // ---- 13. eight phones at most ----
    const fleet = [tokenA];
    for (let i = 2; i <= 8; i++) { r = await pair('Phone ' + i); if (r.status === 200) fleet.push(r.json.token); }
    const full = await code();
    r = await ph('POST', '/pair', { body: { code: full, name: 'Phone 9' } });
    s = await state();
    check('a 9th phone is refused in plain words', fleet.length === 8 && r.status === 403 && /8 phones are already paired/.test(r.json.error) && !r.json.token && s.phone.devices.length === 8, r.status + ' ' + r.text);
    const all8 = [];
    for (const t of fleet) all8.push((await ph('GET', '/pads', { token: t })).status);
    check('all 8 paired phones work', all8.every(x => x === 200), all8.join(' '));
    for (const d of s.phone.devices.slice(2)) await post('/api/phone/remove', { id: d.id });      // leave two
    // that answer gave away that the code was right, so the code must be spent: it cannot be kept for when a place comes free
    const afterFull = await code();
    r = await ph('POST', '/pair', { body: { code: full, name: 'Phone 9, later' } });
    check('the code that got "8 phones are already paired" does not work afterwards', afterFull !== full && /^\d{6}$/.test(afterFull) && r.status === 403 && !r.json.token && (await state()).phone.devices.length === 2, full + ' -> ' + afterFull + ', ' + r.status);

    // ---- 13b. the phone's Music tab: the deck in one answer, play a song, what is playing, four settings ----
    // (Two phones are paired here: tokenA and fleet[1]. The stand-in window is connected.)
    {
      const padList = PADS.map(x => ({ id: x.id, name: x.name, color: x.color })), songList = SONGS.map(x => ({ id: x.id, name: x.name }));
      const keysOf = o => o && typeof o === 'object' ? Object.keys(o).sort().join() : 'none';
      const deck = async t => (await ph('GET', '/deck', { token: t || tokenA })).json || {};
      const music = async () => (await deck()).music || {};
      // the settings and the deck as a program on this PC reads them, without the part that changes by itself (rt)
      const plain = async () => { const j = await state(); delete j.rt; return J(j); };
      const calm = () => sleep(2200);      // the phones' shared budget of changes is 10 in 2 seconds: let it run out

      // -- GET /deck --
      r = await ph('GET', '/pads', { token: tokenA });
      check('/pads answers exactly as it always did', r.status === 200 && r.text === J({ open: true, pads: padList }), r.text.slice(0, 120));
      r = await ph('GET', '/deck', { token: tokenA });
      let d = r.json || {};
      check('/deck is {open, pads:[{id,name,color}], songs:[{id,name}], missing:[ids], music:{id,paused,pos,dur,send,mon,shuffle,repeat}} and nothing more', r.status === 200 && /^application\/json/.test(r.headers['content-type']) && keysOf(d) === 'missing,music,open,pads,songs' && d.open === true &&
        J(d.pads) === J(padList) && d.pads.every(x => keysOf(x) === 'color,id,name') && J(d.songs) === J(songList) && d.songs.every(x => keysOf(x) === 'id,name') && keysOf(d.music) === 'dur,id,mon,paused,pos,repeat,send,shuffle' &&
        J(d.music) === J({ id: '', paused: true, pos: 0, dur: 0, send: 0.5, mon: 0.5, shuffle: false, repeat: false }), r.text.slice(0, 300));
      check('/deck holds no file name, no path, no pad level, no hotkey and nothing of the phones', !/nowhere|\.wav|\.mp3|[A-Z]:\\\\|"file"|"vol"|hotkey|phone|device|starter|"start"|"end"|"code"|"hash"|"token"|"used"/i.test(r.text) &&
        !r.text.includes(await code()) && !r.text.includes(tokenA) && !r.text.includes(hashA), r.text.slice(0, 200));
      check('/deck names the songs whose file is gone, by id (no pad is in that list)', J(d.missing) === J(SONGS.map(x => x.id)), J(d.missing));
      check('/deck with something after a "?" is still /deck, and a second phone gets the same', (await ph('GET', '/deck?x=1', { token: tokenA })).status === 200 && J(await deck(fleet[1])) === J(d));

      // -- the same requests as a browser add-on or a web page would send them: refused, although the phone's key is right --
      const FROM = [{ Origin: 'moz-extension://11111111-2222-3333-4444-555555555555' }, { Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }, { Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: `http://127.0.0.1:${PORT}` },
        { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'none' }];
      const ASKS = [['GET', '/deck'], ['POST', '/set', { key: 'music.shuffle', value: true }], ['POST', '/set', { key: 'music.send', value: 'up' }], ['POST', '/cmd', { type: 'music', action: 'play', id: SONGS[0].id }]];
      let was = await plain(), news = eng.states;
      sent = eng.cmds.length;
      const foreign = [];
      for (const h of FROM) for (const [m, pth, body] of ASKS) foreign.push((await ph(m, pth, { token: tokenA, headers: h, body })).status);
      await sleep(200);
      check('/deck, /set and "play this song" sent as a browser add-on or from a web page are refused (' + foreign.length + ' tries, all 403): nothing changes, nothing reaches the window, no news', foreign.every(x => x === 403) && await plain() === was && eng.cmds.length === sent && eng.states === news,
        [...new Set(foreign)].join(' ') + ', ' + (eng.cmds.length - sent) + ' commands, ' + (eng.states - news) + ' news');

      // -- POST /cmd: play one song --
      const playSong = (id, more) => ph('POST', '/cmd', { token: tokenA, body: Object.assign({ type: 'music', action: 'play', id }, more) });
      r = await playSong(SONGS[1].id);
      c = await eng.next();
      check('a tap on a song reaches the window as "play this song", by its id', r.status === 200 && J(r.json) === J({ ok: true }) && J(c) === J({ type: 'music', action: 'play', id: SONGS[1].id }), r.text + ' ' + J(c));
      r = await playSong(SONGS[0].id, { name: 'x', pos: 30, file: 'C:\\x.mp3', seek: 9 });
      c = await eng.next();
      check('whatever else the phone sends with it is not passed on', r.status === 200 && J(c) === J({ type: 'music', action: 'play', id: SONGS[0].id }), J(c));
      sent = eng.cmds.length;
      const badSong = [];
      for (const b of [{ type: 'music', action: 'play' }, { type: 'music', action: 'play', id: null }, { type: 'music', action: 'play', id: 7 }, { type: 'music', action: 'play', id: [SONGS[0].id] }, { type: 'music', action: 'play', name: 'Song one' }, { type: 'music', action: 'play', slot: 1 },
        { type: 'music', action: 'seek' }, { type: 'music', action: 'seek', id: SONGS[0].id, pos: 5 }, { type: 'music', action: 'stop' }, { type: 'music', action: 'volume', value: 1 }, { type: 'music', action: 'PLAY', id: SONGS[0].id }, { type: 'music', action: ['play'], id: SONGS[0].id }, { type: 'music' }])
        badSong.push((await ph('POST', '/cmd', { token: tokenA, body: b })).status);
      const noSong = [];
      for (const id of ['nope', '', PADS[0].id, SONGS[0].id + ' ', SONGS[0].id.toUpperCase(), SONGS[0].name, SONGS[0].file, '__proto__', 'constructor']) { r = await playSong(id); noSong.push(r.status === 404 && r.json && r.json.error === 'no such song' ? 404 : r.status + ' ' + r.text); }
      await sleep(150);
      check('a song that is not there, or a pad\'s id: 404 "no such song". No id, or anything else about the music (a jump inside a song, a level): 400. Nothing of it reaches the window', badSong.every(x => x === 400) && noSong.every(x => x === 404) && eng.cmds.length === sent, badSong.join(' ') + ' | ' + noSong.join(' '));
      const songBody = { type: 'music', action: 'play', id: SONGS[0].id };
      const extSong = [await post('/api/cmd', songBody, EXT), await post('/api/cmd', { type: 'music', action: 'toggle' }, EXT), await post('/api/cmd', songBody, { Origin: 'https://evil.example' }), await post('/api/cmd', songBody, { 'Sec-Fetch-Site': 'cross-site' })];
      await sleep(150);
      const quiet = eng.cmds.length === sent;
      r = await post('/api/cmd', { type: 'music', action: 'play', id: SONGS[2].id });
      c = await eng.next();
      check('on TalkMix\'s own port a browser add-on and a web page cannot play a song (403, nothing reaches the window); a program on this PC can, like every other command', extSong.every(x => x.status === 403) && quiet && r.status === 200 && J(c) === J({ type: 'music', action: 'play', id: SONGS[2].id }) &&
        (await post('/api/cmd', { type: 'music', action: 'play', id: PADS[0].id })).status === 404 && (await post('/api/cmd', { type: 'music', action: 'play' })).status === 400 && (await post('/api/cmd', { type: 'music', action: 'seek', id: SONGS[0].id })).status === 400, extSong.map(x => x.status).join(' ') + ', then ' + r.status + ' ' + J(c));

      // -- what is playing: the window's report (POST /api/now on TalkMix's own port), and how a phone sees it --
      // "The window" is this test's stand-in: it shows the key it was told when it connected.
      const tell = (obj, headers) => post('/api/now', obj, headers === undefined ? { 'X-TalkMix-Key': eng.key } : headers);
      const feed = listener();        // a program on this PC that listens for news
      await until(() => feed.states.length > 0, 3000);
      const stateKeys = keysOf(await state());
      news = eng.states;
      r = await tell({ id: SONGS[1].id, paused: false, pos: 10, dur: 12 });
      const m1 = await music(); await sleep(600);
      const m2 = await music(); await sleep(1900);
      const m3 = await music();
      check('the window reports a song: /deck names it, and its place moves on while it plays, worked out by the server', r.status === 200 && r.text === '{"ok":true}' && /^[0-9a-f]{48}$/.test(eng.key) && m1.id === SONGS[1].id && m1.paused === false && m1.dur === 12 && m1.pos >= 10 && m1.pos < 11.5 &&
        m2.pos - m1.pos > 0.4 && m2.pos - m1.pos < 1.6, J([m1, m2]));
      check('... and never past the end of the song', m3.pos === 12 && m3.dur === 12 && m3.id === SONGS[1].id, J(m3));
      await tell({ id: SONGS[1].id, paused: true, pos: 3.5, dur: 12 });
      const q1 = await music(); await sleep(500);
      const q2 = await music();
      check('paused: the place stands still', J(q1) === J(q2) && q1.paused === true && q1.pos === 3.5 && q1.id === SONGS[1].id, J([q1, q2]));
      await tell({ id: SONGS[0].id, paused: false, pos: 5, dur: 0 });
      const u1 = await music(); await sleep(400);
      const u2 = await music();
      await tell({ id: SONGS[0].id, paused: true, pos: 50, dur: 12 });
      const u3 = await music();
      await tell({ id: SONGS[0].id, paused: true, pos: 3.14159, dur: 200.987, name: 'Planted name', file: 'C:\\planted\\path.mp3', title: 'planted' });
      r = await ph('GET', '/deck', { token: tokenA });
      check('a length of 0 means "not known" (the place still moves on); a place past the end is the end; nothing but the four values is kept', u1.id === SONGS[0].id && u1.dur === 0 && u1.pos >= 5 && u2.pos > u1.pos && u3.pos === 12 && u3.dur === 12 &&
        r.json.music.pos === 3.1 && r.json.music.dur === 201 && keysOf(r.json.music) === 'dur,id,mon,paused,pos,repeat,send,shuffle' && !/[Pp]lanted/.test(r.text), J([u1, u2, u3, r.json.music]));
      // an id that is not a song in the deck means "no song is loaded"; a place or a length that makes no sense is 0
      const none = ['', true, 0, 0], odd = [];
      const sid = SONGS[0].id;
      for (const [body, want] of [[{ id: 'nope', paused: false, pos: 1, dur: 2 }, none], [{ id: PADS[0].id, paused: false, pos: 1, dur: 2 }, none], [{ id: SONGS[0].file, paused: false, pos: 1, dur: 2 }, none], [{ id: '../' + sid, paused: false, pos: 1, dur: 2 }, none],
        [{ id: 5, paused: false, pos: 1, dur: 2 }, none], [{ id: [sid], paused: false, pos: 1, dur: 2 }, none], [{ paused: false, pos: 1, dur: 2 }, none], [{ id: '', paused: true, pos: 0, dur: 0 }, none],
        [{ id: sid, paused: true, pos: 'x', dur: 'y' }, [sid, true, 0, 0]], [{ id: sid, paused: true, pos: -1, dur: -5 }, [sid, true, 0, 0]], [{ id: sid, paused: true, pos: 1e9, dur: 1e9 }, [sid, true, 0, 0]], [{ id: sid, paused: true, pos: null, dur: null }, [sid, true, 0, 0]],
        [{ id: sid, paused: true }, [sid, true, 0, 0]], [{ id: sid, paused: true, pos: '10', dur: 12 }, [sid, true, 0, 12]], [{ id: sid, paused: true, pos: true, dur: [12] }, [sid, true, 0, 0]], [{ id: sid, paused: true, pos: 36001, dur: 36000 }, [sid, true, 0, 36000]],
        [{ id: sid, paused: true, pos: 36000, dur: 36000 }, [sid, true, 36000, 36000]]]) { r = await tell(body); const m = await music(); odd.push(r.status === 200 && J([m.id, m.paused, m.pos, m.dur]) === J(want) ? 'ok' : J(body) + ' gave ' + r.status + ' ' + J(m)); }
      check('a report that names no song of the deck (an unknown id, a pad\'s id, a path) means "nothing is loaded"; a place or length that is not a number from 0 to 36000 counts as 0', odd.every(x => x === 'ok'), odd.filter(x => x !== 'ok').join(' | ').slice(0, 300) || odd.length + ' reports');
      await tell({ id: SONGS[0].id, paused: true, pos: 7, dur: 9 });
      const kept = J(await music());
      const notBool = [];
      for (const b of [{ id: SONGS[1].id, paused: 'yes', pos: 1, dur: 2 }, { id: SONGS[1].id, paused: 0, pos: 1, dur: 2 }, { id: SONGS[1].id, paused: null, pos: 1, dur: 2 }, { id: SONGS[1].id, pos: 1, dur: 2 }, {}]) notBool.push((await tell(b)).status);
      const strangers = [];
      const report = { id: SONGS[1].id, paused: false, pos: 1, dur: 2 }, key = { 'X-TalkMix-Key': eng.key };
      for (const h of [{}, { 'X-TalkMix-Key': crypto.randomBytes(24).toString('hex') }, { 'X-TalkMix-Key': '' }, { 'X-TalkMix-Token': tokenA }, { 'X-TalkMix-Key': tokenA }, Object.assign({}, EXT, key), Object.assign({ Origin: 'https://evil.example' }, key), Object.assign({ Origin: pbase }, key),
        Object.assign({ 'Sec-Fetch-Site': 'cross-site' }, key), Object.assign({ 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, key)]) strangers.push((await tell(report, h)).status);
      const viaPhone = (await ph('POST', '/api/now', { token: tokenA, body: report, headers: key })).status;
      const asGet = (await request(PORT, 'GET', '/api/now', undefined, key)).status;
      check('"paused" must be true or false (400); a report without the window\'s key, from a browser add-on, from a web page or through the phone\'s port is refused; and none of those changes what the phones are told', notBool.every(x => x === 400) && strangers.every(x => x === 403) && viaPhone === 404 && asGet === 404 && J(await music()) === kept,
        notBool.join(' ') + ' | ' + strangers.join(' ') + ' | through the phone port ' + viaPhone + ', GET ' + asGet);
      await sleep(700);                                     // long enough for a save, had one been asked for
      const st2 = await get('/api/state'), ext2 = await request(PORT, 'GET', '/api/state', undefined, EXT), disk2 = fs.readFileSync(path.join(data, 'state.json'), 'utf8');
      const trace = /"pos"|"dur"|nowPlay|"now"|"paused":(true|false)/;      // ("paused":"" is the phone remote's own word for pairing, and has always been there)
      check('what is playing is told to paired phones only: it is not in /api/state, not in what an add-on reads, not in the settings file, and not one piece of news was sent for all those reports', keysOf(st2.json) === stateKeys && !trace.test(st2.text) && !trace.test(ext2.text) && !trace.test(disk2) &&
        eng.states === news && feed.states.length === 1 && !trace.test(J(feed.states)), (eng.states - news) + ' news to the window, ' + (feed.states.length - 1) + ' to a listener');
      feed.req.destroy();

      // the song that is loaded is removed from the deck: nothing is loaded
      await tell({ id: SONGS[2].id, paused: false, pos: 1, dur: 30 });
      const loaded = (await music()).id;
      r = await post('/api/remove', { kind: 'music', id: SONGS[2].id });
      d = await deck();
      const late = await tell({ id: SONGS[2].id, paused: false, pos: 2, dur: 30 });      // a report that was still on its way
      check('the loaded song is removed at the PC: the phones are told that nothing is loaded, the song is off their list, and it can no longer be played', loaded === SONGS[2].id && r.status === 200 && d.music.id === '' && d.music.paused === true && d.music.pos === 0 && J(d.songs) === J(songList.slice(0, 2)) &&
        J(d.missing) === J([SONGS[0].id, SONGS[1].id]) && late.status === 200 && (await music()).id === '' && (await playSong(SONGS[2].id)).status === 404, J(d.music) + ' ' + d.songs.length + ' songs');
      // the window closes; a window connects
      await tell({ id: SONGS[0].id, paused: false, pos: 1, dur: 30 });
      const before1 = (await music()).id, oldKey = eng.key;
      eng.req.destroy(); await engines(0);
      d = await deck();
      const dead = (await tell({ id: SONGS[0].id, paused: false, pos: 1, dur: 30 }, { 'X-TalkMix-Key': oldKey })).status;
      eng = engine(); await engines(1); await until(() => !!eng.key, 2000);
      const back = await music();
      check('the window closes: /deck says open false and nothing is loaded, the old key is dead, and a window that connects starts with nothing loaded', before1 === SONGS[0].id && d.open === false && d.music.id === '' && d.songs.length === 2 && dead === 403 && back.id === '' && eng.key !== oldKey && (await deck()).open === true, J([before1, d.open, d.music.id, dead, back.id]));
      // the same window connects again (the PC slept, the page was reloaded) while its old connection still stands
      await tell({ id: SONGS[0].id, paused: false, pos: 1, dur: 30 });
      const before2 = (await music()).id, first = eng;
      eng = engine();
      await until(() => !!eng.key && eng.key !== first.key, 3000);
      const after2 = await music();
      const stale = (await tell({ id: SONGS[0].id, paused: false, pos: 1, dur: 30 }, { 'X-TalkMix-Key': first.key })).status;
      const fresh2 = (await tell({ id: SONGS[1].id, paused: true, pos: 4, dur: 30 })).status;
      first.req.destroy();
      await sleep(300);
      check('every new connection of the window empties it: what the connection before said is forgotten, its key is refused, and the new one reports for itself', before2 === SONGS[0].id && after2.id === '' && stale === 403 && fresh2 === 200 && (await music()).id === SONGS[1].id && (await state()).rt.engines === 1, J([before2, after2.id, stale, fresh2]));
      await tell({ id: '', paused: true, pos: 0, dur: 0 });

      // -- POST /set: shuffle and repeat --
      const set = (key, value, t) => ph('POST', '/set', { token: t || tokenA, body: { key, value } });
      const newsAfter = async (n, ms) => { await until(() => eng.states > n, ms || 1500); await sleep(150); return eng.states - n; };
      was = JSON.parse(await plain()); news = eng.states; sent = eng.cmds.length;
      r = await set('music.shuffle', true);
      const n1 = await newsAfter(news);
      was.music.shuffle = true;
      const onlyShuffle = await plain() === J(was);
      const sameAgain = await set('music.shuffle', true);
      const n2 = (await sleep(300), eng.states - news);
      check('/set music.shuffle true: exactly that one setting changes, the window gets the usual news once, and the phones see it', r.status === 200 && J(r.json) === J({ ok: true }) && onlyShuffle && n1 === 1 && (await music()).shuffle === true && (await deck(fleet[1])).music.shuffle === true, r.status + ' ' + r.text + ', ' + n1 + ' news');
      check('asking for what is so already answers 200 and causes no news', sameAgain.status === 200 && J(sameAgain.json) === J({ ok: true }) && n2 === 1, sameAgain.status + ', ' + n2 + ' news in all');
      news = eng.states;
      r = await set('music.repeat', true);
      const n3 = await newsAfter(news);
      was.music.repeat = true;
      const onlyRepeat = await plain() === J(was);
      const off = [await set('music.shuffle', false), await set('music.repeat', false)];
      await newsAfter(news + 2);
      was.music.shuffle = false; was.music.repeat = false;
      check('/set music.repeat the same way, and both can be switched off again', r.status === 200 && onlyRepeat && n3 === 1 && off.every(x => x.status === 200) && await plain() === J(was) && J(await music()) === J({ id: '', paused: true, pos: 0, dur: 0, send: 0.5, mon: 0.5, shuffle: false, repeat: false }), J(await music()));

      // -- POST /set: the list of what a phone may change, as it stands in server.js --
      // It is pinned here word for word:
      // whoever lets a phone change one more setting must change this line, and SECURITY.md and the README with it.
      const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      const SET_LIST = `const PHONE_SET = { 'music.shuffle': 'switch', 'music.repeat': 'switch', 'music.send': 'step', 'music.mon': 'step' };`;
      const SET_RULE = `const phoneSetRule = k => typeof k === 'string' && Object.prototype.hasOwnProperty.call(PHONE_SET, k) ? PHONE_SET[k] : null;`;
      check('the list of what a phone may change is these four settings and no more, word for word in server.js, it is read through its own keys only, and nothing else in server.js adds to it',
        srvSrc.split(SET_LIST).length === 2 && srvSrc.split(SET_RULE).length === 2 && !/PHONE_SET\s*\[[^\]]*\]\s*=|PHONE_SET\.\w|Object\.assign\(PHONE_SET|PHONE_SET\s*=[^=]/.test(srvSrc.split(SET_LIST).join('')), srvSrc.split(SET_LIST).length - 1 + ' and ' + (srvSrc.split(SET_RULE).length - 1) + ' times');

      // -- the phone remote's whole list of addresses, as it stands in server.js --
      // It is pinned here word for word, all that stands between a request that passed the gate and "not found": the line
      // that answers the page itself ("GET /"), the five that a phone's Home screen asks for (the app's name and its icon:
      // fixed bytes, given without a key) with everything that is done for them, and the six that need a key or a code.
      // Whoever adds an address must change this, and so looks at what the new address can reach. SECURITY.md and the README go with it.
      const ROUTE_LINES = [`    if (route === 'GET /') return psend(res, 200, PHONE_PAGE);`,
        `    if (['GET /app.webmanifest', 'GET /icon-192.png', 'GET /icon-512.png', 'GET /icon-maskable-512.png', 'GET /apple-touch-icon.png'].includes(route)) {`,
        `      const f = phoneOpen()[route], from = req.headers['sec-fetch-site'];`,
        `      if (!f) return no(404, 'not found');`,
        `      if (from && from !== 'same-origin' && from !== 'none') return no(403, 'forbidden');`,
        `      return psend(res, 200, f.body, { 'Content-Type': f.type, 'Cache-Control': f.keep, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });`,
        `    }`,
        `    if (!['POST /pair', 'GET /pads', 'GET /deck', 'POST /cmd', 'POST /set', 'POST /unpair'].includes(route)) return no(404, 'not found');`, ''].join('\n');
      const srvLf = srvSrc.replace(/\r\n/g, '\n').replace(/^    \/\/.*\n/gm, '');      // (without the lines that are only a remark)
      const routeNames = [...new Set([...srvLf.matchAll(/\broute\s*[!=]==?\s*(['"`])(.*?)\1/g)].map(m => m[2]))].sort();      // every address server.js compares a phone's request with
      check('the phone remote answers its page, the Home screen\'s five and these six addresses and no more, word for word in server.js, and server.js compares a phone\'s request with no other address',
        srvLf.split(ROUTE_LINES).length === 2 && srvLf.split('.includes(route)').length === 3 && srvLf.split('phoneOpen()[').length === 2 && J(Object.keys(require('../phone/home').files()).sort()) === J([...HOME].sort()) && J(routeNames) === J(['GET /', 'GET /deck', 'GET /pads', 'POST /cmd', 'POST /pair', 'POST /set']),
        srvLf.split(ROUTE_LINES).length - 1 + ' and ' + (srvLf.split('.includes(route)').length - 1) + ' times; compared with ' + routeNames.join(', '));

      // -- POST /set: everything that is not one of the four settings with a value of its kind --
      await sleep(700);
      const diskWas = fs.readFileSync(path.join(data, 'state.json'), 'utf8');
      news = eng.states; sent = eng.cmds.length;
      const refusedSet = [];
      const tryBody = async (label, opt) => { const x = await ph('POST', '/set', Object.assign({ token: tokenA }, opt)); if (x.status !== 400) refusedSet.push(label + ' gave ' + x.status); };
      for (const [k, v] of [['mic.vol', 0.2], ['mic.muted', true], ['mic.ns', true], ['pads.send', 0.1], ['pads.mon', 0.1], ['tap.on', true], ['tap.send', 1], ['tap.app', 'discord'], ['devices.send', null], ['devices.mic', null], ['devices.autoMic', false], ['phone.on', false], ['phone.addr', ''],
        ['hotkeys.stopAll', null], ['music.items', []], ['music', { shuffle: true }], ['music.shuffle.x', true], ['music.shuffle ', true], [' music.shuffle', true], ['MUSIC.SHUFFLE', true], ['shuffle', true], ['', true],
        ['constructor', true], ['__proto__', true], ['toString', true], ['hasOwnProperty', true], ['valueOf', 'up'], [['music.shuffle'], true], [['music.send'], 'up'], [{ toString: 1 }, true], [5, true], [null, true], [true, true],
        ['music.shuffle', 'true'], ['music.shuffle', 1], ['music.shuffle', 0], ['music.shuffle', null], ['music.shuffle', 'up'], ['music.shuffle', [true]], ['music.repeat', 'on'], ['music.repeat', {}], ['music.repeat', 'down'],
        ['music.send', 0.7], ['music.send', 1.5], ['music.send', 0], ['music.send', 100], ['music.send', '0.7'], ['music.send', true], ['music.send', 'UP'], ['music.send', 'max'], ['music.send', 'up '], ['music.send', ['up']], ['music.send', null], ['music.send', { up: 1 }],
        ['music.mon', 1], ['music.mon', false], ['music.mon', 'louder'], ['music.mon', '+'],
        // the words a phone may send for the two music levels, and for its two switches, tried on every other level and switch
        ['mic.vol', 'up'], ['mic.vol', 'down'], ['pads.send', 'up'], ['pads.send', 'down'], ['pads.mon', 'up'], ['pads.mon', 'down'], ['tap.send', 'up'], ['tap.send', 'down'], ['music.items', 'down'],
        ['mic.muted', false], ['mic.ns', false], ['tap.on', false], ['devices.autoMic', true], ['phone.on', true]]) await tryBody(J([k, v]), { body: { key: k, value: v } });
      await tryBody('no key', { body: { value: true } }); await tryBody('no value', { body: { key: 'music.shuffle' } }); await tryBody('no value (level)', { body: { key: 'music.send' } }); await tryBody('empty', { body: {} });
      await tryBody('a set as the window sends it', { body: { set: { 'music.shuffle': true } } });
      await tryBody('"__proto__" as a field', { raw: '{"__proto__":{"key":"music.shuffle","value":true}}', headers: JSON_HEAD });
      await tryBody('"constructor" as a field', { raw: '{"constructor":{"prototype":{"key":"music.shuffle","value":true}},"key":"constructor","value":true}', headers: JSON_HEAD });
      await tryBody('broken JSON', { raw: '{"key":"music.shuffle",', headers: JSON_HEAD }); await tryBody('a list', { raw: '[{"key":"music.shuffle","value":true}]', headers: JSON_HEAD });
      const tooBig = await ph('POST', '/set', { token: tokenA, raw: J({ key: 'music.shuffle', value: true, pad: 'x'.repeat(3000) }), headers: JSON_HEAD });
      const notJsonSet = await ph('POST', '/set', { token: tokenA, raw: J({ key: 'music.shuffle', value: true }), headers: { 'Content-Type': 'text/plain' } });
      await sleep(700);
      check('/set refuses everything else with 400 and changes nothing: every other setting (voice, pads, program sound, devices, hotkeys, the phone remote), also when it is sent "up", "down", true or false as the four settings are, "constructor" and "__proto__", a number for a level, a word for a switch, a missing key or value',
        refusedSet.length === 0 && tooBig.status === 413 && notJsonSet.status === 403 && await plain() === J(was) && eng.states === news && eng.cmds.length === sent && fs.readFileSync(path.join(data, 'state.json'), 'utf8') === diskWas,
        refusedSet.join(' | ').slice(0, 300) || 'over 2 KB ' + tooBig.status + ', not JSON ' + notJsonSet.status + ', ' + (eng.states - news) + ' news');

      // -- POST /set: the two music levels, one step at a time --
      const level = async k => (await state()).music[k];
      const stepFrom = async (k, from, word) => { const n0 = eng.states; await patch({ ['music.' + k]: from }); await until(() => eng.states > n0, 1500); await sleep(60); const n = eng.states, x = await set('music.' + k, word); await sleep(250); return [x.status, await level(k), eng.states - n]; };
      const steps = [await stepFrom('send', 0.57, 'up'), await stepFrom('send', 0.57, 'down'), await stepFrom('send', 1.3, 'up'), await stepFrom('send', 1.3, 'down'), await stepFrom('send', 1, 'up'), await stepFrom('send', 1, 'down'), await stepFrom('send', 0, 'down'),
        await stepFrom('send', 1.5, 'up'), await stepFrom('send', 1.05, 'down'), await stepFrom('send', 0.999, 'up'), await stepFrom('send', 0.04, 'down')];
      check('"They hear" for the music in whole steps: from 57 up is 60 and down is 50; from 130 up changes nothing and down is 120; never above 100 from the phone; a tap that changes nothing causes no news',
        J(steps) === J([[200, 0.6, 1], [200, 0.5, 1], [200, 1.3, 0], [200, 1.2, 1], [200, 1, 0], [200, 0.9, 1], [200, 0, 0], [200, 1.5, 0], [200, 1, 1], [200, 0.999, 0], [200, 0, 1]]), J(steps));
      await calm();
      await patch({ 'music.send': 0, 'music.mon': 0.5 });
      const climb = [];
      for (let i = 0; i < 10; i++) { await set('music.send', 'up'); climb.push(await level('send')); }
      const top = await set('music.send', 'up');
      check('ten taps on [+] from 0 end at exactly 100, and the eleventh changes nothing', J(climb) === J([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) && top.status === 200 && await level('send') === 1, J(climb));
      await calm();
      was = JSON.parse(await plain());
      const monSteps = [(await set('music.mon', 'up')).status, await level('mon'), (await set('music.mon', 'down')).status, (await set('music.mon', 'down')).status, await level('mon')];
      was.music.mon = 0.4;
      await patch({ 'music.mon': 0.33 });
      const seenOnPhone = (await music()).mon;
      was.music.mon = 0.33;
      check('"You hear" for the music works the same way and touches nothing else (not the other level, not your voice, not the pads, not program sound, no device); a level set at the PC is what the phone is told the next time it asks',
        J(monSteps) === J([200, 0.6, 200, 200, 0.4]) && seenOnPhone === 0.33 && await plain() === J(was) && (await music()).send === 1, J(monSteps) + ' then ' + seenOnPhone);
      await patch({ 'music.send': 0.5, 'music.mon': 0.5 });

      // -- POST /set: ten changes in two seconds for all phones together --
      await calm();
      news = eng.states;
      const burst = [], tBurst = Date.now();
      for (let i = 0; i < 10; i++) burst.push((await set('music.shuffle', i % 2 === 0, i % 2 ? fleet[1] : tokenA)).status);
      const over = await set('music.shuffle', true), overB = await set('music.repeat', true, fleet[1]), overStep = await set('music.send', 'up');
      const meanwhile = [(await ph('GET', '/deck', { token: fleet[1] })).status, (await ph('GET', '/pads', { token: tokenA })).status, (await ph('POST', '/cmd', { token: fleet[1], body: { type: 'stopAll' } })).status, (await set('music.shuffle', false)).status];
      // the ten are counted over two whole seconds: 1.3 seconds after the first of them the next change is still refused
      await sleep(Math.max(0, 1300 - (Date.now() - tBurst)));
      const past = await set('music.repeat', true), lateAt = Date.now() - tBurst;
      await newsAfter(news + 9);
      const nBurst = eng.states - news;
      s = await state();
      check('the ten changes are counted over two whole seconds, not less: 1.3 seconds after the first of them the next one is still refused', past.status === 429 && lateAt >= 1300 && lateAt < 1900 && s.music.repeat === false, past.status + ', ' + lateAt + ' ms after the first of the ten');
      check('the 11th change within two seconds is refused (429), whichever phone sends it; the other addresses still answer, and so does a tap that changes nothing', burst.every(x => x === 200) && over.status === 429 && /Too many changes/.test(over.json.error) && overB.status === 429 && overStep.status === 429 &&
        J(meanwhile) === J([200, 200, 200, 200]) && nBurst === 10 && s.music.shuffle === false && s.music.repeat === false && s.music.send === 0.5, burst.join(' ') + ' then ' + [over.status, overB.status, overStep.status].join(' ') + ', meanwhile ' + meanwhile.join(' ') + ', ' + nBurst + ' news');
      await calm();
      r = await set('music.repeat', true);
      check('and two seconds later changes are taken again', r.status === 200 && (await state()).music.repeat === true, String(r.status));
      await set('music.repeat', false);

      // -- POST /set with no window --
      await sleep(700);
      const diskOpen = fs.readFileSync(path.join(data, 'state.json'), 'utf8');
      was = await plain();
      eng.req.destroy(); await engines(0);
      const shut = [await set('music.shuffle', true), await set('music.repeat', true), await set('music.send', 'up'), await set('music.mon', 'down')];
      const shutBad = [await set('mic.vol', 0.2), await set('music.send', 0.9), await set('constructor', true)];
      const shutSong = await playSong(SONGS[0].id), shutNoSong = await playSong('nope');
      await sleep(700);
      check('no window open: /set says so (409) and nothing changes, not in the settings file either; what is refused anyway is still 400', shut.every(x => x.status === 409 && J(x.json) === J({ ok: false, error: NO_WINDOW_SET })) && shutBad.every(x => x.status === 400) && await plain() === was &&
        fs.readFileSync(path.join(data, 'state.json'), 'utf8') === diskOpen, shut.map(x => x.status).join(' ') + ' | ' + shutBad.map(x => x.status).join(' '));
      check('no window open: "play this song" says so too (409), and a song that is not there is still 404', shutSong.status === 409 && J(shutSong.json) === J({ ok: false, error: NO_WINDOW }) && shutNoSong.status === 404, shutSong.status + ' ' + shutNoSong.status);
      eng = engine(); await engines(1); await until(() => !!eng.key, 2000);

      // -- 500 x GET /deck: answered from what is in memory --
      // A real song is added and its file then taken away behind TalkMix's back. TalkMix looks for missing files at most
      // every 4 seconds, and only when the settings are read or changed. If /deck looked at the disk (or asked for the
      // settings the way the window does), the song would show up as missing in one of these 500 answers.
      r = await request(PORT, 'POST', '/api/upload?kind=music&name=Real.wav', util.wav([[0.2, 0.1, 440]]), { 'Content-Type': 'application/octet-stream' });
      const realId = r.json && r.json.id;
      const realFile = ((await state()).music.items.find(x => x.id === realId) || {}).file || '';
      d = await deck();
      const listed = d.songs.some(x => x.id === realId && x.name === 'Real') && !d.missing.includes(realId) && !J(d).includes(path.basename(realFile));
      fs.unlinkSync(realFile);
      await sleep(4400);
      news = eng.states;
      let wrong = 0, asked = 0;
      const poll = async t => { while (asked < 500) { asked++; const x = await ph('GET', '/deck', { token: t }); if (x.status !== 200 || !x.json || x.json.songs.length !== 3 || x.json.missing.includes(realId) || x.json.music.id !== '') wrong++; } };
      const t500 = Date.now();
      await Promise.all([poll(tokenA), poll(fleet[1]), poll(tokenA), poll(fleet[1])]);
      const took500 = Date.now() - t500;
      await sleep(200);
      const quietNews = eng.states - news;
      await get('/api/state');                             // this does look (as the window's news do), and the kept list is put right
      const seenMissing = (await deck()).missing.includes(realId);
      check('500 /deck requests cause no look at the disk and no news: a song whose file vanished meanwhile is still not marked in any of them, and is once the settings are next read', !!realId && listed && asked >= 500 && wrong === 0 && quietNews === 0 && seenMissing,
        asked + ' answers in ' + took500 + ' ms, ' + wrong + ' wrong, ' + quietNews + ' news, marked afterwards: ' + seenMissing);
      await post('/api/remove', { kind: 'music', id: realId });
      check('after all of this the deck is as it was, less the one song that was removed', J(await deck()) === J({ open: true, pads: padList, songs: songList.slice(0, 2), missing: [SONGS[0].id, SONGS[1].id], music: { id: '', paused: true, pos: 0, dur: 0, send: 0.5, mon: 0.5, shuffle: false, repeat: false } }), J((await deck()).music));
    }

    // ---- 14. the phone page itself, in a hidden browser 320 px wide ----
    const exe = findEdge();
    if (!exe) check('the phone page in a hidden browser', false, 'no Edge or Brave found on this PC');
    else {
      const profile = path.join(tmp, 'profile');
      edge = true;
      const phone = await hiddenPhone(profile, exe);
      ws = phone.ws;
      const { cdp, ev, tap, evUntil, shot, violations } = phone;
      await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
      const narrow = `document.documentElement.scrollWidth <= 320 && [...document.querySelectorAll('body *')].every(el => el.hidden || el.closest('[hidden]') || el.getBoundingClientRect().right <= 320.5)`;

      // (a) opened without a code: asks for it
      await cdp('Page.navigate', { url: pbase + '/' });
      ms = await evUntil(`!document.getElementById('pair').hidden && document.getElementById('deck').hidden`, 5000);
      check('phone page, not paired: asks for the code, in TalkMix\'s colours', ms >= 0 && await ev(`/Type the code shown in TalkMix on your PC/.test(document.getElementById('pair').textContent) && document.getElementById('code').inputMode === 'numeric' && document.getElementById('pairBtn').textContent === 'Pair' && getComputedStyle(document.body).backgroundColor === 'rgb(17, 19, 23)'`),
        await ev(`getComputedStyle(document.body).backgroundColor`));
      check('phone page, not paired: fits 320 px', await ev(narrow));
      await shot('pair');
      await ev(`(() => { const i = document.getElementById('code'); i.value = '12'; i.oninput(); document.getElementById('pairBtn').click(); return 1; })()`);
      check('phone page: a code that is too short is not sent', await ev(`document.getElementById('pairMsg').textContent`) === 'The code is 6 digits.' && (await state()).phone.devices.length === 2);
      const wrong = (await code()) === '111111' ? '222222' : '111111';
      await ev(`(() => { const i = document.getElementById('code'); i.value = '${wrong}'; i.oninput(); return 1; })()`);
      ms = await evUntil(`/not right/.test(document.getElementById('pairMsg').textContent)`, 4000);
      check('phone page: a wrong code is answered in plain words', ms >= 0 && await ev(`!document.getElementById('pair').hidden && localStorage.getItem('talkmix.phone.token') === null`), await ev(`document.getElementById('pairMsg').textContent`));

      // (b) opened from the square: the code is in the address
      await cdp('Page.navigate', { url: 'about:blank' });
      await cdp('Page.navigate', { url: pbase + '/#' + await code() });
      ms = await evUntil(`location.origin === '${pbase}' && !document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 4`, 6000);
      check('phone page: a code in the address pairs by itself and shows the pads', ms >= 0 && await ev(`document.getElementById('pair').hidden && /^[0-9a-f]{64}$/.test(localStorage.getItem('talkmix.phone.token') || '')`) && (await state()).phone.devices.length === 3, ms + ' ms');
      check('phone page: the code is taken out of the address bar', await ev(`location.hash === '' && location.href === '${pbase}/'`), await ev('location.href'));
      const look = await ev(`JSON.stringify([...document.querySelectorAll('#grid button')].map(b => [b.textContent, getComputedStyle(b).backgroundColor, getComputedStyle(b).color, b.querySelectorAll('*').length, Math.round(b.getBoundingClientRect().height)]))`);
      const L = JSON.parse(look);
      check('phone page: pads are big buttons in their own colour, the yellow one with dark writing', L.length === 4 && L[0][1] === 'rgb(229, 72, 77)' && L[0][2] === 'rgb(255, 255, 255)' && L[1][1] === 'rgb(255, 197, 61)' && L[1][2] === 'rgb(17, 19, 23)' && L.every(x => x[4] >= 64), look);
      check('phone page: the green pad has dark writing too (white on it is hard to read), the blue one white', L[3][1] === 'rgb(70, 167, 88)' && L[3][2] === 'rgb(17, 19, 23)' && L[2][1] === 'rgb(62, 99, 221)' && L[2][2] === 'rgb(255, 255, 255)', J([L[2], L[3]]));
      check('phone page: a name with HTML in it is shown as plain writing', L[3][0] === PADS[3].name && L[3][3] === 1 && await ev(`document.querySelector('#grid b') === null`), J(L[3]));
      check('phone page, paired: fits 320 px, and the buttons are big enough for a thumb', await ev(narrow) && await ev(`['stopAll', 'mPrev', 'mToggle', 'mNext', 'q'].every(id => { const b = document.getElementById(id).getBoundingClientRect(); return b.height >= 44 && b.width >= 44; })`) && await ev(`getComputedStyle(document.documentElement).touchAction === 'manipulation'`));
      await shot('deck');
      // The Home screen. Just paired, the page shows its hint above the pads (what it says, and that it goes for good:
      // section 18c). Here: what the browser itself makes of the manifest and the icon the page names.
      const hintFirst = await ev(`(() => { const b = id => document.getElementById(id).getBoundingClientRect(), h = document.getElementById('hint'); return JSON.stringify([!h.hidden && b('hint').height > 0, document.getElementById('hintTitle').textContent, b('hintOk').width >= 44 && b('hintOk').height >= 44, b('hint').top >= b('head').bottom - 0.5 && b('q').top >= b('hint').bottom, document.getElementById('pairApp').hidden]); })()`);
      check('phone page, just paired: a hint above the pads says how to put TalkMix on the Home screen, with a button big enough for a thumb', hintFirst === J([true, 'Put TalkMix on your Home screen', true, true, true]), hintFirst);
      const seenMan = await cdp('Page.getAppManifest'), instErr = await cdp('Page.getInstallabilityErrors');
      const sm = seenMan.result || {}, ie = ((instErr.result || {}).installabilityErrors || []).map(x => x.errorId);
      let smName = ''; try { smName = JSON.parse(sm.data).name; } catch { }
      check('phone page: the browser finds the manifest through the page, reads it without a complaint, and has nothing to say against the manifest or the icon when asked whether the page could be installed (to this browser 127.0.0.1 counts as a safe address; a phone on the Wi-Fi does not get that far)',
        sm.url === pbase + '/app.webmanifest' && Array.isArray(sm.errors) && sm.errors.length === 0 && smName === 'TalkMix' && !!instErr.result && !ie.some(id => /manifest|icon|start-url|display|url-not-supported/.test(id)), J([sm.url, sm.errors, ie, seenMan.error || instErr.error]));
      const KNOWN = ['/', '/pair', '/deck', '/cmd', '/set', '/unpair'].concat(HOME);
      const strays = phone.reqs.map(q => q.method + ' ' + q.path).filter(q => !KNOWN.includes(q.split(' ')[1]) || (HOME.includes(q.split(' ')[1]) && q.split(' ')[0] !== 'GET'));
      check('phone page: the browser asked this server for the page, the manifest and the icon and for nothing else by itself (no /favicon.ico)', strays.length === 0 && phone.reqs.some(q => q.path === '/app.webmanifest') && phone.reqs.some(q => q.path === '/icon-192.png'), J([...new Set(strays)]).slice(0, 300));
      // the page's policy: the icon from its own address may be shown, a picture from anywhere else may not
      const vWas = violations.length;
      const pics = await ev(`(async () => { const load = src => new Promise(res => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.onerror = () => res(0); i.src = src; });
        return JSON.stringify([await load('/icon-192.png'), await load('/apple-touch-icon.png'), await load('data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='), await load('http://127.0.0.1:${PORT}/icon.svg'), await load('http://localhost:${PPORT}/icon-192.png')]); })()`);
      await sleep(200);
      const picsBlocked = violations.length - vWas;
      violations.length = vWas;      // these three were refused on purpose: they are not "something of the page that was blocked"
      check('phone page: its policy lets it show the icon from its own address, and no picture from anywhere else (one written into the page, one from TalkMix\'s main server, one from this server under another name)', pics === J([192, 180, 0, 0, 0]) && picsBlocked >= 3, pics + ', ' + picsBlocked + ' refused by the policy');
      // the two tabs, with the small deck of this test: 4 pads, and 2 songs that both have no file
      const tabsSmall = await ev(`(() => { const on = id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const out = [[...document.querySelectorAll('#tabs button')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '')).join(' '), on('view-pads'), on('view-music')];
        document.getElementById('tab-music').click();
        out.push(on('view-pads'), on('view-music'), [...document.querySelectorAll('#songs .song')].map(b => b.firstChild.textContent + (b.classList.contains('gone') ? ' (dimmed)' : '')).join(' | '), on('sq'), on('stopAll') && on('mToggle') && on('shuffle') && on('lvlBtn') && !on('sendUp'), document.getElementById('pName').textContent, document.querySelector('#songs i') === null);
        return JSON.stringify(out); })()`);
      const narrowMusic = await ev(narrow);
      await shot('music');
      await ev(`document.getElementById('tab-pads').click(); 1`);
      check('phone page: two tabs, Pads and Music, and it opens on Pads; Music lists the songs by name as plain writing, has no search box for fewer than 9 songs, shows Shuffle and "Loudness" (the two levels are folded away on a screen this short), and fits 320 px', tabsSmall === J(['Pads* Music', true, false, false, true, 'Song one (dimmed) | ' + SONGS[1].name + ' (dimmed)', false, true, 'Nothing playing', true]) && narrowMusic, tabsSmall);
      const hit = await tap(`(() => { const b = document.querySelectorAll('#grid button')[1]; b.click(); return b.classList.contains('hit'); })()`);
      c = await eng.next();
      check('phone page: a tap plays the pad and the button flashes', J(c) === J({ type: 'play', id: PADS[1].id }) && hit, J(c) + ' flash ' + hit);
      const taps = [];
      for (const [id, want] of [['stopAll', { type: 'stopAll' }], ['mPrev', { type: 'music', action: 'prev' }], ['mToggle', { type: 'music', action: 'toggle' }], ['mNext', { type: 'music', action: 'next' }]]) { await tap(`document.getElementById('${id}').click(); 1`); taps.push(J(await eng.next()) === J(want)); }
      check('phone page: "Stop all" and music previous, play/pause, next', taps.every(Boolean) && await ev(`document.getElementById('stopAll').textContent === 'Stop all'`), taps.join(' '));
      await ev(`(() => { const q = document.getElementById('q'); q.value = 'AIR'; q.oninput(); return 1; })()`);
      const found = await ev(`[...document.querySelectorAll('#grid button')].filter(b => !b.hidden).map(b => b.textContent).join('|')`);
      await ev(`(() => { const q = document.getElementById('q'); q.value = 'zzz'; q.oninput(); return 1; })()`);
      const none = await ev(`document.getElementById('none').hidden ? '' : document.getElementById('none').textContent`);
      await ev(`(() => { const q = document.getElementById('q'); q.value = ''; q.oninput(); return 1; })()`);
      check('phone page: the search box narrows the pads', found === 'Airhorn|airhorn' && none === 'No pad has that name.' && await ev(`[...document.querySelectorAll('#grid button')].every(b => !b.hidden)`), found + ' / ' + none);
      // a pad renamed on the PC shows up on the phone by itself
      await post('/api/pad', { id: PADS[0].id, name: 'Foghorn' });
      ms = await evUntil(`document.querySelector('#grid button').textContent === 'Foghorn'`, 7000);
      check('phone page: the pad list refreshes by itself', ms >= 0 && ms < 6500, ms + ' ms');
      // the window closes
      eng.req.destroy(); await engines(0);
      await ev(`document.querySelectorAll('#grid button')[0].click(); 1`);
      ms = await evUntil(`!document.getElementById('toast').hidden && !document.getElementById('status').hidden`, 4000);
      check('phone page: with TalkMix\'s window closed it says so, quietly and on a press', ms >= 0 && await ev(`document.getElementById('toast').textContent`) === NO_WINDOW && /window is not open/.test(await ev(`document.getElementById('status').textContent`)), await ev(`document.getElementById('toast').textContent + ' | ' + document.getElementById('status').textContent`));
      await shot('closed');
      check('phone page: that banner has no "Reload" (loading the page again does not open TalkMix\'s window)', await ev(`(() => { const r = document.getElementById('reload'), w = document.getElementById('warn').getBoundingClientRect(); return r.hidden && r.getBoundingClientRect().height === 0 && w.height > 0 && w.right <= 320.5; })()`));
      eng = engine(); await engines(1);
      ms = await evUntil(`document.getElementById('status').hidden`, 7000);
      check('phone page: and stops saying so when the window is back', ms >= 0, ms + ' ms');
      // (c) removed on the PC
      s = await state();
      const mine = s.phone.devices[s.phone.devices.length - 1];
      await post('/api/phone/remove', { id: mine.id });
      ms = await evUntil(`!document.getElementById('pair').hidden && document.getElementById('deck').hidden`, 7000);
      check('phone page: removed on the PC -> back to the code, with "This phone was removed. Pair it again."', ms >= 0 && await ev(`document.getElementById('pairMsg').textContent`) === 'This phone was removed. Pair it again.' && await ev(`localStorage.getItem('talkmix.phone.token') === null`) && /phone$|^Phone$/i.test(mine.name), ms + ' ms, was "' + mine.name + '"');
      // pair by typing, then "Remove this phone" on the phone itself (asked twice)
      await ev(`(async () => { const i = document.getElementById('code'); i.value = '${await code()}'; i.oninput(); return 1; })()`);
      ms = await evUntil(`!document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 4`, 5000);
      const n3 = (await state()).phone.devices.length;
      await ev(`document.getElementById('forget').click(); 1`);
      const asked = await ev(`document.getElementById('forget').textContent`);
      await ev(`document.getElementById('forget').click(); 1`);      // a double tap: the second one comes at once, and is not taken
      await sleep(700);
      const askedStill = await ev(`document.getElementById('forget').textContent`);
      const still = (await state()).phone.devices.length;
      await ev(`document.getElementById('forget').click(); 1`);
      const ms2 = await evUntil(`!document.getElementById('pair').hidden`, 4000);
      check('phone page: typing the code pairs; "Remove this phone" asks twice, then unpairs; a double tap does not unpair', ms >= 0 && n3 === 3 && asked === 'Tap again to remove this phone' && askedStill === asked && still === 3 && ms2 >= 0 && (await state()).phone.devices.length === 2 && await ev(`localStorage.getItem('talkmix.phone.token') === null`), J([ms, n3, asked, still, ms2]));
      // The square is scanned again while the page is still open (on the "type the code" screen): the browser only
      // changes the address, it does not load the page anew.
      await ev(`window.__same = 1`);
      await cdp('Page.navigate', { url: pbase + '/#' + await code() });
      ms = await evUntil(`!document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 4`, 6000);
      check('phone page: a code that arrives in the address while the page is open pairs as well', ms >= 0 && await ev(`window.__same === 1 && location.hash === '' && /^[0-9a-f]{64}$/.test(localStorage.getItem('talkmix.phone.token') || '')`) && (await state()).phone.devices.length === 3, ms + ' ms, address ' + await ev('location.href'));
      // A paired phone opens the link again (a fresh load): the code in it is not needed. It must not be kept and
      // used later, when the phone is removed at the PC: that would pair the phone again behind the user's back.
      const spare = await code();
      await cdp('Page.navigate', { url: 'about:blank' });
      await cdp('Page.navigate', { url: pbase + '/#' + spare });
      ms = await evUntil(`location.origin === '${pbase}' && !document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 4`, 6000);
      s = await state();
      const unused = ms >= 0 && s.phone.devices.length === 3 && s.rt.phone.code === spare && await ev(`location.hash === ''`);
      await post('/api/phone/remove', { id: s.phone.devices[2].id });
      const ms3 = await evUntil(`!document.getElementById('pair').hidden && document.getElementById('deck').hidden`, 7000);
      await sleep(1500);                                   // long enough for a second pairing, if the page tried one
      s = await state();
      check('phone page: a code left over from the address is not used when the phone is removed later', unused && ms3 >= 0 && await ev(`document.getElementById('pairMsg').textContent`) === 'This phone was removed. Pair it again.' && s.phone.devices.length === 2 && s.rt.phone.code === spare && await ev(`localStorage.getItem('talkmix.phone.token') === null`),
        J([unused, ms3, s.phone.devices.length, await ev(`document.getElementById('pairMsg').textContent`)]));
      check('phone page: the browser blocked nothing of it (script and style pass its own policy)', violations.length === 0, violations.join(' | ').slice(0, 300));
      check('phone page: its own script threw no error in all of this', phone.errors.length === 0, phone.errors.join(' | ').slice(0, 300));
      try { ws.close(); } catch { }
      ws = null;
    }

    // ---- 15. the port is taken by another program ----
    await patch({ 'phone.on': false });
    ms = await until(async () => !(await portOpen(PPORT)), 3000);
    blocker = net.createServer(k => k.destroy());
    await new Promise((res, rej) => { blocker.once('error', rej); blocker.listen(PPORT, '127.0.0.1', res); });
    await patch({ 'phone.on': true });
    ms = await until(async () => !!(await state()).rt.phone.err, 5000);
    s = await state();
    check('port taken by another program: said in plain words, TalkMix keeps running', ms >= 0 && /Another program is using port 38952/.test(s.rt.phone.err) && s.rt.phone.url === '' && s.rt.phone.code === '' && !server.gone, J(s.rt.phone));
    await new Promise(res => blocker.close(res)); blocker = null;
    await patch({ 'phone.on': false }); await patch({ 'phone.on': true });
    ms = await until(async () => !!(await state()).rt.phone.url, 5000);
    check('and it starts once the port is free', ms >= 0 && (await state()).rt.phone.err === '' && (await ph('GET', '/pads', { token: tokenA })).status === 200, ms + ' ms');

    // ---- 16. switching it off ----
    const held = net.connect(PPORT, '127.0.0.1');
    let heldClosed = false; held.on('close', () => { heldClosed = true; }); held.on('error', () => { });
    await until(() => !held.connecting, 2000);
    const codeOn = await code();
    r = await patch({ 'phone.on': false });
    ms = await until(async () => heldClosed && !(await portOpen(PPORT)), 3000);
    s = await state();
    check('switched off: the port closes at once, also for a phone that was connected', r.status === 200 && ms >= 0 && ms < 1500 && s.rt.phone.url === '' && s.rt.phone.code === '' && s.phone.on === false, ms + ' ms');
    check('switched off: paired phones are kept for next time', s.phone.devices.length === 2);
    await patch({ 'phone.on': true });
    await until(async () => !!(await state()).rt.phone.url, 4000);
    const codeBack = await code();
    check('switched on again: a new code, and the old one is refused', /^\d{6}$/.test(codeBack) && codeBack !== codeOn && (await ph('POST', '/pair', { body: { code: codeOn, name: 'x' } })).status === 403, codeOn + ' -> ' + codeBack);
    check('no reply of the phone server ever carried an Access-Control header; all said no-store and nosniff', seen.n > 100 && seen.cors === 0 && seen.loose === 0, seen.n + ' replies, ' + seen.cors + ' with Access-Control, ' + seen.loose + ' without the two headers');
    check('every reply of the phone server told the browser "not for another website" (Cross-Origin-Resource-Policy: same-origin)', seen.n > 100 && seen.open === 0, seen.n + ' replies, ' + seen.open + ' without it');

    // ---- 17. TalkMix closed and started again; a code that runs out ----
    await sleep(600);                                      // let the settings reach the disk
    eng.req.destroy(); eng = null;
    await stopServer(server);
    check('TalkMix closed: both ports are closed', !(await portOpen(PORT)) && !(await portOpen(PPORT)));
    // The settings file gets damaged while TalkMix is closed: a phone whose hash is a list, one with an endless id,
    // and an endless name on a good phone. (Checked after the start below.)
    const stateFile = path.join(data, 'state.json');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const goodBefore = saved.phone.devices.length;
    saved.phone.devices[1].name = 'N'.repeat(5000);
    saved.phone.devices.push({ id: 'bad000000001', name: 'Hash is a list', hash: [crypto.createHash('sha256').update(hex64()).digest('hex')], added: Date.now() },
      { id: 'i'.repeat(3000), name: 'Endless id', hash: crypto.createHash('sha256').update(hex64()).digest('hex'), added: Date.now() });
    saved.phone.planted = 'p'.repeat(50);
    fs.writeFileSync(stateFile, J(saved));
    // This start does not say where the phone server may listen (only if the check at the top passed: then it is 127.0.0.1, port + 1)
    server = startServer(Object.assign({ TALKMIX_PHONE_CODE_MS: '700' }, safeNet ? { TALKMIX_PHONE_HOST: null, TALKMIX_PHONE_PORT: null } : {}));
    await waitUp();
    ms = await until(async () => !!(await state()).rt.phone.url, 4000);
    check('a test copy that is not told an address or port still stays on 127.0.0.1, on the port after its own', safeNet && (await state()).rt.phone.url === pbase + '/', (await state()).rt.phone.url);
    check('started again: the switch is remembered and a paired phone still works', ms >= 0 && (await state()).phone.devices.length === 2 && (await ph('GET', '/pads', { token: tokenA })).status === 200 && (await ph('GET', '/pads', { token: fleet[1] })).status === 200);
    s = await state();
    const stText = J(s);
    check('a damaged settings file: broken phone entries are left out, an endless name is cut, and the good phones still work', goodBefore === 2 && s.phone.devices.length === 2 && s.phone.devices.every(d => d.name.length <= 40 && d.id.length <= 64) && s.phone.devices[1].name === 'N'.repeat(40) &&
      !stText.includes('bad000000001') && !stText.includes('iiiiiiiiii') && !stText.includes('pppppppppp') && (await ph('GET', '/pads', { token: tokenA })).status === 200, J(s.phone.devices.map(d => [d.id.length, d.name.length])));
    const short1 = await code();
    ms = await until(async () => (await code()) !== short1, 3000);
    const short2 = await code();
    r = await ph('POST', '/pair', { body: { code: short1, name: 'late' } });
    check('a code that ran out is refused, and a new one is made by itself', ms >= 0 && /^\d{6}$/.test(short2) && r.status === 403 && r.text === w1.text, short1 + ' -> ' + short2 + ' after ' + ms + ' ms, ' + r.status);
    let fresh = null;
    for (let i = 0; i < 5 && !(fresh && fresh.status === 200); i++) fresh = await pair('In time');      // (the code lives 0.7 s here: ask again if it ran out in between)
    check('while it has not run out, it pairs', fresh.status === 200, String(fresh.status));
    check('the server never stopped by itself', !server.gone);

    // ---- 18. it only runs on the network it was switched on for ----
    // The server is handed made-up network lists (TALKMIX_PHONE_NETS) to choose from; whatever it chooses, it
    // still listens on 127.0.0.1 only. "TalkMix started somewhere else" is a new start with another list.
    const NETS = { home: J(home), cafe: J(cafe), meshOnly: J(meshOnly) };
    const restart = async nets => { await sleep(600); await stopServer(server); server = startServer({ TALKMIX_PHONE_NETS: nets }); await waitUp(); await sleep(400); return state(); };
    const onDisk = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).phone;
    s = await restart(NETS.home);
    check('a switch that is merely remembered does not open the port on a network it was never switched on for', s.phone.on === true && !onDisk().net && s.rt.phone.url === '' && s.rt.phone.code === '' && /different network/.test(s.rt.phone.err) && !(await portOpen(PPORT)), J(s.rt.phone));
    await patch({ 'phone.on': false }); await patch({ 'phone.on': true });      // the user uses the switch, here, on the home network
    ms = await until(async () => !!(await state()).rt.phone.url, 4000);
    await sleep(700);
    s = await state();
    check('switched on at home: it runs, and that network is kept with the settings', ms >= 0 && s.rt.phone.err === '' && J(onDisk().net) === J({ name: 'Wi-Fi', subnet: '192.168.1.0/24' }) && J(s.rt.phone.addrs) === J([{ addr: '192.168.1.100', name: 'Wi-Fi' }, { addr: '10.99.0.12', name: 'meshvpn0' }]) &&
      !J(s).includes('subnet') && (await ph('GET', '/pads', { token: tokenA })).status === 200, J([s.rt.phone, onDisk().net]));
    s = await restart(NETS.cafe);
    r = await post('/api/phone/new-code');
    check('TalkMix started on a Wi-Fi with another address range: the port stays closed, there is no code, and the window says why', s.phone.on === true && s.rt.phone.url === '' && s.rt.phone.code === '' && s.rt.phone.err === 'This PC is on a different network. Switch the phone remote on again to use it here.' && !(await portOpen(PPORT)) && r.status === 400 && !server.gone, J(s.rt.phone));
    s = await restart(NETS.meshOnly);
    check('Wi-Fi gone and only the mesh network left: the port stays closed', s.rt.phone.url === '' && s.rt.phone.err === 'This PC is not on a home network.' && !(await portOpen(PPORT)), J(s.rt.phone));
    s = await restart(NETS.home);
    ms = await until(async () => !!(await state()).rt.phone.url, 4000);
    check('back at home: it runs again by itself, and the paired phone still works', ms >= 0 && (await state()).rt.phone.err === '' && (await ph('GET', '/pads', { token: tokenA })).status === 200, ms + ' ms');
    r = await patch({ 'phone.addr': '10.99.0.12' });      // "Network": the mesh, picked by hand
    await sleep(700);
    s = await state();
    check('a network picked by hand under "Network" is used, and becomes the remembered one', r.status === 200 && J(onDisk().net) === J({ name: 'meshvpn0', subnet: '10.99.0.0/16' }) && !!s.rt.phone.url && s.rt.phone.err === '', J([onDisk().net, s.rt.phone.url]));
    await patch({ 'phone.on': false });
    await sleep(700);
    check('switched off: the remembered network is forgotten', !onDisk().net && !(await portOpen(PPORT)));

    // ---- 18b. a big deck, and eight phones asking at once ----
    // 300 pads and 300 songs are written into the settings file while TalkMix is closed (none of the files is there).
    // "Eight phones" are eight senders with addresses of their own, all on this PC (127.0.0.2 and the seven after it), each
    // asking for /deck again as soon as it has its answer: 500 requests in all, far more than eight real phones
    // send (one each every 4 seconds). The settings are read on TalkMix's own port meanwhile, as the window's news do.
    await sleep(600);
    await stopServer(server);
    const smallDeck = fs.readFileSync(stateFile, 'utf8');
    const bigDeck = JSON.parse(smallDeck);
    bigDeck.pads.items = Array.from({ length: 300 }, (_, i) => ({ id: 'p' + String(i).padStart(11, '0'), name: 'Pad number ' + (i + 1), file: 'C:\\talkmix-test-nowhere\\pad' + i + '.wav', color: '#3e63dd', vol: 1, hotkey: null }));
    bigDeck.music.items = Array.from({ length: 300 }, (_, i) => ({ id: 's' + String(i).padStart(11, '0'), name: 'Song number ' + (i + 1), file: 'C:\\talkmix-test-nowhere\\song' + i + '.mp3' }));
    bigDeck.phone.on = true;
    fs.writeFileSync(stateFile, J(bigDeck));
    server = startServer();
    await waitUp();
    ms = await until(async () => !!(await state()).rt.phone.url, 4000);
    {
      const timed = async fn => { const t0 = process.hrtime.bigint(), x = await fn(); return [Number(process.hrtime.bigint() - t0) / 1e6, x]; };
      const middle = a => a.length ? +a.slice().sort((x, y) => x - y)[a.length >> 1].toFixed(1) : -1;
      const from = (addr, t) => new Promise(resolve => {
        const q = http.request({ host: '127.0.0.1', port: PPORT, path: '/deck', localAddress: addr, headers: { 'X-TalkMix-Token': t }, agent: false }, res => { const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() })); res.on('error', () => resolve({ status: 0, text: '' })); });
        q.on('error', () => resolve({ status: 0, text: '' })); q.end();
      });
      const alone = [];
      for (let i = 0; i < 25; i++) alone.push((await timed(() => get('/api/state')))[0]);
      const one = await from('127.0.0.2', tokenA);
      let bigOk = false;
      try { const j = JSON.parse(one.text); bigOk = one.status === 200 && j.pads.length === 300 && j.songs.length === 300 && j.missing.length === 300 && j.open === false; } catch { }
      const deckMs = [], during = [];
      let asked = 0, wrong = 0, going = true;
      const phoneLoop = async n => { while (asked < 500) { asked++; const [t, x] = await timed(() => from('127.0.0.' + (n + 2), n % 2 ? fleet[1] : tokenA)); deckMs.push(t); if (x.status !== 200 || x.text.length !== one.text.length) wrong++; } };
      const stateLoop = async () => { while (going) { const [t, x] = await timed(() => get('/api/state')); if (x.status === 200) during.push(t); await sleep(15); } };
      const reading = stateLoop(), t0 = Date.now();
      await Promise.all(Array.from({ length: 8 }, (_, n) => phoneLoop(n)));
      const all = Date.now() - t0;
      going = false; await reading;
      const worst = +Math.max(...deckMs).toFixed(1);
      check('a deck of 300 pads and 300 songs, eight phones asking at once (500 requests): every /deck answer is whole, the one in the middle takes under 60 ms, and reading the settings meanwhile takes no more than three times as long as with no phone asking, plus 40 ms',
        ms >= 0 && bigOk && asked >= 500 && wrong === 0 && middle(deckMs) < 60 && during.length > 3 && middle(during) < middle(alone) * 3 + 40,
        Math.round(one.text.length / 1024) + ' KB an answer; /deck: ' + middle(deckMs) + ' ms in the middle, ' + worst + ' ms the slowest, ' + all + ' ms for all 500; the settings: ' + middle(alone) + ' ms alone, ' + middle(during) + ' ms meanwhile (' + during.length + ' reads); ' + wrong + ' wrong');
    }
    await stopServer(server);
    fs.writeFileSync(stateFile, smallDeck);      // the small deck again, for what follows

    // ---- 18c. the phone page with its two tabs, at four screen sizes ----
    // 40 pads and 30 songs are written into the settings file while TalkMix is closed. One pad and one song have a
    // name of 80 letters without a space (the longest name TalkMix keeps). One song has lost its file; the others
    // share one short sound file made here. "The window" is the stand-in again: it reports the song this test tells
    // it to, so nothing is ever played. "The phone" is the hidden browser, set to 320x568 (a small old phone),
    // 384x854 and 412x915 (large phones) and 854x384 (a phone held sideways).
    // TALKMIX_PHONE_SHOT=<file.png> saves a picture of each tab at each size.
    {
      const LONG = 'Supercalifragilisticexpialidocious'.repeat(3).slice(0, 80);
      const HUES = ['#e5484d', '#ffc53d', '#3e63dd', '#46a758', '#8e4ec6', '#f76b15', '#12a594', '#d6409f'];
      const WORDS = ['Airhorn', 'Ba dum tss', 'Sad trombone', 'Applause', 'Crickets', 'GG well played everyone'];
      const tone = path.join(tmp, 'tabs-tone.wav');
      fs.writeFileSync(tone, util.wav([[0.2, 0.1, 440]]));
      const fixPads = Array.from({ length: 40 }, (_, i) => ({ id: 'fp' + String(i).padStart(10, '0'), name: i === 6 ? LONG : WORDS[i % 6] + ' ' + (i + 1), file: 'C:\\talkmix-test-nowhere\\pad' + i + '.wav', color: HUES[i % 8], vol: 1, hotkey: null }));
      const fixSongs = Array.from({ length: 30 }, (_, i) => ({ id: 'fs' + String(i).padStart(10, '0'), name: i === 4 ? LONG : 'Song number ' + (i + 1), file: i === 2 ? 'C:\\talkmix-test-nowhere\\gone.mp3' : tone }));
      const fixDeck = JSON.parse(smallDeck);
      fixDeck.pads.items = fixPads;
      fixDeck.music = { send: 0.5, mon: 0.5, shuffle: false, repeat: false, items: fixSongs };
      fixDeck.phone.on = true;
      fs.writeFileSync(stateFile, J(fixDeck));
      server = startServer();
      await waitUp();
      ms = await until(async () => !!(await state()).rt.phone.url, 4000);
      eng = engine(); await engines(1); await until(() => !!eng.key, 2000);
      const exe2 = findEdge();
      if (ms < 0 || !exe2) check('the phone page with its tabs, in a hidden browser', false, ms < 0 ? 'the phone remote did not start' : 'no Edge or Brave found on this PC');
      else {
        const B = await hiddenPhone(path.join(tmp, 'profile'), edge ? null : exe2);
        edge = true; ws = B.ws;
        const { cdp, ev, tap, evUntil, shot, reqs } = B;
        const tell = obj => post('/api/now', obj, { 'X-TalkMix-Key': eng.key });      // what the window would report
        const screen = (w, h) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
        // Helpers put into the page after every load (they are not part of the page). on = it takes up room on the screen.
        // navigator.vibrate is replaced by a list, so a buzz can be seen here (no hidden browser has a motor).
        const LIB = `window.T = {
          $: id => document.getElementById(id),
          el: x => typeof x === 'string' ? document.getElementById(x) : x,
          box: x => { const r = T.el(x).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; },
          on: x => { const r = T.el(x).getBoundingClientRect(); return r.width > 0 && r.height > 0; },
          name: el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').join('.') : ''),
          wide: w => [...document.querySelectorAll('body *')].filter(el => !el.hidden && !el.closest('[hidden]') && el.getBoundingClientRect().right > w + 0.5).map(T.name).slice(0, 5),
          sideways: () => [document.documentElement, document.body, ...document.querySelectorAll('.view')].filter(el => el.scrollWidth > el.clientWidth).map(T.name),
          small: () => [...document.querySelectorAll('button, input')].filter(T.on).filter(el => { const r = el.getBoundingClientRect(); return r.width < 43.9 || r.height < 43.9; }).map(T.name),
          secs: id => { const m = /^(\\d+):(\\d\\d)/.exec(T.$(id).textContent); return m ? +m[1] * 60 + +m[2] : -1; },
          fill: id => { const m = /^scaleX\\(([0-9.]+)\\)$/.exec(T.$(id).style.transform); return m ? +m[1] : -1; },
          vis: x => getComputedStyle(T.el(x)).visibility,
          songs: () => [...document.querySelectorAll('#songs .song')],
          pads: () => [...document.querySelectorAll('#grid button')],
          cur: () => T.songs().map((b, i) => [i, b.lastChild.textContent, b.getAttribute('aria-current'), b.classList.contains('cur')]).filter(x => x[1] || x[2] || x[3]),
        }; navigator.vibrate = p => { (window.__buzz = window.__buzz || []).push(p); return true; }; 1`;
        const shown = `window.__old === undefined && location.origin === '${pbase}' && !document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 40 && document.querySelectorAll('#songs .song').length === 30`;
        const load = async () => { await ev(`window.__old = 1`); await cdp('Page.reload'); const t = await evUntil(shown, 8000); await ev(LIB); return t; };
        // the page asks TalkMix at once when it is seen again: used here instead of waiting up to 4 seconds each time
        const poke = () => ev(`document.dispatchEvent(new Event('visibilitychange')); 1`);
        const goTab = name => ev(`document.getElementById('tab-${name}').click(); 1`);
        const sentSince = (n, method, pth) => reqs.slice(n).filter(x => x.method === method && x.path === pth);
        const near = (a, b) => Math.abs(a - b) < 1;

        // -- not paired: the code screen has no tabs and no bar --
        await screen(320, 568);
        await cdp('Page.navigate', { url: 'about:blank' });
        await cdp('Page.navigate', { url: pbase + '/' });
        await evUntil(`location.origin === '${pbase}' && !!document.getElementById('pair')`, 5000);
        await ev(`localStorage.clear(); sessionStorage.clear(); 1`);
        await cdp('Page.reload');
        ms = await evUntil(`location.origin === '${pbase}' && !!document.getElementById('pair') && !document.getElementById('pair').hidden`, 5000);
        const bare = ms >= 0 && await ev(`JSON.stringify(['deck', 'stage', 'dock', 'bar', 'tabs', 'now', 'full', 'forget', 'stopAll', 'mToggle', 'tab-pads', 'tab-music'].filter(id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 || r.height > 0; }))`);
        check('phone page, not paired: the code screen has no tabs, no bar, no song line, no "Full screen" and no "Remove this phone"', bare === '[]', String(bare));
        await screen(384, 854);
        await shot('home-pair-384x854');
        const pairTab = await ev(`JSON.stringify([document.getElementById('pairApp').hidden, matchMedia('(display-mode: browser)').matches, document.getElementById('hint').getBoundingClientRect().height])`);
        await screen(320, 568);
        check('phone page, not paired, in an ordinary browser tab: the code screen says nothing about the Home screen, and shows no hint', pairTab === J([true, true, 0]), pairTab);
        await cdp('Page.navigate', { url: 'about:blank' });
        await cdp('Page.navigate', { url: pbase + '/#' + await code() });
        ms = await evUntil(shown, 8000);
        check('phone page: paired from the address, it shows the 40 pads and the 30 songs of this deck', ms >= 0 && await ev(`location.hash === '' && location.href === '${pbase}/'`), ms + ' ms');

        // -- the page as an app on the phone's Home screen --
        // TalkMix was closed and started again with another deck since the first look at them (section 3c): the
        // manifest and the icon are still the same bytes. They do not depend on the deck, on a start, or on who is paired.
        const homeLater = [];
        for (const p of HOME) { const g = await homeGet(p); if (g.status !== 200 || sha256hex(g.buf) !== sha256hex(homeGot[p].buf)) homeLater.push(p); }
        check('home screen: after TalkMix was started again with another deck and other phones, the manifest and the icon are the same bytes as before', homeLater.length === 0, homeLater.join());
        {
          // The hint: shown on the paired page until "Got it" was tapped once.
          const hintOn = `(() => { const h = document.getElementById('hint'), r = h.getBoundingClientRect(); return !h.hidden && r.width > 0 && r.height > 0; })()`;
          const again = async () => { await ev(`window.__old = 1`); await cdp('Page.reload'); return evUntil(shown, 8000); };
          await screen(384, 854);
          const first = await ev(hintOn) && await ev(`localStorage.getItem('talkmix.phone.hint') === null`);
          await shot('home-hint-384x854');
          await screen(854, 384); await sleep(120);
          const sideways = await ev(hintOn);          // held sideways there is no room for it: it waits for the phone to be turned back
          await screen(320, 568); await sleep(120);
          const fits = await ev(hintOn) && await ev(`document.documentElement.scrollWidth <= 320 && [...document.querySelectorAll('#hint, #hint *')].every(el => { const r = el.getBoundingClientRect(); return r.left >= 13.5 && r.right <= 306.5; })`);
          await shot('home-hint-320x568');
          const reloaded = await again() >= 0 && await ev(hintOn);      // loading the page again does not close it
          check('phone page: the hint is on the paired page and is still there after the page was loaded again; it fits a screen 320 px wide; on a phone held sideways it is left out', first && !sideways && fits && reloaded, J([first, sideways, fits, reloaded]));
          // what it says: the way is named for the browser in use
          const ua0 = await ev(`navigator.userAgent`), said = [];
          for (const ua of ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
            'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0 Mobile Safari/537.36',
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1']) {
            await cdp('Emulation.setUserAgentOverride', { userAgent: ua });
            await again();
            said.push(await ev(`document.getElementById('hintHow').textContent`));
          }
          await cdp('Emulation.setUserAgentOverride', { userAgent: ua0 });
          await again();
          const whole = await ev(`document.getElementById('hint').textContent.replace(/\\s+/g, ' ').trim()`);
          check('phone page: the hint names the way for the browser in use (Chrome: the menu, "Add to Home screen"; Samsung Internet: the menu, and "Home screen", which may be under "Add page to", so the line holds for either name of that menu; an iPhone: Share, "Add to Home Screen")',
            J(said) === J(['Open the browser\'s menu and tap "Add to Home screen".', 'Open the browser\'s menu and look for "Home screen". It may be under "Add page to".', 'Tap Share, then "Add to Home Screen".']) && await ev(`navigator.userAgent`) === ua0, J(said));
          const hintTall = await ev(`Math.round(document.getElementById('hint').getBoundingClientRect().height)`);
          check('phone page: the hint is short and promises nothing that is not known: its title, one line that says how, and "Got it" (nothing about an icon, an app or full screen); at 320 px wide it is under 150 px high',
            whole === 'Put TalkMix on your Home screen Open the browser\'s menu and tap "Add to Home screen". Got it' && !/like an app|always|full screen|icon/i.test(whole) && hintTall > 80 && hintTall < 150, whole + ' (' + hintTall + ' px high)');
          const closed = await ev(`(() => { document.getElementById('hintOk').click(); return document.getElementById('hint').hidden && localStorage.getItem('talkmix.phone.hint') === '1'; })()`);
          const t9 = await again();
          const stays = t9 >= 0 && !(await ev(hintOn)) && await ev(`localStorage.getItem('talkmix.phone.hint') === '1' && /^[0-9a-f]{64}$/.test(localStorage.getItem('talkmix.phone.token') || '') && document.querySelectorAll('#grid button').length === 40`);
          await screen(384, 854);
          await shot('home-no-hint-384x854');
          await screen(320, 568);
          check('phone page: "Got it" closes the hint for good: it is not shown again after the page was loaded again, and the phone stays paired', closed && stays, J([closed, t9, stays]));

          // A long press, a double tap: nothing of the browser's gets in the way of a pad.
          const press = await ev(`(() => { const fire = el => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; }, us = el => getComputedStyle(el).userSelect, pad = document.querySelector('#grid button');
            return JSON.stringify([fire(pad), fire(pad.firstChild), fire(document.getElementById('tab-music')), fire(document.querySelector('h1')), fire(document.getElementById('now')), fire(document.getElementById('q')), us(document.body), us(pad), us(document.querySelector('h1')), us(document.getElementById('q')), getComputedStyle(pad).touchAction, getComputedStyle(document.getElementById('tab-pads')).touchAction, getComputedStyle(document.documentElement).touchAction]); })()`);
          check('phone page: a long press on a pad, a tab, the song line or the title opens no browser menu and marks no writing; the search box keeps both (for "Paste"); a double tap on a button does not zoom',
            press === J([true, true, true, true, true, false, 'none', 'none', 'none', 'text', 'manipulation', 'manipulation', 'manipulation']), press);

          // No browser bar, so no browser button to load the page again: the banner has its own "Reload". It asks
          // TalkMix first, and loads the page again only if TalkMix answers.
          await ev(LIB);
          // what = what the page's questions get: 'fail' no answer at all, 'pass' TalkMix's own answer, a number: an answer with that status and nothing in it
          let what = 'fail';
          B.on('Fetch.requestPaused', p => {
            if (what === 'pass') cdp('Fetch.continueRequest', { requestId: p.requestId });
            else if (what === 'fail') cdp('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' });
            else cdp('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: what, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from('{}').toString('base64') });
          });
          const SHORT = 'Cannot reach TalkMix. Is it open on your PC, and is this phone on the same Wi\u2011Fi?';
          const LONG = SHORT + ' If both are fine, the PC may have a new address: point the camera at the square in TalkMix again.';
          // where things are: nothing of the page may move when the banner comes, grows or goes
          const where = `JSON.stringify([T.box('head'), T.box('stage'), T.box('q'), T.box(T.pads()[0]), T.box(T.pads()[5]), T.box('now'), T.box('stopAll'), T.box('tab-music')].map(b => [b.l, b.t, b.w, b.h].map(Math.round)))`;
          const lies = `(() => { const w = T.box('warn'), r = T.box('reload'); return [getComputedStyle(T.$('warn')).position, w.t >= 3.5 && w.t <= 6, w.l >= 13.5 && w.r <= innerWidth - 13.5, r.l >= w.l && r.r <= w.r && r.t >= w.t && r.b <= w.b, r.w >= 44 && r.h >= 44]; })()`;
          const place0 = await ev(where);
          await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/deck*' }, { urlPattern: pbase + '/' }] });
          await poke();
          const tBan = await evUntil(`T.on('status') && T.on('reload')`, 7000);
          const ban = await ev(`JSON.stringify([T.$('status').textContent, T.$('reload').textContent, T.wide(320), ${lies}, T.box('warn').h < 110])`);
          const place1 = await ev(where);
          await shot('home-cannot-reach-320x568');
          const k0 = reqs.length;
          await ev(`window.__same = 9; window.__buzz = []; T.$('reload').click(); 1`);
          const tNo = await evUntil(`T.on('toast') && !T.$('reload').disabled`, 4000);
          const stayed = await ev(`JSON.stringify([window.__same, T.on('toast') ? T.$('toast').textContent : '', T.on('status'), T.on('reload'), T.$('reload').classList.contains('no'), window.__buzz, document.querySelectorAll('#grid button').length])`);
          const grown = await ev(`JSON.stringify([T.$('status').textContent, T.wide(320), ${lies}, T.box('toast').t >= T.box('warn').b && T.box('toast').t <= T.box('warn').b + 8])`);
          const place2 = await ev(where);
          await shot('home-cannot-reach-no-answer-320x568');
          const askedFor = sentSince(k0, 'GET', '/').length;
          what = 'pass';      // TalkMix can be reached again
          await ev(`window.__old = 1; T.$('reload').click(); 1`);
          const tBack = await evUntil(shown, 8000);
          const fresh = tBack >= 0 && await ev(`window.__same === undefined && document.getElementById('status').hidden && document.getElementById('warn').hidden && document.getElementById('reload').hidden`);
          await ev(LIB);
          const place3 = await ev(where);
          check('phone page: "Cannot reach TalkMix" is short (is TalkMix open, is the phone on the same Wi-Fi), says nothing about the Home screen, and has a "Reload" button big enough for a thumb; it fits 320 px',
            tBan >= 0 && ban === J([SHORT, 'Reload', [], ['fixed', true, true, true, true], true]), ban);
          check('phone page: the banner lies over the title line and takes no room of its own: the title, the search box, the pads, the song line, the bar and the tabs are where they were when it comes, when it grows and when it is gone again, to the pixel',
            place1 === place0 && place2 === place0 && place3 === place0 && JSON.parse(place0).every(b => b[2] > 0 && b[3] > 0), J([place0, place1, place2, place3]));
          check('phone page: "Reload" asks TalkMix first. With no answer the page stays as it is and says "No answer from TalkMix." (a page that cannot be loaded would leave only the browser\'s error); once TalkMix answers, the page is loaded again and the banner is gone',
            tNo >= 0 && stayed === J([9, 'No answer from TalkMix.', true, true, true, [[30, 60, 30]], 40]) && askedFor === 1 && fresh, J([tNo, stayed, askedFor, tBack, fresh]));
          check('phone page: only after "Reload" got no answer does the banner also say that the PC may have a new address (point the camera at the square again); in a browser tab it still says nothing about the Home screen; the line for the refused press then lies just under the banner, not over it',
            grown === J([LONG, [], ['fixed', true, true, true, true], true]), grown);

          // "Reload" goes by itself when TalkMix answers again. A finger that was on its way to it then lands on what is
          // under it (here: "Remove this phone"). That tap is not taken. A moment later the same spot works again.
          what = 'fail';
          await poke();
          const tBan2 = await evUntil(`T.on('status') && T.on('reload')`, 7000);
          const spot = JSON.parse(await ev(`(() => { const r = T.box('reload'), f = T.box('forget'), x = (Math.max(r.l, f.l) + Math.min(r.r, f.r)) / 2, y = (Math.max(r.t, f.t) + Math.min(r.b, f.b)) / 2; return JSON.stringify({ x, y, both: x > r.l && x < r.r && x > f.l && x < f.r && y > r.t && y < r.b && y > f.t && y < f.b, text: T.$('status').textContent }); })()`));
          const tapSpot = async () => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: spot.x, y: spot.y, button: 'left', clickCount: 1 }); };
          what = 'pass';
          await poke();
          const tGone = await evUntil(`T.$('warn').hidden`, 7000);
          await tapSpot();
          const late = await ev(`JSON.stringify([T.$('warn').hidden, T.$('forget').textContent, document.elementFromPoint(${spot.x}, ${spot.y}).id])`);
          await sleep(900);
          await tapSpot();
          const later = await ev(`T.$('forget').textContent`);
          const calm = await evUntil(`T.$('forget').textContent === 'Remove this phone'`, 6000);      // it asks twice: left alone, it is as before after 4 seconds
          check('phone page: when "Reload" goes by itself because TalkMix answers again, a tap that lands where it was a moment later is not taken (it would have pressed "Remove this phone", which lies under it); after that moment the same spot takes a tap again; and the banner that came back was the short one',
            tBan2 >= 0 && spot.both && spot.text === SHORT && tGone >= 0 && late === J([true, 'Remove this phone', 'forget']) && later === 'Tap again to remove this phone' && calm >= 0 && (await state()).phone.devices.length >= 1, J([tBan2, spot, tGone, late, later, calm]));

          // An answer the page cannot read (not "fine", not "not paired"): it says so, and here too "Reload" is offered.
          what = 500;
          await poke();
          const tOdd = await evUntil(`T.on('status') && /does not understand/.test(T.$('status').textContent)`, 7000);
          const odd = await ev(`JSON.stringify([T.$('status').textContent, T.on('reload'), T.$('reload').textContent, T.$('deck').classList.contains('stale'), T.wide(320), ${lies}])`);
          what = 'pass';
          await poke();
          const tFine = await evUntil(`T.$('warn').hidden && !T.$('deck').classList.contains('stale')`, 7000);
          B.on('Fetch.requestPaused', null);
          await cdp('Fetch.disable');
          check('phone page: an answer it cannot read: the banner says "TalkMix gave an answer this page does not understand. Tap Reload.", and the "Reload" button it names is there; it goes when a good answer comes',
            tOdd >= 0 && odd === J(['TalkMix gave an answer this page does not understand. Tap Reload.', true, 'Reload', true, [], ['fixed', true, true, true, true]]) && tFine >= 0, J([tOdd, odd, tFine]));
          await evUntil(`T.$('toast').hidden`, 5000);
        }
        {
          // "Full screen", for a tab that keeps its address bar. This browser goes full screen for real (it stays hidden
          // all the same), on a real tap; a pretended screen size does not grow by it, so what is seen here is the page.
          // It is a third hidden browser, started just for this and paired by its own code: the one above, by now some
          // minutes old, never answers when it is asked for the whole screen.
          const F = await hiddenPhone(path.join(tmp, 'profile-full'), exe2);
          const { cdp, ev, tap, evUntil, shot, reqs } = F;
          const screen = (w, h) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
          const load = async () => { await ev(`window.__old = 1`); await cdp('Page.reload'); const t = await evUntil(shown, 8000); await ev(LIB); return t; };
          const poke = () => ev(`document.dispatchEvent(new Event('visibilitychange')); 1`);
          const goTab = name => ev(`document.getElementById('tab-${name}').click(); 1`);
          const sentSince = (n, method, pth) => reqs.slice(n).filter(x => x.method === method && x.path === pth);
          const devsBefore = (await state()).phone.devices.length;
          const at = id => ev(`(() => { const b = T.box('${id}'); return JSON.stringify({ x: b.l + b.w / 2, y: b.t + b.h / 2 }); })()`).then(JSON.parse);
          const tapAt = async p => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); };
          const isOn = `document.fullscreenElement === document.documentElement && T.vis('full') === 'hidden'`;
          const seenBtn = `T.on('full') && T.vis('full') === 'visible'`;
          const line = `JSON.stringify([T.box('head'), T.box(document.querySelector('h1')), T.box('full'), T.box('forget'), T.box('stopAll')].map(b => [b.l, b.t, b.w, b.h].map(Math.round)))`;
          const enter = async () => { await tapAt(await at('full')); return evUntil(isOn, 4000); };
          await screen(320, 568);
          await cdp('Page.navigate', { url: pbase + '/#' + await code() });
          const tF = await evUntil(shown, 8000);
          await cdp('Page.bringToFront');      // a browser gives the whole screen only to the tab in front (it is hidden all the same)
          await ev(LIB);

          // where it is, at every width, and that it takes nothing from "Remove this phone", also when that asks "Tap again"
          const fitBad = [];
          for (const [w, h] of [[320, 568], [360, 640], [384, 854], [412, 915]]) {
            await screen(w, h); await sleep(120);
            const look = `(() => { const f = T.box('full'), t = T.box(document.querySelector('h1')), r = T.box('forget'); return JSON.stringify({ size: f.w >= 44 && f.h >= 44 && f.w <= 100, gap: Math.round(r.l - f.r), left: Math.round(f.l - t.r), head: Math.round(T.box('head').h), wide: T.wide(${w}), full: [f.l, f.t, f.w, f.h].map(Math.round), says: T.$('full').textContent, on: ${seenBtn}, under: document.elementFromPoint(f.l + f.w / 2, f.t + f.h / 2).id }); })()`;
            const calm = JSON.parse(await ev(look));
            await ev(`T.$('forget').click(); 1`);
            const armed = JSON.parse(await ev(look));
            await shot('full-tap-again-' + w + 'x' + h);
            if (!(calm.on && calm.size && calm.says === 'Full screen' && calm.under === 'full' && calm.gap >= 16 && calm.left >= 8 && calm.left <= 14 && calm.head === 50 && calm.wide.length === 0)) fitBad.push(w + ': ' + J(calm));
            if (!(armed.gap >= 16 && armed.head === 50 && armed.wide.length === 0 && J(armed.full) === J(calm.full))) fitBad.push(w + ', asking twice: ' + J(armed));
            await evUntil(`T.$('forget').textContent === 'Remove this phone'`, 6000);
          }
          check('phone page, "Full screen": a button of at least 44 px beside the title at 320, 360, 384 and 412 px wide; at least 16 px lie between it and "Remove this phone", also when that asks "Tap again", and the title line stays as high as it was', fitBad.length === 0, fitBad.join(' | '));
          await shot('full-tab-hint-412x915');

          // a real tap: full screen, asked for without the phone's own bars; the button is gone and nothing in the line has moved
          await screen(384, 854); await sleep(120);
          await ev(`window.__asked = []; (() => { const el = document.documentElement, real = Element.prototype.requestFullscreen; el.requestFullscreen = function (o) { window.__asked.push(o === undefined ? 'plain' : JSON.stringify(o)); return real.call(el, o); }; })(); 1`);
          const lineWas = await ev(line), spotF = await at('full');
          const tOn = await enter();
          await sleep(200);
          const lineOnF = await ev(line);
          const inFull = await ev(`JSON.stringify([window.__asked, matchMedia('(display-mode: fullscreen)').matches, matchMedia('(display-mode: browser)').matches, T.on('hint'), localStorage.getItem('talkmix.phone.hint'), T.$('pairApp').hidden, T.on('toast')])`);
          const nF = reqs.length;
          await tapAt(spotF); await tapAt(spotF); await sleep(150);      // the same spot, twice more
          const same = await ev(`JSON.stringify([T.$('forget').textContent, document.elementFromPoint(${spotF.x}, ${spotF.y}).id, !!document.fullscreenElement])`);
          check('phone page, "Full screen": one tap and the page is full screen, asked for without the phone\'s own bars; the button cannot be seen any more, nothing in the title line has moved, and two more taps on the same spot press nothing',
            tOn >= 0 && lineOnF === lineWas && J(JSON.parse(inFull)[0]) === J(['{"navigationUI":"hide"}']) && JSON.parse(inFull)[6] === false && same === J(['Remove this phone', 'head', true]) && sentSince(nF, 'POST', '/unpair').length === 0, J([tOn, lineWas === lineOnF, inFull, same]));
          check('phone page, full screen in a tab is not taken for an app, though the browser then says "display-mode: fullscreen": the hint only waits (its browser menu is not on the screen) and is not marked as read', J(JSON.parse(inFull).slice(1, 6)) === J([true, false, false, null, true]), inFull);

          // tabs, a pad, the phone turned on its side and back: all as before, and still full screen
          const did = [];
          await goTab('music'); did.push(await ev(`T.on('view-music') && !T.on('view-pads') && ${isOn}`));
          await goTab('pads');
          await tap(`T.pads()[1].click(); 1`); did.push(J(await eng.next()) === J({ type: 'play', id: fixPads[1].id }));
          await screen(854, 384);
          did.push(await evUntil(`T.$('mPrev').parentNode.id === 'pTrans' && T.$('full').parentNode.id === 'mFoot' && !T.on('head') && ${isOn}`, 3000) >= 0);
          await screen(384, 854);
          did.push(await evUntil(`T.$('mPrev').parentNode.id === 'bar' && T.$('full').nextElementSibling === T.$('forget') && T.$('forget').parentNode.id === 'head' && ${isOn}`, 3000) >= 0);
          did.push(await ev(line) === lineWas);

          // the banner: the words of a tab (nothing about putting it on the Home screen again), and "Reload"
          let whatF = 'fail';
          F.on('Fetch.requestPaused', p => { if (whatF === 'pass') cdp('Fetch.continueRequest', { requestId: p.requestId }); else cdp('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }); });
          await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/deck*' }, { urlPattern: pbase + '/' }] });
          await poke();
          const tB = await evUntil(`T.on('status') && T.on('reload')`, 7000);
          await tapAt(await at('reload'));
          const tL = await evUntil(`/new address/.test(T.$('status').textContent) && !T.$('reload').disabled`, 5000);
          const banF = await ev(`JSON.stringify([T.$('status').textContent, !!document.fullscreenElement, T.wide(384)])`);
          whatF = 'pass';
          await ev(`window.__old = 1; 1`);
          if (await ev(`T.on('reload')`)) await tapAt(await at('reload'));
          const tR = await evUntil(shown, 8000);
          F.on('Fetch.requestPaused', null);
          await cdp('Fetch.disable');
          await ev(LIB); await sleep(300);
          const back = await ev(`JSON.stringify([document.fullscreenElement === null, ${seenBtn}, T.on('hint'), T.on('warn'), localStorage.getItem('talkmix.phone.hint')])`);
          check('phone page, full screen: the tabs, a pad and turning the phone work as before and it stays full screen; the "Cannot reach TalkMix" banner says what it says in a tab, nothing about the Home screen; "Reload" loads the page again, which ends full screen, and the button and the hint are back',
            did.length === 5 && did.every(Boolean) && tB >= 0 && tL >= 0 && banF === J(['Cannot reach TalkMix. Is it open on your PC, and is this phone on the same Wi\u2011Fi? If both are fine, the PC may have a new address: point the camera at the square in TalkMix again.', true, []]) && tR >= 0 && back === J([true, true, true, false, null]), J([did, tB, tL, banF, tR, back]));

          // removed and paired again while full screen: the name in TalkMix's list is that of a tab
          const devF = (await state()).phone.devices.length;
          const tOn2 = await enter();
          await ev(LEAVE);
          const tCode = await evUntil(`T.on('pair') && localStorage.getItem('talkmix.phone.token') === null`, 5000);
          const codeF = await ev(`JSON.stringify([!!document.fullscreenElement, T.$('pairApp').hidden, T.on('full'), T.on('hint')])`);
          await ev(`(() => { const i = T.$('code'); i.value = '${await code()}'; i.oninput(); return 1; })()`);
          const tPair = await evUntil(`!T.$('deck').hidden && T.pads().length === 40`, 6000);
          const devsF = (await state()).phone.devices;
          const stillF = await ev(isOn);
          // left with the phone's own gesture, which to the page is this: it can come at any moment, so no pad may move for it
          const padIs = `JSON.stringify([T.box(T.pads()[0]).t, T.box(T.pads()[5]).t].map(Math.round))`;
          const padsF = await ev(padIs);
          await ev(`document.exitFullscreen().then(() => 1)`);
          const tOff = await evUntil(`!document.fullscreenElement && ${seenBtn}`, 4000);
          await sleep(200);
          const padsOff = await ev(padIs), hintOff = await ev(`T.on('hint')`), unread = await ev(`localStorage.getItem('talkmix.phone.hint') === null`);
          check('phone page: when full screen is left no pad moves, though the hint was never closed: it waits until the page is loaded again', tOff >= 0 && padsOff === padsF && hintOff === false && unread === true, J([tOff, padsF, padsOff, hintOff, unread]));
          await load();
          const hintBack = await ev(`T.on('hint')`);
          check('phone page, full screen: pairing works there, says nothing about the Home screen, and the phone is listed without "(Home screen)"; when full screen is left the button is back, and so is the hint once the page is loaded again: it was never marked as read',
            tOn2 >= 0 && tCode >= 0 && codeF === J([true, true, false, false]) && tPair >= 0 && devsF.length === devF && devsF[devsF.length - 1].name === 'Phone' && stillF && tOff >= 0 && unread === true && hintBack === true, J([tOn2, tCode, codeF, tPair, devsF.map(d => d.name), stillF, tOff, unread, hintBack]));

          // a browser that wants no wish with it, and one that refuses altogether
          const ask = async plain => {
            await ev(`window.__asked = []; window.__buzz = []; document.documentElement.requestFullscreen = function (o) { window.__asked.push(o === undefined ? 'plain' : 'wish'); return o === undefined && ${plain} ? Promise.resolve() : Promise.reject(new TypeError('no')); }; 1`);
            await tapAt(await at('full')); await sleep(200);
            return ev(`JSON.stringify([window.__asked, T.on('toast') ? T.$('toast').textContent : '', T.$('full').classList.contains('no'), window.__buzz, ${seenBtn}])`);
          };
          const quiet = await ask(true), refused = await ask(false);
          check('phone page, "Full screen": if the first way of asking is refused it asks once more plainly, without a word; if that is refused too it says "This phone did not allow full screen." the way every refused press is said, and the button stays',
            quiet === J([['wish', 'plain'], '', false, [], true]) && refused === J([['wish', 'plain'], 'This phone did not allow full screen.', true, [[30, 60, 30]], true]), quiet + ' ' + refused);

          // a browser that cannot do it (an iPhone's, for one): no button, and the title line as it was before there was one
          const without = [];
          for (const source of [`delete Element.prototype.requestFullscreen;`, `Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false });`]) {
            const id = ((await cdp('Page.addScriptToEvaluateOnNewDocument', { source })).result || {}).identifier;
            await load();
            without.push(JSON.parse(await ev(`JSON.stringify([T.$('full').hidden, T.on('full'), T.on('forget'), Math.round(T.box('forget').r), Math.round(T.box('head').h), T.on('hint')])`)));
            await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: id });
          }
          check('phone page, "Full screen": where the browser has no such thing, or does not allow it, there is no button, and the rest of the page is as before', J(without) === J([[true, false, true, 370, 50, true], [true, false, true, 370, 50, true]]), J(without));

          // held sideways there is no title line: it is at the end of the Music tab, on the other side from "Remove this phone"
          await screen(854, 384); await load(); await goTab('music');
          const foot = await ev(`(() => { const v = T.$('view-music'); v.scrollTop = v.scrollHeight; const f = T.box('full'), r = T.box('forget'); return JSON.stringify([T.$('full').parentNode.id, ${seenBtn}, f.h >= 44 && f.w >= 44, r.l - f.r > 100, Math.abs(f.t - r.t) < 1, T.wide(854)]); })()`);
          await shot('full-foot-854x384');
          await goTab('pads');
          check('phone page, "Full screen", on a phone held sideways: it is at the end of the Music tab, far from "Remove this phone"', foot === J(['mFoot', true, true, true, true, []]), foot);

          // pictures: in a tab with the hint, in a tab without it, full screen
          for (const [w, h] of [[384, 854], [320, 568]]) {
            await screen(w, h);
            await ev(`localStorage.removeItem('talkmix.phone.hint'); 1`); await load(); await shot('full-1-tab-hint-' + w + 'x' + h);
            await ev(`T.$('hintOk').click(); 1`); await sleep(150); await shot('full-2-tab-' + w + 'x' + h);
            const t = await enter(); await sleep(300); await shot('full-3-on-' + w + 'x' + h);
            if (t < 0) check('phone page, "Full screen": it can be used again and again', false, w + ' px');
            await ev(`document.exitFullscreen().then(() => 1)`); await evUntil(seenBtn, 4000);
          }
          // this "phone" leaves again, so the list of phones is as the checks further down expect it
          await ev(LEAVE);
          await evUntil(`T.on('pair')`, 5000);
          await cdp('Page.navigate', { url: 'about:blank' });
          const askedF = [...new Set(reqs.map(q => q.path.split('#')[0]))].filter(q => !['/', '/pair', '/deck', '/cmd', '/unpair', 'about:blank'].concat(HOME).includes(q));
          check('phone page, "Full screen": the browser blocked nothing of the page there, its script threw no error, and the page asked TalkMix for nothing new',
            tF >= 0 && (await state()).phone.devices.length === devsBefore && F.violations.length === 0 && F.errors.length === 0 && askedF.length === 0, J([tF, F.violations, F.errors, askedF]));
          try { F.ws.close(); } catch { }
        }
        {
          // Opened from the Home screen as an app of its own: a second hidden browser, started as an app window on the
          // phone remote's address. To the page that is "display-mode: standalone", with no browser bar. It has a
          // profile of its own, as the Home screen has a memory of its own on some phones: nothing is paired in it.
          const A = await hiddenPhone(path.join(tmp, 'profile-app'), exe2, pbase + '/');
          const view = (w, h) => A.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
          const inset = insets => A.cdp('Emulation.setSafeAreaInsetsOverride', { insets });
          await view(384, 854);
          const tApp = await A.evUntil(`location.origin === '${pbase}' && !!document.getElementById('pair') && !document.getElementById('pair').hidden`, 8000);
          const asApp = await A.ev(`JSON.stringify([matchMedia('(display-mode: standalone)').matches, document.getElementById('deck').hidden, !document.getElementById('pairApp').hidden && document.getElementById('pairApp').getBoundingClientRect().height > 0, document.getElementById('pairApp').textContent, localStorage.getItem('talkmix.phone.token'), document.getElementById('code').inputMode])`);
          await A.shot('home-app-pair-384x854');
          check('phone page opened as an app with a memory of its own: it simply asks for the code, as in a browser, and says why it may ask again',
            tApp >= 0 && asApp === J([true, true, true, 'Opened from your Home screen and asked for the code again? Some phones keep the Home screen\'s TalkMix apart from the browser. Pair it here once.', null, 'numeric']), asApp);
          const devWas = (await state()).phone.devices.length;
          await A.ev(`(() => { const i = document.getElementById('code'); i.value = '${await code()}'; i.oninput(); return 1; })()`);
          const tDeck = await A.evUntil(`!document.getElementById('deck').hidden && document.querySelectorAll('#grid button').length === 40`, 6000);
          const appDeck = await A.ev(`JSON.stringify([document.getElementById('hint').hidden, document.getElementById('hint').getBoundingClientRect().height, localStorage.getItem('talkmix.phone.hint'), document.getElementById('tab-pads').classList.contains('on'), Math.round(document.getElementById('q').getBoundingClientRect().top - document.getElementById('head').getBoundingClientRect().bottom)])`);
          await A.shot('home-app-deck-384x854');
          const appFull = await A.ev(`JSON.stringify([document.fullscreenEnabled, typeof document.documentElement.requestFullscreen, document.getElementById('full').hidden, document.getElementById('full').getBoundingClientRect().height])`);
          check('phone page as an app: there is no "Full screen" button (it has no browser bar to hide), though this browser could do it', appFull === J([true, 'function', true, 0]), appFull);
          check('phone page as an app: typing the code pairs it and it opens on the pads; the hint is not shown (it is on the Home screen already), though "Got it" was never tapped there',
            tDeck >= 0 && (await state()).phone.devices.length === devWas + 1 && appDeck === J([true, 0, null, true, 8]), J([tDeck, appDeck]));
          // One phone can be in TalkMix's list twice: once from its browser, once from the Home screen. The second says so in its name.
          const names = (await state()).phone.devices.map(d => d.name);
          check('phone page as an app: in TalkMix\'s list it is called "... (Home screen)", so it can be told from the same phone paired in its browser (which has the name without that)',
            names.length === devWas + 1 && names[names.length - 1] === 'Phone (Home screen)' && names.slice(0, -1).every(n => !/Home screen/.test(n)) && names.slice(0, -1).includes('Phone'), J(names));
          // A notch at the top and a gesture bar at the bottom, pretended by the browser (safe-area-inset-*).
          const none = await A.ev(`JSON.stringify([getComputedStyle(document.getElementById('tabs')).paddingBottom, document.getElementById('tab-pads').getBoundingClientRect().bottom, innerHeight])`);
          const can = await inset({ top: 44, bottom: 34, left: 0, right: 0 });
          if (can.error) console.log('SKIP phone page as an app: this browser cannot pretend a notch and a gesture bar (' + String(can.error.message).slice(0, 80) + '), so the page was not tried with them');
          else {
            await sleep(250);
            const box = `const b = x => { const r = (typeof x === 'string' ? document.getElementById(x) : x).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, vis = [...document.querySelectorAll('button, input')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }), edge = vis.filter(el => !el.closest('.view'));`;      // edge = what does not scroll: the title line, the song line, the bar, the tabs
            const tall = JSON.parse(await A.ev(`(() => { ${box} return JSON.stringify({ H: innerHeight, tabs: b('tabs').b, tabBtn: Math.max(b('tab-pads').b, b('tab-music').b), bar: b('stopAll').b, title: b(document.querySelector('h1')).t, forget: b('forget').t, toast: getComputedStyle(document.getElementById('toast')).top, lowest: Math.max(...edge.map(el => b(el).b)), highest: Math.min(...edge.map(el => b(el).t)), n: edge.length }); })()`));
            await A.shot('home-app-notch-384x854');
            // sideways the notch is at one side, and the gesture bar still at the bottom
            await view(854, 384); await inset({ top: 0, bottom: 21, left: 44, right: 44 }); await sleep(250);
            const wide = JSON.parse(await A.ev(`(() => { ${box} return JSON.stringify({ H: innerHeight, W: innerWidth, left: Math.min(...vis.map(el => b(el).l)), right: Math.max(...vis.map(el => b(el).r)), lowest: Math.max(...edge.map(el => b(el).b)), dock: b('dock').b, dockL: b('dock').l, dockR: b('dock').r, dockBg: getComputedStyle(document.getElementById('dock')).backgroundColor, n: vis.length, fixed: edge.length }); })()`));
            // The banner with them: sideways it keeps clear of the notch at either side, upright it lies under the notch.
            // (The page's questions get no answer here, as when TalkMix cannot be reached.)
            let cut = true;
            A.on('Fetch.requestPaused', p => { A.cdp(cut ? 'Fetch.failRequest' : 'Fetch.continueRequest', cut ? { requestId: p.requestId, errorReason: 'ConnectionRefused' } : { requestId: p.requestId }); });
            await A.cdp('Fetch.enable', { patterns: [{ urlPattern: '*/deck*' }, { urlPattern: pbase + '/' }] });
            const wake = () => A.ev(`document.dispatchEvent(new Event('visibilitychange')); 1`);
            const banBox = `(() => { ${box} const w = b('warn'), r = b('reload'), on = el => { const q = el.getBoundingClientRect(); return q.width > 0 && q.height > 0; }; return JSON.stringify({ on: on(document.getElementById('warn')) && on(document.getElementById('reload')), w, r, W: innerWidth, H: innerHeight, text: document.getElementById('status').textContent, pad: b(document.querySelector('#grid button')).t }); })()`;
            const padWas = JSON.parse(await A.ev(banBox)).pad;
            await wake();
            const tCut = await A.evUntil(`!document.getElementById('warn').hidden && !document.getElementById('reload').hidden`, 7000);
            const banWide = JSON.parse(await A.ev(banBox));
            await A.shot('home-app-cannot-reach-854x384');
            await view(384, 854); await inset({ top: 44, bottom: 34, left: 0, right: 0 }); await sleep(250);
            const padTall = JSON.parse(await A.ev(banBox)).pad;      // (where the first pad is, upright, with the banner on show)
            await A.ev(`document.getElementById('reload').click(); 1`);
            const tSaid = await A.evUntil(`/new address/.test(document.getElementById('status').textContent) && !document.getElementById('reload').disabled`, 5000);
            const banTall = JSON.parse(await A.ev(banBox));
            await A.shot('home-app-cannot-reach-384x854');
            cut = false;
            await wake();
            const tBackApp = await A.evUntil(`document.getElementById('warn').hidden`, 7000);
            const padAfter = JSON.parse(await A.ev(banBox)).pad;
            A.on('Fetch.requestPaused', null);
            await A.cdp('Fetch.disable');
            check('phone page as an app, with a pretended notch: the "Cannot reach TalkMix" banner and its "Reload" keep clear of the notch at either side when held sideways, and lie under the notch when upright; the pads do not move for it; after "Reload" got no answer it also says to put TalkMix on the Home screen again (an app is on the Home screen)',
              tCut >= 0 && banWide.on && banWide.w.l >= 57.5 && banWide.w.r <= banWide.W - 57.5 && banWide.r.l >= 57.5 && banWide.r.r <= banWide.W - 57.5 && banWide.w.t >= 3.5 && banWide.pad === padWas &&
              tSaid >= 0 && banTall.on && banTall.w.t >= 47.5 && banTall.r.t >= 47.5 && banTall.w.l >= 13.5 && banTall.w.r <= banTall.W - 13.5 && banTall.pad === padTall && tBackApp >= 0 && padAfter === padTall &&
              banTall.text === 'Cannot reach TalkMix. Is it open on your PC, and is this phone on the same Wi\u2011Fi? If both are fine, the PC may have a new address: point the camera at the square in TalkMix again. Then put TalkMix on your Home screen again.',
              J([tCut, banWide, tSaid, banTall, tBackApp, padWas, padTall, padAfter]));
            // and the code screen keeps clear of them as well
            await view(384, 854); await inset({ top: 44, bottom: 34, left: 20, right: 20 }); await sleep(150);
            await A.ev(LEAVE);
            const tOut = await A.evUntil(`!document.getElementById('pair').hidden && localStorage.getItem('talkmix.phone.token') === null`, 5000);
            const codeScreen = JSON.parse(await A.ev(`(() => { ${box} const p = getComputedStyle(document.getElementById('pair')); return JSON.stringify({ pad: [p.paddingLeft, p.paddingRight, p.paddingBottom], title: b(document.querySelector('h1')).t, left: b('code').l, right: b('code').r, W: innerWidth }); })()`));
            check('phone page as an app, held sideways with a notch at either side: the background of the row with the tabs and the bar runs from one edge of the screen to the other (the buttons in it keep clear of the notch)',
              wide.dockL === 0 && wide.dockR === wide.W && wide.dockBg === 'rgb(26, 29, 35)' && wide.left >= 43.5 && wide.right <= wide.W - 43.5, J([wide.dockL, wide.dockR, wide.W, wide.dockBg, wide.left, wide.right]));
            check('phone page as an app, with a pretended notch (44 px) and gesture bar (34 px): the title and "Remove this phone" are under the notch, the tabs and the bar are above the gesture bar while the bar\'s background still reaches the edge; held sideways every button keeps clear of the notch at either side; the code screen keeps clear too',
              none === J(['0px', 854, 854]) && tall.H === 854 && tall.tabs === 854 && tall.tabBtn <= 820.5 && tall.bar < tall.tabBtn && tall.title >= 44 && tall.forget >= 44 && tall.toast === '48px' && tall.n >= 7 && tall.lowest <= 820.5 && tall.highest >= 44 &&
              wide.n >= 10 && wide.fixed >= 4 && wide.left >= 43.5 && wide.right <= wide.W - 43.5 && wide.lowest <= wide.H - 20.5 && wide.dock === wide.H &&
              tOut >= 0 && J(codeScreen.pad) === J(['34px', '34px', '52px']) && codeScreen.title >= 44 && codeScreen.left >= 33.5 && codeScreen.right <= codeScreen.W - 33.5, J([none, tall, wide, tOut, codeScreen]));
          }
          // this "phone" leaves again, so the list of phones is as the checks further down expect it
          if (!(await A.ev(`document.getElementById('deck').hidden`).catch(() => true))) { await A.ev(LEAVE); await A.evUntil(`!document.getElementById('pair').hidden`, 5000); }
          await A.cdp('Page.navigate', { url: 'about:blank' });
          check('phone page as an app: "Remove this phone" works there as well; the browser blocked nothing of the page in that window, and its script threw no error', (await state()).phone.devices.length === devWas && A.violations.length === 0 && A.errors.length === 0, (await state()).phone.devices.length + ' phones, was ' + devWas + '; ' + A.violations.concat(A.errors).join(' | ').slice(0, 300));
          try { A.ws.close(); } catch { }
        }

        // -- the same walk at every size; what goes wrong is kept per subject, with the size --
        const SIZES = [[320, 568], [384, 854], [412, 915], [854, 384]];
        const bad = {};
        let W = 0, H = 0;
        const note = (topic, ok, detail) => { if (!ok) (bad[topic] = bad[topic] || []).push(W + 'x' + H + (detail !== undefined ? ': ' + detail : '')); };
        const BAR = [['stopAll', { type: 'stopAll' }], ['mPrev', { type: 'music', action: 'prev' }], ['mToggle', { type: 'music', action: 'toggle' }], ['mNext', { type: 'music', action: 'next' }]];
        const pressBar = async (where, which) => {
          for (const [id, want] of which) {
            const k = reqs.length;
            await tap(`T.$('${id}').click(); 1`);
            const got = J(await eng.next());
            await sleep(60);
            const sentBody = J(sentSince(k, 'POST', '/cmd').map(x => x.body));
            note('bar', got === J(want) && sentBody === J([J(want)]), where + ' ' + id + ': ' + got + ' ' + sentBody);
          }
        };
        const wideNow = async where => { const x = await ev(`JSON.stringify([T.wide(${W}), T.sideways(), innerWidth, document.documentElement.scrollWidth])`); note('wide', x === J([[], [], W, W]), where + ' ' + x); };
        const smallNow = async where => { const x = await ev(`JSON.stringify(T.small())`); note('small', x === '[]', where + ' ' + x); };
        for ([W, H] of SIZES) {
          const low = H < 480, tall = H >= 700;
          await screen(W, H);
          await ev(`sessionStorage.clear(); 1`);
          note('tabs', await load() >= 0, 'the page did not load');

          // the Pads tab is the one it opens on
          let x = await ev(`JSON.stringify([T.on('view-pads'), T.on('view-music'), T.$('tab-pads').classList.contains('on'), T.$('tab-music').classList.contains('on'), T.$('tab-pads').getAttribute('aria-selected'), T.$('tab-music').getAttribute('aria-selected'), innerWidth, innerHeight])`);
          note('tabs', x === J([true, false, true, false, 'true', 'false', W, H]), 'opened as ' + x);
          await wideNow('Pads'); await smallNow('Pads');
          // today's grid: as many columns as before, 84 px high, the first row right under the search box
          const cols = W < 340 ? 2 : Math.floor((W - 28 + 10) / 142), gap = W < 340 ? 8 : 10, padW = (W - 28 - gap * (cols - 1)) / cols;
          const g = JSON.parse(await ev(`(() => { const v = T.$('view-pads'); v.scrollTop = 0; const p = T.pads(), a = p.map(T.box), q = T.box('q'), lb = a[6], sp = p[6].firstChild.getBoundingClientRect();
            const out = { n: p.length, cols: new Set(a.map(b => Math.round(b.l))).size, w: [Math.min(...a.map(b => b.w)), Math.max(...a.map(b => b.w))], h: [Math.min(...a.map(b => b.h)), Math.max(...a.map(b => b.h))], top: a[0].t - q.b, qh: q.h,
              longIn: sp.left >= lb.l && sp.right <= lb.r + 0.5 && sp.bottom <= lb.b + 0.5, name: p[6].textContent.length };
            v.scrollTop = v.scrollHeight; const last = T.box(p[p.length - 1]), lim = T.on('now') ? T.box('now').t : T.box('dock').t, vb = T.box(v);
            out.last = [last.t >= vb.t, last.b <= lim + 0.5, last.b <= vb.b + 0.5, v.scrollTop > 0]; v.scrollTop = 0; return JSON.stringify(out); })()`));
          note('grid', g.n === 40 && g.cols === cols && Math.abs(g.w[0] - padW) < 0.6 && Math.abs(g.w[1] - padW) < 0.6 && g.h[0] >= 84 && g.h[1] < 100 && near(g.top, 12) && g.qh >= 48 && g.longIn && g.name === 80 && J(g.last) === J([true, true, true, true]), J(g) + ' (wanted ' + cols + ' columns of ' + padW + ' px)');
          // where the bar, the song line and the tabs are
          let lay = JSON.parse(await ev(`JSON.stringify({ head: T.on('head'), forget: [T.$('forget').parentNode.id, T.on('forget')], now: T.on('now'), nowB: T.box('now'), bar: T.box('bar'), tabs: T.box('tabs'), stop: T.box('stopAll'), stage: T.box('stage'), tm: T.box('tab-music'), tp: T.box('tab-pads'), trans: ['mPrev', 'mToggle', 'mNext'].map(id => [T.$(id).parentNode.id, T.on(id), Math.round(T.box(id).l)]) })`));
          if (!low) note('bar', lay.head && J(lay.forget) === J(['head', true]) && lay.now && lay.nowB.h >= 44 && near(lay.nowB.t, lay.stage.b) && near(lay.bar.t, lay.nowB.b) && near(lay.tabs.t, lay.bar.b) && near(lay.tabs.b, H) && lay.tp.h >= 56 && near(lay.tp.w, lay.tm.w) &&
            lay.trans.every(t => t[0] === 'bar' && t[1]) && lay.trans[0][2] < lay.trans[1][2] && lay.trans[1][2] < lay.trans[2][2] && lay.trans[2][2] < lay.stop.l, 'Pads ' + J(lay));
          else note('bar', !lay.head && !lay.now && J(lay.forget) === J(['mFoot', false]) && near(lay.tabs.t, lay.bar.t) && near(lay.tabs.b, H) && Math.abs(lay.stage.b - lay.tabs.t) <= 1 && lay.tp.l < lay.tm.l && lay.tm.r <= lay.stop.l && lay.stop.r <= W && lay.tabs.h < 70 &&
            J(lay.trans.map(t => [t[0], t[1]])) === J([['pTrans', false], ['bar', true], ['pTrans', false]]) && lay.tm.r <= lay.trans[1][2] + 0.5 && lay.trans[1][2] < lay.stop.l, 'Pads, short screen ' + J(lay));

          // a tap on a pad: play, by its id (the pad with the 80-letter name)
          let n = reqs.length;
          let hit = await tap(`(() => { window.__buzz = []; const b = T.pads()[6]; b.click(); return b.classList.contains('hit') && JSON.stringify(window.__buzz) === '[15]'; })()`);
          c = await eng.next();
          await sleep(150);
          note('pad', hit && J(c) === J({ type: 'play', id: fixPads[6].id }) && J(sentSince(n, 'POST', '/cmd').map(q => q.body)) === J([J({ type: 'play', id: fixPads[6].id })]) && sentSince(n, 'GET', '/deck').length >= 1, 'flash and buzz ' + hit + ', the window got ' + J(c));
          await pressBar('Pads', low ? BAR.filter(b => b[0] === 'stopAll' || b[0] === 'mToggle') : BAR);

          // one tap on "Music": the other screen, at once, with nothing loaded and nothing asked
          let swapped = '';
          for (let i = 0; i < 3; i++) {      // (TalkMix is asked every 4 seconds anyway: if that fell into this very moment, look again)
            await goTab('pads');
            await ev(`window.__same = 7`);
            n = reqs.length;
            swapped = await ev(`(() => { T.$('tab-music').click(); return JSON.stringify([T.on('view-pads'), T.on('view-music'), T.$('tab-pads').classList.contains('on'), T.$('tab-music').classList.contains('on'), T.$('tab-music').getAttribute('aria-selected'), T.$('deck').getAttribute('data-tab'), sessionStorage.getItem('talkmix.phone.tab'), location.hash, window.__same]); })()`);
            await sleep(150);
            if (reqs.length === n) break;
            swapped += ' and ' + (reqs.length - n) + ' request(s)';
          }
          note('tabs', swapped === J([false, true, false, true, 'true', 'music', 'music', '', 7]), 'after a tap on Music ' + swapped);
          await wideNow('Music'); await smallNow('Music');
          // the list: one line of 56 px for each song, the long name cut short, the song without a file dimmed, a search box
          const m = JSON.parse(await ev(`(() => { const v = T.$('view-music'); v.scrollTop = 0; const rws = T.songs(), a = rws.map(T.box), long = rws[4].firstChild, cs = getComputedStyle(long);
            return JSON.stringify({ n: rws.length, h: [Math.min(...a.map(b => b.h)), Math.max(...a.map(b => b.h))], cut: cs.whiteSpace === 'nowrap' && cs.textOverflow === 'ellipsis' && long.textContent.length === 80 && T.box(long).h < 30 && T.box(long).r <= innerWidth - 13.5 && (long.scrollWidth > long.clientWidth) === (innerWidth < 700),
              sq: T.on('sq'), gone: rws.map((b, i) => b.classList.contains('gone') ? i : -1).filter(i => i >= 0), dim: [+getComputedStyle(rws[2].firstChild).opacity, +getComputedStyle(rws[1].firstChild).opacity],
              panel: T.box('panel'), view: T.box(v), row0: a[0], sqb: T.box('sq'), rows: a.filter(b => b.t >= T.box(v).t - 0.5 && b.b <= T.box(v).b + 0.5).length }); })()`));
          const found = await ev(`(() => { const q = T.$('sq'), seen = () => T.songs().filter(b => !b.hidden).length; q.value = 'NUMBER 1'; q.oninput(); const a = seen(); q.value = 'zzz'; q.oninput(); const none = T.$('snone').hidden ? '' : T.$('snone').textContent, b = seen(); q.value = ''; q.oninput(); return JSON.stringify([a, b, none, seen(), T.$('snone').hidden]); })()`);
          note('songs', m.n === 30 && near(m.h[0], 56) && near(m.h[1], 56) && m.h[0] >= 56 && m.cut && m.sq && J(m.gone) === '[2]' && m.dim[0] < 0.6 && m.dim[1] === 1 && found === J([11, 0, 'No song has that name.', 30, true]), J(m) + ' search ' + found);
          // the panel: at the bottom of the tab from 700 px high, before the list on a shorter screen
          const e = JSON.parse(await ev(`(() => { const v = T.$('view-music'); v.scrollTop = v.scrollHeight; const rws = T.songs(), out = { panel: T.box('panel'), last: T.box(rws[rws.length - 1]), view: T.box(v), top: v.scrollTop }; v.scrollTop = 0; return JSON.stringify(out); })()`));
          if (tall) note('panel', near(m.panel.b, m.view.b) && m.sqb.t < m.row0.t && m.row0.b <= m.panel.t && near(e.panel.b, e.view.b) && near(e.panel.t, m.panel.t) && e.last.b <= e.panel.t + 0.5 && e.top > 0, J([m.panel, m.view, e]));
          else note('panel', near(m.panel.t, m.view.t) && m.panel.b <= m.sqb.t + 0.5 && m.sqb.b <= m.row0.t + 0.5 && e.top > 100 && near(m.panel.t - e.panel.t, e.top) && e.last.b <= e.view.b + 0.5, J([m.panel, m.view, e]));
          lay = JSON.parse(await ev(`JSON.stringify({ head: T.on('head'), forget: [T.$('forget').parentNode.id, T.on('forget')], now: T.on('now'), bar: T.box('bar'), tabs: T.box('tabs'), stop: T.box('stopAll'), stage: T.box('stage'), trans: ['mPrev', 'mToggle', 'mNext'].map(id => [T.$(id).parentNode.id, T.on(id), Math.round(T.box(id).l)]) })`));
          if (!low) note('bar', lay.head && J(lay.forget) === J(['head', true]) && !lay.now && near(lay.bar.t, lay.stage.b) && near(lay.tabs.t, lay.bar.b) && near(lay.tabs.b, H) && lay.trans.every(t => t[0] === 'bar' && t[1]) && lay.trans[2][2] < lay.stop.l, 'Music ' + J(lay));
          else note('bar', !lay.head && !lay.now && J(lay.forget) === J(['mFoot', true]) && near(lay.tabs.t, lay.bar.t) && Math.abs(lay.stage.b - lay.tabs.t) <= 1 && J(lay.trans.map(t => [t[0], t[1]])) === J([['pTrans', true], ['bar', true], ['pTrans', true]]) && lay.trans[0][2] < lay.trans[2][2] && lay.trans[1][2] < lay.stop.l, 'Music, short screen ' + J(lay));
          await pressBar('Music', BAR);

          // a tap on a song: "play this song", by its id; TalkMix is asked at once and once more half a second later
          n = reqs.length;
          hit = await tap(`(() => { window.__buzz = []; const b = T.songs()[7]; b.click(); return b.classList.contains('hit') && JSON.stringify(window.__buzz) === '[15]'; })()`);
          c = await eng.next();
          await sleep(1000);
          const sp = sentSince(n, 'POST', '/cmd'), after = sentSince(n, 'GET', '/deck').map(q => Math.round((q.at - (sp[0] ? sp[0].at : 0)) * 1000));
          note('song', hit && J(c) === J({ type: 'music', action: 'play', id: fixSongs[7].id }) && J(sp.map(q => q.body)) === J([J({ type: 'music', action: 'play', id: fixSongs[7].id })]) && after.some(t => t >= 0 && t < 300) && after.some(t => t >= 400 && t < 900),
            'flash and buzz ' + hit + ', the window got ' + J(c) + ', TalkMix was asked ' + after.join(' and ') + ' ms after the tap');
          // the song without a file: no request, a shake, a double buzz, and the reason
          n = reqs.length; sent = eng.cmds.length;
          x = await ev(`(() => { window.__buzz = []; const b = T.songs()[2]; b.click(); return JSON.stringify([b.classList.contains('no'), b.classList.contains('hit'), T.on('toast') ? T.$('toast').textContent : '', window.__buzz, b.getAttribute('aria-label')]); })()`);
          await wideNow('Music with the toast');
          const tst = JSON.parse(await ev(`(() => { const t = T.$('toast'), b = T.box(t), under = document.elementFromPoint(b.l + b.w / 2, b.t + b.h / 2); return JSON.stringify({ taps: getComputedStyle(t).pointerEvents, under: under === t || t.contains(under), bottom: b.b, stage: T.box('stage').t, high: Math.round(b.h) }); })()`));
          note('toast', tst.taps === 'none' && !tst.under && tst.high < 44 && (low || tst.bottom <= tst.stage + 0.5), J(tst));
          await sleep(250);
          note('missing', x === J([true, false, "That song's file is missing.", [[30, 60, 30]], 'Song number 3, the file is missing']) && sentSince(n, 'POST', '/cmd').length === 0 && eng.cmds.length === sent, x);

          // Shuffle and Repeat, and the plus and minus of both levels: exactly these requests, and the page shows the result
          const press = async (topic, id, body, seenExpr) => {
            const k = reqs.length;
            await ev(`T.$('${id}').click(); 1`);
            const t = await evUntil(seenExpr, 3000);
            await sleep(60);
            const b = J(sentSince(k, 'POST', '/set').map(q => q.body));
            note(topic, t >= 0 && b === J([J(body)]), id + ' sent ' + b + (t < 0 ? ', and the page did not show it' : ''));
          };
          const lit = (id, on) => `T.$('${id}').getAttribute('aria-pressed') === '${on}' && getComputedStyle(T.$('${id}')).backgroundColor === '${on ? 'rgb(79, 140, 255)' : 'rgb(42, 47, 56)'}'`;
          const lvl = (k, num) => `T.$('${k}Num').textContent === '${num}' && document.querySelectorAll('#${k}Bar .on').length === ${num / 10} && document.querySelectorAll('#${k}Bar i').length === 10`;
          await press('toggles', 'shuffle', { key: 'music.shuffle', value: true }, lit('shuffle', true));
          const sh = (await state()).music.shuffle;
          await press('toggles', 'shuffle', { key: 'music.shuffle', value: false }, lit('shuffle', false));
          await press('toggles', 'repeat', { key: 'music.repeat', value: true }, lit('repeat', true));
          const rp = (await state()).music.repeat;
          await press('toggles', 'repeat', { key: 'music.repeat', value: false }, lit('repeat', false));
          s = await state();
          note('toggles', sh === true && rp === true && s.music.shuffle === false && s.music.repeat === false && await ev(`T.$('shuffle').textContent === 'Shuffle' && T.$('repeat').textContent === 'Repeat'`), 'TalkMix has ' + J([sh, rp, s.music.shuffle, s.music.repeat]));
          // under 700 px high the two levels are folded away behind "Loudness" (so that songs show under the panel): one tap shows them, and nothing is sent for it
          n = reqs.length;
          x = await ev(`(() => { const was = [T.on('lvlBtn'), T.on('levels')]; if (T.on('lvlBtn')) T.$('lvlBtn').click(); return JSON.stringify([was, T.on('levels'), T.$('lvlBtn').getAttribute('aria-expanded'), T.$('lvlBtn').textContent, T.small()]); })()`);
          await sleep(100);
          note('fold', x === J(tall ? [[false, true], true, 'false', 'Loudness', []] : [[true, false], true, 'true', 'Loudness', []]) && (tall || m.rows >= 3) && sentSince(n, 'POST', '/set').length === 0, x + ', whole song rows on show while folded: ' + m.rows);
          await wideNow('Music with the levels');
          const pct = await ev(`getComputedStyle(T.$('sendNum'), '::after').content + getComputedStyle(T.$('monNum'), '::after').content`);
          note('levels', pct === '"%""%"', 'after the numbers: ' + pct);
          x = await ev(`JSON.stringify([...document.querySelectorAll('#levels .lb')].map(el => el.textContent))`);
          note('levels', x === J(['They hear', 'You hear']) && await ev(lvl('send', 50) + ' && ' + lvl('mon', 50)), 'at the start ' + x);
          await press('levels', 'sendUp', { key: 'music.send', value: 'up' }, lvl('send', 60));
          const up = (await state()).music;
          await press('levels', 'sendDown', { key: 'music.send', value: 'down' }, lvl('send', 50));
          await press('levels', 'monDown', { key: 'music.mon', value: 'down' }, lvl('mon', 40));
          const down = (await state()).music;
          await press('levels', 'monUp', { key: 'music.mon', value: 'up' }, lvl('mon', 50));
          s = await state();
          note('levels', up.send === 0.6 && up.mon === 0.5 && down.send === 0.5 && down.mon === 0.4 && s.music.send === 0.5 && s.music.mon === 0.5, 'TalkMix has ' + J([up.send, up.mon, down.send, down.mon, s.music.send, s.music.mon]));
          if (!tall) { x = await ev(`(() => { T.$('lvlBtn').click(); return JSON.stringify([T.on('levels'), T.$('lvlBtn').getAttribute('aria-expanded')]); })()`); note('fold', x === J([false, 'false']), 'folded away again: ' + x); }

          // what the window reports is what the phone shows: the marked row, the panel, the song line, play or pause
          await tell({ id: fixSongs[1].id, paused: false, pos: 72, dur: 220 });
          await poke();
          let t = await evUntil(`T.cur().length === 1 && T.cur()[0][0] === 1 && T.secs('pTime') >= 72`, 6000);
          x = await ev(`JSON.stringify([T.cur(), T.$('pName').textContent, /^1:1\\d \\/ 3:40$/.test(T.$('pTime').textContent), T.$('nowName').textContent, T.$('nowTime').textContent === T.$('pTime').textContent, T.fill('pFill') > 0.32 && T.fill('pFill') < 0.37, T.fill('nowFill') > 0.32 && T.fill('nowFill') < 0.37,
            T.$('mToggle').classList.contains('playing'), T.$('mToggle').getAttribute('aria-label'), getComputedStyle(document.querySelector('#mToggle .iPause')).display !== 'none', getComputedStyle(document.querySelector('#mToggle .iPlay')).display, T.$('pHead').classList.contains('idle'), T.$('deck').classList.contains('stale'), T.vis('pTime'), T.vis('pProg')])`);
          note('follows', t >= 0 && x === J([[[1, 'playing', 'true', true]], 'Song number 2', true, 'Song number 2', true, true, true, true, 'Pause the music', true, 'none', false, false, 'visible', 'visible']), 'playing: ' + x);
          await ev(`T.$('view-music').scrollTop = 0; 1`);
          await evUntil(`T.$('toast').hidden`, 5000);      // (the toast of the song without a file is gone by now: the pictures show the tabs as they are)
          await shot('music-' + W + 'x' + H);
          await goTab('pads');
          const lineOn = JSON.parse(await ev(`JSON.stringify({ on: T.on('now'), h: T.box('now').h, stage: T.box('stage').h, time: T.box('nowTime'), name: T.box('nowName'), pad: T.box(T.pads()[0]).t })`));
          note('follows', low ? !lineOn.on : lineOn.on && lineOn.time.w > 20 && lineOn.time.r <= W && lineOn.name.r <= lineOn.time.l && lineOn.name.w > 20, 'the song line ' + J(lineOn));
          await shot('pads-' + W + 'x' + H);

          // between two answers the page counts the time itself. Its questions are held back here, so nothing can have told it.
          let held = [];
          B.on('Fetch.requestPaused', p => held.push(p.requestId));
          await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/deck*' }] });
          await sleep(200);
          const t1 = await ev(`T.secs('pTime')`), f1 = await ev(`T.fill('pFill')`);
          await sleep(2300);
          const t2 = await ev(`T.secs('pTime')`), f2 = await ev(`T.fill('pFill')`), line2 = await ev(`T.$('nowTime').textContent === T.$('pTime').textContent && T.fill('nowFill') === T.fill('pFill')`);
          note('clock', t1 >= 72 && t2 - t1 >= 2 && t2 - t1 <= 3 && f2 > f1 && line2 && !(await ev(`T.$('deck').classList.contains('stale')`)), 'from ' + t1 + ' s to ' + t2 + ' s in 2.3 s without an answer');
          // a question that fails: the time and the progress line are hidden, not left standing; the name stays
          B.on('Fetch.requestPaused', p => { cdp('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }); });
          for (const id of held) cdp('Fetch.failRequest', { requestId: id, errorReason: 'ConnectionRefused' });
          await poke();
          t = await evUntil(`T.$('deck').classList.contains('stale')`, 7000);
          await goTab('music');
          x = await ev(`JSON.stringify([['pTime', 'pProg', 'nowTime', 'nowProg'].map(T.vis), T.vis(document.querySelector('#songs .song.cur .st')), T.$('pName').textContent, T.$('nowName').textContent, T.vis('pName'), T.on('status') && /^Cannot reach TalkMix/.test(T.$('status').textContent), T.on('panel'), T.cur().length, getComputedStyle(document.querySelector('#mToggle svg')).opacity, /79, 140, 255/.test(getComputedStyle(document.querySelector('#songs .song.cur')).boxShadow)])`);
          note('failed', t >= 0 && x === J([['hidden', 'hidden', 'hidden', 'hidden'], 'hidden', 'Song number 2', 'Song number 2', 'visible', true, true, 1, '0.4', false]), x);
          await wideNow('Music with the warning');
          if (W === 384) await shot('music-no-answer-' + W + 'x' + H);
          B.on('Fetch.requestPaused', null);
          await cdp('Fetch.disable');
          await poke();
          t = await evUntil(`!T.$('deck').classList.contains('stale') && T.vis('pTime') === 'visible' && T.vis('pProg') === 'visible' && T.$('status').hidden`, 7000);
          note('failed', t >= 0 && await ev(`T.secs('pTime')`) >= t2 && await ev(`getComputedStyle(document.querySelector('#mToggle svg')).opacity === '1' && /79, 140, 255/.test(getComputedStyle(document.querySelector('#songs .song.cur')).boxShadow)`), 'it did not come back');

          // paused: the word, the sign, and a time that stands still
          await tell({ id: fixSongs[1].id, paused: true, pos: 3.5, dur: 220 });
          await poke();
          t = await evUntil(`T.cur().length === 1 && T.cur()[0][1] === 'paused'`, 6000);
          const p1 = await ev(`T.$('pTime').textContent`);
          await sleep(1300);
          x = await ev(`JSON.stringify([T.$('pTime').textContent, T.$('nowTime').textContent, T.$('mToggle').classList.contains('playing'), T.$('mToggle').getAttribute('aria-label'), getComputedStyle(document.querySelector('#mToggle .iPlay')).display !== 'none', getComputedStyle(document.querySelector('#mToggle .iPause')).display])`);
          note('follows', t >= 0 && p1 === '0:03 / 3:40' && x === J(['0:03 / 3:40', '0:03 / 3:40', false, 'Play the music', true, 'none']), 'paused: ' + p1 + ' ' + x);
          // another song (the one with the 80-letter name), and its length is not known: the time alone, no progress line
          await tell({ id: fixSongs[4].id, paused: false, pos: 5, dur: 0 });
          await poke();
          t = await evUntil(`T.cur().length === 1 && T.cur()[0][0] === 4 && T.cur()[0][1] === 'playing'`, 6000);
          x = await ev(`(() => { const row = document.querySelector('#songs .song.cur'); row.scrollIntoView({ block: 'center' }); const st = T.box(row.lastChild), tm = T.box('pTime'), nm = T.box('pName');
            return JSON.stringify([/^0:\\d\\d$/.test(T.$('pTime').textContent), T.vis('pProg'), T.vis('nowProg'), T.$('pName').textContent.length, st.w > 20 && st.r <= ${W}, T.box(row.firstChild).r <= st.l, T.box(row).h]); })()`);
          note('follows', t >= 0 && x === J([true, 'hidden', 'hidden', 80, true, true, 56]), 'a song of unknown length with a long name: ' + x);
          await goTab('pads');
          x = await ev(`(() => { const tm = T.box('nowTime'), nm = T.box('nowName'); return JSON.stringify([T.on('now'), tm.w > 20 && tm.r <= ${W}, nm.w > 20 && nm.r <= tm.l, T.$('nowName').scrollWidth > T.$('nowName').clientWidth, T.box('now').h, T.box('stage').h]); })()`);
          note('follows', low ? x === J([false, false, false, false, 0, lineOn.stage]) : x === J([true, true, true, true, lineOn.h, lineOn.stage]), 'the song line with the long name: ' + x);
          // a tap on the song line opens Music
          if (!low) { x = await ev(`(() => { T.$('now').click(); return JSON.stringify([T.on('view-music'), T.on('view-pads'), T.$('tab-music').classList.contains('on'), T.on('now')]); })()`); note('tabs', x === J([true, false, true, false]), 'after a tap on the song line ' + x); await goTab('pads'); }
          // nothing loaded: "Nothing playing", dimmed, and the song line keeps its height (the pads do not move)
          await tell({ id: '', paused: true, pos: 0, dur: 0 });
          await poke();
          t = await evUntil(`T.cur().length === 0 && T.$('pName').textContent === 'Nothing playing'`, 6000);
          x = await ev(`JSON.stringify([T.$('nowName').textContent, T.$('pTime').textContent, T.$('nowTime').textContent, T.$('now').classList.contains('idle'), T.$('pHead').classList.contains('idle'), T.$('mToggle').classList.contains('playing'), getComputedStyle(T.$('nowName')).color, T.vis('nowProg'), T.on('now') ? T.box('now').h : 0, T.box('stage').h, T.box(T.pads()[0]).t])`);
          note('follows', t >= 0 && x === J(['Nothing playing', '', '', true, true, false, 'rgb(154, 163, 178)', 'hidden', low ? 0 : lineOn.h, lineOn.stage, lineOn.pad]), 'nothing loaded: ' + x);

          // the open tab is still open after the page is loaded again; a name it does not know opens Pads
          await goTab('music');
          t = await load();
          x = await ev(`JSON.stringify([T.on('view-music'), T.on('view-pads'), T.$('tab-music').classList.contains('on'), T.$('tab-pads').classList.contains('on'), sessionStorage.getItem('talkmix.phone.tab'), sessionStorage.length, location.hash, location.pathname])`);
          await ev(`sessionStorage.setItem('talkmix.phone.tab', 'other'); 1`);
          const t3 = await load();
          const other = await ev(`JSON.stringify([T.on('view-pads'), T.on('view-music'), T.$('tab-pads').classList.contains('on')])`);
          note('reload', t >= 0 && t3 >= 0 && x === J([true, false, true, false, 'music', 1, '', '/']) && other === J([true, false, true]), x + ' ' + other);
        }
        const at = 'phone page at 320x568, 384x854, 412x915 and 854x384: ';
        const sum = (topic, name) => check(at + name, !bad[topic], (bad[topic] || []).join(' | ').slice(0, 600));
        sum('tabs', 'it opens on Pads; each tab shows its own screen and hides the other; one tap swaps them with nothing loaded and nothing asked; a tap on the song line opens Music; the address keeps no "#"');
        sum('wide', 'nothing is wider than the screen and nothing scrolls sideways, on both tabs, with a toast and with the warning on show');
        sum('small', 'everything that can be tapped is at least 44 px wide and high, on both tabs');
        sum('grid', 'the pad grid is today\'s (the same columns, pads of 84 px, the first row right under the search box), the 80-letter name stays inside its pad, and the last row can be scrolled fully above the song line and the bar');
        sum('bar', 'previous, play or pause, next and "Stop all" are on every tab just above the tabs and send today\'s commands; under 480 px high the tabs, play or pause and "Stop all" share one row (so both are in reach on every tab), previous, next and "Remove this phone" are in the Music tab, and there is no title line and no song line');
        sum('pad', 'a tap on a pad still sends play with its id, flashes and buzzes for 15 ms');
        sum('songs', 'the Music tab lists the 30 songs in rows of 56 px, cuts the 80-letter name on one line, dims the song without a file, and its search box narrows the list');
        sum('panel', 'the player panel stays at the bottom of the Music tab from 700 px high, and comes before the list on a shorter screen, where it scrolls away with the list');
        sum('fold', 'from 700 px high the two levels are always on show; under that they are folded away behind "Loudness", so that at least three whole song rows show under the panel, and one tap shows them and one more folds them away, with nothing sent');
        sum('toast', 'the line that says why a press was refused lies over the title line (at the very top where there is no title line), not over the search box or a song, and a tap on it goes to what is under it');
        sum('song', 'a tap on a song sends "play this song" with its id; TalkMix is then asked at once and once more half a second later');
        sum('missing', 'a tap on the song without a file sends nothing: the row shakes, the phone buzzes twice and the toast says "That song\'s file is missing."');
        sum('toggles', 'Shuffle and Repeat send exactly {key, value: true or false} to /set, and are lit when on');
        sum('levels', '"They hear" and "You hear": minus and plus send exactly {key, value: "down" or "up"} to /set (never a number), and the number, shown with "%" as on the PC, and the ten segments follow');
        sum('follows', 'the marked row ("playing", "paused"), the panel, the song line and the play or pause sign follow what TalkMix reports; a length that is not known shows the time alone; "Nothing playing" is dimmed and the song line keeps its height');
        sum('clock', 'between two answers the page counts the song\'s time itself, once a second');
        sum('failed', 'when a question fails the time and the progress line are hidden, not left standing, the play or pause sign and the mark on the row go pale, and all of it comes back with the next answer');
        sum('reload', 'the open tab is still open after the page is loaded again (kept for this browser tab only, and nothing else is kept there); a tab name it does not know opens Pads');

        // -- once, on a large phone --
        W = 384; H = 854;
        await screen(W, H);
        await ev(`sessionStorage.clear(); 1`);
        await load();
        let x = await ev(`(() => { T.$('view-pads').scrollTop = 300; T.$('tab-music').click(); const m0 = T.$('view-music').scrollTop; T.$('view-music').scrollTop = 200; T.$('tab-pads').click(); const p = T.$('view-pads').scrollTop; T.$('tab-music').click();
          return JSON.stringify([m0, p, T.$('view-music').scrollTop, document.documentElement.scrollHeight <= innerHeight, document.scrollingElement.scrollTop, [document.documentElement, document.body, T.$('view-pads'), T.$('view-music')].map(el => getComputedStyle(el).overscrollBehaviorY)]); })()`);
        check('phone page: each tab is its own scroll area and keeps its place, the page itself does not scroll, and a pull down is kept inside it (overscroll-behavior-y: contain; a real pull was not tried)', x === J([0, 300, 200, true, 0, ['contain', 'contain', 'contain', 'contain']]), x);

        // the phone is turned on its side and back, without the page being loaded again
        await ev(`window.__same = 9`);
        await screen(854, 384);
        let t = await evUntil(`T.$('mPrev').parentNode.id === 'pTrans' && T.$('forget').parentNode.id === 'mFoot' && !T.on('head') && !T.on('now') && T.on('mNext') && T.$('mToggle').parentNode.id === 'bar' && T.on('mToggle')`, 3000);
        await goTab('pads');
        const sideToggle = await tap(`(() => { const on = T.on('mToggle') && T.on('stopAll') && !T.on('mPrev') && !T.on('mNext') && T.box('tab-music').r <= T.box('mToggle').l + 0.5 && T.box('mToggle').r <= T.box('stopAll').l; T.$('mToggle').click(); return on; })()`);
        const toggleLow = J(await eng.next());
        await goTab('music');
        setMark();
        const askedOnce = await ev(`(() => { T.$('mNext').click(); T.$('forget').click(); return T.$('forget').textContent; })()`);
        const nextLow = J(await eng.next()), devLow = (await state()).phone.devices.length;
        await screen(384, 854);
        const t2 = await evUntil(`T.$('mPrev').parentNode.id === 'bar' && T.$('forget').parentNode.id === 'head' && T.on('head')`, 3000);
        x = await ev(`JSON.stringify([[...T.$('bar').children].map(b => b.id), T.$('pTrans').children.length, T.on('pTrans'), window.__same])`);
        await tap(`T.$('mNext').click(); 1`);
        const nextUp = J(await eng.next());
        check('phone page: turned on its side previous, next and "Remove this phone" move into the Music tab while play or pause stays beside "Stop all" (on the Pads tab too); turned back they return to the bar and the title line; they work in both places, and "Remove this phone" still asks twice', t >= 0 && t2 >= 0 && sideToggle && toggleLow === J({ type: 'music', action: 'toggle' }) &&
          x === J([['mPrev', 'mToggle', 'mNext', 'stopAll'], 0, false, 9]) && nextLow === J({ type: 'music', action: 'next' }) && nextUp === nextLow && askedOnce === 'Tap again to remove this phone' && devLow === (await state()).phone.devices.length, J([t, t2, x, nextLow, nextUp, askedOnce, sideToggle, toggleLow]));

        // -- searching the songs on a smaller screen: the panel makes room, so what is found is not behind the phone's keyboard --
        // (No hidden browser has a keyboard: what is checked is that the search box and what it finds are at the top of the tab.)
        await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
        const searchAt = async (w, h) => {
          await screen(w, h); await sleep(200); await goTab('music');
          return JSON.parse(await ev(`(async () => { const v = T.$('view-music'), q = T.$('sq'), wait = ms => new Promise(r => setTimeout(r, ms)), out = {}, st = () => [T.$('deck').classList.contains('find'), T.on('panel')];
            const whole = () => T.songs().filter(b => !b.hidden && T.box(b).t >= T.box(v).t - 0.5 && T.box(b).b <= T.box(v).b + 0.5).length;
            v.scrollTop = 0; out.rest = [st(), whole()];
            q.focus(); await wait(60);
            out.focus = [st(), Math.round(T.box(q).t - T.box(v).t), whole()];
            q.value = 'number 1'; q.oninput();
            out.typed = [T.songs().filter(b => !b.hidden).length, Math.round(T.box(T.songs().find(b => !b.hidden)).t - T.box(q).b)];
            q.blur(); await wait(450);
            out.left = st();
            q.value = ''; q.oninput(); out.cleared = st();
            q.focus(); await wait(60); q.blur(); await wait(100); out.soon = st();
            await wait(400); out.later = st();
            return JSON.stringify(out); })()`));
        };
        const find320 = await searchAt(320, 568), find360 = await searchAt(360, 640), find854 = await searchAt(384, 854);
        check('phone page: while the songs are searched on a screen under 700 px high the panel makes room: the search box is at the top of the tab with what it finds right under it; the panel stays away while there is writing in the box, and comes back a moment after the box is left empty (not at once, so the list does not move under a tap); at 360x640 five whole song rows show without searching and seven with; on a tall screen nothing moves',
          J(find320) === J({ rest: [[false, true], 3], focus: [[true, false], 8, 5], typed: [11, 0], left: [true, false], cleared: [false, true], soon: [true, false], later: [false, true] }) &&
          J([find360.rest, find360.focus, find360.later]) === J([[[false, true], 5], [[true, false], 8, 7], [false, true]]) &&
          J([find854.rest[0], find854.focus.slice(0, 2), find854.typed, find854.left, find854.cleared, find854.soon, find854.later]) === J([[false, true], [[true, true], 8], [11, 0], [true, true], [false, true], [true, true], [false, true]]), J([find320, find360, find854]));
        await screen(W, H); await sleep(200);

        // -- how often the page asks: every 4 seconds while it can be seen, and not at all while it cannot --
        // (the phone's screen is off, or another tab is in front: the browser then says the page is "hidden")
        await goTab('pads');
        await sleep(600);
        let k = reqs.length;
        await sleep(12600);
        const seenAsks = sentSince(k, 'GET', '/deck').length, otherAsks = reqs.length - k - seenAsks;
        await ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); 1`);
        await sleep(300);
        k = reqs.length;
        await sleep(9000);
        const hiddenAsks = reqs.length - k;
        k = reqs.length;
        await ev(`delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); 1`);
        const backIn = await until(() => sentSince(k, 'GET', '/deck').length >= 1, 2000);
        check('phone page: while it can be seen it asks TalkMix what to show every 4 seconds, and asks for nothing else; while it cannot be seen (9 seconds here) it asks for nothing at all; seen again, it asks at once',
          seenAsks >= 3 && seenAsks <= 4 && otherAsks === 0 && hiddenAsks === 0 && backIn >= 0 && backIn < 1000 && await ev(`document.visibilityState`) === 'visible', seenAsks + ' questions in 12.6 s and ' + otherAsks + ' other requests; ' + hiddenAsks + ' requests while hidden; asked again after ' + backIn + ' ms');

        // -- a press that gets no answer --
        B.on('Fetch.requestPaused', p => { cdp('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionRefused' }); });
        await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/cmd*' }, { urlPattern: '*/deck*' }] });
        sent = eng.cmds.length;
        x = await ev(`(async () => { window.__buzz = []; const b = T.pads()[0]; b.click(); await new Promise(r => setTimeout(r, 300)); return JSON.stringify([b.classList.contains('no'), T.on('toast') ? T.$('toast').textContent : '', T.on('status') ? T.$('status').textContent.slice(0, 21) : '', T.$('deck').classList.contains('stale'), window.__buzz]); })()`);
        B.on('Fetch.requestPaused', null);
        await cdp('Fetch.disable');
        await poke();
        t = await evUntil(`T.$('status').hidden && !T.$('deck').classList.contains('stale')`, 7000);
        check('phone page: a press that gets no answer shakes and buzzes twice; the banner says that TalkMix cannot be reached, and the line for the refused press says only "No answer from TalkMix." (not the same sentence a second time); the banner goes when TalkMix answers again',
          x === J([true, 'No answer from TalkMix.', 'Cannot reach TalkMix.', true, [15, [30, 60, 30]]]) && eng.cmds.length === sent && t >= 0, x + ', back after ' + t + ' ms');
        await evUntil(`T.$('toast').hidden`, 5000);

        // a level set above 100 at the PC, and one at 0
        await patch({ 'music.send': 1.3, 'music.mon': 0 });
        await poke();
        t = await evUntil(`T.$('sendNum').textContent === '130' && T.$('monNum').textContent === '0'`, 6000);
        x = await ev(`JSON.stringify([T.$('sendUp').disabled, T.$('sendDown').disabled, document.querySelectorAll('#sendBar .on').length, T.$('monUp').disabled, T.$('monDown').disabled, document.querySelectorAll('#monBar .on').length])`);
        let n = reqs.length;
        await ev(`T.$('sendUp').click(); T.$('monDown').click(); T.$('sendDown').click(); 1`);
        const t120 = await evUntil(`T.$('sendNum').textContent === '120'`, 3000);
        s = await state();
        check('phone page: a level set above 100 at the PC is shown with the PC\'s number, its [+] does nothing and its [-] takes it one step down; at 0 the [-] does nothing', t >= 0 && x === J([true, false, 10, false, true, 0]) && t120 >= 0 && s.music.send === 1.2 && s.music.mon === 0 &&
          J(sentSince(n, 'POST', '/set').map(q => q.body)) === J([J({ key: 'music.send', value: 'down' })]), x + ' then ' + J([s.music.send, s.music.mon]));
        await patch({ 'music.send': 0.5, 'music.mon': 0.5 });
        await poke();
        await evUntil(`T.$('sendNum').textContent === '50' && T.$('monNum').textContent === '50'`, 6000);

        // An answer that was asked for before a press was answered may show the time before that press: it is thrown away.
        // Question 1 is held back, Shuffle is pressed and answered, then question 1 gets an answer made up here.
        const paused = [];
        B.on('Fetch.requestPaused', p => paused.push(p.requestId));
        await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/deck*' }] });
        await poke();
        const q1 = await until(() => paused.length >= 1, 6000);
        await ev(`T.$('shuffle').click(); 1`);
        const q2 = await until(() => paused.length >= 2, 4000);
        const madeUp = name => cdp('Fetch.fulfillRequest', { requestId: paused[name === 'Old answer' ? 0 : 1], responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(J({ open: true, pads: [], songs: [{ id: 'x1', name }], missing: [], music: { id: 'x1', paused: false, pos: 1, dur: 9, send: 0.9, mon: 0.9, shuffle: false, repeat: false } })).toString('base64') });
        await madeUp('Old answer');
        await sleep(300);
        const afterOld = await ev(`JSON.stringify([T.songs().length, T.pads().length, T.$('pName').textContent, T.$('sendNum').textContent])`);
        await madeUp('New answer');      // the other way round, so this test is known to be able to tell: the answer to the question asked after the press IS shown
        const shownNew = await evUntil(`T.songs().length === 1 && T.pads().length === 0 && T.$('pName').textContent === 'New answer' && T.$('sendNum').textContent === '90'`, 3000);
        B.on('Fetch.requestPaused', null);
        await cdp('Fetch.disable');
        await poke();
        t = await evUntil(`T.songs().length === 30 && T.pads().length === 40 && T.$('shuffle').getAttribute('aria-pressed') === 'true' && T.$('sendNum').textContent === '50'`, 7000);
        check('phone page: an answer that was asked for before the last press was answered is thrown away; the one asked for after it is shown', q1 >= 0 && q2 >= 0 && afterOld === J([30, 40, 'Nothing playing', '50']) && shownNew >= 0 && t >= 0 && (await state()).music.shuffle === true, J([q1, q2, afterOld, shownNew, t]));
        await patch({ 'music.shuffle': false });

        // TalkMix's window closes while a song is loaded
        await tell({ id: fixSongs[1].id, paused: false, pos: 10, dur: 220 });
        await poke();
        await evUntil(`T.cur().length === 1 && T.$('shuffle').getAttribute('aria-pressed') === 'false'`, 6000);
        eng.req.destroy(); await engines(0);
        await poke();
        t = await evUntil(`!T.$('status').hidden && T.$('deck').classList.contains('stale') && T.cur().length === 0`, 7000);
        x = await ev(`JSON.stringify([T.$('status').textContent, T.$('pName').textContent, T.$('pTime').textContent, T.vis('pProg'), T.vis('nowProg'), T.$('mToggle').classList.contains('playing')])`);
        const press409 = id => ev(`(async () => { window.__buzz = []; const b = ${id}; b.click(); await new Promise(r => setTimeout(r, 400)); return JSON.stringify([b.classList.contains('no'), T.on('toast') ? T.$('toast').textContent : '', window.__buzz]); })()`);
        const shutSong = await press409(`T.songs()[0]`), shutSet = await press409(`T.$('shuffle')`), shutLevel = await press409(`T.$('sendUp')`);
        await shot('music-window-closed-' + W + 'x' + H);
        s = await state();
        check('phone page: TalkMix\'s window closes: the page says so, nothing is shown as playing and the time is gone; a press that is refused shakes, buzzes twice, and the toast says why', t >= 0 && x === J(["TalkMix's window is not open on your PC, so nothing will play.", 'Nothing playing', '', 'hidden', 'hidden', false]) &&
          shutSong === J([true, NO_WINDOW, [15, [30, 60, 30]]]) && shutSet === J([true, NO_WINDOW_SET, [15, [30, 60, 30]]]) && shutLevel === J([true, NO_WINDOW_SET, [15, [30, 60, 30]]]) && s.music.shuffle === false && s.music.send === 0.5 && await ev(`T.$('shuffle').getAttribute('aria-pressed') === 'false'`), J([t, x, shutSong, shutSet, shutLevel]));
        eng = engine(); await engines(1); await until(() => !!eng.key, 2000);
        await poke();
        t = await evUntil(`T.$('status').hidden && !T.$('deck').classList.contains('stale')`, 7000);
        check('phone page with its tabs: it comes back when the window does; the browser blocked nothing of it, and its script threw no error', t >= 0 && B.violations.length === 0 && B.errors.length === 0, t + ' ms; ' + B.violations.concat(B.errors).join(' | ').slice(0, 300));

        // -- another website, open in the same browser --
        // A page from somewhere else (here: a blank page this test serves on 127.0.0.1, opened under the name
        // "localhost", which to a browser is another site) asks the phone remote blind: the way any page can ask any
        // address without being allowed to read the answer, and as a picture. The browser gives it nothing, for an
        // address that exists as for one that does not: every reply says "not for another website". So such a page
        // cannot tell that this is TalkMix. (The page's own asking, on the phone remote's address, worked all along:
        // every check above went through it.)
        const site = http.createServer((q, a) => { a.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); a.end('<!doctype html><title>another site</title>'); });
        await new Promise(res => site.listen(0, '127.0.0.1', res));
        try {
          await cdp('Page.navigate', { url: 'http://localhost:' + site.address().port + '/' });
          const there = await evUntil(`location.hostname === 'localhost' && document.title === 'another site'`, 6000);
          const blind = there < 0 ? '' : await ev(`(async () => {
            const ask = async p => { try { return (await fetch('${pbase}' + p, { mode: 'no-cors', cache: 'no-store' })).type; } catch (e) { return 'nothing'; } };
            const pic = p => new Promise(res => { const i = new Image(); i.onload = () => res('shown'); i.onerror = () => res('nothing'); i.src = '${pbase}' + p; });
            const out = [];
            for (const p of ['/', '/nope', '/deck', '/pads', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/app.webmanifest', '/icon-256.png']) out.push(await ask(p));
            for (const p of ['/icon-192.png', '/apple-touch-icon.png', '/']) out.push(await pic(p));
            return JSON.stringify(out); })()`);
          check('another website open in the same browser gets nothing from the phone remote when it asks blind or for a picture, and gets the same nothing for the page, the Home screen\'s five, the deck and addresses that do not exist: it cannot tell them apart',
            there >= 0 && blind === J(new Array(13).fill('nothing')), there < 0 ? 'the other site\'s page did not open' : blind);
        } finally { site.close(); if (site.closeAllConnections) site.closeAllConnections(); }
        try { ws.close(); } catch { }
        ws = null;
      }
      eng.req.destroy(); eng = null;
      await stopServer(server);
      fs.writeFileSync(stateFile, smallDeck);      // the small deck again, for what follows
    }

    // ---- 19. a copy of TalkMix that lost its "phone" folder still starts ----
    await stopServer(server);
    const bare = path.join(tmp, 'bare');
    fs.mkdirSync(bare);
    fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(bare, 'server.js'));
    server = startServer({}, path.join(bare, 'server.js'));
    const up = (await started) ? await until(async () => (await get('/api/state')).status === 200, 8000) : -1;
    r = up >= 0 ? await patch({ 'phone.on': true }) : { status: 0 };
    await sleep(400);
    s = up >= 0 ? await state() : null;
    check('without the "phone" folder TalkMix still starts; only the phone remote says a file is missing', up >= 0 && r.status === 200 && /file is missing/.test(s.rt.phone.err) && s.rt.phone.url === '' && s.pads.items.length === 4 && !(await portOpen(PPORT)) && !server.gone, up >= 0 ? J(s.rt.phone) : 'it did not start');
    // the same when only the part for the Home screen is gone (phone\home.js): the phone remote does not start half-made
    await stopServer(server);
    fs.mkdirSync(path.join(bare, 'phone'));
    for (const f of ['page.html', 'addr.js']) fs.copyFileSync(path.join(__dirname, '..', 'phone', f), path.join(bare, 'phone', f));
    server = startServer({}, path.join(bare, 'server.js'));
    const up2 = (await started) ? await until(async () => (await get('/api/state')).status === 200, 8000) : -1;
    if (up2 >= 0) await patch({ 'phone.on': true });
    await sleep(500);
    s = up2 >= 0 ? await state() : null;
    check('with the "phone" folder there but its file for the Home screen gone, TalkMix starts and the phone remote says a file is missing, instead of running without an icon', up2 >= 0 && s.phone.on === true && /file is missing/.test(s.rt.phone.err) && s.rt.phone.url === '' && !(await portOpen(PPORT)) && !server.gone, up2 >= 0 ? J(s.rt.phone) : 'it did not start');
  } catch (e) { check('test run', false, e.stack || e.message); }
  if (ws) try { ws.close(); } catch { }
  if (eng) try { eng.req.destroy(); } catch { }
  if (blocker) try { blocker.close(); } catch { }
  await stopServer(server);
  if (edge) util.killBrowsers(tmp);
  setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 600);
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 1200);
})();
