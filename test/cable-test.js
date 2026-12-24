// Proves the whole chain with the real virtual cable: TalkMix plays a pad, the sound goes
// into "CABLE Input", and we record it back from "CABLE Output" (what Discord or a game
// would use as the microphone) and measure it.
// Runs a second copy of TalkMix on a spare port with a throwaway data folder, in a hidden
// browser. Your voice is kept muted and "You hear" is at 0, so you hear nothing yourself.
// But it uses the real cable: for a few seconds "CABLE Output" becomes the Windows default
// microphone and a 440 Hz tone is sent into it. Never run it while you are in a call.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const util = require('./util');
const PORT = 38933, DBG = 9341;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-cable-'));
const base = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
function wav(secs, amp, freq) { const n = 48000 * secs, d = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / 48000) * amp * 32767), i * 2); const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + d.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(48000, 24); h.writeUInt32LE(96000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(d.length, 40); return Buffer.concat([h, d]); }
const req = (method, p, body, type) => new Promise((res, rej) => { const r = http.request(base + p, { method, headers: type ? { 'Content-Type': type } : {} }, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => { try { res(JSON.parse(t)); } catch { res(t); } }); }); r.on('error', rej); r.end(body); });
const post = (p, o) => req('POST', p, JSON.stringify(o), 'application/json');

const HELPER = path.join(__dirname, '..', 'bin', 'tmhelper.exe');
const winMics = () => { const o = {}; for (const l of execFileSync(HELPER, ['defmic', 'list'], { encoding: 'utf8' }).split(/\r?\n/)) { const f = l.split('\t'); if (f[0] === 'default') o[f[1]] = f[3]; } return o; };
const waitMics = async (ok, ms) => { let m; for (let t = 0; t < ms; t += 200) { m = winMics(); if (ok(m)) break; await sleep(200); } return m; };
const isCable = m => /^CABLE Output/i.test(m.default) && /^CABLE Output/i.test(m.communications);

(async () => {
  const micsBefore = winMics();
  if (isCable(micsBefore)) { console.log('The cable is already the Windows default microphone. Close TalkMix first, then run this again.'); process.exit(1); }
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { TALKMIX_PORT: PORT, TALKMIX_DATA: path.join(tmp, 'data'), TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_KEEP_ALIVE: '1' }), stdio: 'ignore', windowsHide: true });
  let edge = null;
  const cleanup = () => { try { server.kill(); } catch { } if (edge) util.killBrowsers(tmp); setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 600); };
  try {
    for (let i = 0; i < 40; i++) { try { await req('GET', '/api/state'); break; } catch { await sleep(100); } }
    await post('/api/patch', { set: { 'mic.muted': true, 'pads.mon': 0, 'music.mon': 0, 'pads.send': 1 } });
    const padId = (await req('POST', '/api/upload?kind=pads&name=Tone.wav', wav(3, 0.5, 440), 'application/octet-stream')).id;

    let exe = null;
    for (const p of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) { for (const e of [path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]) if (!exe && fs.existsSync(e)) exe = e; try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) { const e = path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe'); if (!exe && fs.existsSync(e)) exe = e; } } catch { } }
    edge = spawn(exe, ['--headless=new', `--remote-debugging-port=0`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-first-run', base + '/'], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) { await sleep(250); try { const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(path.join(tmp, 'profile'))}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej)); const pg = list.find(t => t.type === 'page' && t.url.startsWith(base)); if (pg) wsUrl = pg.webSocketDebuggerUrl; } catch { } }
    const ws = new WebSocket(wsUrl); await new Promise(r => ws.onopen = r);
    let seq = 0; const w = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); if (w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } };
    const ev = expr => new Promise((res, rej) => { const id = ++seq; w.set(id, m => m.result && !m.result.exceptionDetails ? res(m.result.result.value) : rej(new Error(JSON.stringify(m.result ? m.result.exceptionDetails : m.error)))); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
    for (let i = 0; i < 60; i++) { if (await ev('!!(window.__tm && window.__tm.A.sendId !== undefined && window.__tm.A.micKey !== undefined)')) break; await sleep(250); }
    await sleep(800);

    const send = await ev('__tm.A.sendLabel'), mic = await ev('__tm.A.micLabel || ""');
    check('TalkMix picks the cable by itself', /^CABLE Input/i.test(send), 'sending to: ' + send);
    check('TalkMix keeps a real microphone, not the cable', !!mic && !/cable/i.test(mic), 'mic: ' + mic);
    const st = await req('GET', '/api/state');
    check('window reports its devices to the server', st.rt.send === send && st.rt.mic === mic);

    // while TalkMix is open and sending, the cable is the Windows default microphone
    let mics = await waitMics(isCable, 6000);
    check('the cable becomes the Windows default microphone', isCable(mics), 'default: ' + mics.default + ', communications: ' + mics.communications);
    await sleep(1500);
    const st2 = await req('GET', '/api/state'), mic2 = await ev('__tm.A.micLabel || ""');
    check('TalkMix says so', /^CABLE Output/i.test(st2.rt.defmic) && st2.rt.prevMic === micsBefore.default, 'defmic: ' + st2.rt.defmic + ', before: ' + st2.rt.prevMic);
    check('TalkMix itself stays on the real microphone', mic2 === mic, 'mic: ' + mic2);
    await post('/api/patch', { set: { 'devices.autoMic': false } });
    mics = await waitMics(m => m.default === micsBefore.default && m.communications === micsBefore.communications, 8000);
    check('switching that off puts the old microphone back', mics.default === micsBefore.default && mics.communications === micsBefore.communications, 'default: ' + mics.default);
    await post('/api/patch', { set: { 'devices.autoMic': true } });
    mics = await waitMics(isCable, 6000);
    check('switching it on again takes effect', isCable(mics));

    // listen on the far end of the cable
    const opened = await ev(`(async () => {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const out = devs.find(d => d.kind === 'audioinput' && /^CABLE Output/i.test(d.label));
      if (!out) return 'no CABLE Output';
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: out.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const c = new AudioContext({ sinkId: { type: 'none' } }); await c.resume();
      const an = c.createAnalyser(); an.fftSize = 2048; c.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(2048);
      window.far = ms => new Promise(res => { let pk = 0; const t0 = performance.now(); const iv = setInterval(() => { an.getFloatTimeDomainData(buf); for (const v of buf) if (Math.abs(v) > pk) pk = Math.abs(v); if (performance.now() - t0 > ms) { clearInterval(iv); res(pk); } }, 15); });
      // dominant frequency, to be sure it is our tone and not something else
      window.farHz = () => { const f = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(f); let bi = 0; for (let i = 1; i < f.length; i++) if (f[i] > f[bi]) bi = i; return bi * c.sampleRate / an.fftSize; };
      return out.label;
    })()`);
    check('far end of the cable opens', /^CABLE Output/i.test(opened), opened);

    let quiet = await ev('far(1000)');
    check('cable is silent while nothing plays', quiet < 0.002, 'peak ' + quiet.toFixed(4));
    await post('/api/cmd', { type: 'play', id: padId });
    await sleep(500);
    const loud = await ev('far(1200)'), hz = await ev('farHz()');
    check('pad sound arrives at the far end of the cable', loud > 0.2, 'peak ' + loud.toFixed(3) + ', tone ' + Math.round(hz) + ' Hz (sent 440 Hz at 0.5)');
    check('it is the tone we sent', Math.abs(hz - 440) < 30, Math.round(hz) + ' Hz');
    await post('/api/cmd', { type: 'stopAll' });
    await post('/api/patch', { set: { 'pads.send': 0 } }); await sleep(400);
    await post('/api/cmd', { type: 'play', id: padId }); await sleep(400);
    quiet = await ev('far(1000)');
    check('"They hear" at 0 keeps it out of the cable', quiet < 0.002, 'peak ' + quiet.toFixed(4));
    await post('/api/cmd', { type: 'stopAll' });
    ws.close();
  } catch (e) { check('test run', false, e.message); }
  cleanup();     // kills the server outright, as a crash would
  const after = await waitMics(m => m.default === micsBefore.default && m.communications === micsBefore.communications, 8000);
  check('when TalkMix is killed the old default microphone comes back', after.default === micsBefore.default && after.communications === micsBefore.communications, 'default: ' + after.default + ', communications: ' + after.communications);
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 900);
})();
