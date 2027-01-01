// End-to-end check of TalkMix with no real devices and no audible output:
// runs the server on a spare port with a throwaway data folder, opens the page in a
// headless browser that has a fake microphone and muted output, and measures the
// signal at the three meters while driving the app.
// (One step plays a very quiet 2 s tone from a throwaway process to test the program tap,
//  and one presses F24, a key no keyboard has, to test global hotkeys.)
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net');
const util = require('./util');

const PORT = 38931, PPORT = 38941, DBG = 9339;      // PPORT: the phone remote, on 127.0.0.1 only in this test
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-e2e-'));
const base = `http://127.0.0.1:${PORT}`;
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function wav(secs, amp, freq) {
  const rate = 48000, n = Math.floor(rate * secs), data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * amp * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function req(method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request(base + p, { method, headers: Object.assign({}, headers) }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); let j = null; try { j = JSON.parse(t); } catch { } resolve({ status: res.statusCode, json: j, text: t }); });
    });
    r.on('error', reject);
    r.end(body);
  });
}
const post = (p, obj) => req('POST', p, JSON.stringify(obj || {}), { 'Content-Type': 'application/json' });

function findEdge() {
  const { ProgramFiles: a, 'ProgramFiles(x86)': b, LOCALAPPDATA: l } = process.env;
  const c = [];
  for (const p of [b, a]) {
    c.push(path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    try { for (const v of fs.readdirSync(path.join(p, 'Microsoft', 'EdgeCore')).sort().reverse()) c.push(path.join(p, 'Microsoft', 'EdgeCore', v, 'msedge.exe')); } catch { }
  }
  c.push(path.join(l, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
  return c.find(x => fs.existsSync(x));
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { TALKMIX_PORT: PORT, TALKMIX_DATA: path.join(tmp, 'data'), TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_KEEP_ALIVE: '1', TALKMIX_NO_DEFMIC: '1', TALKMIX_PHONE_HOST: '127.0.0.1', TALKMIX_PHONE_PORT: PPORT }), stdio: util.OWN_STDIO, windowsHide: true,
  });
  const own = util.ownPort(server, PORT);
  let edge = null, player = null, blocker = null;
  const cleanup = () => {
    try { server.kill(); } catch { }
    if (blocker) try { blocker.close(); } catch { }
    if (edge) util.killBrowsers(tmp);
    if (player) try { player.kill(); } catch { }
    setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 500);
  };
  try {
    if (!(await own)) throw new Error(util.portBusy(PORT));
    for (let i = 0; i < 40; i++) { try { await req('GET', '/api/state'); break; } catch { await sleep(100); } }

    // --- server API ---
    let r = await req('POST', '/api/upload?kind=pads&name=Beep.wav', wav(1.5, 0.5, 440), { 'Content-Type': 'application/octet-stream' });
    check('upload a pad', r.status === 200 && r.json.ok);
    const padId = r.json.id;
    r = await req('POST', '/api/upload?kind=music&name=Song.wav', wav(6, 0.5, 330), { 'Content-Type': 'application/octet-stream' });
    check('upload a song', r.status === 200);
    const songId = r.json.id;
    r = await req('POST', '/api/upload?kind=pads&name=evil.exe', Buffer.from('MZ'), { 'Content-Type': 'application/octet-stream' });
    check('non-audio upload refused', r.status === 400);
    r = await req('GET', '/api/file?id=' + songId, null, { Range: 'bytes=100-199' });
    check('file range request', r.status === 206 && r.text.length === 100);
    r = await req('POST', '/api/patch', JSON.stringify({ set: { 'mic.vol': 1 } }), { 'Content-Type': 'application/json', Origin: 'https://evil.example' });
    check('foreign website is refused', r.status === 403);
    r = await req('GET', '/api/state', null, { Host: 'evil.example' });
    check('wrong host name is refused', r.status === 403);
    r = await post('/api/patch', { set: { 'mic.vol': 99 } });
    check('out-of-range value refused', r.status === 400);
    r = await req('OPTIONS', '/api/patch', null, { Origin: 'moz-extension://abc', 'Access-Control-Request-Method': 'POST' });
    check('Firefox add-on is allowed', r.status === 204);

    // --- the app page in a headless browser ---
    const exe = findEdge();
    edge = spawn(exe, ['--headless=new', `--remote-debugging-port=0`, `--user-data-dir=${path.join(tmp, 'profile')}`,
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
      '--mute-audio', '--no-first-run', '--no-default-browser-check', base + '/'], { stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      await sleep(250);
      try {
        const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(path.join(tmp, 'profile'))}/json`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej));
        const pg = list.find(t => t.type === 'page' && t.url.startsWith(base));
        if (pg) wsUrl = pg.webSocketDebuggerUrl;
      } catch { }
    }
    if (!wsUrl) throw new Error('headless browser did not start');
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const waiters = new Map();
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } };
    const ev = expr => new Promise((res, rej) => {
      const id = ++seq;
      waiters.set(id, m => m.result && !m.result.exceptionDetails ? res(m.result.result.value) : rej(new Error(JSON.stringify(m.result ? m.result.exceptionDetails.exception : m.error))));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    });
    const cdp = (method, params) => new Promise(res => { const id = ++seq; waiters.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    for (let i = 0; i < 60; i++) { if (await ev('!!(window.__tm && window.__tm.A.micStream)')) break; await sleep(250); }
    await ev(`window.peak = ms => new Promise(res => { const m = { mic: 0, send: 0, mon: 0 }; const t0 = performance.now();
      const iv = setInterval(() => { const l = __tm.A.levels(); for (const k in m) if (l[k] > m[k]) m[k] = l[k]; if (performance.now() - t0 > ms) { clearInterval(iv); res(m); } }, 15); }); 1`);
    const f = o => Object.entries(o).map(([k, v]) => k + ' ' + v.toFixed(3)).join(', ');

    check('page started, audio running', await ev('__tm.A.ctx.state === "running" && __tm.A.monCtx.state === "running"'));
    check('microphone opened', await ev('!!__tm.A.micStream'), await ev('__tm.A.micLabel'));
    check('nothing is sent anywhere by default', await ev('__tm.A.sendId === "none" && __tm.A.gate.gain.value === 0'), await ev('JSON.stringify([__tm.A.sendId, __tm.A.gate.gain.value, __tm.A.sendLabel, __tm.A.outputs.map(d => d.label)])'));

    // the headless browser has no virtual cable: the status line must say so, as bad news
    const stat = () => ev(`(() => { const s = document.getElementById('statusLine'); return s.dataset.state + ': ' + s.textContent + (document.getElementById('statusFix').hidden ? '' : ' [Fix it]'); })()`);
    for (let i = 0; i < 20 && /Starting/.test(await stat()); i++) await sleep(100);
    check('status line says that no virtual cable was found, and says it only once', /^bad: VB-CABLE is not installed/.test(await stat()) && await ev('document.getElementById("statusLine").getAttribute("role") === "status" && document.getElementById("banner").hidden'), await stat());

    let p = await ev('peak(2500)');
    check('voice reaches the outgoing mix, not your ears', p.mic > 0.02 && p.send > 0.02 && p.mon < 0.001, f(p));
    {
    // the button beside the status line and the small one in "Who hears what" are the same switch
    const mute = () => ev(`(() => { const b = document.getElementById('muteBtn'), m = document.getElementById('micMute'), r = b.getBoundingClientRect(), c = getComputedStyle(b).backgroundColor;
      return [b.textContent, m.textContent, r.width > 100 && r.height > 20 && r.top >= 0 && r.bottom < innerHeight && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b, c, __tm.state().mic.muted].join('|'); })()`);
    const open = await mute();
    await ev(`document.getElementById('muteBtn').click(); 1`); await sleep(300);
    p = await ev('peak(1500)');
    check('mute silences the voice', p.mic < 0.001 && p.send < 0.001, f(p));
    const shut = await mute();
    await ev(`document.getElementById('muteBtn').click(); 1`); await sleep(300);
    p = await ev('peak(2500)');
    const back = await mute();
    check('the Mute button at the top is in sight, says what a click does, turns red, and lets the voice back in', open === 'Mute my mic|Mute|true|rgb(79, 140, 255)|false' && shut === 'Unmute my mic|Muted|true|rgb(229, 72, 77)|true' && back === open && p.mic > 0.02 && p.send > 0.02, [open, shut, back, f(p)].join(' / '));
    await ev(`document.getElementById('micMute').click(); 1`); await sleep(300);
    check('the small Mute button does the same', await mute() === shut, await mute());
    }

    await ev(`__tm.playPad("${padId}"); 1`); p = await ev('peak(700)');
    check('pad plays to them and to you', p.send > 0.05 && p.mon > 0.05, f(p));
    await ev('__tm.stopAll(); __tm.patch("pads.send", 0); 1'); await sleep(200);
    await ev(`__tm.playPad("${padId}"); 1`); p = await ev('peak(700)');
    check('"They hear" at 0: only you hear the pad', p.send < 0.001 && p.mon > 0.05, f(p));
    await ev('__tm.stopAll(); __tm.patch("pads.send", 1); __tm.patch("pads.mon", 0); 1'); await sleep(200);
    await ev(`__tm.playPad("${padId}"); 1`); p = await ev('peak(700)');
    check('"You hear" at 0: only they hear the pad', p.send > 0.05 && p.mon < 0.001, f(p));
    await ev('__tm.stopAll(); 1'); await sleep(200);
    p = await ev('peak(400)');
    check('Stop all stops it', p.send < 0.001, f(p));

    await ev(`__tm.playTrack("${songId}"); 1`); await sleep(600); p = await ev('peak(800)');
    check('music plays to them and to you', p.send > 0.02 && p.mon > 0.02, f(p));
    check('music position advances', await ev('__tm.A.musicEl.currentTime > 0.5'));
    await ev('__tm.A.musicEl.pause(); 1'); await sleep(300);

    {
    // removing a pad or a song asks first
    const bin = { 'Content-Type': 'application/octet-stream' }, odd = 'Gone <b>&"1"';
    const gp = (await req('POST', '/api/upload?kind=pads&name=' + encodeURIComponent(odd + '.wav'), wav(20, 0.3, 500), bin)).json.id, gs = (await req('POST', '/api/upload?kind=music&name=Goner.wav', wav(20, 0.3, 350), bin)).json.id;
    await sleep(500);
    const lib = async () => { const s = (await req('GET', '/api/state')).json; return ['pads', 'music'].map(k => (x => x ? (fs.existsSync(x.file) ? 'file' : 'no file') : 'gone')(s[k].items.find(x => x.id === (k === 'pads' ? gp : gs)))).join(); };
    const st0 = (await req('GET', '/api/state')).json, { file: fp, name } = st0.pads.items.find(x => x.id === gp), fs1 = st0.music.items.find(x => x.id === gs).file;
    const q = () => ev(`(() => { const d = document.getElementById('dlgDel'); return [d.open, d.open ? document.getElementById('delTitle').textContent : '', d.open ? document.getElementById('delText').textContent : '', document.activeElement.id, document.getElementById('dlgPad').open, document.getElementById('pName').value].join('|'); })()`);
    const click = id => ev(`document.getElementById('${id}').focus(); document.getElementById('${id}').click(); 1`);      // a real press gives the button the focus first
    const key = async k => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', Object.assign({ type }, k)); await sleep(250); };
    const ESC = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
    const cross = () => ev(`document.querySelector('#trackList li[data-id="${gs}"] button').click(); 1`);
    const q1 = (t, n) => 'true|Remove this ' + t + '?|"' + n + '" will be gone for good. This cannot be undone.|delNo';

    await ev(`__tm.playPad("${gp}"); openPadDialog("${gp}"); document.getElementById('pName').value = 'typed'; 1`); await sleep(200);
    await click('pDelete'); const a1 = await q();
    await click('delYes'); await sleep(200); const a2 = await q();      // as fast as the second half of a double click
    await key(ENTER); const a3 = await q();
    await click('pDelete'); await sleep(100); await key(ESC); const a4 = await q();
    await click('pDelete'); await click('delNo'); await sleep(200); const a5 = await q();
    const on = await ev(`__tm.A.playing.has("${gp}")`), kept = await lib();
    const back = 'false|||pDelete|true|typed';
    check('"Remove pad" asks first, with the focus on "Keep it"; a too quick press, Enter, Escape and "Keep it" all keep the pad, its file, its sound and what was typed', a1 === q1('pad', name) + '|true|typed' && a2 === a1 && a3 === back && a4 === back && a5 === back && on && kept === 'file,file', [a1, a2, a3, a4, a5, on, kept].join(' / '));
    await click('pDelete'); await sleep(600); await click('delYes'); await sleep(500);
    const b1 = await q(), b2 = await lib();
    check('"Remove" removes the pad, its sound and its file, and closes both windows', /^false\|\|\|[^|]*\|false\|/.test(b1) && b2 === 'gone,file' && !fs.existsSync(fp) && !await ev(`__tm.A.playing.has("${gp}")`), b1 + ' / ' + b2);

    await ev(`__tm.playTrack("${gs}"); 1`); await sleep(500);
    await cross(); const c1 = await q(); await key(ESC);
    const c2 = await q(), c3 = await ev('[__tm.A.cur, __tm.A.musicEl.paused].join()'), c4 = await lib();
    check('the cross next to a song asks first too; Escape keeps the song, and it plays on', c1.startsWith(q1('song', 'Goner')) && c2.startsWith('false') && c3 === gs + ',false' && c4 === 'gone,file', [c1, c2, c3, c4].join(' / '));
    await cross(); await sleep(600); await click('delYes'); await sleep(500);
    const d1 = await ev('[String(__tm.A.cur), __tm.A.musicEl.paused].join()'), d2 = await lib();
    check('"Remove" removes the song and its file, and the music stops', d1 === 'null,true' && d2 === 'gone,gone' && !fs.existsSync(fs1), d1 + ' / ' + d2);

    const gt = (await req('POST', '/api/upload?kind=music&name=Elsewhere.wav', wav(1, 0.3, 350), bin)).json.id; await sleep(400);
    await ev(`document.querySelector('#trackList li[data-id="${gt}"] button').click(); 1`); const e1 = await q();
    await post('/api/remove', { kind: 'music', id: gt }); await sleep(400);
    check('a song that goes while the question is open takes the question with it', e1.startsWith(q1('song', 'Elsewhere')) && (await q()).startsWith('false'), e1 + ' / ' + await q());
    await ev(`__tm.playTrack("${songId}"); 1`); await sleep(400); await ev('__tm.A.musicEl.pause(); 1'); await sleep(200);
    }

    r = await post('/api/cmd', { type: 'play', id: padId }); p = await ev('peak(700)');
    check('remote "play pad" command (used by the add-on)', r.json.engines === 1 && p.send > 0.05, f(p) + ', engines ' + r.json.engines);
    await ev('__tm.stopAll(); 1');

    // global hotkey: F24 (virtual key 135)
    // A remote login (ssh) or a service has no keyboard: key presses cannot arrive there, so the step is skipped.
    const hasKeyboard = execFileSync('powershell', ['-NoProfile', '-Command', '[Environment]::UserInteractive']).toString().trim() === 'True';
    // A locked PC takes no key presses from a program either. (Windows runs LogonUI in a login for as long as
    // that login shows the lock screen or the sign-in screen.)
    const locked = hasKeyboard && execFileSync('powershell', ['-NoProfile', '-Command', '$s = (Get-Process -Id $PID).SessionId; [bool](Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $s })'], { windowsHide: true }).toString().trim() === 'True';
    if (hasKeyboard && !locked) {
      await post('/api/pad', { id: padId, hotkey: { mods: 0, vk: 135, label: 'F24' } });
      await sleep(700);
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'; [W.K]::keybd_event(135,0,0,[UIntPtr]::Zero); [W.K]::keybd_event(135,0,2,[UIntPtr]::Zero)`], { windowsHide: true });
      p = await ev('peak(900)');
      check('global hotkey plays the pad', p.send > 0.05, f(p));
      await post('/api/pad', { id: padId, hotkey: null });
      await ev('__tm.stopAll(); 1');
    } else console.log(locked ? '     (this PC is locked, so key presses cannot arrive: global hotkey step SKIPPED. Unlock the PC and run this again to check hotkeys.)' : '     (no keyboard in this login: global hotkey step skipped)');

    // program tap: a quiet tone from a throwaway process, tapped by process id
    const tone = path.join(tmp, 'tone.wav'); fs.writeFileSync(tone, wav(2, 0.01, +process.env.TALKMIX_TEST_TONE_HZ || 440)); // set TALKMIX_TEST_TONE_HZ=18500 for a run nobody can hear
    player = spawn('powershell', ['-NoProfile', '-Command', `Start-Sleep -Milliseconds 2500; (New-Object Media.SoundPlayer '${tone}').PlaySync(); Start-Sleep 1`], { windowsHide: true });
    await post('/api/patch', { set: { 'tap.app': String(player.pid), 'tap.on': true, 'tap.send': 1 } });
    p = await ev('peak(5000)');
    const st = (await req('GET', '/api/state')).json.rt.tap;
    check('program sound is tapped into the outgoing mix only', st === 'attached' && p.send > 0.004 && p.send < 0.03 && p.mon < 0.001, 'helper ' + st + ', ' + f(p));
    await post('/api/patch', { set: { 'tap.on': false } }); await sleep(500);
    check('tap helper stops when switched off', (await req('GET', '/api/state')).json.rt.tap === 'off');

    // routing to a chosen output device
    const outId = await ev('__tm.A.outputs.length ? __tm.A.outputs[0].deviceId : ""');
    if (outId) {
      await ev(`__tm.patch("devices.send", { id: ${JSON.stringify(outId)}, label: __tm.A.outputs[0].label }); __tm.route()`); await sleep(400);
      check('mix can be routed to a chosen output device', await ev(`__tm.A.ctx.sinkId === ${JSON.stringify(outId)} && __tm.A.gate.gain.value > 0.8`), await ev('__tm.A.sendLabel'));
    } else console.log('     (no output devices in the headless browser: routing step skipped)');

    // --- more behaviour ---
    // a device coming or going must not interrupt the microphone
    check('a device change does not reopen the microphone', await ev(`(async () => { const s = __tm.A.micStream; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); await new Promise(r => setTimeout(r, 900)); return __tm.A.micStream === s; })()`));
    check('a microphone that stops by itself is opened again', await ev(`(async () => { const s = __tm.A.micStream; s.getAudioTracks()[0].dispatchEvent(new Event('ended')); await new Promise(r => setTimeout(r, 2500)); const n = __tm.A.micStream; return !!n && n !== s && n.getAudioTracks()[0].readyState === 'live'; })()`));
    // Stop all also stops a pad that is still loading
    await ev(`__tm.A.buffers.clear(); __tm.playPad("${padId}"); __tm.stopAll(); 1`); p = await ev('peak(900)');
    check('Stop all cancels a pad that is still loading', p.send < 0.001, f(p));
    // pad dialog: Enter saves; a hotkey capture ends with the dialog
    await ev(`openPadDialog("${padId}"); document.getElementById('pName').value = 'Renamed'; document.querySelector('#dlgPad form').requestSubmit(); 1`); await sleep(400);
    r = await req('GET', '/api/state');
    check('Enter in the pad name saves it', r.json.pads.items[0].name === 'Renamed' && await ev('!document.getElementById("dlgPad").open'), r.json.pads.items[0].name);
    const key = (k, code, keyCode) => `(() => { const e = new KeyboardEvent('keydown', { key: '${k}', code: '${code}', keyCode: ${keyCode}, bubbles: true, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`;
    await ev(`openPadDialog("${padId}"); document.getElementById('pHot').click(); document.getElementById('dlgPad').close(); 1`);
    await sleep(300);
    const capDbg = await ev('JSON.stringify([capture === null, document.getElementById("dlgPad").open, document.getElementById("pHot").className, document.getElementById("pHot").textContent])');
    check('closing the dialog ends the hotkey capture', await ev(key('F9', 'F9', 120)) === false, capDbg);
    await ev(`openPadDialog("${padId}"); document.getElementById('pHot').click(); 1`);
    await ev(key('Home', 'Home', 36));
    check('a bare Home key is refused as a hotkey', await ev('document.getElementById("pHot").textContent') === 'None');
    // keys the server refuses are not offered by the window either (none of these is saved, so none is ever registered)
    await ev(`document.getElementById('pHot').click(); 1`);
    await ev(key('<', 'IntlBackslash', 226));          // the extra key beside the left Shift on many European keyboards
    const lessKey = await ev('document.getElementById("pHot").textContent');
    await ev(`document.getElementById('pHot').click(); 1`);
    await ev(key('CapsLock', 'CapsLock', 20));
    const capsKey = await ev('document.getElementById("pHot").textContent');
    await ev(`document.getElementById('pHot').click(); 1`);
    await ev(key('AltGraph', 'AltRight', 18));         // the AltGr key by itself: the window goes on waiting for a real key
    const waiting = await ev('capture !== null');
    await ev(key('Escape', 'Escape', 27));
    check('the < key and Caps Lock alone are refused as hotkeys, and the AltGr key by itself is not taken for one', lessKey === 'None' && capsKey === 'None' && waiting === true && await ev('capture === null && document.getElementById("pHot").textContent') === 'None', JSON.stringify([lessKey, capsKey, waiting]));
    await ev(`document.getElementById('pHot').click(); 1`);
    await ev(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Cancel', code: 'Pause', keyCode: 3, ctrlKey: true, bubbles: true, cancelable: true })); return 1; })()`);
    check('Ctrl+Pause is offered as a hotkey', await ev('document.getElementById("pHot").textContent') === 'Ctrl+Cancel', await ev('document.getElementById("pHot").textContent'));
    await ev(`document.getElementById('pHot').click(); 1`);
    await ev(key('End', 'Numpad1', 35));          // numpad 1 with NumLock off reports "End"
    await ev(`document.getElementById('pSave').click(); 1`); await sleep(400);
    r = await req('GET', '/api/state');
    check('numpad 1 is saved as the numpad key, not as End', !!r.json.pads.items[0].hotkey && r.json.pads.items[0].hotkey.vk === 97, JSON.stringify(r.json.pads.items[0].hotkey));
    await post('/api/pad', { id: padId, hotkey: null });
    // a song that cannot be played is skipped, and shown as missing once its file is gone
    r = await req('POST', '/api/upload?kind=music&name=Broken.mp3', Buffer.from('this is not sound at all'), { 'Content-Type': 'application/octet-stream' });
    const badId = r.json.id;
    await post('/api/move', { kind: 'music', id: badId, to: 0 }); await sleep(300);
    await ev(`__tm.playTrack("${badId}"); 1`); await sleep(2000);
    check('a song that cannot be played is skipped', await ev(`__tm.A.cur === "${songId}" && !__tm.A.musicEl.paused`), await ev('__tm.A.cur'));
    await ev('__tm.A.musicEl.pause(); 1');
    // drag the broken song onto the good one: it takes that place
    await ev(`(() => { const li = [...document.querySelectorAll('#trackList li')]; const dt = new DataTransfer();
      li[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      li[1].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return 1; })()`); await sleep(500);
    r = await req('GET', '/api/state');
    check('dragging a song onto another moves it', r.json.music.items.map(x => x.id).join() === [songId, badId].join(), r.json.music.items.map(x => x.name).join());
    fs.unlinkSync(r.json.music.items[1].file);
    await post('/api/patch', { set: { 'music.repeat': false } }); await sleep(500);
    r = await req('GET', '/api/state');
    check('a song whose file is gone is marked as missing', r.json.missing.includes(badId) && await ev(`document.querySelector('#trackList li[data-id="${badId}"]').classList.contains('missing')`));
    await post('/api/remove', { kind: 'music', id: badId });
    // changing the program while its sound is on restarts the capture on the new one
    // (The window asks for the sound the moment its switch is flicked, a little before the setting would have
    // reached the server by itself; and the server refuses the sound of anything that is not switched on in its
    // settings. So the window must save first and ask after. Noted here: each time the window asks, which program
    // it asks for and what the server's settings say at that moment; and every answer it gets.)
    await ev(`(() => { window.__tapAsks = []; window.__tapReplies = []; const f = window.fetch;
      window.fetch = async (...a) => {
        const tap = String(a[0]).startsWith('/api/tap');
        if (tap) { const s = await (await f('/api/state', { cache: 'no-store' })).json(); window.__tapAsks.push([new URL(a[0], location.href).searchParams.get('app'), s.tap.on, s.tap.app]); }
        const r = await f(...a);
        if (tap) window.__tapReplies.push(r.status);
        return r;
      }; return 1; })()`);
    await ev(`__tm.patch('tap.app', 'brave'); __tm.patch('tap.on', true); document.getElementById('tapOn').onchange({ target: { checked: true } }); 1`); await sleep(900);
    await ev(`(() => { const s = document.getElementById('sApp'); s.value = 'vlc'; s.onchange({ target: s }); return 1; })()`); await sleep(1800);
    const helpers = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='tmhelper.exe' AND ParentProcessId=${server.pid}" | ForEach-Object { $_.CommandLine }`], { windowsHide: true }).toString().split(/\r?\n/).filter(l => / tap /.test(l));
    check('changing the program restarts the capture on the new one', helpers.length === 1 && / tap vlc\s*$/.test(helpers[0]), helpers.map(h => h.replace(/^.*tmhelper\.exe"?\s*/, '')).join(' | '));
    check('the window\'s own switch: the setting is saved before the sound is asked for, so the asking is never refused',
      await ev(`(a => a.length >= 2 && a[0][0] === 'brave' && a.some(x => x[0] === 'vlc') && a.every(x => x[1] === true && x[2] === x[0]))(window.__tapAsks) && window.__tapReplies.every(x => x === 200)`), 'asked for, and the saved setting then: ' + await ev('JSON.stringify(window.__tapAsks)') + ', answers: ' + await ev('JSON.stringify(window.__tapReplies)'));
    check('the header says a program is going out', await ev('!document.getElementById("chipTap").hidden && /VLC/.test(document.getElementById("chipTap").textContent)'), await ev('document.getElementById("chipTap").textContent'));
    await ev(`__tm.patch('tap.on', false); document.getElementById('tapOn').onchange({ target: { checked: false } }); 1`); await sleep(700);
    check('switching it off ends the capture', (await req('GET', '/api/state')).json.rt.tap === 'off' && await ev('document.getElementById("chipTap").hidden'));
    // "Hear what they hear": five seconds recorded, then played back to you only
    await ev('__tm.patch("mic.muted", false); document.getElementById("hearBtn").click(); 1'); await sleep(6500);
    p = await ev('peak(1500)');
    check('"Hear what they hear" records and plays back', await ev('!!__tm.A.lastHear && __tm.A.lastHear.seconds > 4'), await ev('JSON.stringify(__tm.A.lastHear || null)'));
    await ev('__tm.patch("mic.muted", true); 1');
    // a second mixer is refused by the server, whatever browser it comes from
    r = await new Promise(res => http.get(base + '/api/events?role=engine&id=someone-else', x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(t)); }).on('error', () => res('error')));
    check('a second mixer is told to wait', r.includes('event: dup') && (await req('GET', '/api/state')).json.rt.engines === 1);
    r = await req('GET', '/api/tap?app=firefox', null, { 'Sec-Fetch-Site': 'cross-site' });
    check('another site cannot start a capture', r.status === 403);      // (a program on this PC cannot either: test\gate-test.js, with a stand-in for the helper)

    // --- search, folding cards, the status line, "Not heard?" ---
    const octet = { 'Content-Type': 'application/octet-stream' };
    r = await req('POST', '/api/upload?kind=pads&name=' + encodeURIComponent('Air Horn Loud.wav'), wav(4, 0.5, 550), octet);
    const hornId = r.json.id;
    r = await req('POST', '/api/upload?kind=pads&name=' + encodeURIComponent('Sad Trombone.wav'), wav(1, 0.5, 220), octet);
    const sadId = r.json.id;
    await sleep(400);
    const type = text => ev(`(() => { const s = document.getElementById('padSearch'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    const shown = () => ev(`JSON.stringify([...document.querySelectorAll('#padGrid .pad:not([hidden])')].map(e => e.querySelector('.nm').textContent))`);
    const press = (k, on) => ev(`(() => { ${on}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); return 1; })()`);
    const box = `document.getElementById('padSearch')`;
    await type('horn AIR');
    check('search shows the pads whose name has every typed word', await shown() === '["Air Horn Loud"]', await shown());
    check('pads cannot be dragged while a search is on, and the tip does not offer it', await ev(`[...document.querySelectorAll('#padGrid .pad')].every(e => !e.draggable) && !/drag/i.test(document.getElementById('padHint').textContent)`), await ev(`document.getElementById('padHint').textContent`));
    await press('Enter', box); p = await ev('peak(800)');
    check('Enter plays the first sound found', await ev(`__tm.A.playing.has("${hornId}") && __tm.A.playing.size === 1`) && p.send > 0.05, f(p));
    await type('zzz <b>x</b>');
    check('nothing found says so, as plain text', await ev(`(() => { const n = document.getElementById('padNone'); return !n.hidden && n.getAttribute('role') === 'status' && n.textContent === 'No sound called "zzz <b>x</b>".' && n.children.length === 0 && !document.querySelector('#padGrid .pad:not([hidden])'); })()`), await ev('document.getElementById("padNone").textContent'));
    await press('Escape', box);
    check('Escape clears the search and does not stop the sound', await ev(`${box}.value === '' && document.getElementById('padNone').hidden && document.querySelectorAll('#padGrid .pad:not([hidden])').length === 3 && [...document.querySelectorAll('#padGrid .pad')].every(e => e.draggable) && /Drag a pad/.test(document.getElementById('padHint').textContent) && __tm.A.playing.has("${hornId}")`), await shown());
    await press('Escape', 'document.body');
    check('Escape with an empty search stops all sounds', await ev('__tm.A.playing.size === 0'));
    // a search box that holds only spaces filters nothing, so Escape must stop the sounds at once
    await type('   '); await ev(`__tm.playPad("${hornId}"); 1`); await sleep(300);
    const esc = await ev(`(() => { const was = __tm.A.playing.size; const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return JSON.stringify([was, e.defaultPrevented, ${box}.value, __tm.A.playing.size]); })()`);
    check('Escape with only spaces in the search stops all sounds too', esc === '[1,false,"",0]', esc);
    // a sound added while a search is on must not vanish behind the filter
    await type('zzz');
    await ev(`upload([new File(['not a sound'], 'Fresh One.wav')], 'pads').then(() => 1)`); await sleep(500);
    check('adding a sound while searching clears the search, so the new pad is in sight', await ev(`${box}.value === '' && [...document.querySelectorAll('#padGrid .pad:not([hidden]) .nm')].some(e => e.textContent === 'Fresh One')`), await shown());
    r = await req('GET', '/api/state');
    for (const x of r.json.pads.items) if (x.name === 'Fresh One') await post('/api/remove', { kind: 'pads', id: x.id });
    await press('/', 'document.body');
    check('"/" jumps to the search box', await ev(`document.activeElement === ${box}`));
    await ev(`${box}.blur(); 1`);
    await post('/api/remove', { kind: 'pads', id: hornId }); await post('/api/remove', { kind: 'pads', id: sadId });

    // folding cards
    const fold = id => ev(`(() => { const b = document.getElementById('${id}'); return b.tagName + ' ' + b.getAttribute('aria-expanded') + ' ' + document.getElementById(b.getAttribute('aria-controls')).hidden; })()`);
    const folds = async () => await fold('foldMixer') + ' | ' + await fold('foldMusic');
    check('"Who hears what" and "Music" have a button heading and start open', await folds() === 'BUTTON true false | BUTTON true false', await folds());
    await ev(`document.getElementById('foldMixer').click(); document.getElementById('foldMusic').click(); 1`);
    check('folding hides the card and is remembered', await folds() === 'BUTTON false true | BUTTON false true' && await ev(`localStorage.getItem('talkmix.fold.mixer') === '1' && localStorage.getItem('talkmix.fold.music') === '1'`), await folds());
    await ev(`__tm.playTrack("${songId}"); 1`); await sleep(700);
    check('folded Music still shows the song that plays', await ev(`!document.getElementById('miniNow').hidden && document.getElementById('miniTitle').textContent === 'Song' && !__tm.A.musicEl.paused`), await ev('document.getElementById("miniTitle").textContent'));
    await ev(`document.getElementById('miniPlay').click(); 1`); await sleep(300);
    check('and its button pauses the music', await ev('__tm.A.musicEl.paused && document.getElementById("miniPlay").getAttribute("aria-label") === "Play"'));
    await ev(`upload([new File(['not a sound'], 'Opened.mp3')], 'music').then(() => 1)`); await sleep(400);
    check('adding a song opens the Music card', await fold('foldMusic') === 'BUTTON true false', await fold('foldMusic'));
    r = await req('GET', '/api/state');
    for (const x of r.json.music.items) if (x.name === 'Opened') await post('/api/remove', { kind: 'music', id: x.id });
    await ev(`document.getElementById('foldMusic').click(); 1`);          // folded again, for the reload below

    // the status line. There is no virtual cable here, so the page is told it sends into one for a moment.
    const lines = await ev(`(async () => { const A = __tm.A, keep = [A.sendId, A.sendLabel], g = id => document.getElementById(id), s = g('statusLine'), out = [];
      const read = () => { __tm.renderStatus(); out.push(s.dataset.state + ': ' + s.textContent + (g('statusFix').hidden ? '' : ' [Fix it]') + (g('banner').hidden ? '' : ' [yellow box]')); };
      const rt = () => __tm.state().rt, CABLE = 'CABLE Output (VB-Audio Virtual Cable)';
      A.sendId = 'pretend-cable'; A.sendLabel = 'CABLE Input (VB-Audio Virtual Cable)';
      __tm.patch('mic.muted', false);
      rt().defmic = rt().defmicNow = CABLE; read();                         // 0: TalkMix is the Windows default microphone
      rt().defmic = rt().defmicNow = ''; read();                            // 1: it is not (as in this test run, which never touches Windows)
      __tm.patch('mic.muted', true); read();                                // 2
      __tm.patch('mic.muted', false); __tm.patch('mic.vol', 0); read();     // 3
      __tm.patch('mic.vol', 1);
      A.audioOk = false; read(); A.audioOk = true;                          // 4: sound paused after it had been running
      rt().defmic = CABLE; rt().defmicNow = 'USB Microphone'; read();       // 5: Windows went to another microphone
      g('helpNote').textContent = '';
      g('statusFix').click();                                               // "Fix it" asks the server, which here answers that it does not manage the default microphone
      rt().defmic = rt().defmicNow = ''; __tm.patch('mic.muted', true);
      A.sendId = keep[0]; A.sendLabel = keep[1]; __tm.renderStatus();
      for (let i = 0; i < 60 && !g('helpNote').textContent; i++) await new Promise(r => setTimeout(r, 50));
      out.push(g('helpNote').textContent);                                  // 6
      return out; })()`);
    check('status line: friends can hear you, while TalkMix is the Windows default microphone', lines[0] === 'ok: Friends can hear you.', lines[0]);
    check('status line names the microphone to pick while TalkMix is not the Windows default one', lines[1] === 'ok: Friends can hear you, if your voice app uses the microphone "CABLE Output".', lines[1]);
    check('status line warns when the voice is muted', /^warn: Your voice is muted/.test(lines[2]) && !/yellow box/.test(lines[2]), lines[2]);
    check('status line warns when the voice level is at zero', /^warn: Your voice is turned all the way down/.test(lines[3]), lines[3]);
    check('status line says "paused", not "not started", when sound stops after it had been running', /^bad: Sound is paused/.test(lines[4]), lines[4]);
    check('status line offers "Fix it" when Windows uses another microphone, and nothing else repeats it', /^warn: .*"USB Microphone".* \[Fix it\]$/.test(lines[5]), lines[5]);
    check('"Fix it" asks the server and shows its answer', lines[6] === 'That did not work. In your voice app, pick the microphone "CABLE Output" yourself.', lines[6]);
    check('a speaker as the target is bad news in the status line', /^bad: .*is not a virtual microphone/.test(await stat()), await stat());

    // "Not heard?"
    await ev(`document.getElementById('helpBtn').click(); 1`);
    check('"Not heard?" opens the checklist', await ev(`(() => { const d = document.getElementById('dlgHelp'); return d.open && d.querySelectorAll('ol > li').length === 5 && /Krisp/.test(d.textContent) && /CABLE Output/.test(d.textContent) && /Going to them/.test(d.textContent) && /your voice is reaching TalkMix/.test(d.textContent) && !/TalkMix is sending your voice/.test(d.textContent) && document.getElementById('helpNow').textContent === document.getElementById('statusLine').textContent && document.getElementById('helpNow').textContent.length > 10; })()`), await ev(`document.getElementById('helpNow').textContent`));
    await ev(`document.getElementById('helpFix').click(); 1`); await sleep(200);
    check('"Fix my microphone" says why it cannot help while no virtual cable is in use', await ev(`document.getElementById('helpNote').textContent`) === 'TalkMix is not sending into a virtual cable yet, so Windows has nothing to switch to. See "Devices & setup".', await ev(`document.getElementById('helpNote').textContent`));
    await ev(`document.getElementById('dlgHelp').close(); 1`);

    // at 1000 by 800 the top is two rows: the chips, then the status line with both buttons
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
    const top = await ev(`(() => { const g = id => document.getElementById(id), set = (id, t) => { g(id).hidden = false; g(id).textContent = t; };
      set('chipMic', 'Mic: Microphone Array (USB Audio Device)'); set('chipSend', 'Sending to: CABLE Input (VB-Audio Virtual Cable)'); set('chipDef', 'Windows microphone: TalkMix'); set('chipTap', 'Firefox is going out to them');
      const tap = g('chipTap'), out = [Math.round(document.querySelector('header').getBoundingClientRect().height), Math.round(g('pads').getBoundingClientRect().top), tap.scrollWidth <= tap.clientWidth, !!g('btnSettings').closest('.statusbar')];
      __tm.renderStatus(); return JSON.stringify(out); })()`);
    await cdp('Emulation.clearDeviceMetricsOverride');
    const [headH, padsTop, tapWhole, inBar] = JSON.parse(top);
    check('at 1000 by 800 the chips stay on one row and the pads start high up', headH <= 52 && padsTop <= 125 && tapWhole && inBar, top);

    // the delay readout in "Devices & setup"
    const delay = await ev('__tm.delayText()');
    const noSend = await ev(`(() => { const A = __tm.A, k = A.sendId; A.sendId = 'none'; const t = __tm.delayText(); A.sendId = k; return t; })()`);
    await ev(`document.getElementById('btnSettings').click(); 1`); await sleep(600);
    check('"Devices & setup" shows the voice delay, or says it is not available', /^(about \d+ ms \(estimate\)|not available)$/.test(delay) && await ev(`document.getElementById('dlgSettings').open && /^(about \\d+ ms \\(estimate\\)|not available)$/.test(document.getElementById('sDelay').textContent) && document.getElementById('sDelayNote').textContent.length > 20`) && noSend === 'not available', delay + ' | sending nowhere: ' + noSend + ' | ' + await ev(`document.getElementById('sDelayNote').textContent`));
    await ev(`document.getElementById('dlgSettings').close(); 1`);

    // --- the line for button tools, and the phone remote ---
    const el = id => `document.getElementById('${id}')`;
    const waitFor = async (fn, ms) => { for (let t = 0; t < (ms || 5000); t += 100) { if (await fn()) return true; await sleep(100); } return false; };
    // "Copy" in the pad dialog. The clipboard is a stand-in that keeps what it is given.
    await ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__clip = t; return Promise.resolve(); } } }); openPadDialog("${padId}"); ${el('pCopy')}.click(); 1`);
    await sleep(200);
    let clip = await ev('window.__clip || ""');
    const wantClip = `Address: http://127.0.0.1:${PORT}/api/cmd\nMethod: POST\nHeader: Content-Type: application/json\nBody: {"type":"play","name":"Renamed"}`;
    check('"Copy" in the pad dialog copies the address and the text a button tool must send', clip === wantClip && await ev(`${el('pCopy')}.textContent === 'Copied' && /^\\s*For button tools \\(Stream Deck, Macro Deck\\u2026\\)\\s*Copied\\s*$/.test(${el('pCopy')}.parentNode.textContent)`), clip.replace(/\n/g, ' | '));
    // what was copied, sent the way a button tool sends it, plays the pad
    const part = k => (clip.split('\n').find(l => l.startsWith(k + ': ')) || '').slice(k.length + 2);
    r = await req(part('Method'), part('Address').replace(base, ''), part('Body'), { 'Content-Type': part('Header').replace('Content-Type: ', '') }); p = await ev('peak(700)');
    check('sending what was copied plays the pad', r.status === 200 && r.json.ok === true && p.send > 0.05, r.text + ', ' + f(p));
    await ev('__tm.stopAll(); 1'); await sleep(1500);
    check('"Copied" goes back to "Copy"', await ev(`${el('pCopy')}.textContent`) === 'Copy');
    // two pads with one name: a name would play the first of them, so the second is copied by its id
    r = await req('POST', '/api/upload?kind=pads&name=Renamed.wav', wav(1, 0.5, 660), octet);
    const twinId = r.json.id; await sleep(400);
    await ev(`${el('dlgPad')}.close(); openPadDialog("${twinId}"); ${el('pCopy')}.click(); 1`); await sleep(200);
    clip = await ev('window.__clip');
    const byId = part('Body') === JSON.stringify({ type: 'play', id: twinId });
    // a name typed in the box is copied the way it will be saved
    await ev(`${el('pName')}.value = '  Big   "Horn" '; ${el('pCopy')}.click(); 1`); await sleep(200);
    clip = await ev('window.__clip');
    check('a pad that shares its name is copied by id, and a name typed in the box is copied as it will be saved', byId && part('Body') === '{"type":"play","name":"Big Horn"}', part('Body'));
    // a browser that refuses the clipboard: the text is copied the older way, and the same text
    const old = await ev(`(async () => { navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); let got = null;
      document.execCommand = c => { const a = document.activeElement; got = c + ':' + (a && a.tagName === 'TEXTAREA' ? a.value : ''); return true; };
      ${el('dlgPad')}.close(); openPadDialog("${padId}"); ${el('pCopy')}.click(); await new Promise(r => setTimeout(r, 200)); delete document.execCommand;
      const out = [got, ${el('pCopy')}.textContent, ${el('dlgPad')}.querySelectorAll('textarea').length]; ${el('dlgPad')}.close(); return out; })()`);
    check('"Copy" still works when the browser refuses the clipboard', old[0] === 'copy:' + wantClip.replace('"name":"Renamed"', `"id":"${padId}"`) && old[1] === 'Copied' && old[2] === 0, JSON.stringify(old));
    await post('/api/remove', { kind: 'pads', id: twinId }); await sleep(300);

    // the phone remote. "The phone" is this test's own requests to the phone server, which listens on 127.0.0.1 here.
    const qr = require('../public/qr.js');
    const preq = (method, p, obj, token) => new Promise(resolve => {
      const headers = Object.assign(obj ? { 'Content-Type': 'application/json' } : {}, token ? { 'X-TalkMix-Token': token } : {});
      const q = http.request(`http://127.0.0.1:${PPORT}${p}`, { method, headers, agent: false }, res => { let t = ''; res.on('data', d => t += d); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch { } resolve({ status: res.statusCode, json: j, text: t }); }); });
      q.on('error', e => resolve({ status: 0, text: e.code })); q.end(obj ? JSON.stringify(obj) : undefined);
    });
    const portShut = async () => (await preq('GET', '/')).status === 0;
    const srv = async () => (await req('GET', '/api/state')).json;
    await ev(`window.__ph = () => { const g = id => document.getElementById(id), see = e => e.getClientRects().length > 0;
      return { on: g('phoneOn').checked, box: see(g('phoneBox')), live: see(g('phoneLive')), wait: see(g('phoneWait')), url: g('phoneUrl').textContent, code: g('phoneCode').textContent, err: see(g('phoneErr')) ? g('phoneErr').textContent : '', paused: see(g('phonePaused')) ? g('phonePaused').textContent : '',
        qr: see(g('phoneQr')), how: g('phoneHow').textContent, net: see(g('phoneAddr')), nets: [...g('phoneAddr').options].map(o => o.value + '=' + o.textContent), text: g('phoneBox').innerText,
        list: [...g('phoneList').children].map(li => [li.dataset.id || '', ...[...li.children].map(c => c.textContent), li.children.length ? '' : li.textContent]) }; };
      // the square as it was really drawn: one letter per square, read back from the picture (middle and corner of each square)
      window.__qr = () => { const c = document.getElementById('phoneQr'), n = +c.dataset.modules, m = c.width / (n + 8), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const dark = (x, y) => d[(y * c.width + x) * 4] < 128, rows = [];
        for (let y = 0; y < n + 8; y++) { let row = ''; for (let x = 0; x < n + 8; x++) { const a = dark(x * m + (m >> 1), y * m + (m >> 1)), b = dark(x * m, y * m), e = dark(x * m + m - 1, y * m + m - 1); row += a !== b || a !== e ? '?' : a ? '1' : '0'; } rows.push(row); }
        return { n, m, w: c.width, h: c.height, css: c.getBoundingClientRect().width, rows }; }; 1`);
    const ph = () => ev('__ph()');
    // the same text as a grid worked out here, with the 4 light squares of margin on every side
    const grid = text => { const q = qr.make(text), blank = '0'.repeat(q.size + 8); return { n: q.size, rows: [blank, blank, blank, blank, ...q.rows.map(row => '0000' + row.join('') + '0000'), blank, blank, blank, blank] }; };
    const qrRight = async s => { const got = await ev('__qr()'), want = grid(s.url + '#' + s.code); return [got.n === want.n && got.w === got.h && Number.isInteger(got.m) && got.css >= 180 && got.rows.join() === want.rows.join(), `${got.n} squares, ${want.n} expected, ${got.m} px each, ${got.css} px wide`]; };

    await cdp('Emulation.setDeviceMetricsOverride', { width: 1180, height: 780, deviceScaleFactor: 1, mobile: false });      // about what TalkMix's own window gives the page
    await ev(`${el('btnSettings')}.click(); 1`); await sleep(600);
    let s = await ph();
    check('the phone remote is off to begin with: nothing of it shows, and its port is closed', !s.on && !s.box && await portShut() && (await srv()).phone.on === false, JSON.stringify([s.on, s.box]));
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => (await ph()).live);
    s = await ph(); let st2 = await srv();
    check('switching it on shows the address and the code', s.on && s.box && s.live && !s.wait && !s.err && s.url === `http://127.0.0.1:${PPORT}/` && /^\d{6}$/.test(s.code) && s.code === st2.rt.phone.code && st2.phone.on === true && (await preq('GET', '/')).status === 200, s.url + ' and a code of ' + s.code.length + ' digits');
    check('and says how to use it, with the warning about the home Wi-Fi', /point it at the square, or type the address and the code/.test(s.text) && /same Wi-Fi as this PC/.test(s.text) && /Only use this on your own home Wi-Fi: anyone on the same Wi-Fi could press your pads\./.test(s.text) && s.list.length === 1 && s.list[0][1] === 'No phone is paired yet.', s.text.replace(/\s+/g, ' ').replace(/\d{6}/g, '(a code)').slice(0, 80));
    check('it says what Windows will ask and what to do when the phone cannot open the page', /Windows may ask once about "Node\.js JavaScript Runtime"\. That is TalkMix\. Choose Allow\./.test(s.text) && /Phone cannot open the page\? Check it is on the same Wi-Fi as this PC\./.test(s.text) && /set your Wi-Fi to "Private network"/.test(s.text) && !/Choose Private networks/.test(s.text) && !s.paused);
    // the box is taller than what is left of the dialog: switching on must bring all of it into view (half a square cannot be scanned)
    const inView = await ev(`(() => { const d = ${el('dlgSettings')}, r = d.getBoundingClientRect(), q = ${el('phoneQr')}.getBoundingClientRect(), b = ${el('phoneSec')}.getBoundingClientRect();
      return { ok: q.top >= r.top && q.bottom <= r.bottom && b.bottom <= r.bottom + 1 && q.height >= 180, scrolled: d.scrollTop, dialog: [Math.round(r.top), Math.round(r.bottom)], square: [Math.round(q.top), Math.round(q.bottom)], box: Math.round(b.bottom) }; })()`);
    check('switching it on brings the whole square and what to do into view', inView.ok && inView.scrolled > 0, JSON.stringify(inView));
    let [okQr, qrNote] = await qrRight(s);
    check('the square code is drawn with the right number of squares, each one right, on white with a margin of 4', s.qr && okQr && grid(s.url + '#' + s.code).n === 29, qrNote);
    check('"Network" is not offered while the PC has one address', !s.net, JSON.stringify(s.nets));
    const code1 = s.code;
    await ev(`${el('phoneNewCode')}.click(); 1`);
    await waitFor(async () => (await ph()).code !== code1);
    s = await ph(); [okQr, qrNote] = await qrRight(s);
    r = await preq('POST', '/pair', { code: code1, name: 'Old code' });
    check('"New code" shows another code, draws its square, and the old code no longer works', /^\d{6}$/.test(s.code) && s.code !== code1 && okQr && r.status === 403 && s.list[0][1] === 'No phone is paired yet.', (s.code !== code1 ? 'another code' : 'the same code') + ', old code: ' + r.status);
    // a phone pairs with the code on show
    const code2 = s.code;
    r = await preq('POST', '/pair', { code: code2, name: 'Kitchen &amp; tablet' });
    const token = r.json && r.json.token;
    await waitFor(async () => { const x = await ph(); return x.list[0][0] !== '' && x.code !== code2; });
    s = await ph(); st2 = await srv();
    check('a paired phone appears in the list, with its name as plain text, the day and "Remove"', r.status === 200 && s.list.length === 1 && s.list[0][1] === 'Kitchen &amp; tablet' && /^paired .*\d{4}/.test(s.list[0][2]) && s.list[0][3] === 'Remove' && s.code !== code2, JSON.stringify(s.list));
    check('the window is never told a phone\'s secret', st2.phone.devices.length === 1 && Object.keys(st2.phone.devices[0]).sort().join() === 'added,id,name,used' && !JSON.stringify(st2).includes(token), Object.keys(st2.phone.devices[0] || {}).join());
    const notUsed = s.list[0][2];
    r = await preq('POST', '/cmd', { type: 'play', id: padId }, token); p = await ev('peak(700)');
    check('a press on the phone plays the pad in the window', r.status === 200 && p.send > 0.05, r.status + ', ' + f(p));
    await ev('__tm.stopAll(); 1');
    await waitFor(async () => /last used/.test((await ph()).list[0][2]));
    s = await ph();
    check('the list says when each phone was last used', /^paired .*\d{4}, not used yet$/.test(notUsed) && /^paired .*\d{4}, last used today$/.test(s.list[0][2]), notUsed + ' -> ' + s.list[0][2]);

    // The phone's Music tab, with the real window behind it: play a song by its id, what the phone is told is playing,
    // shuffle, repeat and the two music levels. ("The phone" is still this test's own requests. Nothing is heard:
    // the hidden browser's sound is muted.)
    {
      const deckOf = async () => (await preq('GET', '/deck', null, token)).json || { music: {}, songs: [] };
      const mus = async () => (await deckOf()).music || {};
      const win = () => ev(`(() => { const m = __tm.A.musicEl, s = __tm.state().music; return { cur: __tm.A.cur, paused: m.paused, at: m.currentTime, n: __tm.now.n, shuffle: s.shuffle, repeat: s.repeat, send: s.send, mon: s.mon, items: s.items.length }; })()`);
      const js = x => JSON.stringify(x);
      await post('/api/patch', { set: { 'music.shuffle': false, 'music.repeat': false, 'music.send': 0.5, 'music.mon': 0.5 } });
      r = await req('POST', '/api/upload?kind=music&name=Second.wav', wav(3, 0.4, 550), { 'Content-Type': 'application/octet-stream' });
      const song2 = r.json.id;                              // 3 seconds long, and the last song on the list
      await ev('__tm.A.musicEl.pause(); 1'); await sleep(800);

      // a whole song, from a tap on the phone to its end, with nobody touching it
      const w0 = await win();
      r = await preq('POST', '/cmd', { type: 'music', action: 'play', id: song2 }, token);
      let t0 = Date.now(), m = {};
      await waitFor(async () => { m = await mus(); return m.id === song2 && m.paused === false && m.dur > 0; }, 3000);
      const told = Date.now() - t0;
      let w = await win();
      p = await ev('peak(400)');
      check('a tap on a song on the phone: that song is loaded in the window and plays from its start, and the phone is told so within a second', r.status === 200 && told < 1000 && w.cur === song2 && !w.paused && w.at < 1.2 && Math.abs(m.dur - 3) < 0.1 && p.send > 0.02 && p.mon > 0.02, told + ' ms, ' + js(m) + ', ' + f(p));
      await sleep(500);
      m = await mus(); w = await win();
      const follows = !w.paused && Math.abs(m.pos - w.at) < 0.6;
      const where = m.pos.toFixed(1) + ' on the phone, ' + w.at.toFixed(1) + ' in the window';
      await waitFor(async () => (await win()).paused, 5000);      // the last song, and "Repeat" is off: the music stops at its end
      await sleep(700);
      m = await mus(); w = await win();
      check('the place the phone is told follows the song; when the music stops at the end of the list the phone is told so; and the whole song took only a handful of reports', follows && w.paused && w.cur === song2 && m.id === song2 && m.paused === true && m.pos < 0.3 && w.n - w0.n >= 2 && w.n - w0.n <= 5,
        where + '; at the end ' + js(m) + '; ' + (w.n - w0.n) + ' reports');

      // pause from the phone, and a jump inside the song made at the PC
      await preq('POST', '/cmd', { type: 'music', action: 'play', id: songId }, token);      // 6 seconds long
      await waitFor(async () => { m = await mus(); return m.id === songId && m.paused === false; }, 3000);
      await sleep(500);
      await preq('POST', '/cmd', { type: 'music', action: 'toggle' }, token);
      t0 = Date.now();
      await waitFor(async () => (m = await mus()).paused === true, 3000);
      const pausedIn = Date.now() - t0, stood = m.pos;
      await sleep(700);
      m = await mus(); w = await win();
      const still = w.paused && m.id === songId && m.pos === stood && Math.abs(m.pos - w.at) < 0.5;
      await ev('__tm.A.musicEl.currentTime = 4; 1');
      t0 = Date.now();
      await waitFor(async () => Math.abs((m = await mus()).pos - 4) < 0.3, 3000);
      const jumpIn = Date.now() - t0;
      check('pause from the phone, and a jump inside the song made at the PC: the phone is told within a second each time, and a paused song stands still', pausedIn < 1000 && still && jumpIn < 1000 && m.paused === true && Math.abs(m.pos - 4) < 0.3, 'pause after ' + pausedIn + ' ms at ' + stood + ', jump after ' + jumpIn + ' ms: ' + js(m));

      // what the window does with a music command it does not know: nothing
      const b4 = await win();
      await ev(`onCmd({ type: 'music', action: 'seek', id: "${song2}", pos: 1 }); onCmd({ type: 'music', action: 'load', id: "${song2}" }); onCmd({ type: 'music' }); onCmd({ type: 'music', action: 'play' });
        onCmd({ type: 'music', action: 'play', id: 'gone00000000' }); onCmd({ type: 'music', action: 'play', id: 7 }); onCmd({ type: 'music', action: 'previous' }); 1`);
      await sleep(400);
      w = await win();
      check('a music command the window does not know does nothing (it is not taken for "previous"), and neither does "play" for a song that is not in the deck', w.cur === b4.cur && w.cur === songId && w.paused && Math.abs(w.at - b4.at) < 0.05, js([b4.cur, b4.at]) + ' -> ' + js([w.cur, w.at]));

      // the four settings a phone may change
      const sets = [];
      for (const [key, value] of [['music.shuffle', true], ['music.repeat', true], ['music.send', 'down'], ['music.mon', 'up']]) sets.push((await preq('POST', '/set', { key, value }, token)).status);
      await waitFor(async () => { w = await win(); return w.shuffle && w.repeat && w.send === 0.4 && w.mon === 0.6; }, 3000);
      const shown = await ev(`[${el('mShuffle')}.getAttribute('aria-pressed'), ${el('mRepeat')}.getAttribute('aria-pressed'), document.querySelector('input[data-path="music.send"]').value, document.querySelector('input[data-path="music.mon"]').value].join()`);
      m = await mus();
      check('shuffle, repeat and the two music levels changed on the phone show in the window, and the phone is told the same', sets.every(x => x === 200) && w.shuffle && w.repeat && w.send === 0.4 && w.mon === 0.6 && shown === 'true,true,40,60' && m.shuffle === true && m.repeat === true && m.send === 0.4 && m.mon === 0.6,
        sets.join(' ') + ', the window shows ' + shown + ', the phone is told ' + js(m));
      await post('/api/patch', { set: { 'music.shuffle': false, 'music.repeat': false, 'music.send': 0.5, 'music.mon': 0.5 } });

      // the song that is playing is removed in the window
      await preq('POST', '/cmd', { type: 'music', action: 'play', id: song2 }, token);
      await waitFor(async () => (await mus()).id === song2, 3000);
      await ev(`document.querySelector('#trackList li[data-id="${song2}"] button').click(); 1`); await sleep(600); await ev(`document.getElementById('delYes').click(); 1`);
      await waitFor(async () => (await win()).items === 1 && (await mus()).id === '', 3000);
      m = await mus();
      const left = await deckOf();
      r = await preq('POST', '/cmd', { type: 'music', action: 'play', id: song2 }, token);
      await ev(`onCmd({ type: 'music', action: 'play', id: "${song2}" }); 1`);      // a tap that was still on its way when the song went
      await sleep(400);
      w = await win();
      check('the song that is playing is removed in the window: the phone is told that nothing is loaded, cannot play it any more, and a tap that was still on its way does nothing', m.id === '' && m.paused === true && m.pos === 0 && left.songs.length === 1 && left.songs[0].id === songId && r.status === 404 && w.cur === null && w.paused,
        js(m) + ', ' + left.songs.length + ' song left, the late tap: ' + r.status + ', loaded in the window: ' + w.cur);

      // play or pause with no song loaded (what the round button on the phone's page sends): the first song starts,
      // and the same button then pauses it
      r = await preq('POST', '/cmd', { type: 'music', action: 'toggle' }, token);
      await waitFor(async () => { m = await mus(); return m.id === songId && m.paused === false; }, 3000);
      const started = await win(), toldStart = m;
      const r2 = await preq('POST', '/cmd', { type: 'music', action: 'toggle' }, token);
      await waitFor(async () => (m = await mus()).paused === true, 3000);
      w = await win();
      check('play or pause from the phone with no song loaded starts the first song, and the phone is told so; pressed again it pauses it', r.status === 200 && r2.status === 200 && toldStart.id === songId && toldStart.paused === false && started.cur === songId && !started.paused && m.id === songId && m.paused === true && w.paused,
        'started: ' + js(toldStart) + ', then: ' + js(m));

      // The phone's own page, in a second hidden browser of its own (384 x 854, muted), with the real window behind it:
      // what is tapped on the page happens in the window, and the page shows what the window then reports.
      try {
        const pprofile = path.join(tmp, 'phone-profile');
        spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${pprofile}`, '--window-size=384,854', '--mute-audio', '--no-first-run', '--no-default-browser-check', `http://127.0.0.1:${PPORT}/`], { stdio: 'ignore' });
        let purl = null;
        for (let i = 0; i < 80 && !purl; i++) {
          await sleep(250);
          try {
            const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${util.debugPort(pprofile)}/json`, x => { let b = ''; x.on('data', d => b += d); x.on('end', () => res(JSON.parse(b))); }).on('error', rej));
            const pg = list.find(x => x.type === 'page' && x.url.startsWith(`http://127.0.0.1:${PPORT}`));
            if (pg) purl = pg.webSocketDebuggerUrl;
          } catch { }
        }
        if (!purl) throw new Error('the hidden browser for the phone page did not start');
        const pws = new WebSocket(purl);
        await new Promise((res, rej) => { pws.onopen = res; pws.onerror = rej; });
        let pseq = 0; const pwait = new Map(), blocked = [];
        pws.onmessage = e => { const x = JSON.parse(e.data); if (x.id && pwait.has(x.id)) { pwait.get(x.id)(x); pwait.delete(x.id); } else if (x.method === 'Log.entryAdded' && /Content Security Policy/i.test(x.params.entry.text)) blocked.push(x.params.entry.text); };
        const pcdp = (method, params) => new Promise((res, rej) => { const id = ++pseq; const timer = setTimeout(() => { pwait.delete(id); rej(new Error('the phone page did not answer: ' + method)); }, 20000); pwait.set(id, x => { clearTimeout(timer); res(x.result || {}); }); pws.send(JSON.stringify({ id, method, params })); });
        const pev = async expr => { const x = await pcdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (x.exceptionDetails) throw new Error('phone page: ' + JSON.stringify(x.exceptionDetails.exception || x.exceptionDetails.text)); return x.result && x.result.value; };
        await pcdp('Log.enable'); await pcdp('Runtime.enable');
        // this browser is given the key of the phone that is already paired, so no second phone gets on the list (the key is never printed)
        // (first the page itself has to be there: a browser that has only just started still shows an empty page, which has no storage)
        for (let i = 0; i < 100; i++) { if (await pev(`location.port === '${PPORT}' && document.readyState === 'complete' && !!document.getElementById('pairBtn')`).catch(() => false)) break; await sleep(100); }
        await pev(`localStorage.setItem('talkmix.phone.token', ${JSON.stringify(token)}); location.reload(); 1`);
        const see = () => pev(`(() => { const g = id => document.getElementById(id), cur = document.querySelector('#songs .song.cur');
          return { deck: document.body.classList.contains('on'), tab: g('deck').dataset.tab, pads: g('grid').children.length, songs: [...document.querySelectorAll('#songs .song .nm')].map(x => x.textContent),
            cur: cur ? cur.querySelector('.nm').textContent + ':' + cur.querySelector('.st').textContent : '', name: g('pName').textContent, time: g('pTime').textContent, line: g('nowName').textContent,
            sign: g('mToggle').classList.contains('playing') ? 'pause' : 'play', shuffle: g('shuffle').getAttribute('aria-pressed'), send: g('sendNum').textContent, stale: g('deck').classList.contains('stale'),
            wide: document.documentElement.scrollWidth > innerWidth, toast: g('toast').hidden ? '' : g('toast').textContent }; })()`).catch(() => ({ songs: [] }));
        const until = async (fn, ms) => { let v; for (let n = 0; n < (ms || 6000); n += 100) { v = await see(); if (fn(v)) return v; await sleep(100); } return v; };
        const tapOn = sel => pev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
        const secs = x => { const p = /^(\d+):(\d\d)/.exec(x || ''); return p ? +p[1] * 60 + +p[2] : -1; };
        const want = (await deckOf());
        let v = await until(x => x.deck && x.songs.length === want.songs.length && x.pads === want.pads.length && !!x.cur);
        const opened = v;
        await tapOn('#tab-music'); await tapOn('#mToggle');
        await waitFor(async () => !(await win()).paused, 4000);
        v = await until(x => /:playing$/.test(x.cur) && x.sign === 'pause');
        const playing = v, wPlaying = await win();
        await sleep(2300);
        v = await see(); w = await win();
        const counted = [secs(v.time), w.at];
        await tapOn('#shuffle');
        await waitFor(async () => (await win()).shuffle === true, 3000);
        v = await until(x => x.shuffle === 'true'); const shOn = [v.shuffle, (await win()).shuffle];
        await tapOn('#shuffle');
        await waitFor(async () => (await win()).shuffle === false, 3000);
        v = await until(x => x.shuffle === 'false'); const shOff = [v.shuffle, (await win()).shuffle];
        const sendWas = (await win()).send;
        await tapOn('#sendUp');
        await waitFor(async () => (await win()).send !== sendWas, 3000);
        v = await until(x => x.send === String(Math.round((sendWas + 0.1) * 100))); const up = [v.send, (await win()).send];
        await tapOn('#sendDown');
        await waitFor(async () => Math.abs((await win()).send - sendWas) < 0.001, 3000);
        v = await until(x => x.send === String(Math.round(sendWas * 100))); const down = [v.send, (await win()).send];
        await sleep(600);
        await tapOn('#songs .song');                               // the first song on the list again: from its start
        await waitFor(async () => { const x = await win(); return !x.paused && x.at < 1; }, 3000);
        const again = await win();
        await tapOn('#tab-pads');
        await pev(`document.getElementById('grid').children[${want.pads.findIndex(x => x.id === padId)}].click(); 1`);
        const padOn = await waitFor(() => ev(`__tm.A.playing.has("${padId}")`), 3000);
        await tapOn('#stopAll');
        const padOff = await waitFor(() => ev('__tm.A.playing.size === 0'), 3000);
        await tapOn('#mToggle');                                   // the bar is on the Pads tab too: pause
        await waitFor(async () => (await win()).paused, 3000);
        v = await until(x => /:paused$/.test(x.cur) && x.sign === 'play');
        const paused = v;
        const calm = !v.wide && !v.stale && blocked.length === 0;
        try { await pcdp('Browser.close'); } catch { }
        try { pws.close(); } catch { }
        m = await mus();
        check('the phone\'s own page with the real window behind it (a second hidden browser, 384 x 854): it shows the pads and songs, and the loaded song as paused; play starts it in the window, the page says "playing" and counts its time; Shuffle, "They hear" up and down, a tap on a song, a tap on a pad, "Stop all" and pause all happen in the window and show on the page; nothing is wider than the screen and the browser blocked nothing',
          opened.deck && opened.tab === 'pads' && /:paused$/.test(opened.cur) && opened.sign === 'play' && opened.line === opened.songs[0] &&
          !wPlaying.paused && wPlaying.cur === songId && playing.name === playing.songs[0] && counted[0] >= 1 && Math.abs(counted[0] - counted[1]) <= 1.6 &&
          shOn.join() === 'true,true' && shOff.join() === 'false,false' && Math.abs(up[1] - (sendWas + 0.1)) < 0.001 && Math.abs(down[1] - sendWas) < 0.001 &&
          !again.paused && again.at < 1 && again.cur === songId && padOn && padOff && /:paused$/.test(paused.cur) && m.paused === true && calm,
          js({ opened: [opened.tab, opened.pads, opened.songs.length, opened.cur, opened.sign], playing: [playing.cur, playing.sign], counted, shOn, shOff, up, down, again: [again.paused, again.at], padOn, padOff, paused: [paused.cur, paused.sign], wide: v.wide, stale: v.stale, blocked: blocked.length }));
      } catch (e) {      // the checks after this one are still made; the hidden browser is stopped with the others at the end
        check('the phone\'s own page with the real window behind it: the check could not be made', false, String(e && e.message || e).slice(0, 300));
      }

      // The window's reports of what is playing (POST /api/now), when they go wrong. The page's own way of sending
      // requests is wrapped here, for these checks only: a report can be made to fail, or to take its time, and it is
      // counted how many are on their way at once. Nothing else of the page is touched, and it is put back afterwards.
      try {
        await ev(`(() => { const f = window.fetch; window.__fetch0 = f; window.__now = { fail: 0, failed: 0, slow: 0, flying: 0, most: 0, sent: 0 };
          window.fetch = function (u, o) {
            const n = window.__now;
            if (String(u).indexOf('/api/now') < 0) return f.call(window, u, o);
            if (n.fail > 0) { n.fail--; n.failed++; return Promise.reject(new TypeError('test: this report does not arrive')); }
            n.sent++; n.flying++; n.most = Math.max(n.most, n.flying);
            const go = () => f.call(window, u, o).finally(() => { n.flying--; });
            return n.slow ? new Promise(r => setTimeout(r, n.slow)).then(go) : go();
          }; return 1; })()`);
        await preq('POST', '/cmd', { type: 'music', action: 'play', id: songId }, token);
        await waitFor(async () => { const x = await mus(); return x.id === songId && x.paused === false; }, 4000);
        await ev('__tm.A.musicEl.pause(); 1');
        await waitFor(async () => (await mus()).paused === true, 4000);
        await sleep(600);
        // (1) a report that fails is sent again: the next two do not arrive, the third does
        let n0 = (await win()).n;
        await ev('window.__now.fail = 2; 1');
        await preq('POST', '/cmd', { type: 'music', action: 'toggle' }, token);
        let t0 = Date.now();
        let ok = await waitFor(async () => { const x = await mus(); return x.id === songId && x.paused === false; }, 8000);
        let took = Date.now() - t0;
        check('a report of what is playing that does not arrive is sent again: two fail one after the other, and the phone is still told that the song plays', ok && took > 1500 && await ev('window.__now.failed') === 2,
          'told after ' + took + ' ms; ' + await ev('window.__now.failed') + ' reports failed, ' + ((await win()).n - n0) + ' were sent in all');
        // (2) one report on its way at a time, and the last state is what the server ends up with
        await ev('__tm.A.musicEl.pause(); 1'); await sleep(900);
        await ev('window.__now.slow = 700; window.__now.most = 0; window.__now.sent = 0; 1');
        await ev('__tm.A.musicEl.currentTime = 2; 1'); await sleep(300);
        await ev('__tm.A.musicEl.play(); 1'); await sleep(300);
        await ev('__tm.A.musicEl.pause(); 1'); await sleep(300);
        await ev('__tm.A.musicEl.currentTime = 1; 1');
        await sleep(4000);
        let m2 = await mus(), w2 = await win();
        const most = await ev('window.__now.most'), sentN = await ev('window.__now.sent');
        check('reports that take their time (0.7 s each) while the song is moved, started, paused and moved again: never more than one is on its way, and what the phone is told in the end is the last of it', most === 1 && sentN >= 2 && m2.id === songId && m2.paused === true && Math.abs(m2.pos - 1) < 0.3 && w2.paused,
          'most on their way at once: ' + most + ', sent: ' + sentN + ', the phone is told ' + js(m2) + ', the window is at ' + w2.at.toFixed(2));
        await ev('window.__now.slow = 0; 1');
        // (3) a new connection of the window to the server: what the old one said is forgotten, and the window says it again
        n0 = (await win()).n;
        await ev(`(() => { __tm.A.es.close(); connectEvents(); return 1; })()`);
        t0 = Date.now();
        ok = await waitFor(async () => { const x = await mus(), y = await win(); return y.n > n0 && x.id === songId && x.paused === true && Math.abs(x.pos - 1) < 0.3; }, 5000);
        check('the window connects to the server anew (as after the PC slept): it reports what is playing again by itself, and the phone is told the same as before', ok, 'after ' + (Date.now() - t0) + ' ms, ' + ((await win()).n - n0) + ' report(s), the phone is told ' + js(await mus()));
        // (4) every 15 seconds while a song is loaded, also while it is paused
        await sleep(500);
        n0 = (await win()).n;
        await sleep(16500);
        const n1 = (await win()).n;
        check('while a song is loaded and paused and nothing changes, the window still reports once every 15 seconds, so a report that went wrong is put right', n1 - n0 >= 1 && n1 - n0 <= 2, (n1 - n0) + ' report(s) in 16.5 seconds');
        // (5) the song ends by itself and Repeat is on: the phone is told what plays next
        await post('/api/patch', { set: { 'music.repeat': true } });
        await ev('__tm.A.musicEl.currentTime = 5.2; __tm.A.musicEl.play(); 1');
        ok = await waitFor(async () => { const x = await mus(), y = await win(); return x.id === y.cur && x.paused === false && x.pos < 2 && y.at < 2 && !y.paused; }, 6000);
        check('a song ends by itself and Repeat is on: the phone is told what plays next, from its start', ok, 'the phone is told ' + js(await mus()) + ', the window has ' + js(await win()));
        await ev('__tm.A.musicEl.pause(); 1');
        await post('/api/patch', { set: { 'music.repeat': false } });
      } catch (e) { check('the window\'s reports of what is playing, when they go wrong: the checks could not be made', false, String(e && e.stack || e).slice(0, 400)); }
      await ev('if (window.__fetch0) window.fetch = window.__fetch0; 1').catch(() => { });
      await sleep(500);
    }
    await ev(`${el('phoneList')}.querySelector('button').click(); 1`);
    await waitFor(async () => (await ph()).list[0][0] === '');
    s = await ph(); r = await preq('GET', '/pads', null, token);
    check('"Remove" takes the phone off the list and its buttons stop working', s.list.length === 1 && s.list[0][1] === 'No phone is paired yet.' && r.status === 401 && (await srv()).phone.devices.length === 0, JSON.stringify(s.list) + ', phone gets ' + r.status);
    // someone on the network guesses codes: the window says that pairing is paused, and "New code" opens it again
    const codeB4 = s.code;
    for (let i = 0; i < 5; i++) await preq('POST', '/pair', { code: codeB4 === '123456' ? '654321' : '123456', name: 'guess' });
    await waitFor(async () => !!(await ph()).paused);
    const pausedNow = await ph();
    r = await preq('POST', '/pair', { code: pausedNow.code, name: 'right, but paused' });
    await ev(`${el('phoneNewCode')}.click(); 1`);
    await waitFor(async () => { const x = await ph(); return !x.paused && x.code !== pausedNow.code; });
    s = await ph();
    const r5 = await preq('POST', '/pair', { code: s.code, name: 'After new code' });
    await waitFor(async () => (await ph()).list[0][0] !== '');
    s = await ph();
    check('wrong codes: the window says that pairing is paused, and "New code" opens it again', /^Someone typed wrong codes, so pairing is paused/.test(pausedNow.paused) && /press "New code"/.test(pausedNow.paused) && pausedNow.code !== codeB4 && pausedNow.live && r.status === 429 && !s.paused && r5.status === 200 && s.list.length === 1 && s.list[0][1] === 'After new code',
      pausedNow.paused.slice(0, 60) + ' | right code while paused: ' + r.status + ', after "New code": ' + r5.status);
    await ev(`${el('phoneList')}.querySelector('button').click(); 1`);
    await waitFor(async () => (await ph()).list[0][0] === '');
    s = await ph();
    // the square cannot be made (qr.js missing or broken): the address and the code are still there, as text
    await ev(`window.__make = TalkMixQR.make; TalkMixQR.make = () => { throw new Error('test'); }; ${el('phoneNewCode')}.click(); 1`);
    const code3 = s.code;
    await waitFor(async () => (await ph()).code !== code3);
    s = await ph();
    const noQr = !s.qr && s.live && s.url === `http://127.0.0.1:${PPORT}/` && /^\d{6}$/.test(s.code) && /type the address, then the code/.test(s.how) && !/square/.test(s.how) && await ev(`${el('dlgSettings')}.open && __tm.A.ctx.state === 'running'`);
    await ev(`TalkMixQR.make = window.__make; ${el('phoneNewCode')}.click(); 1`);
    await waitFor(async () => { const x = await ph(); return x.code !== s.code && x.qr; });
    const back = await ph(); [okQr, qrNote] = await qrRight(back);
    check('without the square code the address and the code are shown as text, and the window carries on', noQr && back.qr && okQr && /square/.test(back.how), s.how);
    // two home networks (made up here: the server is on 127.0.0.1 only): the picker shows, and a choice is saved
    const nets = await ev(`(() => { __tm.state().rt.phone.addrs = [{ addr: '192.168.1.100', name: 'Wi-Fi' }, { addr: '10.99.0.12', name: 'meshvpn0' }]; __tm.renderPhone();
      const out = __ph(), sel = ${el('phoneAddr')}; sel.value = '10.99.0.12'; sel.dispatchEvent(new Event('change')); return out; })()`);
    await waitFor(async () => (await srv()).phone.addr === '10.99.0.12');
    st2 = await srv(); await sleep(200); s = await ph();
    check('"Network" is offered when the PC has two addresses, and the choice is saved', nets.net && nets.nets.join('|') === '=Automatic (Wi-Fi)|192.168.1.100=Wi-Fi (192.168.1.100)|10.99.0.12=meshvpn0 (10.99.0.12)' && st2.phone.addr === '10.99.0.12' && !s.net, nets.nets.join('|') + ' -> saved ' + st2.phone.addr);
    await post('/api/patch', { set: { 'phone.addr': '' } });
    // the port is taken by another program: the window says so
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => (await srv()).phone.on === false && await portShut());
    s = await ph();
    const offNow = !s.on && !s.box;
    blocker = net.createServer(k => k.destroy());
    await new Promise((res, rej) => { blocker.once('error', rej); blocker.listen(PPORT, '127.0.0.1', res); });
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => !!(await ph()).err);
    s = await ph();
    check('when the phone remote cannot start, the window says why and shows no code', s.on && s.box && !s.live && !s.wait && s.err === `Another program is using port ${PPORT}, so the phone remote cannot start.` && await ev(`${el('phoneErr')}.getAttribute('role') === 'status'`), s.err);
    await new Promise(res => blocker.close(res)); blocker = null;
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => (await srv()).phone.on === false);
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => (await ph()).live);
    s = await ph();
    const again = s.live && !s.err && /^\d{6}$/.test(s.code);
    await ev(`${el('phoneOn')}.click(); 1`);
    await waitFor(async () => (await srv()).phone.on === false && await portShut());
    s = await ph();
    check('it starts again once the port is free, and switching it off hides it and closes the port', offNow && again && !s.on && !s.box && await portShut(), JSON.stringify([offNow, again, s.on, s.box]));
    await ev(`${el('dlgSettings')}.close(); 1`);
    await cdp('Emulation.clearDeviceMetricsOverride');

    // the folds survive a reload of the window
    await ev('window.__before = 1'); await cdp('Page.reload');
    for (let i = 0; i < 80; i++) { await sleep(250); try { if (await ev('!window.__before && !!(window.__tm && window.__tm.A.micStream)')) break; } catch { } }
    check('folded cards are still folded after the window is reloaded', await folds() === 'BUTTON false true | BUTTON false true' && await ev('!!(window.__tm && __tm.A.micStream)'), await folds());
    await ev(`document.getElementById('foldMixer').click(); document.getElementById('foldMusic').click(); 1`);
    check('and they open again', await folds() === 'BUTTON true false | BUTTON true false', await folds());
    // storage that cannot be written must not make the fold buttons dead
    await ev(`(() => { window.__set = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('blocked'); }; document.getElementById('foldMixer').click(); return 1; })()`);
    const blocked = await fold('foldMixer');
    await ev(`(() => { Storage.prototype.setItem = window.__set; document.getElementById('foldMixer').click(); return 1; })()`);
    check('a fold button still works when the choice cannot be saved', blocked === 'BUTTON false true' && await fold('foldMixer') === 'BUTTON true false', blocked);

    r = await req('GET', '/api/state');
    check('settings were saved', fs.existsSync(path.join(tmp, 'data', 'state.json')) && r.json.pads.items.length === 1 && r.json.music.items.length === 1);

    // Music that was never folded or opened by hand: open while it has songs, and it stays open when the last song goes
    await ev(`localStorage.removeItem('talkmix.fold.music'); window.__before = 1`); await cdp('Page.reload');
    for (let i = 0; i < 80; i++) { await sleep(250); try { if (await ev('!window.__before && !!(window.__tm && window.__tm.A.micStream)')) break; } catch { } }
    const opened = await fold('foldMusic');
    await post('/api/remove', { kind: 'music', id: songId }); await sleep(500);
    check('Music with songs starts open, and does not fold shut by itself when the last song is removed', opened === 'BUTTON true false' && await fold('foldMusic') === 'BUTTON true false' && await ev(`localStorage.getItem('talkmix.fold.music') === null && document.querySelectorAll('#trackList li').length === 0`), opened + ' -> ' + await fold('foldMusic'));
    // no pads at all: one message, not two, and no tip about clicking pads that are not there
    await post('/api/remove', { kind: 'pads', id: padId }); await sleep(500);
    await type('abc');
    check('with no pads at all only "No pads yet" shows', await ev(`document.getElementById('padNone').hidden && /No pads yet/.test(document.getElementById('padGrid').textContent) && document.getElementById('padHint').hidden`), await ev(`document.getElementById('padGrid').textContent + ' | ' + document.getElementById('padNone').textContent`));
    await type('');

    // --- the server knows its window by a cookie (not by the Referer, which an add-on can write) ---
    check('the window works without a Referer on its requests, and its own code cannot read the cookie',
      await ev(`fetch('/api/state', { cache: 'no-store', referrerPolicy: 'no-referrer' }).then(r => r.json()).then(j => j.app === 'talkmix' && !!j.devices)`) === true &&
      await ev(`fetch('/api/file?id=nope', { referrerPolicy: 'no-referrer' }).then(r => r.status)`) === 404 && await ev('!/talkmix_/.test(document.cookie)') === true);
    // a browser that throws the cookie away: the window is a stranger to the server, and says so instead of "Starting..." for ever
    await cdp('Network.clearBrowserCookies');
    const stranger = await ev(`Promise.all([fetch('/api/events?role=engine&id=x').then(r => r.status), fetch('/api/state', { cache: 'no-store' }).then(r => r.json()).then(j => Object.keys(j).sort().join())]).then(a => a.join(' '))`);
    await ev('checkRefused(); 1'); await sleep(700);
    const refusedLine = await stat();
    await ev('window.__before = 1'); await cdp('Page.reload');
    for (let i = 0; i < 80; i++) { await sleep(250); try { if (await ev('!window.__before && !!(window.__tm && window.__tm.A.micStream)')) break; } catch { } }
    for (let i = 0; i < 20 && /Starting/.test(await stat()); i++) await sleep(100);
    check('without its cookie the window is refused and says so in plain words; opening the page again puts it right', stranger === '403 pads,rt,tap' && /^bad: This window cannot connect to TalkMix\. Close it and start TalkMix again\./.test(refusedLine) &&
      !/cannot connect/.test(await stat()) && await ev(`fetch('/api/state', { cache: 'no-store' }).then(r => r.json()).then(j => j.app === 'talkmix' && j.rt.engines === 1)`) === true, stranger + ' | ' + refusedLine + ' | then: ' + await stat());
    ws.close();
  } catch (e) { check('test run', false, e.message); }
  cleanup();
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 800);
})();
