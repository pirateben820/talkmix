// Shared by the tests.
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), net = require('net');

// The browser is started with --remote-debugging-port=0 and writes the port it got here,
// so a run can never end up talking to a browser left over from another run.
exports.debugPort = profileDir => +fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0];

// Stops every browser process that was started on this run's throwaway folder (and only those).
exports.killBrowsers = tmpDir => {
  const tag = path.basename(tmpDir).replace(/'/g, '');
  try {
    execFileSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'msedge.exe' -or $_.Name -eq 'brave.exe' -or $_.Name -eq 'firefox.exe') -and $_.CommandLine -like '*${tag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: 'ignore', windowsHide: true });
  } catch { }
};

// A sound file made here: 48 kHz, 16-bit, one channel. parts = [[seconds, loudness 0..1, tone in Hz], ...] played one after another.
exports.wav = parts => {
  const rate = 48000, total = parts.reduce((n, p) => n + Math.round(rate * p[0]), 0), data = Buffer.alloc(total * 2);
  let at = 0;
  for (const [secs, amp, freq] of parts) {
    const n = Math.round(rate * secs);
    for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * amp * 32767), (at + i) * 2);
    at += n;
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
};

// Is some program listening on this port of this PC? A connection is opened and closed again at once:
// nothing is sent, so whatever listens there is not asked to do anything.
exports.listening = port => new Promise(res => {
  const k = net.connect(port, '127.0.0.1');
  const done = yes => { k.destroy(); res(yes); };
  k.setTimeout(2000, () => done(false));
  k.once('connect', () => done(true));
  k.once('error', () => done(false));
});

// A test must talk to its OWN server. A server.js that finds another TalkMix on its port does not
// fail: it asks that one to show its window and leaves, and the test would go on with a server that
// is not its own (the real TalkMix, or another test run on this PC). So a test starts its server
// with stdio OWN_STDIO and goes on only once that server has printed the line it prints when the
// port is its own. Resolves false when the server left, or said nothing in time.
exports.OWN_STDIO = ['ignore', 'pipe', 'ignore'];
exports.ownPort = (server, port, ms) => new Promise(res => {
  const line = 'TalkMix on http://127.0.0.1:' + port + '/';
  let said = '', timer = null;
  const done = ok => { clearTimeout(timer); res(ok); };
  if (!server.stdout) return res(false);
  server.stdout.on('data', d => { if (said.length < 4000) said += d; if (said.includes(line)) done(true); });      // keeps reading, so the server never waits on a full pipe
  server.once('exit', () => done(false));
  timer = setTimeout(() => done(false), ms || 15000);
});
exports.portBusy = port => 'port ' + port + ' is in use, or the test server could not start. Close what uses the port (TalkMix, or another test run), then run this test again.';
