// Loads the Firefox add-on into a separate, headless Firefox with a throwaway profile
// (the Firefox you use is not touched) and drives its popup against a TalkMix server
// that uses a throwaway data folder.
// The add-on only knows TalkMix's real port, so this test must use that port too: TalkMix
// itself must be closed. If TalkMix is running, the test says so and stops before it does
// anything (otherwise everything below would be done to the real TalkMix and its sounds).
// The same if TalkMix is started in the moment between that look and this test's own server
// taking the port: the test goes on only once its own server has said that it is the one listening.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net');
const util = require('./util');

const PORT = 38917, MPORT = 2839, HPORT = 38979;      // HPORT: a listener of this test's own, to see what Firefox writes on the add-on's requests
let tmp = null;                                        // the throwaway folder, made once it is known that TalkMix is closed
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const getState = () => new Promise((res, rej) => http.get(`http://127.0.0.1:${PORT}/api/state`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(JSON.parse(t))); }).on('error', rej));

(async () => {
  if (await util.listening(PORT)) { console.log('TalkMix is running (port ' + PORT + ' is in use). Close TalkMix, then run this test again. Nothing was done.'); process.exit(1); }
  const firefox = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map(p => path.join(p, 'Mozilla Firefox', 'firefox.exe')).find(f => fs.existsSync(f));
  if (!firefox) { console.log('Firefox not found'); process.exit(1); }
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-addon-'));
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { TALKMIX_DATA: path.join(tmp, 'data'), TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_KEEP_ALIVE: '1', TALKMIX_NO_DEFMIC: '1' }), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  // Only a server that got the port prints this line. One that found the port taken (TalkMix was started a
  // moment ago) asks that TalkMix to show its window and leaves; then every request below would go to the
  // real TalkMix. So: wait for the line, and stop if it does not come.
  let said = '', serverGone = false;
  server.stdout.on('data', d => { if (said.length < 4000) said += d; });
  server.on('exit', () => { serverGone = true; }); server.on('error', () => { serverGone = true; });
  for (let i = 0; i < 100 && !serverGone && !said.includes('TalkMix on http://127.0.0.1:' + PORT + '/'); i++) await sleep(100);
  if (serverGone || !said.includes('TalkMix on http://127.0.0.1:' + PORT + '/')) {
    console.log('TalkMix was started while this test was getting ready (port ' + PORT + ' is in use). Close TalkMix, then run this test again. Nothing in TalkMix was changed.');
    try { server.kill(); } catch { }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
    process.exit(1);
  }
  const profile = path.join(tmp, 'profile'); fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, 'user.js'), [
    `user_pref("marionette.port", ${MPORT});`, 'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);', 'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    'user_pref("browser.aboutwelcome.enabled", false);', 'user_pref("app.update.enabled", false);',
  ].join('\n'));
  const ff = spawn(firefox, ['--headless', '--no-remote', '--profile', profile, '--marionette'], { stdio: 'ignore', env: Object.assign({}, process.env, { MOZ_DISABLE_AUTO_SAFE_MODE: '1', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' /* test instance only: lets the test look up the add-on's page address */ }) });
  let sock = null;
  const cleanup = () => {
    try { server.kill(); } catch { }
    try { if (sock) sock.destroy(); } catch { }
    try { execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: 'ignore', windowsHide: true }); } catch { }
    setTimeout(() => { try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 1500);
  };
  try {
    for (let i = 0; i < 40; i++) { try { await getState(); break; } catch { await sleep(100); } }
    // one pad so the popup has something to show
    await new Promise((res, rej) => { const r = http.request(`http://127.0.0.1:${PORT}/api/upload?kind=pads&name=Horn.wav`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' } }, x => { x.resume(); x.on('end', res); }); r.on('error', rej); r.end(Buffer.alloc(2000, 1)); });

    // Marionette: Firefox's own remote-control protocol
    for (let i = 0; i < 120 && !sock; i++) {
      await sleep(500);
      sock = await new Promise(res => { const s = net.connect(MPORT, '127.0.0.1'); s.once('connect', () => res(s)); s.once('error', () => res(null)); });
    }
    if (!sock) throw new Error('headless Firefox did not start');
    let buf = Buffer.alloc(0), id = 0; const waiters = new Map();
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const c = buf.indexOf(58); if (c < 0) return;
        const len = +buf.slice(0, c).toString(); if (buf.length < c + 1 + len) return;
        const msg = JSON.parse(buf.slice(c + 1, c + 1 + len).toString()); buf = buf.slice(c + 1 + len);
        if (Array.isArray(msg) && waiters.has(msg[1])) { const w = waiters.get(msg[1]); waiters.delete(msg[1]); msg[2] ? w.rej(new Error(msg[2].message || JSON.stringify(msg[2]))) : w.res(msg[3]); }
      }
    });
    const cmd = (name, params) => new Promise((res, rej) => { const n = ++id; waiters.set(n, { res, rej }); const j = JSON.stringify([0, n, name, params || {}]); sock.write(Buffer.byteLength(j) + ':' + j); });
    const js = async script => (await cmd('WebDriver:ExecuteScript', { script, args: [] })).value;
    await sleep(500);
    await cmd('WebDriver:NewSession', { capabilities: {} });

    let addonId = null;
    try { addonId = (await cmd('Addon:Install', { path: path.join(__dirname, '..', 'firefox-addon'), temporary: true })).value; }
    catch (e) { check('add-on installs in Firefox', false, e.message); throw e; }
    check('add-on installs in Firefox', addonId === 'talkmix@local', addonId);

    await cmd('Marionette:SetContext', { value: 'chrome' });
    const host = await js('return WebExtensionPolicy.getByID("talkmix@local").mozExtensionHostname;');
    await cmd('Marionette:SetContext', { value: 'content' });
    await cmd('WebDriver:Navigate', { url: `moz-extension://${host}/popup.html` });
    await sleep(2500);

    check('popup connects to TalkMix', await js('return !document.getElementById("online").hidden && document.getElementById("dot").className === "ok" && document.getElementById("wait").hidden;'));
    // no TalkMix window yet: pads would do nothing, so they are hidden and a button offers to open it
    check('window closed: pads hidden, "Open TalkMix" offered', await js('return document.getElementById("padSec").hidden && !document.getElementById("openRow").hidden;'));
    await js('document.getElementById("open").click();'); await sleep(300);
    // stand in for the TalkMix window: a mixer connection, as the real page makes
    const engine = http.get(`http://127.0.0.1:${PORT}/api/events?role=engine&id=test`); engine.on('error', () => { });
    const second = await new Promise(res => http.get(`http://127.0.0.1:${PORT}/api/events?role=engine&id=other`, x => { let t = ''; x.on('data', d => t += d); x.on('end', () => res(t)); }).on('error', () => res('error')));
    check('a second mixer is told to wait', second.includes('event: dup'), second.replace(/\s+/g, ' ').slice(0, 60));
    await sleep(2000);
    check('popup lists the sound pads', await js('return !document.getElementById("padSec").hidden && document.getElementById("openRow").hidden && document.querySelectorAll("#pads button").length;') === 1, await js('return document.querySelector("#pads button").textContent;'));
    const firstBtn = await js('window.__b = document.querySelector("#pads button"); return true;'); await sleep(3500);
    check('pad buttons survive a refresh (clicks are not lost)', firstBtn && await js('return window.__b === document.querySelector("#pads button");'));
    check('popup lists tabs making sound', (await js('return document.getElementById("tabs").textContent;')).includes('No tab is playing'));

    await js('document.getElementById("on").click();'); await sleep(1200);
    let s = await getState();
    check('switch turns on "send Firefox sound"', s.tap.on === true && s.tap.app === 'firefox');
    await js('const v = document.getElementById("vol"); v.value = 35; v.dispatchEvent(new Event("input"));'); await sleep(800);
    s = await getState();
    check('slider sets how loud they hear Firefox', Math.abs(s.tap.send - 0.35) < 0.001, String(s.tap.send));
    await js('document.getElementById("on").click();'); await sleep(1200);
    s = await getState();
    check('switch turns it off again', s.tap.on === false);
    // "Only this": the choice lives in the background page and covers tabs opened later
    const solo = await js(`return (async () => {
      const me = (await browser.tabs.getCurrent()).id;
      await browser.runtime.sendMessage({ solo: me });
      const t = await browser.tabs.create({ url: "about:blank", active: false });
      await new Promise(r => setTimeout(r, 700));
      const made = await browser.tabs.get(t.id);
      const st = await browser.runtime.sendMessage("getSolo");
      const mutedNew = made.mutedInfo.muted && made.mutedInfo.reason === "extension";
      await browser.runtime.sendMessage("unmuteOurs");
      await new Promise(r => setTimeout(r, 400));
      const after = await browser.tabs.get(t.id);
      const st2 = await browser.runtime.sendMessage("getSolo");
      await browser.tabs.remove(t.id);
      return JSON.stringify({ isSolo: st.solo === me, mutedNew, quiet: st.quiet.includes(t.id), unmuted: !after.mutedInfo.muted, cleared: st2.solo === null });
    })();`);
    check('"Only this" mutes a tab opened later, "Unmute the others" undoes it', solo === JSON.stringify({ isSolo: true, mutedNew: true, quiet: true, unmuted: true, cleared: true }), solo);
    check('pad button sends a play command', await js(`return fetch("http://127.0.0.1:${PORT}/api/cmd", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "play", id: "${s.pads.items[0].id}" }) }).then(r => r.status);`) === 200);

    // What Firefox writes on the add-on's requests. The server tells an add-on from TalkMix's own window and
    // from a web page by these marks (server.js, "Who is asking?"), so they are printed for whoever reads this.
    const marks = [];
    const probe = http.createServer((q, a) => {
      const h = q.headers;
      marks.push(q.method + ': Origin ' + (h.origin ? h.origin.replace(/\/\/.*/, '//(id)') : 'none') + ', Sec-Fetch-Site ' + (h['sec-fetch-site'] || 'none') + ', Sec-Fetch-Mode ' + (h['sec-fetch-mode'] || 'none') + ', Sec-Fetch-Dest ' + (h['sec-fetch-dest'] || 'none') +
        ', Referer ' + (!h.referer ? 'none' : h.referer === `http://127.0.0.1:${PORT}/` ? 'the address of TalkMix\'s own page' : 'sent') + ', Cookie ' + (h.cookie ? 'sent' : 'none'));
      q.resume(); a.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); a.end('{}');
    });
    await new Promise((res, rej) => { probe.once('error', rej); probe.listen(HPORT, '127.0.0.1', res); });
    await js(`return fetch("http://127.0.0.1:${HPORT}/", { cache: "no-store" }).then(() => fetch("http://127.0.0.1:${HPORT}/", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).then(() => true, () => false);`);
    // An add-on with access to this address may also name any page as the one its request comes from. The
    // server must not take that for TalkMix's own page (it goes by a cookie instead): printed, then tried below.
    const named = await js(`return fetch("http://127.0.0.1:${HPORT}/", { cache: "no-store", referrer: "http://127.0.0.1:${PORT}/" }).then(() => "sent", e => "refused by Firefox: " + e.message);`);
    probe.close();
    for (const line of marks) console.log('     Firefox writes on the add-on\'s ' + line);
    console.log('     ... the third one is a GET that names TalkMix\'s page as where it comes from: ' + named);
    // an add-on gets a short list of requests and nothing else (server.js, "what a browser add-on may do")
    const lim = JSON.parse(await js(`return (async () => {
      const A = "http://127.0.0.1:${PORT}", J = { "Content-Type": "application/json" };
      const st = async (p, o) => { try { return (await fetch(A + p, o)).status; } catch (e) { return 0; } };
      const s = await (await fetch(A + "/api/state", { cache: "no-store" })).json();
      return JSON.stringify({ keys: Object.keys(s).sort().join(), rt: Object.keys(s.rt).sort().join(), pad: Object.keys(s.pads.items[0]).sort().join(),
        file: await st("/api/file?id=${s.pads.items[0].id}"),
        named: await fetch(A + "/api/state", { cache: "no-store", referrer: A + "/" }).then(r => r.json()).then(j => Object.keys(j).sort().join(), e => "refused by Firefox"),
        namedFile: await st("/api/file?id=${s.pads.items[0].id}", { referrer: A + "/" }),
        namedNews: await st("/api/events", { referrer: A + "/" }),
        upload: await st("/api/upload?kind=pads&name=x.wav", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "xx" }),
        mute: await st("/api/patch", { method: "POST", headers: J, body: JSON.stringify({ set: { "mic.muted": true } }) }),
        remove: await st("/api/remove", { method: "POST", headers: J, body: JSON.stringify({ kind: "pads", id: "${s.pads.items[0].id}" }) }) });
    })();`));
    s = await getState();
    check('the add-on is told only what it shows: no file paths, no device names, nothing about phones', lim.keys === 'pads,rt,tap' && lim.rt === 'engines,send,tap' && lim.pad === 'color,id,name', JSON.stringify([lim.keys, lim.rt, lim.pad]));
    check('an add-on that names TalkMix\'s page as where its request comes from gets no more than that', (lim.named === 'pads,rt,tap' || lim.named === 'refused by Firefox') && (lim.namedFile === 403 || lim.namedFile === 0) && (lim.namedNews === 403 || lim.namedNews === 0), JSON.stringify([lim.named, lim.namedFile, lim.namedNews]));
    check('an add-on cannot read a sound file, add or remove sounds, or mute the microphone', lim.file === 403 && lim.upload === 403 && lim.mute === 403 && lim.remove === 403 && s.pads.items.length === 1 && s.mic.muted === false, JSON.stringify([lim.file, lim.upload, lim.mute, lim.remove]));

    // a normal web page must not be able to do the same
    await cmd('WebDriver:Navigate', { url: 'about:blank' });
    await cmd('WebDriver:Navigate', { url: 'data:text/html,<p>outsider</p>' });
    const outsider = await js(`return fetch("http://127.0.0.1:${PORT}/api/patch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ set: { "tap.on": true } }) }).then(r => "status " + r.status, e => "blocked");`);
    s = await getState();
    check('an ordinary web page cannot control TalkMix', outsider !== 'status 200' && s.tap.on === false, outsider);
    try { engine.destroy(); } catch { }
    try { await cmd('Marionette:Quit', { flags: ['eForceQuit'] }); } catch { }
  } catch (e) { check('test run', false, e.message); }
  cleanup();
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 2000);
})();
