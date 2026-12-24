'use strict';
// Checks that the server notices when Windows moves the default microphone away from the
// cable, takes it back, and stops trying when Windows keeps undoing it.
// Nothing real is touched: the server runs on its own port with a throwaway data folder and
// a FAKE helper (test/fake-tmhelper.js, through TALKMIX_HELPER) whose "Windows" is a JSON file.
// The device names exist on no PC, so even the real helper could not act on them.
//   node test\defmic-guard-test.js
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const util = require('./util');

const PORT = 38933, CHECK_MS = 300, WAIT_MS = 1500;     // WAIT_MS: how long the server gives a helper to answer
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-guard-'));
const fakeDir = path.join(tmp, 'fake');
const WIN = path.join(fakeDir, 'windows.json'), LOG = path.join(fakeDir, 'calls.log');
const FAKE = path.join(__dirname, 'fake-tmhelper.js');
const CABLE_IN = 'CABLE Input (TalkMix test fake)', CABLE = 'CABLE Output (TalkMix test fake)';
const DESK = 'Desk Mic (TalkMix test fake)', USB = 'USB Mic (TalkMix test fake)';
const base = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };

function req(method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: Object.assign({}, headers) }, res => {
      let t = ''; res.on('data', c => { t += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { } resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    r.end(body);
  });
}
// KEY: the window's key, which the server tells the mixer connection (see engine() below). The report of the
// devices in use and "Fix it" are only taken from the window, so they must carry it.
let KEY = '';
const post = (p, obj) => req('POST', p, JSON.stringify(obj || {}), Object.assign({ 'Content-Type': 'application/json' }, KEY ? { 'X-TalkMix-Key': KEY } : {}));
const rt = async () => (await req('GET', '/api/state')).json.rt;

// the fake "Windows"
const windows = () => { for (let i = 0; ; i++) { try { return JSON.parse(fs.readFileSync(WIN, 'utf8')); } catch (e) { if (i > 20) throw e; } } };
const setDefaults = ids => { const w = windows(); w.defaults = ids; const t = WIN + '.test'; fs.writeFileSync(t, JSON.stringify(w)); fs.renameSync(t, WIN); };
const onCable = () => { const d = windows().defaults; return d[0] === 'cable' && d[2] === 'cable'; };
const calls = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const count = word => calls().filter(l => l.split('\t')[0] === word).length;
// switches that make the fake helper misbehave (see test/fake-tmhelper.js)
const flag = (name, on) => { const f = path.join(fakeDir, 'flag-' + name); if (on) fs.writeFileSync(f, ''); else try { fs.unlinkSync(f); } catch { } };
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return Date.now() - t0; await sleep(40); } return -1; };
function freshWindows() {
  fs.mkdirSync(fakeDir, { recursive: true });
  fs.writeFileSync(WIN, JSON.stringify({ defaults: ['desk', 'desk', 'desk'], devices: [{ id: 'desk', name: DESK }, { id: 'usb', name: USB }, { id: 'cable', name: CABLE }] }));
  try { fs.unlinkSync(LOG); } catch { }
}
function startServer(extra) {
  const env = Object.assign({}, process.env, { TALKMIX_PORT: String(PORT), TALKMIX_DATA: path.join(tmp, 'data'), TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1',
    TALKMIX_HELPER: FAKE, TALKMIX_FAKE_DIR: fakeDir, TALKMIX_DEFMIC_CHECK_MS: String(CHECK_MS), TALKMIX_HELPER_WAIT_MS: String(WAIT_MS) }, extra);
  for (const k of Object.keys(env)) if (env[k] === null) delete env[k];
  const s = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, stdio: util.OWN_STDIO, windowsHide: true });
  s.gone = false; s.on('exit', () => { s.gone = true; });
  started = util.ownPort(s, PORT);
  return s;
}
let started = null;        // has the server started last got the port? (see util.ownPort)
const waitUp = async () => { if (!(await started)) throw new Error(util.portBusy(PORT)); for (let i = 0; i < 60; i++) { try { await req('GET', '/api/state'); return; } catch { await sleep(100); } } throw new Error('the test server did not start'); };
// stands in for the window: the mixer page's connection, and its report of the devices in use
const engine = () => {
  KEY = '';
  const e = http.get(base + '/api/events?role=engine&id=guard-test', res => {
    let t = '';
    res.on('data', d => { if (KEY) return; t += d; const m = /event: key\ndata: (\{.*\})/.exec(t); if (m) KEY = JSON.parse(m[1]).key; });
    res.on('error', () => { });
  });
  e.on('error', () => { });
  return e;
};
const realHelpers = pid => execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='tmhelper.exe' AND ParentProcessId=${pid}").Count`], { windowsHide: true }).toString().trim();

(async () => {
  let server = null, eng = null;
  try {
    // how long one start of the fake helper takes on this PC right now (the time limits below allow for it)
    freshWindows();
    let START_MS = 0;
    for (let i = 0; i < 2; i++) {
      const t0 = Date.now();
      execFileSync(process.execPath, [FAKE, 'defmic', 'list'], { env: Object.assign({}, process.env, { TALKMIX_FAKE_DIR: fakeDir }), windowsHide: true });
      START_MS = Math.max(START_MS, Date.now() - t0);
    }
    console.log('     one helper start takes ' + START_MS + ' ms here');

    // --- 1. the setting is on, a cable is in use ---
    freshWindows();
    server = startServer({ TALKMIX_NO_DEFMIC: null });
    await waitUp();
    eng = engine(); await sleep(300);

    await post('/api/status', { mic: DESK, send: 'Speakers (TalkMix test fake)' });
    await sleep(CHECK_MS * 4);
    check('no cable in use: the helper is never started', calls().length === 0, calls().join(' | '));

    await post('/api/status', { mic: DESK, send: CABLE_IN });
    await until(async () => (await rt()).defmic === CABLE, 4000);
    let r = await rt();
    check('the cable becomes the default microphone', onCable() && r.defmic === CABLE && r.defmicNow === CABLE && r.prevMic === DESK, JSON.stringify([windows().defaults, r.defmic, r.prevMic]));
    let ms = await until(() => count('list') >= 2, 8000);
    check('while all is well it only looks, and takes nothing again', ms >= 0 && count('hold') === 1, count('list') + ' looks, ' + count('hold') + ' hold');

    // Windows switches to a microphone that was just plugged in (all three roles)
    const LIMIT = 2 * CHECK_MS + 4 * START_MS + 300;      // at most two checks away, plus the helper starts that a take-back needs
    let looks = count('list');
    setDefaults(['usb', 'usb', 'usb']);
    ms = await until(async () => onCable() && (await rt()).prevMic === USB, 6000);
    looks = count('list') - looks;
    r = await rt();
    check('default lost: taken back within the check interval', ms >= 0 && ms < LIMIT && looks <= 2 && r.defmic === CABLE && !r.defmicErr, ms + ' ms (limit ' + LIMIT + '), ' + looks + ' looks, check every ' + CHECK_MS + ' ms');
    check('the microphone Windows chose is the one to go back to (prevMic)', r.prevMic === USB && count('hold') === 2, r.prevMic);

    // only the "communications" role is taken away (what a headset does)
    setDefaults(['cable', 'cable', 'desk']);
    ms = await until(async () => windows().defaults[2] === 'cable' && count('hold') === 3 && (await rt()).defmic === CABLE, 6000);
    check('losing only the "communications" role is noticed too', ms >= 0, ms + ' ms');

    // --- 2. Windows keeps switching: stop fighting ---
    // third time: only the "default" role moves, "communications" stays on the cable
    setDefaults(['desk', 'desk', 'cable']);
    ms = await until(async () => onCable() && count('hold') === 4 && (await rt()).prevMic === DESK, 6000);
    r = await rt();
    check('losing only the "default" role is noticed too, and a third loss is still taken back', ms >= 0 && r.defmic === CABLE && r.prevMic === DESK, ms + ' ms, prevMic ' + r.prevMic);
    setDefaults(['usb', 'usb', 'usb']);                                   // fourth time within a minute
    ms = await until(async () => !!(await rt()).defmicErr, 6000);
    await sleep(CHECK_MS * 4);
    r = await rt();
    check('lost four times quickly: it gives up and says so', ms >= 0 && !onCable() && count('hold') === 4 && /keeps switching to "USB Mic/.test(r.defmicErr) && r.defmic === '' && r.defmicNow === USB,
      JSON.stringify([r.defmicErr, r.defmicNow, count('hold')]));

    // --- 3. "Fix it" ---
    let f = await req('POST', '/api/fix-mic', '{}', { 'Content-Type': 'application/json', Origin: 'https://evil.example' });
    check('"fix" from a foreign website is refused', f.status === 403 && !onCable());
    f = await req('POST', '/api/fix-mic', '{}', { 'Content-Type': 'text/plain' });
    check('"fix" that is not JSON is refused', f.status === 400 && !onCable());
    f = await post('/api/fix-mic');
    ms = await until(async () => onCable() && (await rt()).defmic === CABLE, 6000);
    r = await rt();
    check('the "fix" command clears the error and takes the default back', f.status === 200 && f.json.wanted === true && f.json.already === false && ms >= 0 && r.defmicErr === '' && r.defmicNow === CABLE && count('hold') === 5, JSON.stringify([f.json, r.defmicErr, r.defmic, count('hold')]));
    // "fix" while nothing is wrong must not let go of the microphone, not even for a moment
    let ends = count('restored');
    f = await post('/api/fix-mic');
    await sleep(CHECK_MS * 3);
    r = await rt();
    check('"fix" while the cable already is the default changes nothing and says so', f.status === 200 && f.json.wanted === true && f.json.already === true && count('hold') === 5 && count('restored') === ends && onCable() && r.defmic === CABLE && !r.defmicErr,
      JSON.stringify([f.json, count('hold'), count('restored') - ends, r.defmic]));
    setDefaults(['usb', 'usb', 'usb']);
    ms = await until(async () => onCable() && count('hold') === 6 && (await rt()).defmic === CABLE && !(await rt()).defmicErr, 6000);
    check('after "fix" it guards again', ms >= 0, ms + ' ms');

    // --- 3b. a helper that fails, hangs or has no answer must not hurt ---
    const moreLooks = async (n, limit) => { const had = count('list'); return until(() => count('list') >= had + n, limit); };
    const steady = async () => { const x = await rt(); return onCable() && count('hold') === 6 && x.defmic === CABLE && !x.defmicErr; };
    flag('list-empty', true);
    ms = await moreLooks(2, 8000);
    check('a look that comes back with empty ids is not taken for a switch', ms >= 0 && await steady(), JSON.stringify([count('hold'), (await rt()).defmicErr]));
    flag('list-empty', false);
    flag('list-fails', true);
    ms = await moreLooks(2, 8000);
    check('a look that fails changes nothing, and the next look still comes', ms >= 0 && await steady(), JSON.stringify([count('hold'), (await rt()).defmicErr]));
    flag('list-fails', false);
    flag('list-hangs', true);
    ms = await moreLooks(1, 8000);
    await sleep(WAIT_MS + 600);                       // long enough for the server to give up on that look
    let up = false; try { up = (await req('GET', '/api/state')).status === 200; } catch { }
    flag('list-hangs', false);
    const after1 = await moreLooks(1, 8000);
    check('a look that hangs is ended; the server stays up and goes on looking', ms >= 0 && up && after1 >= 0 && await steady(), JSON.stringify([up, after1, count('hold')]));

    // the setting switched off and straight back on (before the hold has been let go): the same hold must still be guarded
    await post('/api/patch', { set: { 'devices.autoMic': false } });
    await sleep(CHECK_MS * 2 + 150);                  // a check falls in here
    await post('/api/patch', { set: { 'devices.autoMic': true } });
    await sleep(400);
    const sameHold = await steady();
    setDefaults(['usb', 'usb', 'usb']);
    ms = await until(async () => onCable() && count('hold') === 7 && (await rt()).defmic === CABLE, 6000);
    check('setting off and on again within a moment: same hold, and it is still guarded', sameHold && ms >= 0, 'same hold ' + sameHold + ', taken back after ' + ms + ' ms');

    // the helper that is told to let go never does: it is ended, and the take-back still happens
    flag('restore-hangs', true);
    setDefaults(['desk', 'desk', 'desk']);
    ms = await until(async () => onCable() && count('hold') === 8 && (await rt()).defmic === CABLE, WAIT_MS + 6000);
    flag('restore-hangs', false);
    r = await rt();
    check('a helper that will not let go is ended, and the default is still taken back', ms >= 0 && count('restore-hung') === 1 && !r.defmicErr, ms + ' ms, ' + JSON.stringify([count('hold'), count('restore-hung'), r.defmicErr]));

    // the new hold of a take-back never answers: the state must stop saying the cable is the default
    flag('hold-hangs', true);
    setDefaults(['usb', 'usb', 'usb']);
    ms = await until(async () => { const x = await rt(); return x.defmic === '' && !!x.defmicErr; }, 2 * WAIT_MS + 6000);
    r = await rt();
    up = false; try { up = (await req('GET', '/api/state')).status === 200; } catch { }
    check('a take-back whose helper never answers ends in a plain error, not in "all is well"', ms >= 0 && up && !onCable() && count('hold-hung') === 1 && r.defmic === '' && r.defmicNow === '' && /did not answer/.test(r.defmicErr), ms + ' ms, ' + JSON.stringify([r.defmic, r.defmicErr, count('hold-hung')]));
    flag('hold-hangs', false);
    f = await post('/api/fix-mic');
    ms = await until(async () => onCable() && count('hold') === 9 && (await rt()).defmic === CABLE && !(await rt()).defmicErr, 6000);
    check('and "fix" recovers from that', f.json.wanted === true && ms >= 0, ms + ' ms');
    check('the real helper was never started', realHelpers(server.pid) === '0');

    // --- 4. the setting switched off ---
    await post('/api/patch', { set: { 'devices.autoMic': false } });
    ms = await until(async () => !onCable() && (await rt()).defmic === '', 5000);
    check('switching the setting off gives the microphone back', ms >= 0 && windows().defaults.join() === 'usb,usb,usb', windows().defaults.join());
    await sleep(CHECK_MS * 2);
    const before = calls().length;
    setDefaults(['desk', 'desk', 'desk']);
    await sleep(CHECK_MS * 5);
    check('nothing runs while the setting is off', calls().length === before && windows().defaults.join() === 'desk,desk,desk', (calls().length - before) + ' helper calls');

    // --- 5. shutdown: the window closes, the server quits and the check stops ---
    await post('/api/patch', { set: { 'devices.autoMic': true } });
    await until(async () => onCable() && (await rt()).defmic === CABLE, 4000);
    eng.destroy(); eng = null;
    for (let i = 0; i < 150 && !server.gone; i++) await sleep(100);
    await sleep(400);
    const after = calls().length;
    await sleep(CHECK_MS * 4);
    // (a look that was already under way when the hold ended may still be written down after "restored")
    const lastHold = calls().map(l => l.split('\t')[0]).lastIndexOf('hold');
    check('closing TalkMix stops the check and puts the microphone back', server.gone && calls().length === after && windows().defaults.join() === 'desk,desk,desk' && calls().lastIndexOf('restored') > lastHold,
      JSON.stringify([server.gone, calls().length - after, windows().defaults.join(), calls().slice(-4)]));

    // --- 6. TALKMIX_NO_DEFMIC: nothing at all ---
    freshWindows();
    server = startServer({ TALKMIX_NO_DEFMIC: '1', TALKMIX_KEEP_ALIVE: '1' });
    await waitUp();
    eng = engine(); await sleep(300);
    await post('/api/status', { mic: DESK, send: CABLE_IN });
    await sleep(CHECK_MS * 5);
    f = await post('/api/fix-mic');
    await sleep(CHECK_MS * 2);
    check('with TALKMIX_NO_DEFMIC the helper is never started, not even by "fix"', calls().length === 0 && f.json.wanted === false && windows().defaults.join() === 'desk,desk,desk', calls().join(' | '));
  } catch (e) { check('test run', false, e.stack || e.message); }
  if (eng) eng.destroy();
  if (server && !server.gone) try { server.kill(); } catch { }
  setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 600);
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 1200);
})();
