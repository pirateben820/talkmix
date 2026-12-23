// Checks the native helper can capture one program's sound.
// Plays a very quiet 2 s tone from a throwaway PowerShell process and taps that process.
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const wav = path.join(os.tmpdir(), 'talkmix-test-tone.wav');
const rate = 48000, secs = 2, n = rate * secs;
const data = Buffer.alloc(n * 2);
for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 0.01 * 32767), i * 2); // -40 dB
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + data.length, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16);
hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22); hdr.writeUInt32LE(rate, 24); hdr.writeUInt32LE(rate * 2, 28);
hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(data.length, 40);
fs.writeFileSync(wav, Buffer.concat([hdr, data]));

const player = spawn('powershell', ['-NoProfile', '-Command',
  `Start-Sleep -Milliseconds 1500; (New-Object Media.SoundPlayer '${wav}').PlaySync(); Start-Sleep -Milliseconds 500`], { windowsHide: true });
const tap = spawn(path.join(__dirname, '..', 'bin', 'tmhelper.exe'), ['tap', String(player.pid)], { windowsHide: true });
let bytes = 0, sumSq = 0, peak = 0, status = [];
tap.stderr.on('data', d => status.push(d.toString().trim()));
tap.stdout.on('data', d => {
  bytes += d.length;
  for (let i = 0; i + 4 <= d.length; i += 4) { const v = d.readFloatLE(i); sumSq += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
});
player.on('exit', () => setTimeout(() => {
  tap.kill();
  const samples = bytes / 4;
  console.log('helper status:', status.join(' | '));
  console.log('captured', (bytes / 8 / rate).toFixed(2), 's of audio, peak', peak.toFixed(4), 'rms', Math.sqrt(sumSq / Math.max(1, samples)).toFixed(5));
  const ok = peak > 0.003 && peak < 0.05;
  console.log(ok ? 'PASS: tone captured from the target process' : 'FAIL');
  fs.unlinkSync(wav);
  process.exit(ok ? 0 : 1);
}, 300));
