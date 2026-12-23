'use strict';
// Checks the "make the cable the Windows default microphone while TalkMix is open" helper.
// It really changes the Windows default recording device for a few seconds and puts it back.
//   node test\defmic-test.js
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const HELPER = path.join(__dirname, '..', 'bin', 'tmhelper.exe');
const CABLE = 'CABLE Output (VB-Audio Virtual Cable)';

let pass = 0, fail = 0;
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); ok ? pass++ : fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function list() {
  const out = spawnSync(HELPER, ['defmic', 'list'], { encoding: 'utf8' }).stdout || '';
  const defs = {}, devices = [];
  for (const line of out.split(/\r?\n/)) {
    const f = line.split('\t');
    if (f[0] === 'default') defs[f[1]] = { id: f[2], name: f[3] };
    if (f[0] === 'device') devices.push({ id: f[1], name: f[2] });
  }
  return { defs, devices };
}
const same = (a, b) => ['default', 'multimedia', 'communications'].every(r => a.defs[r].id === b.defs[r].id);
const allCable = l => ['default', 'multimedia', 'communications'].every(r => l.defs[r].name === CABLE);
function hold() {
  const child = spawn(HELPER, ['defmic', 'hold', CABLE], { windowsHide: true, detached: true });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  const until = word => new Promise((resolve, reject) => {
    const t = setInterval(() => { if (out.includes(word) || out.includes('error')) { clearInterval(t); out.includes(word) ? resolve(out) : reject(new Error(out.trim())); } }, 50);
    setTimeout(() => { clearInterval(t); reject(new Error('timeout waiting for ' + word + ': ' + out.trim())); }, 8000);
  });
  return { child, until, text: () => out };
}

(async () => {
  const before = list();
  if (!before.devices.some(d => d.name === CABLE)) { console.log('SKIP: no "' + CABLE + '" on this PC'); return; }
  if (allCable(before)) { console.log('SKIP: the cable is already the default microphone (is TalkMix open?). Close TalkMix first.'); process.exit(1); }
  console.log('before: ' + ['default', 'communications'].map(r => r + ' = ' + before.defs[r].name).join(', '));
  try {
    // 1. hold, then let go by closing stdin (TalkMix quitting normally)
    let h = hold();
    await h.until('held');
    check('the cable becomes the default microphone for all three roles', allCable(list()));
    check('the helper reports what the defaults were', before.defs.default.id && h.text().includes('prev\t0\t' + before.defs.default.id) && h.text().includes('prev\t2\t' + before.defs.communications.id));
    h.child.stdin.end();
    await h.until('restored');
    check('closing TalkMix puts the old defaults back', same(before, list()));

    // 2. the program that started the helper is killed outright
    const parent = spawn(process.execPath, ['-e', `
      const { spawn } = require('child_process');
      const c = spawn(${JSON.stringify(HELPER)}, ['defmic', 'hold', ${JSON.stringify(CABLE)}], { windowsHide: true, detached: true });
      c.stdout.on('data', d => process.stdout.write(d));
      setInterval(() => {}, 1000);`], { windowsHide: true });
    let pout = '';
    parent.stdout.on('data', d => { pout += d; });
    for (let i = 0; i < 100 && !pout.includes('held'); i++) await sleep(50);
    check('second hold takes effect', allCable(list()));
    spawnSync('taskkill', ['/F', '/PID', String(parent.pid)]);      // not /T: the helper must clean up by itself
    let back = false;
    for (let i = 0; i < 60 && !back; i++) { await sleep(100); back = same(before, list()); }
    check('killing TalkMix outright still puts the old defaults back', back);

    // 3. crash recovery: defaults left on the cable, restored from saved ids
    h = hold();
    await h.until('held');
    spawnSync('taskkill', ['/F', '/PID', String(h.child.pid)]);     // the helper itself dies: nothing restores
    await sleep(300);
    check('after the helper is killed the cable is still the default', allCable(list()));
    const ids = ['default', 'multimedia', 'communications'].map(r => before.defs[r].id || '-');
    const r = spawnSync(HELPER, ['defmic', 'restore', CABLE, ...ids], { encoding: 'utf8' });
    check('saved defaults can be put back after a crash', /restored/.test(r.stdout) && same(before, list()), r.stdout.trim());

    // 4. restore leaves a choice the user made alone
    const r2 = spawnSync(HELPER, ['defmic', 'restore', CABLE, ...before.devices.filter(d => d.name !== CABLE).slice(0, 1).map(d => d.id).concat(['-', '-'])], { encoding: 'utf8' });
    check('restore does nothing when the cable is not the default', /restored/.test(r2.stdout) && same(before, list()));
  } finally {
    // whatever happened above, leave the PC as it was found
    const now = list();
    if (!same(before, now)) {
      const ids = ['default', 'multimedia', 'communications'].map(r => before.defs[r].id || '-');
      spawnSync(HELPER, ['defmic', 'restore', CABLE, ...ids]);
    }
    const end = list();
    check('the PC is left as it was found', same(before, end), ['default', 'communications'].map(r => r + ' = ' + end.defs[r].name).join(', '));
    console.log(`\n${pass} of ${pass + fail} checks passed`);
    process.exit(fail ? 1 : 0);
  }
})();
