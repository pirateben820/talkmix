// After the PC sleeps and wakes, the TalkMix window loses its connection for a while.
// The server must not quit while that window is still open, and must quit once it is closed.
// Uses its own port and a throwaway data folder; the real TalkMix is not touched.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const util = require('./util');

const PORT = 38931;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-sleep-'));
const data = path.join(tmp, 'data'), lock = path.join(data, 'window-profile', 'lockfile');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const alive = () => new Promise(res => http.get(`http://127.0.0.1:${PORT}/api/state`, x => { x.resume(); x.on('end', () => res(true)); }).on('error', () => res(false)));

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { TALKMIX_PORT: String(PORT), TALKMIX_DATA: data, TALKMIX_NO_WINDOW: '1', TALKMIX_NO_STARTER: '1', TALKMIX_NO_DEFMIC: '1' }), stdio: util.OWN_STDIO, windowsHide: true,
  });
  const own = util.ownPort(server, PORT);
  let exited = false; server.on('exit', () => { exited = true; });
  try {
    if (!(await own)) throw new Error(util.portBusy(PORT));
    for (let i = 0; i < 50 && !(await alive()); i++) await sleep(100);
    // stand in for the window: its browser's marker file, and the mixer page's connection
    fs.mkdirSync(path.dirname(lock), { recursive: true }); fs.writeFileSync(lock, '');
    const engine = http.get(`http://127.0.0.1:${PORT}/api/events?role=engine&id=win`); engine.on('error', () => { });
    await sleep(800);
    engine.destroy();                       // the connection drops, as it does when the PC wakes
    await sleep(9000);                      // longer than the 6 s "window closed" grace
    check('server keeps running while the window is still open', !exited && await alive());
    const back = http.get(`http://127.0.0.1:${PORT}/api/events?role=engine&id=win`); back.on('error', () => { });
    await sleep(800);
    check('the window can reconnect', !exited && await alive());
    back.destroy(); fs.unlinkSync(lock);    // now the window really closes
    for (let i = 0; i < 150 && !exited; i++) await sleep(100);
    check('server quits once the window is closed', exited);
  } catch (e) { check('test run', false, e.message); }
  try { server.kill(); } catch { }
  setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }, 500);
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 1000);
})();
