'use strict';
// Checks the phone remote and the "play by name" commands for button tools.
// Nothing real is touched and nothing shows on screen: the server runs on its own two ports
// with a throwaway data folder, the phone server is told to listen on 127.0.0.1 only
// (TALKMIX_PHONE_HOST), "the TalkMix window" is a plain connection made by this test, and
// "the phone" is this test's own requests plus one hidden (headless) browser at 320 px wide.
//   node test\phone-test.js
// TALKMIX_PHONE_SHOT=<file.png> also saves a picture of the phone page.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net'), crypto = require('crypto');
const util = require('./util');
const phoneNet = require('../phone/addr');

const PORT = 38951, PPORT = 38952, LOCK_MS = 1500;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-phone-'));
const data = path.join(tmp, 'data');
const base = `http://127.0.0.1:${PORT}`, pbase = `http://127.0.0.1:${PPORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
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
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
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
const seen = { n: 0, cors: 0, loose: 0 };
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
  }
  return r;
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
// the TalkMix window: the mixer page's connection. Remembers every command it is sent.
function engine() {
  const e = { cmds: [], req: null };
  e.req = http.get(base + '/api/events?role=engine&id=phone-test', res => {
    let buf = '';
    res.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block), dt = /^data: (.*)$/m.exec(block);
        if (ev && ev[1] === 'cmd' && dt) e.cmds.push(JSON.parse(dt[1]));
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

// Settings as a TalkMix from before the phone remote left them: no "phone" at all.
// The names are written straight into the file, so the odd one is not tidied on the way in.
const PADS = [
  { id: 'aa0000000001', name: 'Airhorn', file: 'C:\\talkmix-test-nowhere\\airhorn.wav', color: '#e5484d', vol: 1, hotkey: null },
  { id: 'aa0000000002', name: 'Ba dum tss', file: 'C:\\talkmix-test-nowhere\\badum.wav', color: '#ffc53d', vol: 0.7, hotkey: null },
  { id: 'aa0000000003', name: 'airhorn', file: 'C:\\talkmix-test-nowhere\\second.wav', color: '#3e63dd', vol: 1, hotkey: null },
  { id: 'aa0000000004', name: '<b>Bold</b> & "quoted"', file: 'C:\\talkmix-test-nowhere\\odd.wav', color: '#46a758', vol: 1, hotkey: null },
];
const NO_WINDOW = "TalkMix's window is not open, so nothing was played.";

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
    const old = { v: 1, mic: { vol: 1, muted: false, ns: false }, pads: { send: 0.8, mon: 0.6, items: PADS }, music: { send: 0.5, mon: 0.5, shuffle: false, repeat: false, items: [] } };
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
    check('the page is one document: no outside file, one script, one style, no innerHTML',
      !/\bsrc\s*=|\bhref\s*=|url\(|@import|https?:\/\/|\bstyle\s*=/i.test(page.text) && page.text.split('<script').length === 2 && page.text.split('<style').length === 2 && !/innerHTML|insertAdjacentHTML|document\.write|\beval\(/.test(page.text));
    check('the page with something after a "?" is still the page', (await ph('GET', '/?x=1')).status === 200);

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
      for (const pth of ['/', '/pads', '/cmd', '/pair']) opts.push((await ph('OPTIONS', pth, { headers: h })).status);
    check('every OPTIONS request is refused', opts.every(x => x === 403), opts.join(' '));
    r = await ph('GET', '/pads', { headers: { 'Sec-Fetch-Site': 'cross-site' }, token: hex64() });
    check('a request a browser marks as coming from another site is refused', r.status === 403, String(r.status));

    // ---- 5. nothing of the main server is reachable through it ----
    const micVol = (await state()).mic.vol;
    const outside = [];
    for (const [m, pth, body] of [['GET', '/api/state'], ['POST', '/api/patch', { set: { 'mic.vol': 0.11 } }], ['POST', '/api/upload?kind=pads&name=x.wav', { a: 1 }], ['GET', '/api/file?id=' + PADS[0].id], ['POST', '/api/cmd', { type: 'stopAll' }],
      ['GET', '/api/events'], ['GET', '/api/events?role=engine&id=x'], ['GET', '/api/tap?app=firefox'], ['POST', '/api/phone/remove', { id: 'x' }], ['POST', '/api/phone/new-code', {}], ['POST', '/api/show', {}],
      ['GET', '/../server.js'], ['GET', '/..%2fserver.js'], ['GET', '/%2e%2e/server.js'], ['GET', '/x/../pads'], ['GET', '/pads/..'], ['GET', '/..\\server.js'], ['GET', '//pads'], ['GET', '/pads/'], ['GET', '/PADS'],
      ['GET', '/index.html'], ['GET', '/app.js'], ['GET', '/phone/page.html'], ['GET', '/page.html'], ['GET', '/favicon.ico'], ['GET', '/cmd'], ['GET', '/pair'], ['POST', '/', {}], ['POST', '/pads', {}], ['PUT', '/', {}], ['DELETE', '/pads'], ['HEAD', '/']])
      outside.push([m + ' ' + pth, (await ph(m, pth, { body, token: undefined })).status]);
    const leak = outside.filter(x => x[1] !== 404);
    s = await state();
    check('/api/state, /api/patch, /api/upload, /api/file, /api/cmd, /api/events, ".." paths and the rest are not served (' + outside.length + ' tries, all 404)', leak.length === 0 && s.mic.vol === micVol && s.rt.engines === 1 && s.pads.items.length === 4, J(leak));

    // ---- 6. no token, no entry ----
    const noTok = [];
    for (const t of [undefined, hex64(), 'abc', hex64().toUpperCase(), hex64() + '00', s.rt.phone.code]) {
      noTok.push((await ph('GET', '/pads', { token: t })).status);
      noTok.push((await ph('POST', '/cmd', { token: t, body: { type: 'stopAll' } })).status);
      noTok.push((await ph('POST', '/unpair', { token: t, body: {} })).status);
    }
    sent = eng.cmds.length; await sleep(150);
    check('/pads, /cmd and /unpair without a token or with a wrong one are refused', noTok.every(x => x === 401) && eng.cmds.length === sent, noTok.join(' '));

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
    for (const k of socks) k.destroy();
    await until(() => socks.every(k => k.gone), 2000); await sleep(200);
    const freed = await ph('GET', '/');
    check('one device can hold 8 connections and no more, and another device is still served meanwhile', cut === 4 && other === 200 && same.status === 0 && freed.status === 200, cut + ' of 12 cut, another device ' + other + ', the same device ' + (same.status || same.error) + ', afterwards ' + freed.status);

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

    // ---- 14. the phone page itself, in a hidden browser 320 px wide ----
    const exe = findEdge();
    if (!exe) check('the phone page in a hidden browser', false, 'no Edge or Brave found on this PC');
    else {
      const profile = path.join(tmp, 'profile');
      edge = true;
      spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--mute-audio', '--no-first-run', '--no-default-browser-check', '--window-size=320,640', 'about:blank'], { stdio: 'ignore' }).on('error', () => { });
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
      ws = new WebSocket(wsUrl);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('could not reach the hidden browser')); });
      let seq = 0; const waiters = new Map(), violations = [];
      ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
        else if (m.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(m.params.entry.text)) violations.push(m.params.entry.text);
      };
      const cdp = (method, params) => new Promise(res => { const id = ++seq; waiters.set(id, res); ws.send(J({ id, method, params })); });
      const ev = async expr => { const m = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (!m.result || m.result.exceptionDetails) throw new Error('page: ' + J(m.result ? m.result.exceptionDetails.exception : m.error)); return m.result.result.value; };
      const tap = expr => { setMark(); return ev(expr); };      // a press on the phone page whose command is then looked for
      const evUntil = (expr, t) => until(async () => { try { return await ev(expr); } catch { return false; } }, t);
      const shot = async name => { const f = process.env.TALKMIX_PHONE_SHOT; if (!f) return; const pic = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f.replace(/\.png$/i, '') + '-' + name + '.png', Buffer.from(pic.result.data, 'base64')); };
      await cdp('Log.enable'); await cdp('Page.enable');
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
      await sleep(300);
      const still = (await state()).phone.devices.length;
      await ev(`document.getElementById('forget').click(); 1`);
      const ms2 = await evUntil(`!document.getElementById('pair').hidden`, 4000);
      check('phone page: typing the code pairs; "Remove this phone" asks twice, then unpairs', ms >= 0 && n3 === 3 && asked === 'Tap again to remove this phone' && still === 3 && ms2 >= 0 && (await state()).phone.devices.length === 2 && await ev(`localStorage.getItem('talkmix.phone.token') === null`), J([ms, n3, asked, still, ms2]));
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
