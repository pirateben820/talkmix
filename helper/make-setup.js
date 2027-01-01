'use strict';
// Makes the installer: one file, TalkMix-<version>-setup.exe, from the zip that helper\pack.js made.
//
//   node helper\make-setup.js --zip <TalkMix-<version>-windows.zip> --out <folder>
//
// The zip goes into the setup as it is, byte for byte, together with its SHA-256. The setup is helper\setup.cs,
// built with the C# compiler that comes with Windows (the one helper\build.cmd uses). It is built twice: once
// with nothing inside, that is uninstall.exe, and once with the zip and that uninstall.exe inside.
// The icon is drawn here, by code, to look like public\icon.svg.
// Nothing is downloaded and nothing is installed. The setup is not signed.
// VB-CABLE is never put in: a zip with a file named after it is refused.
// Everything is made in a throwaway folder. A setup from an earlier run is only replaced at the very end.
// Exit code: 0 = the setup was made. 1 = refused or failed; the message says why.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SRC = path.resolve(__dirname, '..');
const CSC = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const USAGE = 'Use it like this:  node helper\\make-setup.js --zip <the zip made by pack.js> --out <folder>';
// Without these it is not a ready-made TalkMix, or it may not be passed on.
const MUST_HAVE = ['TalkMix.exe', 'bin/tmhelper.exe', 'server.js', 'node/node.exe', 'node/LICENSE', 'LICENSE', 'START HERE.txt', 'package.json'];
// The names setup.cs uses for files of its own.
const TAKEN = ['uninstall.exe', 'installed-files.txt'];
// The icon.svg that drawIcon() below was written after.
const DRAWN_AFTER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4f8cff"/><rect x="25" y="10" width="14" height="28" rx="7" fill="#fff"/><path d="M17 31a15 15 0 0 0 30 0" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M32 46v8M23 54h18" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>';

let work = '';
const clean = () => { if (work) try { fs.rmSync(work, { recursive: true, force: true }); } catch { } work = ''; };
const refuse = s => { clean(); console.error('\nNo setup was made. ' + s); process.exit(1); };
process.on('uncaughtException', e => refuse('Something went wrong that this script did not expect: ' + (e && e.message ? e.message : e)));
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');

// ---------------------------------------------------------------------------------------------------------
// The files in a zip: [{ name, data() }]
function readZip(z) {
  let p = z.length - 22;
  while (p >= 0 && z.readUInt32LE(p) !== 0x06054b50) p--;
  if (p < 0) throw new Error('it is not a zip file, or it is not complete');
  const count = z.readUInt16LE(p + 10), list = [];
  let at = z.readUInt32LE(p + 16);
  for (let i = 0; i < count; i++) {
    if (z.readUInt32LE(at) !== 0x02014b50) throw new Error('its list of files is damaged');
    const method = z.readUInt16LE(at + 10), packed = z.readUInt32LE(at + 20), size = z.readUInt32LE(at + 24), local = z.readUInt32LE(at + 42);
    const n = z.readUInt16LE(at + 28);
    list.push({
      name: z.toString('utf8', at + 46, at + 46 + n), size,
      data() {
        const from = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28), raw = z.subarray(from, from + packed);
        if (method !== 0 && method !== 8) throw new Error(this.name + ' is packed in a way this script does not know');
        const out = method === 8 ? zlib.inflateRawSync(raw) : raw;
        if (out.length !== size) throw new Error(this.name + ' has the wrong size');
        return out;
      },
    });
    at += 46 + n + z.readUInt16LE(at + 30) + z.readUInt16LE(at + 32);
  }
  return list;
}

// ---------------------------------------------------------------------------------------------------------
// The icon: a blue rounded square with a white microphone. Every size is worked out on its own from the shapes
// of public\icon.svg (64 x 64 units), with 8 x 8 samples for each dot of the picture.
function drawIcon(side) {
  const inRound = (x, y, x0, y0, w, h, r) => {
    const dx = Math.max(x0 + r - x, x - (x0 + w - r), 0), dy = Math.max(y0 + r - y, y - (y0 + h - r), 0);
    return dx * dx + dy * dy <= r * r;
  };
  const nearLine = (x, y, x1, y1, x2, y2) => {                // 4 wide, with round ends
    const t = Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2)));
    return Math.hypot(x - x1 - t * (x2 - x1), y - y1 - t * (y2 - y1)) <= 2;
  };
  const back = (x, y) => inRound(x, y, 0, 0, 64, 64, 14);
  const white = (x, y) => inRound(x, y, 25, 10, 14, 28, 7)
    || (y >= 31 ? Math.abs(Math.hypot(x - 32, y - 31) - 15) <= 2 : Math.hypot(x - 17, y - 31) <= 2 || Math.hypot(x - 47, y - 31) <= 2)
    || nearLine(x, y, 32, 46, 32, 54) || nearLine(x, y, 23, 54, 41, 54);
  const dots = Buffer.alloc(side * side * 4), S = 8;          // red, green, blue, how solid
  for (let py = 0; py < side; py++) for (let px = 0; px < side; px++) {
    let solid = 0, light = 0;
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
      const x = (px + (i + 0.5) / S) * 64 / side, y = (py + (j + 0.5) / S) * 64 / side;
      if (back(x, y)) { solid++; if (white(x, y)) light++; }
    }
    const w = solid ? light / solid : 0, o = (py * side + px) * 4;
    [0x4f, 0x8c, 0xff].forEach((c, k) => { dots[o + k] = Math.round(c + (255 - c) * w); });
    dots[o + 3] = Math.round(255 * solid / (S * S));
  }
  return dots;
}
function crc32(b) {
  let c = ~0;
  for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}
function png(dots, side) {
  const part = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(side, 0); head.writeUInt32BE(side, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.alloc((side * 4 + 1) * side);
  for (let y = 0; y < side; y++) dots.copy(rows, y * (side * 4 + 1) + 1, y * side * 4, (y + 1) * side * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', zlib.deflateSync(rows, { level: 9 })), part('IEND', Buffer.alloc(0))]);
}
function bmp(dots, side) {
  const maskRow = Math.ceil(side / 32) * 4, b = Buffer.alloc(40 + side * side * 4 + maskRow * side);      // the mask stays empty: the picture says itself how solid it is
  b.writeUInt32LE(40, 0); b.writeInt32LE(side, 4); b.writeInt32LE(side * 2, 8); b.writeUInt16LE(1, 12); b.writeUInt16LE(32, 14);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const f = (y * side + x) * 4, t = 40 + ((side - 1 - y) * side + x) * 4;
    b[t] = dots[f + 2]; b[t + 1] = dots[f + 1]; b[t + 2] = dots[f]; b[t + 3] = dots[f + 3];
  }
  return b;
}
function icon() {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 256];
  const pictures = sizes.map(s => (s === 256 ? png : bmp)(drawIcon(s), s));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((s, i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = s & 255; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(pictures[i].length, o + 8); head.writeUInt32LE(at, o + 12);
    at += pictures[i].length;
  });
  return Buffer.concat([head, ...pictures]);
}

// ---------------------------------------------------------------------------------------------------------
// asInvoker: Windows starts it without asking for administrator rights. dpiAware: sharp letters on a screen set
// to more than 100%. Common-Controls 6: buttons and boxes look the way they do elsewhere in Windows.
const MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="1.0.0.0" name="TalkMix.Setup" type="win32"/>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/></application></compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware></windowsSettings></application>
  <dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
</assembly>
`;
const about = (version, title) => `using System.Reflection;
[assembly: AssemblyTitle("${title}")]
[assembly: AssemblyProduct("TalkMix")]
[assembly: AssemblyCompany("TalkMix project")]
[assembly: AssemblyCopyright("Copyright (C) 2026 the TalkMix authors. GPL-3.0-only.")]
[assembly: AssemblyVersion("${version.split('-')[0]}.0")]
[assembly: AssemblyInformationalVersion("${version}")]
static class Built { public const string Version = "${version}"; }
`;
// Runs in the work folder with plain file names, so that no letter in a path can confuse the compiler.
function compile(out, aboutFile, resources) {
  const r = spawnSync(CSC, ['/nologo', '/optimize+', '/platform:x64', '/target:winexe', '/win32icon:talkmix.ico', '/win32manifest:setup.manifest',
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.IO.Compression.dll',
    ...resources.map(f => '/resource:' + f + ',' + f), '/out:' + out, 'setup.cs', aboutFile],
    { cwd: work, encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20 });
  if (r.status !== 0 || !fs.existsSync(path.join(work, out))) refuse('The C# compiler could not build ' + out + '.\n' + String(r.stdout || r.error || '').trim());
}

// ---------------------------------------------------------------------------------------------------------
const got = {}, argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  if (argv[i] !== '--zip' && argv[i] !== '--out') refuse('"' + argv[i] + '" is not something this script knows.\n' + USAGE);
  if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) refuse(argv[i] + ' needs a value after it.\n' + USAGE);
  got[argv[i].slice(2)] = path.resolve(argv[i + 1]);
}
if (!got.zip || !got.out) refuse('It needs the zip and a folder for the setup.\n' + USAGE);

let version = '';
try { version = String(JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version || ''); } catch { }
if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]+)?$/.test(version)) refuse('package.json has no version number that can be used (found "' + version + '").');
if (!fs.existsSync(CSC)) refuse('The C# compiler that comes with Windows was not found. This needs 64-bit Windows 10 or 11.');
if (!fs.existsSync(got.zip) || !fs.statSync(got.zip).isFile()) refuse('The zip ' + got.zip + ' was not found. Make it with helper\\pack.js first.');
if (fs.existsSync(got.out) && !fs.statSync(got.out).isDirectory()) refuse(got.out + ' is a file, not a folder.');

// --- the zip: is it a ready-made TalkMix of this version? ---
const zip = fs.readFileSync(got.zip), top = 'TalkMix-' + version + '/';
let files, inner = '', guide = '';
try {
  const all = readZip(zip);
  const other = all.find(f => !f.name.startsWith(top));
  if (other) refuse('package.json says version ' + version + ', so everything in the zip must be in the folder ' + top.slice(0, -1) + '. But it holds ' + other.name + '\nMake a new zip with helper\\pack.js.');
  files = all.filter(f => !f.name.endsWith('/')).map(f => Object.assign(f, { rel: f.name.slice(top.length) }));
  const missing = MUST_HAVE.filter(n => !files.some(f => f.rel === n));
  if (missing.length) refuse('This is not a ready-made TalkMix. The zip has no ' + missing.join(', '));
  guide = files.find(f => f.rel === 'START HERE.txt').data().toString('utf8');
  inner = String(JSON.parse(files.find(f => f.rel === 'package.json').data().toString('utf8')).version);
} catch (e) { refuse('The zip could not be read: ' + e.message); }
if (inner !== version) refuse('The TalkMix in the zip is version ' + inner + ', but package.json here says ' + version + '. Make a new zip with helper\\pack.js.');
const seen = new Set();
for (const f of files) {
  const parts = f.rel.split('/'), low = f.rel.toLowerCase();
  if (parts.some(p => p === '' || p === '.' || p === '..' || /[\\:*?"<>|\u0000-\u001f]|[. ]$|^ /.test(p))) refuse('The zip holds a file that would not land inside the TalkMix folder, or has a name Windows cannot use: ' + f.name);
  if (seen.has(low)) refuse('A file is in the zip twice: ' + f.name);
  if (TAKEN.includes(low)) refuse('The zip holds ' + f.rel + ', and the setup makes a file with that name itself.');
  if (/vb[-_ ]?cable/.test(low)) refuse('The zip holds ' + f.rel + '. VB-CABLE is never passed on with TalkMix.');
  seen.add(low);
}

// --- build ---
work = fs.mkdtempSync(path.join(os.tmpdir(), 'talkmix-make-setup-'));
const put = (name, data) => fs.writeFileSync(path.join(work, name), data);
const name = 'TalkMix-' + version + '-setup.exe';
fs.copyFileSync(path.join(__dirname, 'setup.cs'), path.join(work, 'setup.cs'));
put('talkmix.ico', icon());
put('setup.manifest', MANIFEST);
put('about-uninstall.cs', about(version, 'Remove TalkMix'));
put('about-setup.cs', about(version, 'TalkMix setup'));
compile('uninstall.exe', 'about-uninstall.cs', ['talkmix.ico']);
put('payload.zip', zip);
put('sums.txt', sha256(zip) + '\n' + sha256(fs.readFileSync(path.join(work, 'uninstall.exe'))) + '\n');
compile(name, 'about-setup.cs', ['payload.zip', 'sums.txt', 'uninstall.exe', 'talkmix.ico']);

const built = fs.readFileSync(path.join(work, name));
if (built.indexOf(zip) < 0) refuse('The zip is not in the setup as it was.');
// Nothing of the PC it was built on may be in it. (pack.js looked at the files in the zip; this looks at the two programs.)
for (const b of [built, fs.readFileSync(path.join(work, 'uninstall.exe'))])
  for (const p of [os.homedir(), work]) if (b.includes(Buffer.from(p, 'utf8')) || b.includes(Buffer.from(p, 'utf16le'))) refuse('The name of a folder of this PC is in the setup.');

fs.mkdirSync(got.out, { recursive: true });
const target = path.join(got.out, name), fresh = target + '.new';
try { fs.writeFileSync(fresh, built); fs.renameSync(fresh, target); }
catch (e) { try { fs.rmSync(fresh, { force: true }); } catch { } refuse(target + ' could not be written. If an earlier one is open, close it and run this again.\nWindows said: ' + e.message); }
clean();

console.log('Setup:    ' + target);
console.log('Size:     ' + built.length + ' bytes (' + (built.length / (1024 * 1024)).toFixed(1) + ' MB)');
console.log('SHA-256:  ' + sha256(built));
console.log('Holds:    ' + path.basename(got.zip) + ', ' + files.length + ' files, SHA-256 ' + sha256(zip));
console.log('');
console.log('The setup is not signed. Put its SHA-256 on the release page, so that people can compare it.');
let svg = '';
try { svg = fs.readFileSync(path.join(SRC, 'public', 'icon.svg'), 'utf8').trim(); } catch { }
if (svg !== DRAWN_AFTER) console.log('\nLOOK AT THIS: public\\icon.svg is not the picture that this script draws. The icon of the setup may be out of date: see drawIcon in helper\\make-setup.js.');
// The last page of the setup opens START HERE.txt. A guide from before the installer only explains the zip.
let page = '';
try { page = fs.readFileSync(path.join(SRC, 'START HERE.txt'), 'utf8'); } catch { }
const lines = t => t.replace(/\r/g, '');
if (page && lines(page) !== lines(guide)) console.log('\nLOOK AT THIS: the START HERE.txt in the zip is not the one in this source folder, so the setup shows people another guide than this one.\nFor a release, raise the version in package.json, make a new zip with helper\\pack.js and run this again.');
