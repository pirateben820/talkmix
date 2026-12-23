'use strict';
// A stand-in for bin/tmhelper.exe, for tests only (the server runs it when TALKMIX_HELPER
// points here). It answers "defmic list / hold / restore" the way helper/defmic.cs does, but
// its "Windows" is a small JSON file, so nothing on the real PC is read or changed.
//   TALKMIX_FAKE_DIR/windows.json   { "defaults": [id, id, id], "devices": [{ "id", "name" }] }
//   TALKMIX_FAKE_DIR/calls.log      one line for everything this helper was asked to do
// A test can make it misbehave by putting an empty file in TALKMIX_FAKE_DIR:
//   flag-list-fails     "list" ends with an error and prints nothing
//   flag-list-hangs     "list" never answers
//   flag-list-empty     "list" answers with empty ids (a lookup that failed inside Windows)
//   flag-hold-hangs     "hold" never says "held" and changes nothing
//   flag-restore-hangs  a "hold" that is told to let go never does
// (A hung one ends by itself after 20 seconds, so nothing is left behind if a test dies.)
const fs = require('fs'), path = require('path');
const dir = process.env.TALKMIX_FAKE_DIR;
if (!dir) { console.error('TALKMIX_FAKE_DIR is not set'); process.exit(2); }
const FILE = path.join(dir, 'windows.json'), LOG = path.join(dir, 'calls.log');
const a = process.argv.slice(2);
const log = line => fs.appendFileSync(LOG, line + '\n');
const say = line => process.stdout.write(line + '\n');
function read() {
  for (let i = 0; ; i++) {
    try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
    catch (e) { if (i > 20) throw e; }       // the test is writing it this very moment: look again
  }
}
function write(w) { const tmp = FILE + '.' + process.pid; fs.writeFileSync(tmp, JSON.stringify(w)); fs.renameSync(tmp, FILE); }
const nameOf = (w, id) => (w.devices.find(d => d.id === id) || { name: '' }).name;
const isCable = name => /cable|voicemeeter|vb-audio|virtual/i.test(name);
const flag = name => fs.existsSync(path.join(dir, 'flag-' + name));
const hang = () => { setTimeout(() => process.exit(9), 20000); process.stdin.on('error', () => { }).resume(); };

if (a[0] !== 'defmic') {      // "hotkeys" and "tap": nothing to do here, wait until told to stop
  log(a.join(' '));
  process.stdin.on('end', () => process.exit(0)).resume();
  return;
}
const mode = a[1];
if (mode === 'list') {
  log('list');
  if (flag('list-fails')) process.exit(1);
  if (flag('list-hangs')) return hang();
  const w = read();
  if (flag('list-empty')) w.defaults = ['', '', ''];
  ['default', 'multimedia', 'communications'].forEach((role, r) => say('default\t' + role + '\t' + w.defaults[r] + '\t' + nameOf(w, w.defaults[r])));
  for (const d of w.devices) say('device\t' + d.id + '\t' + d.name);
  process.exit(0);
}
if ((mode !== 'hold' && mode !== 'restore') || a.length < 3) { console.error('usage'); process.exit(2); }

let w = read();
const want = a[2].toLowerCase();
const dev = w.devices.find(d => d.name.toLowerCase() === want) || w.devices.find(d => d.name.toLowerCase().startsWith(want));
if (!dev) { log(mode + ' failed: no device ' + a[2]); say('error no recording device called ' + a[2]); process.exit(3); }
const target = dev.id;
const realMic = () => (w.devices.find(d => d.id !== target && !isCable(d.name)) || { id: '' }).id;
let prev = ['', '', ''], restored = false;
// puts the old default back for every role that still points at the cable
function restore() {
  if (restored) return;
  restored = true;
  w = read();
  for (let r = 0; r < 3; r++) {
    if (w.defaults[r] !== target) continue;                 // someone picked something else meanwhile
    let old = prev[r];
    if (!old || old === target || !w.devices.some(d => d.id === old)) old = realMic();
    if (old) w.defaults[r] = old;
  }
  write(w);
}
if (mode === 'restore') {
  for (let r = 0; r < 3; r++) prev[r] = a[3 + r] && a[3 + r] !== '-' ? a[3 + r] : '';
  restore(); log('restore'); say('restored');
  process.exit(0);
}
// hold
if (flag('hold-hangs')) { log('hold-hung'); return hang(); }
for (let r = 0; r < 3; r++) {
  prev[r] = w.defaults[r] || '';
  if (prev[r] === '' || prev[r] === target) prev[r] = realMic();
  say('prev\t' + r + '\t' + (prev[r] || '-') + '\t' + nameOf(w, prev[r]));
}
w.defaults = [target, target, target];
write(w);
log('hold\t' + dev.name + '\t' + (a[3] || ''));
say('held\t' + target + '\t' + dev.name);
process.stdin.on('end', () => {
  if (flag('restore-hangs')) { log('restore-hung'); return hang(); }
  restore(); log('restored'); say('restored'); process.exit(0);
}).resume();
