'use strict';
// Checks who may ask the server for what: TalkMix's own window, a program on this PC, a browser
// add-on, and a web page.
// Nothing real is touched, nothing shows on screen and nothing makes a sound: the server runs on its
// own two ports (38971, and 38972 for the phone remote on 127.0.0.1 only) with a throwaway data folder
// and the FAKE helper (test/fake-tmhelper.js), so no hotkey is really registered, no program is really
// captured and the Windows microphone is a JSON file. "The window", "the add-on" and "a web page" are
// plain requests made by this test, with the marks a browser would put on them.
//   node test\gate-test.js                      checks ..\server.js
//   node test\gate-test.js <path\to\server.js>  checks another copy (it is only read and run)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net'), crypto = require('crypto');
const util = require('./util');

const SERVER = path.resolve(process.argv[2] || process.env.TALKMIX_TEST_SERVER || path.join(__dirname, '..', 'server.js'));
const PORT = 38971, PPORT = 38972, SPARE = 38989;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-gate-'));
const data = path.join(tmp, 'data'), fakeDir = path.join(tmp, 'fake');
const WIN = path.join(fakeDir, 'windows.json'), LOG = path.join(fakeDir, 'calls.log');
const FAKE = path.join(__dirname, 'fake-tmhelper.js');
const base = `http://127.0.0.1:${PORT}`;
const CABLE_IN = 'CABLE Input (TalkMix test fake)', CABLE = 'CABLE Output (TalkMix test fake)', DESK = 'Desk Mic (TalkMix test fake)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await sleep(40); } return -1; };
const J = x => JSON.stringify(x);
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + String(detail).slice(0, 300) + ']' : '')); };

// ---- requests ----
// One request. A reply that is a stream (events, program sound) never ends by itself: it is read for a
// moment and then dropped. status 0 = no reply came within "wait" ms (the request is dropped then, too).
function request(method, p, opt) {
  opt = opt || {};
  return new Promise(resolve => {
    let done = false, timer = null;
    const finish = r => { if (done) return; done = true; clearTimeout(timer); try { q.destroy(); } catch { } resolve(r); };
    const q = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: Object.assign({}, opt.headers), agent: false }, res => {
      const chunks = [];
      const out = () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { } finish({ status: res.statusCode, headers: res.headers, text, json }); };
      res.on('data', c => chunks.push(c)); res.on('end', out); res.on('error', out);
      if (/event-stream|octet-stream/.test(res.headers['content-type'] || '')) { clearTimeout(timer); timer = setTimeout(out, 300); }
    });
    q.on('error', () => finish({ status: 0, headers: {}, text: '', json: null }));
    timer = setTimeout(() => finish({ status: 0, headers: {}, text: '', json: null }), opt.wait || 4000);
    q.end(opt.body);
  });
}
const JSON_HEAD = { 'Content-Type': 'application/json' };
const get = (p, headers, wait) => request('GET', p, { headers, wait });
const post = (p, obj, headers) => request('POST', p, { body: typeof obj === 'string' ? obj : J(obj || {}), headers: Object.assign({}, JSON_HEAD, headers) });
const state = async () => (await get('/api/state')).json;       // as a program on this PC sees it: everything
const patch = set => post('/api/patch', { set });

// ---- who is asking: the marks a browser puts on a request ----
const EXT = { Origin: 'moz-extension://11111111-2222-3333-4444-555555555555' };
// Firefox, on what an add-on GETs from an address it was given access to: no Origin, "same-origin", no Referer
const EXT_GET = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
// Edge and Chrome, on what an add-on asks for
const EXT_CHROMIUM = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
// TalkMix's own page. Its requests also carry the page's cookie: that is added below, once the test has opened
// the page the way a browser does and was handed the cookie.
const PAGE_GET = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Referer: base + '/' };
const PAGE_POST = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Referer: base + '/', Origin: base };
const PAGE_IMG = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image', Referer: base + '/' };      // a file the page loads for itself
// An add-on that has access to this address and names TalkMix's page as where its request comes from (one
// option of fetch): everything the page's own request has, except the cookie.
const FORGED = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Referer: base + '/' };
// a frame, inside a page of that site
const frame = site => ({ 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' });
// a link on some other website that was clicked: TalkMix's page opens in a tab of its own
const LINK = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-User': '?1', Referer: 'https://evil.example/' };
// the address typed into a browser by hand
const TYPED = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-User': '?1' };
// a tag on some other website: no Origin, but marked as coming from elsewhere
const tag = (dest, site) => ({ 'Sec-Fetch-Site': site || 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': dest, Referer: 'https://evil.example/' });

// ---- stand-ins ----
// The TalkMix window: the mixer page's connection. Remembers the key it is told, and every command.
function mixer(id) {
  const m = { key: '', keys: 0, cmds: [], notes: [], states: 0, text: '', status: 0, ended: false, req: null };
  m.req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events?role=engine&id=' + id, agent: false }, res => {
    m.status = res.statusCode;
    let buf = '';
    res.on('data', d => {
      buf += d; m.text += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block), dt = /^data: (.*)$/m.exec(block);
        if (!ev || !dt) continue;
        if (ev[1] === 'key') { m.key = JSON.parse(dt[1]).key; m.keys++; }
        if (ev[1] === 'state') m.states++;
        if (ev[1] === 'cmd') m.cmds.push(JSON.parse(dt[1]));
        if (ev[1] === 'note') m.notes.push(JSON.parse(dt[1]));
      }
    });
    res.on('end', () => { m.ended = true; }); res.on('error', () => { m.ended = true; });
  });
  m.req.on('error', () => { m.ended = true; });
  return m;
}
const keyHead = m => (m.key ? { 'X-TalkMix-Key': m.key } : {});
// the fake "Windows" and what the fake helper was asked to do
const windows = () => { for (let i = 0; ; i++) { try { return JSON.parse(fs.readFileSync(WIN, 'utf8')); } catch (e) { if (i > 20) throw e; } } };
const onCable = () => { const d = windows().defaults; return d[0] === 'cable' && d[2] === 'cable'; };
const calls = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const tapCalls = () => calls().filter(l => /^tap /.test(l));
// asks for a program's sound and says what happened: 'refused' (403), 'started' (the helper was started for
// that program) or 'nothing'. The fake helper sends no sound, so a capture that starts gives no reply at all.
async function askTap(app, headers) {
  const before = tapCalls().length;
  const q = request('GET', '/api/tap' + (app === null ? '' : '?app=' + encodeURIComponent(app)), { headers, wait: 1500 });
  const r = await Promise.race([q, (async () => { await until(() => tapCalls().length > before, 1400); return null; })()]);
  if (r && r.status === 403) return 'refused';
  const started = tapCalls().slice(before);
  await q;                                                   // the request is dropped: the server ends that helper
  return started.length ? 'started ' + started.map(l => l.slice(4)).join('+') : r && r.status ? 'status ' + r.status : 'nothing';
}
// what TalkMix's add-on makes of the state: the same sums as firefox-addon/background.js (the badge) and popup.js
const badge = s => (s.tap.on && s.tap.app === 'firefox' ? (s.rt.engines > 0 && s.rt.send && s.rt.tap === 'attached' ? 'ON' : '!') : '');
const popup = s => {
  const mine = s.tap.app === 'firefox', open = s.rt.engines > 0;
  const note = !open ? 'window closed' : !s.rt.send ? 'not sending yet' : s.tap.on && !mine ? 'set to send ' + s.tap.app : s.tap.on && s.rt.tap === 'attached' ? 'going out'
    : s.tap.on && s.rt.tap === 'error' ? 'could not capture' : s.tap.on ? 'connecting' : '';
  return J({ badge: badge(s), on: s.tap.on && mine, vol: Math.round(s.tap.send * 100), note, openRow: !open, padSec: open && s.pads.items.length > 0, pads: s.pads.items.map(p => [p.id, p.name, p.color]) });
};

const PADS = [
  { id: 'aa0000000001', name: 'Airhorn', file: 'C:\\talkmix-test-nowhere\\airhorn.wav', color: '#e5484d', vol: 1, hotkey: { mods: 0, vk: 69, label: 'E' } },             // a plain letter, as an older TalkMix could have saved it
  { id: 'aa0000000002', name: 'Ba dum tss', file: 'C:\\talkmix-test-nowhere\\badum.wav', color: '#ffc53d', vol: 0.7, hotkey: { mods: 2, vk: 69, label: 'Ctrl+E' } },
  { id: 'aa0000000003', name: 'Spare', file: 'C:\\talkmix-test-nowhere\\spare.wav', color: '#3e63dd', vol: 1, hotkey: null },
  { id: 'aa0000000004', name: 'Less', file: 'C:\\talkmix-test-nowhere\\less.wav', color: '#46a758', vol: 1, hotkey: { mods: 0, vk: 226, label: '<' } },                // the extra key beside the left Shift on many European keyboards, alone
  { id: 'aa0000000005', name: 'Break', file: 'C:\\talkmix-test-nowhere\\break.wav', color: '#12a594', vol: 1, hotkey: { mods: 2, vk: 3, label: 'Ctrl+Cancel' } },     // Ctrl+Pause: a keyboard key, not a mouse button
  { id: 'aa0000000006', name: 'Scroll', file: 'C:\\talkmix-test-nowhere\\scroll.wav', color: '#8e4ec6', vol: 1, hotkey: { mods: 0, vk: 145, label: 'ScrollLock' } },
];
const SONG = { id: 'bb0000000001', name: 'Song', file: 'C:\\talkmix-test-nowhere\\song.mp3' };
const SEED = {
  v: 1, devices: { mic: { id: 'mic-id-1', label: DESK }, send: { id: 'send-id-1', label: CABLE_IN }, mon: null, autoMic: true },
  pads: { send: 0.8, mon: 0.6, items: PADS }, music: { send: 0.5, mon: 0.5, shuffle: false, repeat: false, items: [SONG] },
  hotkeys: { stopAll: { mods: 0, vk: 32, label: 'Space' } },
  phone: { on: false, addr: '', net: null, devices: [{ id: 'cc0000000001', name: 'Secret Phone', hash: crypto.createHash('sha256').update('x').digest('hex'), added: 1700000000000, used: 0 }] },
};
// words that must never reach an add-on: a file path, device names and ids, the phone remote's address, a phone's name
const PRIVATE = /nowhere|\.wav|\.mp3|Desk Mic|CABLE|mic-id|send-id|Secret Phone|cc0000000001|127\.0\.0\.1|hotkey|"file"|"devices"|"phone"|"missing"|"music"/;

// The server has a last resort: an error nobody dealt with is written down ("uncaught ...") and the server goes on.
// caught() = how many times that happened so far. handles() = how many files, connections and the like Windows says
// the server holds open right now (read from Windows' list of processes; the server is not asked anything).
let serverSaid = '';
const caught = () => (serverSaid.match(/^uncaught/gm) || []).length;
const handles = pid => { try { return +execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).HandleCount`], { windowsHide: true }).toString().trim(); } catch { return -1; } };
// a request for a sound file whose asker hangs up as soon as it is sent (a song that is skipped at once)
const dropped = (p, more) => new Promise(res => {
  const k = net.connect(PORT, '127.0.0.1');
  k.on('error', () => { }); k.on('close', res);
  k.on('connect', () => k.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\n${more || ''}\r\n`, () => k.destroy()));
});

(async () => {
  let server = null, win = null;
  const open = [];                       // connections this test holds open, to be dropped at the end
  try {
    console.log('     server under test: ' + SERVER);
    if (await util.listening(PORT) || await util.listening(PPORT)) { console.log(`Port ${PORT} or ${PPORT} is in use. Close what uses it, then run this again.`); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } process.exit(1); }
    // the fake helper must be the one that runs: this test asks for hotkeys and captures that must never become real
    if (!/process\.env\.TALKMIX_HELPER/.test(fs.readFileSync(SERVER, 'utf8'))) throw new Error('this server.js cannot be told to use the fake helper');
    fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(fakeDir, { recursive: true });
    fs.writeFileSync(path.join(data, 'state.json'), J(SEED));
    fs.writeFileSync(WIN, J({ defaults: ['desk', 'desk', 'desk'], devices: [{ id: 'desk', name: DESK }, { id: 'cable', name: CABLE }] }));
    const env = Object.assign({}, process.env, { TALKMIX_PORT: String(PORT), TALKMIX_DATA: data, TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_KEEP_ALIVE: '1',
      TALKMIX_HELPER: FAKE, TALKMIX_FAKE_DIR: fakeDir, TALKMIX_DEFMIC_CHECK_MS: '300', TALKMIX_HELPER_WAIT_MS: '1500',
      TALKMIX_PHONE_HOST: '127.0.0.1', TALKMIX_PHONE_PORT: String(PPORT), APPDATA: tmp });      // APPDATA: no other program's files are in reach
    delete env.TALKMIX_NO_DEFMIC; delete env.TALKMIX_PHONE_NETS;
    server = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });      // what the server says when something goes wrong inside it is read too (see caught)
    server.gone = false; server.on('exit', () => { server.gone = true; });
    server.stderr.on('data', d => { if (serverSaid.length < 4e6) serverSaid += d; });
    if (!(await util.ownPort(server, PORT))) throw new Error(util.portBusy(PORT));
    if (await until(async () => (await get('/api/state', null, 500)).status === 200, 8000) < 0) throw new Error('the test server did not start');

    let s = await state(), r, st;

    // ================= hotkeys (1): a settings file with keys the rule refuses =================
    check('hotkeys: a plain typing key left in the settings file is dropped at start, Ctrl+E is kept',
      s.pads.items[0].hotkey === null && s.hotkeys.stopAll === null && J(s.pads.items[1].hotkey) === J(PADS[1].hotkey), J([s.pads.items[0].hotkey, s.hotkeys.stopAll, s.pads.items[1].hotkey]));

    // ================= the add-on while TalkMix's window is closed =================
    r = await get('/api/state', EXT);
    check('add-on, window closed: it is told so, and "Open TalkMix" answers', r.status === 200 && !!r.json && popup(r.json) === popup(s) && /window closed/.test(popup(r.json)) &&
      (st = await post('/api/show', {}, EXT)).status === 200 && st.text === '{"ok":true,"engines":0}', r.status + ' ' + (st && st.text));

    check('hotkeys: from a settings file edited by hand the < key alone is dropped too, Ctrl+Pause and Scroll Lock are kept, and the window is told how many were taken out',
      s.pads.items.length === PADS.length && s.pads.items[3].hotkey === null && J(s.pads.items[4].hotkey) === J(PADS[4].hotkey) && J(s.pads.items[5].hotkey) === J(PADS[5].hotkey) && s.rt.keysDropped === 3,
      J([s.pads.items[3] && s.pads.items[3].hotkey, s.pads.items[4] && s.pads.items[4].hotkey, s.pads.items[5] && s.pads.items[5].hotkey]) + ', taken out: ' + s.rt.keysDropped);

    // ================= the page's cookie =================
    // the page is opened the way a browser opens it (the address typed by hand): that is when the cookie is handed out
    r = await get('/', TYPED);
    const setCookie = String((r.headers['set-cookie'] || [])[0] || ''), cookie = setCookie.split(';')[0].trim(), cookieValue = cookie.split('=')[1] || 'no cookie was handed out';
    if (cookie) for (const h of [PAGE_GET, PAGE_POST, PAGE_IMG]) h.Cookie = cookie;
    const handed = [];
    for (const [p, h] of [['/', EXT_GET], ['/', FORGED], ['/', EXT_CHROMIUM], ['/', {}], ['/', frame('same-origin')], ['/', frame('cross-site')], ['/index.html', EXT], ['/app.js', TYPED], ['/api/state', TYPED], ['/api/state', PAGE_GET]]) handed.push((await get(p, h)).headers['set-cookie'] ? 'cookie' : 'none');
    const capitals = await get('/INDEX.HTML', TYPED);      // Windows finds the file under this name too: then it is the page, and needs its cookie
    st = await get('/', LINK);
    check('the page\'s cookie: handed out when the page is opened in a browser and at no other time, hidden from code, not sent from a frame on another site, and not in the state',
      r.status === 200 && new RegExp('^talkmix_' + PORT + '=[0-9a-f]{48}$').test(cookie) && /;\s*HttpOnly/i.test(setCookie) && /;\s*SameSite=Strict/i.test(setCookie) && !/Domain=/i.test(setCookie) &&
      handed.every(x => x === 'none') && String((st.headers['set-cookie'] || [])[0]).split(';')[0] === cookie && (capitals.status !== 200 || String((capitals.headers['set-cookie'] || [])[0]).split(';')[0] === cookie) && !(await get('/api/state')).text.includes(cookieValue),
      (cookie ? 'handed out' : 'no cookie') + ' | to others: ' + handed.join(' '));

    // ================= an add-on that says it is TalkMix's page (no window is connected right now) =================
    r = await get('/api/state', FORGED);
    const cutDown = j => !!j && J(Object.keys(j).sort()) === '["pads","rt","tap"]';
    const forged = [];
    for (const p of ['/api/events', '/api/events?role=engine&id=x', '/api/file?id=' + PADS[0].id, '/api/file?id=' + SONG.id, '/api/tap?app=firefox']) { st = await get(p, FORGED, 700); forged.push(st.status + (/event: key|event: state/.test(st.text) ? ' AND WAS ANSWERED' : '')); }
    const wrong = await get('/api/state', Object.assign({}, EXT_GET, { Cookie: 'talkmix_' + PORT + '=' + 'a'.repeat(48) }));
    const framed = await get('/api/state', frame('same-origin'));
    const far = await get('/api/state', Object.assign({}, tag('script'), { Cookie: cookie }));
    st = await post('/api/patch', { set: { 'mic.muted': true } }, FORGED);
    s = await state();
    check('an add-on that names TalkMix\'s page as where its request comes from is still an add-on: cut-down state, no news, no files, and it cannot take the mixer\'s place',
      r.status === 200 && cutDown(r.json) && !PRIVATE.test(r.text) && forged.every(x => x === '403') && wrong.status === 200 && cutDown(wrong.json) && framed.status === 200 && cutDown(framed.json) && far.status === 403 &&
      st.status === 403 && s.rt.engines === 0 && s.mic.muted === false,
      'state: ' + (r.json ? Object.keys(r.json).sort().join() : r.status) + ' | ' + forged.join(' ') + ' | wrong cookie: ' + (wrong.json ? Object.keys(wrong.json).length + ' fields' : wrong.status) + ' | in a frame: ' + (framed.json ? Object.keys(framed.json).length + ' fields' : framed.status) + ' | cookie from another site: ' + far.status + ' | change: ' + st.status);
    // ... and the real page does not need to say where it comes from: a browser that sends no Referer still works
    const bare = Object.assign({}, EXT_GET, { Cookie: cookie });
    r = await get('/api/state', bare);
    const noRef = [(await get('/api/events', bare, 700)).status, (await get('/api/file?id=nope', bare)).status, (await get('/api/state', Object.assign({}, frame('same-origin'), { 'Sec-Fetch-Dest': 'document' }))).status];
    check('TalkMix\'s own page is known by its cookie, also in a browser that sends no Referer', !!cookie && r.status === 200 && !!r.json && r.json.app === 'talkmix' && !!r.json.devices && J(noRef) === '[200,404,200]', r.status + ' ' + (r.json ? Object.keys(r.json).length + ' fields' : '') + ' | ' + noRef.join(' '));

    // ================= the window's key =================
    win = mixer('gate-test'); open.push(win.req);
    await until(() => win.states > 0, 3000);
    s = await state();
    check('the window: the mixer connection is told a key, and nobody who reads the state is', s.rt.engines === 1 && /^[0-9a-f]{48}$/.test(win.key) && win.keys === 1 && !J(s).includes(win.key) && !(await get('/api/state', EXT)).text.includes(win.key), 'key: ' + (win.key ? win.key.length + ' characters' : 'none'));

    // ================= made-up device reports (the Windows default microphone) =================
    const made = { mic: DESK, send: CABLE_IN };
    r = await post('/api/status', made);
    await sleep(900);
    s = await state();
    check('device report from a program without the window\'s key: refused, and the Windows microphone is left alone', r.status === 403 && s.rt.send === '' && !onCable() && !calls().some(l => /^hold/.test(l)), r.status + ', sending to "' + s.rt.send + '", fake Windows: ' + windows().defaults.join());
    r = await post('/api/status', made, { 'X-TalkMix-Key': crypto.randomBytes(24).toString('hex') });
    st = await post('/api/fix-mic', {});
    check('a wrong key, and "Fix it" without the key: refused', r.status === 403 && st.status === 403, r.status + ' ' + st.status);
    r = await post('/api/status', made, EXT); st = await post('/api/fix-mic', {}, EXT);
    check('device report and "Fix it" from an add-on: refused', r.status === 403 && st.status === 403, r.status + ' ' + st.status);
    r = await post('/api/status', made, keyHead(win));
    let ms = await until(async () => onCable() && (await state()).rt.defmic === CABLE, 5000);
    s = await state();
    check('the window\'s own device report still works (the fake cable becomes the fake default microphone)', r.status === 200 && r.text === '{"ok":true}' && ms >= 0 && s.rt.send === CABLE_IN && s.rt.mic === DESK, r.status + ', ' + ms + ' ms');
    r = await post('/api/fix-mic', {}, keyHead(win));
    check('the window\'s own "Fix it" still works', r.status === 200 && !!r.json && r.json.ok === true && r.json.wanted === true, r.text);

    // ================= what is playing (told to paired phones only): the window's report =================
    // POST /api/now says which song is loaded, whether it is paused and where it is. Only the mixer window may send
    // it, with the key it was told. (What a phone then sees of it, and that a refused report changes nothing there,
    // is checked in test/phone-test.js.)
    const playing = { id: SONG.id, paused: false, pos: 3, dur: 60 }, wk = keyHead(win);
    await sleep(500);                                      // the news of "Fix it" above has reached the stand-in window by now
    const newsWas = win.states, fieldsWas = Object.keys(await state()).sort().join();
    const nowNo = [];
    for (const [who, h] of [['a program on this PC without the key', {}], ['a wrong key', { 'X-TalkMix-Key': crypto.randomBytes(24).toString('hex') }],
      ['TalkMix\'s own page without the key', PAGE_POST], ['an add-on', EXT], ['an add-on with the key', Object.assign({}, EXT, wk)], ['an add-on marked the way Firefox marks a GET, with the key', Object.assign({}, EXT_GET, wk)],
      ['an add-on in Edge or Chrome, with the key', Object.assign({}, EXT_CHROMIUM, wk)], ['an add-on that names TalkMix\'s page, with the key', Object.assign({}, FORGED, wk)],
      ['a web page, with the key', Object.assign({ Origin: 'https://evil.example' }, wk)], ['a web page without an Origin, with the key', Object.assign({}, tag('empty'), wk)], ['a page of a neighbouring site, with the key', Object.assign({}, tag('empty', 'same-site'), wk)],
      ['a frame on another site, with the key', Object.assign({}, frame('cross-site'), wk)], ['a wrong Host name, with the key', Object.assign({ Host: 'evil.example:' + PORT }, wk)]]) { const x = await post('/api/now', playing, h); if (x.status !== 403) nowNo.push(who + ': ' + x.status); }
    const nowYes = [await post('/api/now', playing, wk), await post('/api/now', Object.assign({ name: 'A name', file: 'C:\\somewhere\\song.mp3' }, playing), Object.assign({}, PAGE_POST, wk)), await post('/api/now', { id: 'not-a-song', paused: true, pos: -1, dur: 'x' }, wk)];
    const nowBad = [await post('/api/now', { id: SONG.id, paused: 'no', pos: 3, dur: 60 }, wk), await post('/api/now', {}, wk), await post('/api/now', '[1]', wk), await post('/api/now', '{"id":', wk)];
    const nowGet = [(await get('/api/now', wk)).status, (await get('/api/now', Object.assign({}, PAGE_GET, wk))).status, (await get('/api/now', EXT)).status];
    await sleep(300);
    r = await get('/api/state'); st = await get('/api/state', EXT);
    const nowTrace = /"pos"|"dur"|nowPlay|"now"|A name|somewhere/;
    check('what is playing: only the mixer window may report it, with its key (' + 13 + ' others are refused, an add-on and a web page even with the key); it is in no state that is given out, and no news is sent for it',
      nowNo.length === 0 && nowYes.every(x => x.status === 200 && x.text === '{"ok":true}') && nowBad.every(x => x.status === 400) && J(nowGet) === '[404,404,403]' && win.states === newsWas &&
      r.status === 200 && Object.keys(r.json).sort().join() === fieldsWas && !nowTrace.test(r.text) && st.status === 200 && !nowTrace.test(st.text),
      nowNo.join(' | ') || 'the window: ' + nowYes.map(x => x.status).join(' ') + ', not a report: ' + nowBad.map(x => x.status).join(' ') + ', as a GET: ' + nowGet.join(' ') + ', news: ' + (win.states - newsWas));

    // the phone remote on (127.0.0.1 only), so that there is an address, a code and a phone to keep from add-ons
    await patch({ 'phone.on': true });
    await until(async () => !!(await state()).rt.phone.url, 4000);
    s = await state();
    const code = s.rt.phone.code;
    if (!/^\d{6}$/.test(code)) throw new Error('the phone remote did not start: ' + J(s.rt.phone));

    // ================= what TalkMix's own add-on does: every request it makes is answered =================
    r = await get('/api/state', EXT);
    let e = r.json || {};
    check('add-on: GET /api/state gives every field the add-on reads, with the same values',
      r.status === 200 && /^application\/json/.test(r.headers['content-type']) && r.headers['access-control-allow-origin'] === EXT.Origin && r.headers['cache-control'] === 'no-store' &&
      !!e.tap && e.tap.on === s.tap.on && e.tap.app === s.tap.app && e.tap.send === s.tap.send && !!e.rt && e.rt.engines === 1 && !!e.rt.send === !!s.rt.send && e.rt.tap === s.rt.tap &&
      J(e.pads.items.map(p => [p.id, p.name, p.color])) === J(PADS.map(p => [p.id, p.name, p.color])), r.status + ' ' + r.text.slice(0, 120));
    check('add-on: what its popup and badge show is the same as from the full state', !!e.tap && popup(e) === popup(s) && badge(e) === '', e.tap ? popup(e) : 'no answer');
    r = await request('OPTIONS', '/api/patch', { headers: Object.assign({ 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }, EXT) });
    check('add-on: the browser\'s question before a POST is answered', r.status === 204 && r.headers['access-control-allow-origin'] === EXT.Origin && r.headers['access-control-allow-headers'] === 'content-type' && r.headers.vary === 'Origin', r.status + ' ' + J(r.headers));
    r = await post('/api/patch', { set: { 'tap.app': 'firefox', 'tap.on': true } }, EXT);
    s = await state();
    check('add-on: switch "send Firefox sound" on', r.status === 200 && r.text === '{"ok":true}' && r.headers['access-control-allow-origin'] === EXT.Origin && s.tap.on === true && s.tap.app === 'firefox', r.status + ' ' + r.text);
    await until(() => win.notes.length > 0, 1500);
    check('add-on: when one switches Firefox sound on, TalkMix\'s window is told, so that it can say so', win.notes.length === 1 && typeof win.notes[0].text === 'string' && /add-on/.test(win.notes[0].text) && /Firefox/.test(win.notes[0].text), J(win.notes));
    e = (await get('/api/state', EXT)).json || {};
    check('add-on: switched on, popup and badge are the same as from the full state', !!e.tap && popup(e) === popup(s) && badge(e) === '!' && /connecting/.test(popup(e)), e.tap ? popup(e) : 'no answer');
    r = await post('/api/patch', { set: { 'tap.send': 0.35 } }, EXT);
    s = await state();
    check('add-on: the "They hear" slider', r.status === 200 && r.text === '{"ok":true}' && s.tap.send === 0.35 && (await post('/api/patch', { set: { 'tap.send': 1.5 } }, EXT)).status === 200 && (await post('/api/patch', { set: { 'tap.send': 0 } }, EXT)).status === 200 &&
      (await post('/api/patch', { set: { 'tap.send': 9 } }, EXT)).status === 400 && (await post('/api/patch', { set: { 'tap.send': 0.35 } }, EXT)).status === 200, r.status + ' ' + r.text);
    r = await post('/api/patch', { set: { 'tap.on': false } }, EXT);
    s = await state();
    check('add-on: switch it off again', r.status === 200 && r.text === '{"ok":true}' && s.tap.on === false && s.tap.send === 0.35, r.status + ' ' + r.text);
    let n = win.cmds.length;
    r = await post('/api/cmd', { type: 'play', id: PADS[0].id }, EXT);
    await until(() => win.cmds.length > n, 2000);
    check('add-on: a pad button', r.status === 200 && r.text === '{"ok":true,"engines":1}' && J(win.cmds[n]) === J({ type: 'play', id: PADS[0].id }) && (await post('/api/cmd', { type: 'play', id: 'nope' }, EXT)).status === 404, r.status + ' ' + r.text + ' ' + J(win.cmds[n]));
    n = win.cmds.length;
    r = await post('/api/cmd', { type: 'stopAll' }, EXT);
    await until(() => win.cmds.length > n, 2000);
    check('add-on: "Stop all"', r.status === 200 && r.text === '{"ok":true,"engines":1}' && J(win.cmds[n]) === J({ type: 'stopAll' }), r.status + ' ' + r.text);
    r = await post('/api/show', {}, EXT);
    check('add-on: "Open TalkMix"', r.status === 200 && r.text === '{"ok":true,"engines":1}', r.status + ' ' + r.text);
    r = await get('/api/state', EXT_GET);
    check('add-on: the same question the way Firefox really sends it (no Origin, marked "same-origin") is answered too', r.status === 200 && !!r.json && !!r.json.tap && popup(r.json) === popup(await state()), r.status + ' ' + r.text.slice(0, 80));

    // ================= an add-on gets that list and nothing else =================
    s = await state();
    r = await get('/api/state', EXT);
    const shape = j => !!j && J(Object.keys(j).sort()) === '["pads","rt","tap"]' && J(Object.keys(j.tap).sort()) === '["app","on","send"]' && J(Object.keys(j.rt).sort()) === '["engines","send","tap"]' &&
      J(Object.keys(j.pads)) === '["items"]' && j.pads.items.every(p => J(Object.keys(p).sort()) === '["color","id","name"]');
    check('add-on: the state it is given holds the add-on\'s fields and no others', r.status === 200 && shape(r.json), r.json ? J(Object.keys(r.json)) + ' rt: ' + J(Object.keys(r.json.rt || {})) : r.status);
    check('add-on: no file path, device name, network address, phone or pairing code in it', r.status === 200 && !PRIVATE.test(r.text) && !r.text.includes(code) && typeof (r.json.rt || {}).send === 'string' && r.json.rt.send !== s.rt.send && !!r.json.rt.send,
      (PRIVATE.exec(r.text) || [r.text.includes(code) ? 'the pairing code' : 'clean'])[0]);
    const reads = [];
    for (const p of ['/api/events', '/api/events?role=engine&id=x', '/api/file?id=' + PADS[0].id, '/api/file?id=' + SONG.id, '/api/tap?app=firefox', '/', '/app.js', '/index.html']) reads.push((await get(p, EXT, 700)).status);
    check('add-on: cannot listen for news, take the mixer\'s place, read a sound file, fetch program sound or load the page', reads.every(x => x === 403) && (await state()).rt.engines === 1, reads.join(' '));
    const before = J([(s = await state()).pads, s.music, s.devices, s.mic, s.hotkeys, s.phone]);
    const tries = [
      ['/api/patch', { set: { 'mic.muted': true } }], ['/api/patch', { set: { 'mic.vol': 0.1 } }], ['/api/patch', { set: { 'devices.mic': null } }], ['/api/patch', { set: { 'devices.send': { id: 'x', label: 'y' } } }],
      ['/api/patch', { set: { 'devices.autoMic': false } }], ['/api/patch', { set: { 'hotkeys.stopAll': { mods: 2, vk: 120, label: 'Ctrl+F9' } } }], ['/api/patch', { set: { 'pads.send': 0 } }], ['/api/patch', { set: { 'music.send': 1.5 } }],
      ['/api/patch', { set: { 'phone.on': false } }], ['/api/patch', { set: { 'phone.addr': '' } }], ['/api/patch', { set: { 'tap.send': 0.5, 'mic.vol': 0.1 } }], ['/api/patch', { set: {} }], ['/api/patch', {}],
      ['/api/pad', { id: PADS[0].id, name: 'Renamed by an add-on', hotkey: { mods: 2, vk: 121, label: 'Ctrl+F10' } }],
      ['/api/move', { kind: 'pads', id: PADS[0].id, to: 2 }], ['/api/remove', { kind: 'pads', id: PADS[2].id }], ['/api/remove', { kind: 'music', id: SONG.id }],
      ['/api/phone/new-code', {}], ['/api/phone/remove', { id: 'cc0000000001' }], ['/api/starter', {}],
      ['/api/now', { id: SONG.id, paused: false, pos: 1, dur: 60 }], ['/api/patch', { set: { 'music.shuffle': true } }], ['/api/patch', { set: { 'music.repeat': true } }], ['/api/set', { key: 'music.shuffle', value: true }], ['/set', { key: 'music.shuffle', value: true }], ['/deck', {}],
    ];
    const got = [];
    for (const [p, body] of tries) got.push((await post(p, body, EXT)).status);
    r = await request('POST', '/api/upload?kind=pads&name=FromAddon.wav', { body: Buffer.alloc(2000, 1), headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, EXT) });
    st = await request('OPTIONS', '/api/upload', { headers: Object.assign({ 'Access-Control-Request-Method': 'POST' }, EXT) });
    s = await state();
    check('add-on: cannot add, remove, rename or move sounds, change devices, the microphone, hotkeys or the phone remote (' + (tries.length + 2) + ' tries)',
      got.every(x => x === 403) && r.status === 403 && st.status === 403 && J([s.pads, s.music, s.devices, s.mic, s.hotkeys, s.phone]) === before && s.rt.phone.code === code, got.join(' ') + ' | upload ' + r.status + ', its question ' + st.status);
    const taps = [];
    for (const set of [{ 'tap.on': true }, { 'tap.app': 'discord', 'tap.on': true }, { 'tap.app': 'discord' }, { 'tap.app': 'firefox' }, { 'tap.app': 'firefox', 'tap.on': true, 'tap.send': 1 }, { 'tap.app': 'firefox', 'tap.on': 'yes' }, { 'tap.on': true, 'tap.send': 1 }]) taps.push((await post('/api/patch', { set }, EXT)).status);
    s = await state();
    check('add-on: can only switch on the sound of Firefox, in the one way its switch does; no other program', taps.every(x => x === 403) && s.tap.on === false && s.tap.app === 'firefox' && s.tap.send === 0.35, taps.join(' ') + ' -> ' + J(s.tap));
    await patch({ 'tap.app': 'firefox', 'tap.on': false });
    n = win.cmds.length;
    const cmds = [];
    for (const c of [{ type: 'stopPad', id: PADS[0].id }, { type: 'music', action: 'toggle' }, { type: 'music', action: 'next' }, { type: 'play', name: 'Airhorn' }, { type: 'play', slot: 1 }, { type: 'play', id: 5 }, { type: 'play' }, { type: 'nothing' }, {}, { type: 'music', action: 'play', id: SONG.id }, { type: 'music', action: 'prev' }, { type: 'music', action: 'seek', id: SONG.id, pos: 3 }]) cmds.push((await post('/api/cmd', c, EXT)).status);
    await sleep(200);
    check('add-on: only "play this pad" and "stop all", no other command', cmds.every(x => x === 403) && win.cmds.length === n, cmds.join(' ') + ', ' + (win.cmds.length - n) + ' reached the window');
    // the same, for requests that carry no Origin but are marked by the browser the way an add-on's are
    r = await get('/api/state', EXT_GET); st = await get('/api/state', EXT_CHROMIUM);
    const sneak = [(await get('/api/file?id=' + PADS[0].id, EXT_GET, 700)).status, (await get('/api/events', EXT_GET, 700)).status, (await get('/api/events?role=engine&id=x', EXT_GET, 700)).status,
      (await post('/api/patch', { set: { 'mic.muted': true } }, EXT_GET)).status, (await post('/api/remove', { kind: 'pads', id: PADS[2].id }, EXT_GET)).status, (await post('/api/starter', {}, EXT_GET)).status,
      (await get('/api/file?id=' + PADS[0].id, EXT_CHROMIUM, 700)).status, (await get('/api/events', EXT_CHROMIUM, 700)).status];
    s = await state();
    check('add-on without an Origin on its request (Firefox on a GET; Edge and Chrome): the same short list, the same cut-down state', r.status === 200 && shape(r.json) && !PRIVATE.test(r.text) && st.status === 200 && shape(st.json) && !PRIVATE.test(st.text) &&
      sneak.every(x => x === 403) && s.mic.muted === false && s.pads.items.length === PADS.length, r.status + ' ' + st.status + ' | ' + sneak.join(' '));

    // ================= TalkMix's own page, a program on this PC, the address typed by hand: everything =================
    r = await get('/api/state', PAGE_GET); st = await get('/api/state', TYPED);
    const own = [(await post('/api/patch', { set: { 'mic.vol': 0.9 } }, PAGE_POST)).status, (await get('/api/file?id=nope', PAGE_GET)).status, (await get('/api/events', PAGE_GET, 700)).status,
      (await patch({ 'mic.vol': 1 })).status, (await post('/api/cmd', { type: 'play', slot: 1 })).status, (await post('/api/cmd', { type: 'music', action: 'next' })).status, (await get('/api/state', { Origin: base })).status,
      (await get('/', tag('document', 'none'))).status, (await get('/icon.svg', PAGE_IMG)).status];
    check('TalkMix\'s own page, button tools and the typed address get everything they got before', r.status === 200 && !!r.json && r.json.app === 'talkmix' && !!r.json.devices && r.json.rt.phone.code === code && st.status === 200 && !!st.json && st.json.app === 'talkmix' &&
      typeof st.json.pads.items[0].file === 'string' && J(own) === '[200,404,200,200,200,200,200,200,200]', r.status + ' ' + st.status + ' | ' + own.join(' '));

    // ================= a web page's tags (no Origin, marked "cross-site") =================
    const web = [];
    for (const [p, dest, site] of [['/api/state', 'script'], ['/api/state', 'image'], ['/api/state', 'empty', 'same-site'], ['/api/file?id=' + PADS[0].id, 'audio'], ['/api/file?id=' + SONG.id, 'video'], ['/api/events', 'empty'],
      ['/api/events?role=engine&id=x', 'empty'], ['/api/tap?app=firefox', 'audio'], ['/api/nothing', 'style']]) web.push((await get(p, tag(dest, site), 700)).status);
    r = await get('/api/state', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' });
    st = await post('/api/patch', { set: { 'mic.muted': true } }, { Origin: 'https://evil.example' });
    // "Add the starter sounds" is the page's own: another site's script gets nothing added, with its Origin or with only the browser's mark
    const padsThen = (await state()).pads.items.length;
    const webStarter = [(await post('/api/starter', {}, { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' })).status, (await post('/api/starter', {}, tag('empty'))).status];
    s = await state();
    check('a web page: its picture, sound, script and link tags get nothing from /api/, nor does a frame or a link to it (' + (web.length + 1) + ' tries), and its script cannot add the starter sounds (' + webStarter.length + ' tries)', web.every(x => x === 403) && r.status === 403 && st.status === 403 && s.rt.engines === 1 && s.mic.muted === false &&
      webStarter.every(x => x === 403) && s.pads.items.length === padsThen,
      web.join(' ') + ' | frame ' + r.status + ' | foreign Origin ' + st.status + ' | starter sounds ' + webStarter.join(' '));

    // ================= a web page: TalkMix's page in a frame, TalkMix's files in its tags =================
    const shown = [await get('/', TYPED), await get('/index.html', TYPED), await get('/', LINK), await get('/app.js', PAGE_IMG), await get('/style.css', PAGE_IMG)];
    check('TalkMix\'s page tells the browser never to show it inside a frame', shown.every(x => x.status === 200 && x.headers['x-frame-options'] === 'DENY' && /frame-ancestors 'none'/.test(x.headers['content-security-policy'] || '')),
      shown.map(x => x.status + ' ' + (x.headers['x-frame-options'] || 'no X-Frame-Options') + ' ' + (x.headers['content-security-policy'] || 'no frame-ancestors')).join(' | '));
    const files = [];
    for (const [p, h] of [['/icon.svg', tag('image')], ['/app.js', tag('script')], ['/qr.js', tag('script')], ['/style.css', tag('style')], ['/tap-worklet.js', tag('script')], ['/icon.svg', tag('image', 'same-site')], ['/', frame('cross-site')], ['/index.html', frame('same-site')], ['/', tag('empty')]]) files.push((await get(p, h)).status);
    const ours = [(await get('/', LINK)).status, (await get('/icon.svg', PAGE_IMG)).status, (await get('/app.js', PAGE_IMG)).status, (await get('/app.js', EXT_GET)).status, (await get('/app.js')).status];
    check('a web page gets none of TalkMix\'s files for its own tags or frames (it cannot see that TalkMix is running); a link to TalkMix and the page\'s own files still work', files.every(x => x === 403) && J(ours) === '[200,200,200,200,200]', files.join(' ') + ' | ' + ours.join(' '));
    // a web form in a browser too old to mark where a request comes from: the one thing it could send is a file
    n = (await state()).pads.items.length;
    const forms = [];
    for (const type of ['multipart/form-data; boundary=----x', 'application/x-www-form-urlencoded', 'text/plain', 'TEXT/PLAIN; charset=UTF-8']) forms.push((await request('POST', '/api/upload?kind=pads&name=web.mp3', { body: Buffer.alloc(2000, 1), headers: { 'Content-Type': type, Referer: 'https://evil.example/' } })).status);
    check('uploads: what a web form can send is refused; nothing is added', forms.every(x => x === 415) && (await state()).pads.items.length === n, forms.join(' '));

    // ================= what the phone remote gives without a key: the page and what a phone's Home screen asks for =================
    // What the phone remote gives without a token for a phone's Home screen (the app's name and its icon) is the phone
    // remote's alone. It passes that server's gate: a website and a browser add-on are refused there as well, also as a
    // picture or a manifest inside their own page. TalkMix's main server has no such address, and what is given holds
    // nothing of this PC, the deck, the window's key or the pairing code.
    const phoneGet = (p, headers) => new Promise(resolve => {
      const q = http.request({ host: '127.0.0.1', port: PPORT, method: 'GET', path: p, headers: Object.assign({}, headers), agent: false }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('latin1'), corp: res.headers['cross-origin-resource-policy'] })); });
      q.on('error', () => resolve({ status: 0, text: '' })); q.setTimeout(2000, () => { q.destroy(); resolve({ status: 0, text: '' }); }); q.end();
    });
    const homeBad = [];
    for (const p of ['/app.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']) {
      const plain = await phoneGet(p);
      if (plain.status !== 200 || plain.corp !== 'same-origin' || plain.text.length < 300 || PRIVATE.test(plain.text) || plain.text.includes(code) || plain.text.includes(win.key) || plain.text.includes(cookieValue)) homeBad.push(p + ' as a phone asks for it: ' + plain.status);
      for (const [who, h] of [['a website (its Origin)', { Origin: 'https://evil.example' }], ['a browser add-on (its Origin)', EXT], ['TalkMix\'s own page (its Origin)', { Origin: base }], ['a picture in a web page', tag('image')], ['the manifest of a web page', tag('manifest')],
        ['a page of a neighbouring site', tag('image', 'same-site')], ['a wrong Host name', { Host: 'evil.example:' + PPORT }], ['the main server\'s own name', { Host: '127.0.0.1:' + PORT }]]) { const x = await phoneGet(p, h); if (x.status !== 403) homeBad.push(p + ' for ' + who + ': ' + x.status); }
      const main = await get(p), mainTyped = await get(p, TYPED);
      if (main.status === 200 || mainTyped.status === 200) homeBad.push(p + ' on the main server: ' + main.status + ' ' + mainTyped.status);
    }
    check('the phone remote\'s manifest and icon (given without a token, for a phone\'s Home screen): a website, a browser add-on and TalkMix\'s own page are refused them, also as a picture or a manifest of their page; the main server has no such address; and they hold no path, device, phone, address, code or key', homeBad.length === 0, homeBad.join(' | '));
    // A website cannot use them to find out that TalkMix is here either. To a plain http address on the home network a
    // browser sends no "this comes from another site" mark, so the refusals above do not happen there. What does: every
    // reply of the phone remote (the page, these five, "not found", "not paired", "forbidden") tells the browser not to
    // hand it to another website. So to such a site an address that exists looks like one that does not.
    const corpBad = [];
    for (const [p, h, want] of [['/', {}, 200], ['/icon-192.png', {}, 200], ['/app.webmanifest', {}, 200], ['/nope', {}, 404], ['/icon-256.png', {}, 404], ['/deck', {}, 401], ['/', { Origin: 'https://evil.example' }, 403], ['/icon-192.png', tag('image'), 403]]) {
      const x = await phoneGet(p, h);
      if (x.status !== want || x.corp !== 'same-origin') corpBad.push(p + ' ' + x.status + ' ' + x.corp);
    }
    check('the phone remote: every reply, also "not found", "not paired" and "forbidden", tells the browser not to hand it to another website (Cross-Origin-Resource-Policy: same-origin), so a website cannot tell the Home screen\'s addresses from ones that do not exist', corpBad.length === 0, corpBad.join(' | '));

    // ================= the sound of a program =================
    const t = [];
    t.push(await askTap('firefox', {}));                                   // 0: switched off, no key
    t.push(await askTap('firefox', keyHead(win)));                         // 1: switched off, the window's key
    await patch({ 'tap.app': 'firefox', 'tap.on': true });
    t.push(await askTap('firefox', {}));                                   // 2: on, no key (any program on this PC)
    t.push(await askTap('firefox', { 'X-TalkMix-Key': 'f'.repeat(48) }));  // 3: on, a wrong key
    t.push(await askTap('firefox', PAGE_GET));                             // 4: on, looks like the page but has no key
    t.push(await askTap('discord', keyHead(win)));                         // 5: the key, but another program than the chosen one
    t.push(await askTap('4321', keyHead(win)));                            // 6: ... or a process id
    t.push(await askTap('', keyHead(win)));                                // 7: ... or no name
    t.push(await askTap(null, keyHead(win)));                              // 8
    t.push(await askTap('a/b', keyHead(win)));                             // 9: not a program name at all
    check('program sound, switched off: nobody gets it, not even with the key', t[0] === 'refused' && t[1] === 'refused', t.slice(0, 2).join(' | '));
    check('program sound, switched on: not without the window\'s key', t[2] === 'refused' && t[3] === 'refused' && t[4] === 'refused', t.slice(2, 5).join(' | '));
    check('program sound: only of the program that was chosen, never another one', t.slice(5).every(x => x === 'refused') && !tapCalls().some(l => /discord|4321/.test(l)), t.slice(5).join(' | '));
    // the window itself, for the chosen program: the capture starts, and ends when it is switched off
    n = tapCalls().length;
    let tapGone = false;
    const live = http.get({ host: '127.0.0.1', port: PORT, path: '/api/tap?app=firefox', headers: keyHead(win), agent: false }, res => { res.resume(); res.on('close', () => { tapGone = true; }); });
    live.on('error', () => { tapGone = true; }); live.on('close', () => { tapGone = true; }); open.push(live);
    ms = await until(() => tapCalls().length > n, 3000);
    const startedFor = tapCalls().slice(n).join();
    await patch({ 'tap.on': false });
    const ended = await until(() => tapGone, 3000);
    check('program sound: the window still gets the chosen program\'s, and switching it off ends the capture', ms >= 0 && startedFor === 'tap firefox' && ended >= 0, 'helper asked: "' + startedFor + '", started after ' + ms + ' ms, ended after ' + ended + ' ms');
    await patch({ 'tap.app': '4321', 'tap.on': true });
    st = await askTap('4321', keyHead(win));
    await patch({ 'tap.app': 'firefox', 'tap.on': false });
    check('program sound: a process id as the chosen program still works for the window (the test for the real capture uses one)', st === 'started 4321', st);
    await post('/api/patch', { set: { 'tap.app': 'firefox', 'tap.on': true } }, EXT); await post('/api/patch', { set: { 'tap.app': 'firefox', 'tap.on': true } }, EXT); await sleep(300);
    const notes = win.notes.length;
    await patch({ 'tap.on': false });
    check('the note comes once per switching on by an add-on: not for its slider, for switching off, for the window\'s own switch, or when it is on already', notes === 2, notes + ' notes');

    // ================= hotkeys (2): what a request may set =================
    const padKey = async () => (await state()).pads.items.find(p => p.id === PADS[0].id).hotkey;
    const tryKey = async (mods, vk) => { await post('/api/pad', { id: PADS[0].id, hotkey: null }); await post('/api/pad', { id: PADS[0].id, hotkey: { mods, vk, label: 'test' } }); return (await padKey()) !== null; };
    const plain = [[0, 69], [0, 65], [0, 90], [0, 48], [0, 57], [0, 32], [0, 13], [0, 8], [0, 9], [0, 36], [0, 37], [0, 40], [0, 46], [0, 186], [0, 222], [4, 69], [4, 32], [4, 13]];      // E A Z 0 9 Space Enter Backspace Tab Home Left Down Delete ; ' and the same with Shift only
    const taken = [];
    for (const [mods, vk] of plain) if (await tryKey(mods, vk)) taken.push(mods + ':' + vk);
    r = await patch({ 'hotkeys.stopAll': { mods: 0, vk: 65, label: 'A' } });
    s = await state();
    check('hotkeys: a typing key with no Ctrl, Alt or Win is refused, for a pad and for "Stop all" (' + (plain.length + 1) + ' tries)', taken.length === 0 && r.status === 400 && s.hotkeys.stopAll === null, 'taken: ' + (taken.join(' ') || 'none') + ', stop-all ' + r.status);
    const never = [[0, 1], [0, 2], [2, 4], [0, 27], [2, 27], [0, 16], [0, 17], [0, 18], [0, 91], [0, 92], [1, 160], [0, 165]];      // mouse buttons, Esc, and the Shift, Ctrl, Alt and Win keys themselves
    const takenNever = [];
    for (const [mods, vk] of never) if (await tryKey(mods, vk)) takenNever.push(mods + ':' + vk);
    check('hotkeys: mouse buttons, Esc and the Shift, Ctrl, Alt and Win keys themselves are never taken', takenNever.length === 0, 'taken: ' + (takenNever.join(' ') || 'none'));
    const fine = [[0, 135], [0, 124], [0, 120], [0, 97], [0, 106], [2, 69], [1, 49], [8, 90], [3, 32], [6, 13], [2, 36]];      // F24 F13 F9 Num1 Num* Ctrl+E Alt+1 Win+Z Ctrl+Alt+Space Ctrl+Shift+Enter Ctrl+Home
    const lost = [];
    for (const [mods, vk] of fine) if (!(await tryKey(mods, vk))) lost.push(mods + ':' + vk);
    r = await patch({ 'hotkeys.stopAll': { mods: 0, vk: 135, label: 'F24' } });
    s = await state();
    check('hotkeys: F13 to F24, other F keys and the numpad alone, and typing keys with Ctrl, Alt or Win, are still accepted', lost.length === 0 && r.status === 200 && J(s.hotkeys.stopAll) === J({ mods: 0, vk: 135, label: 'F24' }) && s.rt.hotkeyFail.length === 0, 'refused: ' + (lost.join(' ') || 'none'));
    const layout = [[0, 226], [0, 223], [4, 226], [4, 223], [0, 225], [0, 20], [4, 20], [0, 144], [0, 93], [4, 93]];      // < and ` of other keyboard layouts, Caps Lock, Num Lock, the menu key: alone or with Shift only
    const takenLayout = [];
    for (const [mods, vk] of layout) if (await tryKey(mods, vk)) takenLayout.push(mods + ':' + vk);
    r = await patch({ 'hotkeys.stopAll': { mods: 0, vk: 226, label: '<' } });
    const stillFine = [[2, 226], [1, 223], [2, 20], [8, 93], [1, 144], [2, 3], [0, 19], [0, 145], [0, 179]];      // the same with Ctrl, Alt or Win; Ctrl+Pause; Pause, Scroll Lock and a media key alone
    const lostFine = [];
    for (const [mods, vk] of stillFine) if (!(await tryKey(mods, vk))) lostFine.push(mods + ':' + vk);
    s = await state();
    check('hotkeys: the < key and the ` key of other keyboards, Caps Lock, Num Lock and the menu key need Ctrl, Alt or Win as well; Ctrl+Pause, Pause and Scroll Lock are accepted',
      takenLayout.length === 0 && r.status === 400 && J(s.hotkeys.stopAll) === J({ mods: 0, vk: 135, label: 'F24' }) && lostFine.length === 0, 'taken: ' + (takenLayout.join(' ') || 'none') + ', stop-all ' + r.status + ', refused: ' + (lostFine.join(' ') || 'none'));
    await post('/api/pad', { id: PADS[0].id, hotkey: null });
    r = await post('/api/pad', { id: PADS[0].id, name: 'Renamed with a bad key', vol: 0.2, hotkey: { mods: 0, vk: 69, label: 'E' } });
    st = await patch({ 'hotkeys.stopAll': { mods: 0, vk: 69, label: 'E' } });
    s = await state();
    const plainWords = x => !!x.json && typeof x.json.error === 'string' && /hotkey/.test(x.json.error) && !/bad value|hotkeys\.|stopAll/.test(x.json.error);
    check('hotkeys: a refused key is refused out loud and in plain words, and nothing of that request is saved', r.status === 400 && st.status === 400 && plainWords(r) && plainWords(st) && s.pads.items[0].name === PADS[0].name && s.pads.items[0].vol === 1 && s.pads.items[0].hotkey === null,
      r.status + ' ' + r.text + ' | ' + st.status + ' ' + st.text);
    // the window must never offer a key the server then refuses: both use the same two lines
    const pageSrc = fs.readFileSync(path.join(path.dirname(SERVER), 'public', 'app.js'), 'utf8'), serverSrc = fs.readFileSync(SERVER, 'utf8');
    const rule = (src, name) => (new RegExp('^const ' + name + ' = (vk => .*);$', 'm').exec(src) || [])[1];
    const same = ['typingKey', 'neverKey'].map(k => !!rule(serverSrc, k) && rule(serverSrc, k) === rule(pageSrc, k));
    let windowOffers = 'not read';
    try {
      const typing = eval(rule(pageSrc, 'typingKey')), never = eval(rule(pageSrc, 'neverKey')), odd = [];      // the page's own two lines, asked about every key
      for (const vk of [226, 223, 20, 144, 93, 69, 32]) if (!typing(vk)) odd.push(vk + ' not a typing key');
      for (const vk of [3, 19, 145, 135, 97]) if (typing(vk) || never(vk)) odd.push(vk + ' not free');
      for (const vk of [1, 2, 4, 5, 6, 27, 16, 17, 18, 91]) if (!never(vk)) odd.push(vk + ' can be taken');
      windowOffers = odd.join(', ') || 'as the server';
    } catch (x) { windowOffers = 'not read: ' + x.message; }
    check('hotkeys: the window uses the server\'s rule word for word, and does not take the AltGr key by itself for a hotkey', same.every(Boolean) && windowOffers === 'as the server' && /'Meta', 'AltGraph'\]\.includes\(e\.key\)/.test(pageSrc), 'same lines: ' + same.join() + ', the window: ' + windowOffers);
    await post('/api/pad', { id: PADS[0].id, hotkey: null }); await patch({ 'hotkeys.stopAll': null });

    // ================= the table of settings =================
    const odd = [];
    for (const k of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf']) odd.push((await post('/api/patch', { set: { [k]: 1 } })).status);
    r = await post('/api/patch', '{"set":{"constructor":{"prototype":1},"mic.vol":0.4}}');
    s = await state();
    check('settings: names like "constructor" are not settings', odd.every(x => x === 400) && r.status === 400 && s.mic.vol === 1 && (await patch({ 'mic.vol': 1 })).status === 200 && (await get('/api/state')).status === 200, odd.join(' ') + ' | ' + r.status);

    // ================= the key belongs to one connection =================
    const oldKey = win.key;
    const second = mixer('someone-else'); open.push(second.req);
    await until(() => second.ended, 3000);
    check('a second mixer is told to wait, and is not told a key', /event: dup/.test(second.text) && second.key === '' && !/event: key/.test(second.text) && (await state()).rt.engines === 1, second.text.replace(/\s+/g, ' ').slice(0, 60));
    win.req.destroy();
    await until(async () => (await state()).rt.engines === 0, 3000);
    r = await post('/api/status', made, { 'X-TalkMix-Key': oldKey });
    const lateNow = await post('/api/now', { id: SONG.id, paused: false, pos: 3, dur: 60 }, { 'X-TalkMix-Key': oldKey });
    e = (await get('/api/state', EXT)).json || {};
    s = await state();
    check('the window is closed: its key stops working, and the add-on is told the window is closed', (r.status === 403 || !oldKey) && lateNow.status === 403 && s.rt.engines === 0 && !!e.rt && popup(e) === popup(s) && /window closed/.test(popup(e)), r.status + ' ' + (e.rt ? popup(e).slice(0, 60) : ''));
    win = mixer('gate-test'); open.push(win.req);
    await until(() => win.states > 0, 3000);
    r = await post('/api/status', made, { 'X-TalkMix-Key': oldKey || 'none' });
    st = await post('/api/status', made, keyHead(win));
    const nowOld = await post('/api/now', { id: SONG.id, paused: false, pos: 3, dur: 60 }, { 'X-TalkMix-Key': oldKey || 'none' }), nowNew = await post('/api/now', { id: SONG.id, paused: false, pos: 3, dur: 60 }, keyHead(win));
    check('the window comes back: it is told a new key, the old one stays dead', /^[0-9a-f]{48}$/.test(win.key) && win.key !== oldKey && r.status === 403 && st.status === 200 && nowOld.status === 403 && nowNew.status === 200, 'old ' + r.status + ' ' + nowOld.status + ', new ' + st.status + ' ' + nowNew.status);
    // The same window connects again while its old connection still stands (its page was loaded again, the PC slept).
    // The old connection is ended, and no news may be written to it after that.
    const caughtB4 = caught(), firstWin = win;
    win = mixer('gate-test'); open.push(win.req);
    await until(() => !!win.key && win.states > 0 && firstWin.ended, 3000);
    await patch({ 'mic.vol': 0.9 }); await patch({ 'mic.vol': 1 });      // two pieces of news for everybody who is still on the list
    await sleep(400);
    const lateKey = await post('/api/now', { id: SONG.id, paused: false, pos: 3, dur: 60 }, keyHead(firstWin));
    check('the same window connects again while its old connection stands: the old one is ended and taken off the list at once (no news is written to it, no error is left to the server\'s last resort), its key is dead, and the new one is the only mixer',
      firstWin.ended && /^[0-9a-f]{48}$/.test(win.key) && win.key !== firstWin.key && lateKey.status === 403 && (await post('/api/now', { id: SONG.id, paused: false, pos: 3, dur: 60 }, keyHead(win))).status === 200 && (await state()).rt.engines === 1 && caught() === caughtB4,
      'errors left to the last resort: ' + (caught() - caughtB4) + ', old key ' + lateKey.status + ', mixers ' + (await state()).rt.engines);

    // ================= limits =================
    const ears = [];
    for (let i = 0; i < 16; i++) { const l = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events', agent: false }, res => res.resume()); l.on('error', () => { }); ears.push(l); open.push(l); }
    await sleep(400);
    r = await get('/api/events', null, 700);
    st = await get('/api/state');
    for (const l of ears) l.destroy();
    await sleep(300);
    const again = await get('/api/events', null, 700);
    check('listeners: sixteen may listen for news, the seventeenth is turned away, and a place comes free again', r.status === 503 && st.status === 200 && again.status === 200 && (await state()).rt.engines === 1, r.status + ' then ' + again.status);
    // uploads are held in memory until they are whole: only so much may be on its way in at one time
    const announce = mb => new Promise(resolve => {
      const q = http.request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/upload?kind=pads&name=Big.wav', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': mb << 20 }, agent: false }, res => { res.resume(); resolve({ q, status: res.statusCode }); });
      q.on('error', () => resolve({ q, status: 0 })); q.write(Buffer.alloc(1000, 1)); open.push(q);
      setTimeout(() => resolve({ q, status: -1 }), 700);        // -1: no reply yet, the server is waiting for the rest
    });
    const small = () => request('POST', '/api/upload?kind=pads&name=Small.wav', { body: Buffer.alloc(2000, 1), headers: { 'Content-Type': 'application/octet-stream' } });
    const a1 = await announce(390), a2 = await announce(390), a3 = await announce(100);
    a1.q.destroy(); a2.q.destroy(); a3.q.destroy();
    await sleep(400);
    const b1 = await announce(390), b2 = await announce(390);
    r = await small();
    b1.q.destroy(); b2.q.destroy();
    const tooBig = await announce(401);
    tooBig.q.destroy();
    check('uploads: two big files may be on their way in at once, a third is told to wait, and the room comes back', a1.status === -1 && a2.status === -1 && a3.status === 503 && b1.status === -1 && b2.status === -1 && r.status === 200 && tooBig.status === 413,
      [a1.status, a2.status, a3.status, b1.status, b2.status, r.status, tooBig.status].join(' '));
    if (r.json && r.json.id) await post('/api/remove', { kind: 'pads', id: r.json.id });
    // A sound file is asked for and the asker hangs up at once, 300 times (what TalkMix's window does when songs are
    // skipped quickly, which a paired phone can make it do). Each of those must leave nothing open in the server: a
    // file left open for every one of them would, after some thousands, leave TalkMix unable to open any file.
    r = await request('POST', '/api/upload?kind=music&name=Skipped.wav', { body: util.wav([[1, 0.1, 440]]), headers: { 'Content-Type': 'application/octet-stream' } });
    const skipId = r.json && r.json.id, skipSize = util.wav([[1, 0.1, 440]]).length;
    await sleep(600);
    const caughtWas = caught(), heldWas = handles(server.pid);
    for (let i = 0; i < 300; i++) await dropped('/api/file?id=' + skipId, i % 3 === 1 ? 'Range: bytes=0-\r\n' : i % 3 === 2 ? 'Range: bytes=100-2000\r\n' : '');
    await sleep(1200);
    const heldNow = handles(server.pid), caughtNow = caught();
    st = await get('/api/file?id=' + skipId);
    const part = await get('/api/file?id=' + skipId, { Range: 'bytes=100-2000' });
    check('a sound file asked for 300 times by someone who hangs up at once: nothing is left open in the server and no error is left to its last resort; the file is still given out, whole and in part', !!skipId && heldWas > 0 && heldNow > 0 && heldNow - heldWas < 40 && caughtNow === caughtWas &&
      st.status === 200 && +st.headers['content-length'] === skipSize && part.status === 206 && part.headers['content-range'] === 'bytes 100-2000/' + skipSize && +part.headers['content-length'] === 1901,
      'open in the server: ' + heldWas + ' before, ' + heldNow + ' after; errors left to the last resort: ' + (caughtNow - caughtWas) + '; then ' + st.status + ' and ' + part.status);
    if (skipId) await post('/api/remove', { kind: 'music', id: skipId });

    // ================= the add-on test and the real TalkMix =================
    const addonTest = fs.readFileSync(path.join(path.dirname(SERVER), 'test', 'addon-test.js'), 'utf8');
    // its work is one function: the look must come before anything in it that makes a folder, starts a program or sends a request
    const start = addonTest.indexOf('(async () => {'), work = addonTest.slice(start), act = /mkdtempSync\(|spawn\(|http\.(get|request)\(|net\.connect\(|getState\(|writeFileSync\(/;
    const guardAt = work.search(/util\.listening\(PORT\)/), firstAct = work.search(act);
    check('test/addon-test.js looks whether TalkMix is running before it does anything else', start > 0 && guardAt > 0 && firstAct > guardAt && /process\.exit\(1\)/.test(work.slice(guardAt, firstAct)) && !/mkdtempSync\(|spawn\(/.test(addonTest.slice(0, start)),
      'the look at ' + guardAt + ', first action at ' + firstAct);
    check('the look itself: a port in use is seen, a free one is not (nothing is sent)', await util.listening(PORT) === true && await util.listening(SPARE) === false);
    // TalkMix may be started in the moment after the look: the test must not send anything until its own server has said that it got the port
    const proof = work.indexOf("said.includes('TalkMix on http://127.0.0.1:' + PORT + '/')"), firstAsk = work.search(/getState\(\)|http\.request\(|net\.connect\(|spawn\(firefox/);
    check('test/addon-test.js goes on only once its own server has the port, and this server still says the line it waits for', proof > 0 && firstAsk > proof && /stdio: \['ignore', 'pipe', 'ignore'\]/.test(work.slice(0, proof)) && /process\.exit\(1\)/.test(work.slice(proof, firstAsk)) &&
      /console\.log\(`TalkMix on http:\/\/\$\{HOST\}:\$\{PORT\}\//.test(serverSrc) && /referrer: A \+ "\/"/.test(addonTest), 'the proof at ' + proof + ', first request at ' + firstAsk);
    // The README is checked on purpose: these two limits are what this server cannot prevent, and the README has to go on
    // saying so. If you reword its "Safety and privacy" part, keep the meaning and change the three patterns below with it.
    const readme = fs.readFileSync(path.join(path.dirname(SERVER), 'README.md'), 'utf8');
    check('README.md, "Safety and privacy": it says plainly what a program on this PC, and an add-on with access to TalkMix\'s address, can do', /Any program running on this PC can control TalkMix completely/.test(readme) && /does not protect against programs you have installed/.test(readme) &&
      /given access to 127\.0\.0\.1 \(as TalkMix's own add-on has\) or to all websites can get round it/.test(readme));

    // A package is never made without a file that server.js loads: else the program in it would start with a part missing.
    // (helper\pack.js is not run here, only its list is read.)
    const packList = (fs.readFileSync(path.join(path.dirname(SERVER), 'helper', 'pack.js'), 'utf8').match(/const MUST_HAVE = \[([^\]]*)\]/) || ['', ''])[1].match(/[^',\s][^',]*/g) || [];
    const loads = [...new Set([...serverSrc.matchAll(/require\('\.\/([^']+)'\)/g)].map(m => m[1]))].map(m => fs.existsSync(path.join(path.dirname(SERVER), m + '.js')) ? m + '.js' : m + '/index.js').concat('server.js', 'phone/page.html');
    check('helper/pack.js makes no package without a file of TalkMix\'s own that server.js loads (' + loads.join(', ') + ')', loads.length >= 5 && loads.every(f => packList.includes(f)), 'its list: ' + packList.join(', '));

    // ================= nothing real =================
    const real = execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='tmhelper.exe' AND ParentProcessId=${server.pid}").Count`], { windowsHide: true }).toString().trim();
    check('the real helper was never started (no real hotkey, capture or microphone change)', real === '0' && calls().length > 0, real + ' real, ' + calls().length + ' fake calls');
    console.log('     errors the server left to its last resort in this whole run: ' + caught());
  } catch (e) { check('test run', false, e.stack || e.message); }
  for (const q of open) try { q.destroy(); } catch { }
  if (server && !server.gone) { try { server.kill(); } catch { } await until(() => server.gone, 4000); }
  await sleep(500);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
