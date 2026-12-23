// Checks the TalkMix that is running right now (the real one, on port 38917): plays a pad
// and a song through it and measures what arrives at "CABLE Output", the microphone that
// Discord or a game would be listening to. Uses a hidden browser only as the listener.
// You will hear the pad and the song in your own headphones while it runs (a few seconds).
// Your voice is muted for the measurement and switched back afterwards.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const util = require('./util');
const base = 'http://127.0.0.1:38917';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-live-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const req = (method, p, body) => new Promise((res, rej) => { const r = http.request(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {} }, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => { try { res(JSON.parse(t)); } catch { res(t); } }); }); r.on('error', rej); r.end(body); });
const post = (p, o) => req('POST', p, JSON.stringify(o || {}));

(async () => {
  let st;
  try { st = await req('GET', '/api/state'); } catch { console.log('TalkMix is not running. Start TalkMix first.'); process.exit(1); }
  if (!st.rt.engines) { console.log('The TalkMix window is not open.'); process.exit(1); }
  const before = { muted: st.mic.muted };
  // a page of our own to listen from (a local address, so the browser allows the microphone)
  const page = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end('<title>listener</title>'); });
  await new Promise(r => page.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${page.address().port}/`;
  let edge = null;
  const cleanup = async () => {
    try { await post('/api/cmd', { type: 'stopAll' }); } catch { }
    try { const s = await req('GET', '/api/state'); if (s.mic.muted !== before.muted) await post('/api/patch', { set: { 'mic.muted': before.muted } }); } catch { }
    if (edge) util.killBrowsers(tmp);
    page.close();
    setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 600);
  };
  try {
    console.log('     microphone: ' + st.rt.mic + ' | sending to: ' + st.rt.send + ' | Windows default microphone: ' + (st.rt.defmic || '(not TalkMix)'));
    check('TalkMix is sending to the virtual cable', /^CABLE Input/i.test(st.rt.send), st.rt.send);
    check('TalkMix is the Windows default microphone', /^CABLE Output/i.test(st.rt.defmic), st.rt.defmic);

    let exe = null;
    for (const p of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      const e = path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'); if (!exe && fs.existsSync(e)) exe = e;
      try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) { const c = path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe'); if (!exe && fs.existsSync(c)) exe = c; } } catch { }
    }
    if (!exe) throw new Error('Microsoft Edge was not found');
    edge = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'profile')}`, '--use-fake-ui-for-media-stream', '--mute-audio', '--no-first-run', url], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) { await sleep(250); try { const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(path.join(tmp, 'profile'))}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej)); const pg = list.find(t => t.type === 'page' && t.url.startsWith(url)); if (pg) wsUrl = pg.webSocketDebuggerUrl; } catch { } }
    if (!wsUrl) throw new Error('the listener did not start');
    const ws = new WebSocket(wsUrl); await new Promise(r => ws.onopen = r);
    let seq = 0; const w = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); if (w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } };
    const ev = expr => new Promise((res, rej) => { const id = ++seq; w.set(id, m => m.result && !m.result.exceptionDetails ? res(m.result.result.value) : rej(new Error(JSON.stringify(m.result ? m.result.exceptionDetails : m.error)))); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
    const opened = await ev(`(async () => {
      const t = await navigator.mediaDevices.getUserMedia({ audio: true }); t.getTracks().forEach(x => x.stop());
      const out = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audioinput' && /^CABLE Output/i.test(d.label));
      if (!out) return 'no CABLE Output';
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: out.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const c = new AudioContext(); await c.resume();
      const an = c.createAnalyser(); an.fftSize = 2048; c.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(2048);
      window.peak = ms => new Promise(res => { let p = 0; const t0 = performance.now(); const iv = setInterval(() => { an.getFloatTimeDomainData(buf); for (const v of buf) if (Math.abs(v) > p) p = Math.abs(v); if (performance.now() - t0 > ms) { clearInterval(iv); res(p); } }, 15); });
      return out.label;
    })()`);
    check('listening on the far end of the cable', /^CABLE Output/i.test(opened), opened);

    await post('/api/cmd', { type: 'stopAll' });
    await post('/api/patch', { set: { 'mic.muted': true } }); await sleep(600);
    let p = await ev('peak(1200)');
    check('voice muted, nothing playing: the cable is silent', p < 0.002, 'peak ' + p.toFixed(4));

    const pad = st.pads.items[0];
    if (pad) {
      await post('/api/cmd', { type: 'play', id: pad.id });
      p = await ev('peak(2000)');
      check(`pad "${pad.name}" arrives on the microphone`, p > 0.01, 'peak ' + p.toFixed(3));
      await post('/api/cmd', { type: 'stopAll' }); await sleep(500);
      p = await ev('peak(700)');
      check('"Stop all" silences it', p < 0.002, 'peak ' + p.toFixed(4));
    } else console.log('     (no pads yet: pad step skipped)');

    if (st.music.items.length) {
      await post('/api/cmd', { type: 'music', action: 'toggle' }); await sleep(1500);
      p = await ev('peak(3000)');
      check('music arrives on the microphone', p > 0.005, 'peak ' + p.toFixed(3));
      await post('/api/cmd', { type: 'music', action: 'toggle' }); await sleep(600);
      p = await ev('peak(700)');
      check('pausing the music silences it', p < 0.002, 'peak ' + p.toFixed(4));
    } else console.log('     (no music yet: music step skipped)');

    await post('/api/patch', { set: { 'mic.muted': false } }); await sleep(700);
    p = await ev('peak(2500)');
    check('your voice channel is open again (room sound arrives)', p > 0.0005, 'peak ' + p.toFixed(4));
    ws.close();
  } catch (e) { check('live check', false, e.message); }
  await cleanup();
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 900);
})();
