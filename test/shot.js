// Takes a picture of the app window (headless, fake devices, throwaway data) for a visual check.
// Usage: node shot.js <out.png> [js-to-run-before-the-picture]
// The picture is 1180 by 820 unless TALKMIX_SHOT_SIZE says otherwise (for example 1000x800).
// TALKMIX_SHOT_PAGE=phone-pair or phone-pads takes the phone remote's page instead (390 by 844, as a phone
// shows it; before pairing, or paired with the six pads). The phone server only ever listens on 127.0.0.1 here.
// TALKMIX_SHOT_DECK=starter shows the starter sounds, as a first start adds them, instead of the made-up sounds;
// TALKMIX_SHOT_DECK=empty shows the window with no sounds at all.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const util = require('./util');
const PORT = 38932, PHONE = 38942, DBG = 9340, out = process.argv[2], pre = process.argv[3] || '';
const page = /^phone-(pair|pads)$/.test(process.env.TALKMIX_SHOT_PAGE || '') ? process.env.TALKMIX_SHOT_PAGE : '';
const [W, H] = /^\d+x\d+$/.test(process.env.TALKMIX_SHOT_SIZE || '') ? process.env.TALKMIX_SHOT_SIZE.split('x').map(Number) : page ? [390, 844] : [1180, 820];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-shot-'));
const deck = /^(starter|empty)$/.test(process.env.TALKMIX_SHOT_DECK || '') ? process.env.TALKMIX_SHOT_DECK : '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const songs = () => new Promise(res => { http.get(`http://127.0.0.1:${PORT}/api/state`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => { try { res(JSON.parse(t).music.items.length); } catch { res(0); } }); }).on('error', () => res(0)); });
function wav(secs) { const n = 48000 * secs, d = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin(i / 20) * 9000), i * 2); const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + d.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(d.length, 40); return Buffer.concat([h, d]); }
const up = (kind, name, secs) => new Promise((res, rej) => { const r = http.request(`http://127.0.0.1:${PORT}/api/upload?kind=${kind}&name=${encodeURIComponent(name)}.wav`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' } }, x => { x.resume(); x.on('end', res); }); r.on('error', rej); r.end(wav(secs)); });
(async () => {
  let server = null, code = 0;
  // whatever goes wrong, the throwaway server and browser are stopped (the server never quits by itself here)
  try {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { TALKMIX_PORT: PORT, TALKMIX_DATA: path.join(tmp, 'data'), TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: deck === 'starter' ? '0' : '1', TALKMIX_KEEP_ALIVE: '1', TALKMIX_NO_DEFMIC: '1', TALKMIX_PHONE_HOST: '127.0.0.1', TALKMIX_PHONE_PORT: PHONE }), stdio: 'ignore', windowsHide: true });
  await sleep(700);
  if (deck === 'starter') { for (let i = 0; i < 100 && !(await songs()); i++) await sleep(200); }      // a first start makes them itself: wait until they are there
  else if (!deck) {
    for (const n of ['Airhorn', 'Ba dum tss', 'Sad trombone', 'Applause', 'Crickets', 'Record scratch']) await up('pads', n, 3);
    for (const n of ['Song one', 'Song two', 'Song three']) await up('music', n, 8);
  }
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean); let exe = null;
  for (const p of pf) { try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) { const e = path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe'); if (!exe && fs.existsSync(e)) exe = e; } } catch { } }
  if (!exe) throw new Error('no Edge browser found for the picture');
  const edge = spawn(exe, ['--headless=new', `--remote-debugging-port=0`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-first-run', `--window-size=${W},${H}`, `http://127.0.0.1:${PORT}/`], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) { await sleep(250); try { const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(path.join(tmp, 'profile'))}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej)); const pg = list.find(t => t.type === 'page' && t.url.includes(String(PORT))); if (pg) wsUrl = pg.webSocketDebuggerUrl; } catch { } }
  if (!wsUrl) throw new Error('the hidden browser did not start');
  // one tab of the hidden browser: returns a function that sends it a command
  const attach = async url => {
    const ws = new WebSocket(url); await new Promise((r, bad) => { ws.onopen = r; ws.onerror = () => bad(new Error('could not reach the hidden browser')); });
    let seq = 0; const w = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); if (w.has(m.id)) { w.get(m.id)(m.result); w.delete(m.id); } };
    const send = (method, params) => new Promise(res => { const id = ++seq; w.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    send.close = () => ws.close();
    return send;
  };
  const app = await attach(wsUrl);
  let send = app;
  if (!page) await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });      // the page area is exactly this size
  await sleep(2500);
  if (page) {
    // The phone's page, in a second tab. The first tab stays: it is "TalkMix's window", so the pads can play.
    const call = (method, p, body) => new Promise((res, rej) => { const r = http.request(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'Content-Type': 'application/json' } }, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => { try { res(JSON.parse(t)); } catch { res({}); } }); }); r.on('error', rej); r.end(body ? JSON.stringify(body) : undefined); });
    await call('POST', '/api/patch', { set: { 'phone.on': true } });
    let code = '';
    for (let i = 0; i < 50 && !code; i++) { await sleep(100); code = (await call('GET', '/api/state')).rt.phone.code; }
    if (!code) throw new Error('the phone remote did not start');
    const tab = await new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: util.debugPort(path.join(tmp, 'profile')), path: '/json/new?about:blank', method: 'PUT' }, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }); r.on('error', rej); r.end(); });
    send = await attach(tab.webSocketDebuggerUrl);
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });       // as a phone shows it; the picture is twice as many dots each way
    await send('Page.navigate', { url: `http://127.0.0.1:${PHONE}/` + (page === 'phone-pads' ? '#' + code : '') });      // with the code in the address it pairs by itself
    await sleep(1800);
  }
  if (pre) { await send('Runtime.evaluate', { expression: pre, awaitPromise: true }); await sleep(900); }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  const errs = await send('Runtime.evaluate', { expression: 'document.getElementById("toast").hidden ? "" : document.getElementById("toast").textContent', returnByValue: true });
  console.log('saved', out, errs.result.value ? '| toast: ' + errs.result.value : '');
  send.close(); if (send !== app) app.close();
  } catch (e) { console.error('no picture: ' + e.message); code = 1; }
  finally {
    if (server) try { server.kill(); } catch { }
    util.killBrowsers(tmp);
  }
  setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } process.exit(code); }, 800);
})();
