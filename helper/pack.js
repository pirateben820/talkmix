'use strict';
// Makes the ready-made download: one zip that a person unpacks and starts with a double-click on TalkMix.exe,
// without installing Node.js and without building anything.
//
//   node helper\pack.js --out <folder> --node-licence <file> [--node <path to node.exe>] [--no-name-check]
//
// (helper\make-setup.js then makes the installer from that zip.)
// Run helper\build.cmd first. What goes into the zip, and nothing else:
//   - every file of this source folder (the folder is walked; LEAVE_OUT below says what is skipped),
//   - the two built programs, TalkMix.exe and bin\tmhelper.exe,
//   - a folder "node" with node.exe (the Node.js that runs this script, unless --node names another one),
//     Node's licence text as node\LICENSE (the file given with --node-licence) and node\VERSION.txt.
// The zip is  <out>\TalkMix-<version>-windows.zip  and unpacks to ONE folder, TalkMix-<version>.
// That folder is also left in <out>, so you can look at what was packed. While the script works, everything
// is inside  <out>\TalkMix-<version>.packing . A run that fails takes that away again, and the zip and the
// folder of an earlier run stay as they were: they are only replaced at the very end, when the new ones are
// complete. Every file that was packed is printed, so that a file that does not belong is seen before the
// zip is sent to anyone.
//
// --out should be a folder of its own, outside the source folder or a new one inside it (for example "dist").
// A folder of the source that holds other files is refused.
//
// The virtual cable (VB-CABLE) is never packed. Everyone installs it themselves from its maker's site.
// Git is not needed. Nothing is downloaded. Plain Node.js, plus two programs that come with Windows:
// tar.exe makes the zip, and PowerShell checks the signature of node.exe.
// Before anything is zipped, the files are searched for details of the PC the script runs on (see privateHits).
// Exit code: 0 = the zip was made and checked. 1 = refused or failed; the message says why.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const SRC = fs.realpathSync(path.resolve(__dirname, '..'));

// ---------------------------------------------------------------------------------------------------------
// What is left out of the walk. Names are compared without looking at capitals.
const LEAVE_OUT = {
  // folders, wherever they are
  folders: ['.git', 'node_modules', 'dist', 'window-profile', 'library', '.vscode', '.idea', '.claude'],
  // only at the top of the source folder: a Node.js of your own that lies there. The zip's "node" folder is
  // always made new by this script.
  topFolders: ['node'],
  // only at the top of the source folder: folders whose name starts like this. An earlier download that was
  // unpacked here, or a packed folder that ended up here. (.gitignore has the same rule.)
  topFolderStarts: ['talkmix-'],
  // folders, wherever they are, whose name ends like this: the work folder of this script
  folderEndings: ['.packing'],
  // files, wherever they are: data, keys and leftovers. ".git" as a FILE is what a git worktree has.
  files: ['state.json', 'defmic.json', 'page.key', 'thumbs.db', 'desktop.ini', '.ds_store', '.git', '.env'],
  // files whose name starts like this: settings that often hold passwords or keys
  fileStarts: ['.env.'],
  // files by their ending: logs and leftovers, packed things, programs and drivers, pictures and sounds.
  // (The two built programs in BUILT are the only programs taken. The two icon.svg files are not matched.)
  endings: ['.log', '.tmp', '.bak', '.swp', '.swo', '~',
    '.zip', '.xpi', '.7z', '.rar', '.gz',
    '.exe', '.dll', '.pdb', '.msi', '.sys', '.inf', '.cat',
    '.png', '.jpg', '.jpeg', '.gif', '.wav', '.mp3', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.webm', '.mp4'],
  // anything named after the virtual cable
  nameHas: ['vbcable', 'vb-cable', 'vb_cable'],
};
// The programs helper\build.cmd makes. Paths from the top of the source folder, with forward slashes.
const BUILT = ['TalkMix.exe', 'bin/tmhelper.exe'];
// The page for a person who has never seen TalkMix. It is kept in the source and must be at the top of the zip.
const START_PAGE = 'START HERE.txt';
// Without these TalkMix cannot work, so a zip without one of them is never made. (The first four are what
// TalkMix.exe itself asks for before it starts anything.)
const MUST_HAVE = ['server.js', 'public/index.html', 'public/app.js', 'public/style.css', 'phone/page.html', 'phone/home.js', 'phone/addr.js', 'starter/index.js'];
// What is at the top of the source folder today. Anything else at the top is still packed, but it is pointed
// out at the end, so that a note or a stray file is not sent along by mistake. Add a new top entry here.
const USUAL_TOP = ['.gitattributes', '.gitignore', 'changelog.md', 'credits.md', 'license', 'package.json', 'readme.md',
  'security.md', 'server.js', 'start here.txt', 'talkmix.exe', 'bin', 'firefox-addon', 'helper', 'phone', 'public', 'starter', 'test'];
// Who signs the node.exe from nodejs.org.
const NODE_SIGNER = 'OpenJS Foundation';

// ---------------------------------------------------------------------------------------------------------
const say = s => console.log(s);
let work = '';      // the folder this run is filling; taken away again when the run fails
const refuse = s => {
  if (work) try { fs.rmSync(work, { recursive: true, force: true }); } catch { }
  console.error('\nNot packed. ' + s);
  process.exit(1);
};
process.on('uncaughtException', e => refuse('Something went wrong that this script did not expect: ' + (e && e.message ? e.message : e)));
const lower = s => s.toLowerCase();
const inside = (dir, p) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// The real place of a path that may not exist yet: links in the part that does exist are followed, so that
// two ways of writing the same folder compare as the same.
function realOf(p) {
  let have = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(have)) {
    const up = path.dirname(have);
    if (up === have) return path.resolve(p);
    rest.unshift(path.basename(have));
    have = up;
  }
  try { return path.join(fs.realpathSync(have), ...rest); } catch { return path.resolve(p); }
}

function readArgs(argv) {
  const known = { '--out': 'out', '--node-licence': 'licence', '--node-license': 'licence', '--node': 'node' };
  const got = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-name-check') { got.noNameCheck = true; continue; }
    const key = known[argv[i]];
    if (!key) refuse('"' + argv[i] + '" is not something this script knows.\n' + USAGE);
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) refuse(argv[i] + ' needs a value after it.\n' + USAGE);
    got[key] = argv[++i];
  }
  return got;
}
const USAGE = 'Use it like this:  node helper\\pack.js --out <folder> --node-licence <file> [--node <path to node.exe>] [--no-name-check]';

// Every file below dir that is not left out, as paths from the top with forward slashes. What was left out
// is collected too, so that nothing disappears without a word.
function walk(dir, rel, skipDirs, files, left) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const full = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name, name = lower(e.name);
    if (LEAVE_OUT.nameHas.some(w => name.includes(w))) { left.push(r + (e.isDirectory() ? '/' : '') + '  (named after the virtual cable)'); continue; }
    if (e.isSymbolicLink()) { left.push(r + '  (a link: it could lead outside the source folder)'); continue; }
    if (e.isDirectory()) {
      if (LEAVE_OUT.folders.includes(name) || (!rel && LEAVE_OUT.topFolders.includes(name))) { left.push(r + '/'); continue; }
      if (skipDirs.some(d => lower(d) === lower(full))) { left.push(r + '/  (output of this script)'); continue; }
      if ((!rel && LEAVE_OUT.topFolderStarts.some(x => name.startsWith(x))) || LEAVE_OUT.folderEndings.some(x => name.endsWith(x))
        || fs.existsSync(path.join(full, 'node', 'VERSION.txt'))) {
        left.push(r + '/  (a packed or unpacked TalkMix download)'); continue;
      }
      walk(full, r, skipDirs, files, left);
    } else if (e.isFile()) {
      if (BUILT.some(b => lower(b) === lower(r))) { files.push(r); continue; }
      if (LEAVE_OUT.files.includes(name) || LEAVE_OUT.fileStarts.some(x => name.startsWith(x)) || LEAVE_OUT.endings.some(x => name.endsWith(x))) { left.push(r); continue; }
      files.push(r);
    } else left.push(r + '  (neither a file nor a folder)');
  }
}

// node.exe must be the program from nodejs.org as it was published: Windows can tell, because that one
// carries a signature that breaks when a single byte is changed. The signature must be valid AND be the
// one of the OpenJS Foundation, which signs Node.js. Returns the name of the signer.
function nodeSigner(nodeExe) {
  const ps = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!fs.existsSync(ps)) refuse('Windows PowerShell was not found, so the signature of node.exe could not be checked.');
  const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:TALKMIX_PACK_NODE; [string]$s.Status; if ($s.SignerCertificate) { $s.SignerCertificate.Subject }'],
    { env: Object.assign({}, process.env, { TALKMIX_PACK_NODE: nodeExe }), encoding: 'utf8', windowsHide: true, timeout: 120000 });
  const lines = String(r.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (r.status !== 0 || !lines.length) refuse('The signature of ' + nodeExe + ' could not be checked (PowerShell did not answer).');
  if (lines[0] !== 'Valid') {
    refuse(nodeExe + ' does not carry a valid signature (Windows says: ' + lines[0] + ').\n'
      + 'So this script cannot say that it is the unchanged program from nodejs.org.\n'
      + 'Install Node.js from nodejs.org and use that one.');
  }
  const cn = /CN=("([^"]+)"|([^,]+))/.exec(lines[1] || '');
  const signer = cn ? (cn[2] || cn[3]).trim() : (lines[1] || 'unknown');
  if (signer !== NODE_SIGNER) {
    refuse(nodeExe + ' is signed by "' + signer + '", not by "' + NODE_SIGNER + '", which signs the Node.js from nodejs.org.\n'
      + 'So this script cannot say that it is the unchanged program from nodejs.org.\n'
      + 'Install Node.js from nodejs.org and use that one.');
  }
  return signer;
}

// The details of this PC must not travel in the zip. Every file taken from the source folder is searched, as
// plain bytes and as UTF-16 (which is how the built programs keep their text), for:
//   - the user folder (the folder Windows gives each person who signs in), always;
//   - the name of the person signed in and the name of the PC, as whole words. A name shorter than 4 letters
//     is not searched for. --no-name-check skips these two, for the case that one of them is an everyday
//     word the files use anyway.
// The bytes are searched as they are, and nothing is turned into text first. (Node.js 24.20 stopped without a
// word, with exit code 127, on some files when a piece that starts at an odd place was read as UTF-16. Why it
// did so on those files and not on others is not known, so this script no longer reads UTF-16 at all.)
// Capitals A to Z do not matter. Other letters must match exactly.
function privateHits(stage, files, namesToo) {
  const low = s => s.replace(/[A-Z]/g, c => c.toLowerCase());
  const lowBytes = buf => { const b = Buffer.from(buf); for (let i = 0; i < b.length; i++) if (b[i] >= 0x41 && b[i] <= 0x5a) b[i] += 0x20; return b; };
  const wordByte = c => (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39);
  // One thing to look for: its words as plain bytes (two ways of writing letters beyond a to z) and as UTF-16.
  const needle = (what, text, whole) => {
    const t = low(text), seen = new Set(), forms = [];
    for (const [enc, wide] of [['utf8', false], ['latin1', false], ['utf16le', true]]) {
      if (enc === 'latin1' && /[^\u0000-\u00ff]/.test(t)) continue;      // cannot be written that way
      const bytes = Buffer.from(t, enc), key = bytes.toString('hex');
      if (bytes.length && !seen.has(key)) { seen.add(key); forms.push({ bytes, wide }); }
    }
    return { what, forms, whole };
  };
  const found = (hay, n) => {
    for (const f of n.forms) {
      for (let at = hay.indexOf(f.bytes); at !== -1; at = hay.indexOf(f.bytes, at + 1)) {
        if (!n.whole) return true;
        const end = at + f.bytes.length;
        // a name only counts as a whole word: no letter or digit right before it or right after it
        const before = f.wide ? (at >= 2 && hay[at - 1] === 0 && wordByte(hay[at - 2])) : (at >= 1 && wordByte(hay[at - 1]));
        const after = f.wide ? (end + 1 < hay.length && hay[end + 1] === 0 && wordByte(hay[end])) : (end < hay.length && wordByte(hay[end]));
        if (!before && !after) return true;
      }
    }
    return false;
  };
  const needles = [];
  const home = os.homedir();
  for (const h of new Set([home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')])) needles.push(needle('your user folder', h, false));
  const name = (what, w) => { if (namesToo && w && w.length >= 4) needles.push(needle(what, w, true)); };
  try { name('the name you are signed in with', os.userInfo().username); } catch { }
  name('the name of this PC', os.hostname());
  const hits = [];
  for (const f of files) {
    const hays = [lowBytes(Buffer.from(f, 'utf8')), lowBytes(fs.readFileSync(path.join(stage, f)))];      // the name of the file, and what is in it
    for (const n of needles) if (hays.some(h => found(h, n))) hits.push(f.replace(/\//g, '\\') + ': ' + n.what);
  }
  return [...new Set(hits)];
}

// ---------------------------------------------------------------------------------------------------------
const args = readArgs(process.argv.slice(2));
if (!args.out) refuse('Say where the zip should go with --out <folder>.\n' + USAGE);
if (!args.licence) {
  refuse('Node.js may only be passed on together with its licence text, so this script needs it:  --node-licence <file>\n'
    + 'It is the file LICENSE at the top of the Node.js source of the same version as the node.exe that is packed\n'
    + '(github.com/nodejs/node, choose the tag with that version number, for example v24.0.0, and save the file LICENSE).\n' + USAGE);
}

// --- the version ---
let version = '';
try { version = String(JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version || ''); } catch { }
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) refuse('package.json has no version number that can be used in a file name (found "' + version + '").');
const NAME = 'TalkMix-' + version;

// --- the built programs: there, and not older than what they are built from ---
// (setup.cs is not one of them: helper\make-setup.js builds the installer from it.)
const sources = fs.readdirSync(path.join(SRC, 'helper')).filter(f => (/\.cs$/i.test(f) && lower(f) !== 'setup.cs') || lower(f) === 'build.cmd').map(f => 'helper/' + f);
for (const b of BUILT) {
  const file = path.join(SRC, b), shown = b.replace(/\//g, '\\');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    refuse(shown + ' is missing. Double-click build.cmd in the folder "helper" first (it builds TalkMix.exe and bin\\tmhelper.exe), then run this again.');
  }
  const built = fs.statSync(file).mtimeMs;
  for (const s of sources) {
    if (fs.statSync(path.join(SRC, s)).mtimeMs > built) {
      refuse(shown + ' is older than ' + s.replace(/\//g, '\\') + '. So the programs were built before the source was last changed.\n'
        + 'Double-click build.cmd in the folder "helper" again, then run this again.');
    }
  }
}
if (!fs.existsSync(path.join(SRC, START_PAGE))) refuse('"' + START_PAGE + '" is missing at the top of the source folder. It is the first thing a new person reads.');

// --- Node.js ---
const nodeExe = path.resolve(args.node || process.execPath);
if (!fs.existsSync(nodeExe) || !fs.statSync(nodeExe).isFile() || lower(path.basename(nodeExe)) !== 'node.exe') {
  refuse(nodeExe + ' is not a file called node.exe.');
}
let nodeVersion = process.version, nodeArch = process.arch;
if (args.node) {
  const r = spawnSync(nodeExe, ['-p', 'process.version + " " + process.arch'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const m = /^(v\d+\.\d+\.\d+\S*) (\S+)/.exec(String(r.stdout || '').trim());
  if (r.status !== 0 || !m) refuse(nodeExe + ' did not say which version it is, so it does not look like Node.js.');
  nodeVersion = m[1]; nodeArch = m[2];
}
if (nodeArch !== 'x64') refuse('The download is for 64-bit Windows (x64), but ' + nodeExe + ' is Node.js for "' + nodeArch + '". Use the 64-bit Node.js from nodejs.org.');
if (+nodeVersion.slice(1).split('.')[0] < 22) refuse('TalkMix needs Node.js 22 or newer, but ' + nodeExe + ' is ' + nodeVersion + '.');
const signer = nodeSigner(nodeExe);

const licenceFile = path.resolve(args.licence);
if (!fs.existsSync(licenceFile) || !fs.statSync(licenceFile).isFile()) refuse('The licence file ' + licenceFile + ' was not found.');
const licence = fs.readFileSync(licenceFile);
if (licence.length < 1000 || !licence.toString('latin1').includes('Node.js is licensed for use as follows')) {
  refuse(licenceFile + ' does not look like the licence text of Node.js (it starts with "Node.js is licensed for use as follows").\n'
    + 'Take the file LICENSE from the Node.js source of version ' + nodeVersion + '.');
}

// --- where it goes ---
const OUT = realOf(args.out);
if (lower(OUT) === lower(SRC)) refuse('--out is the source folder itself. Choose another folder, for example one called "dist" inside it.');
const WORK = path.join(OUT, NAME + '.packing'), STAGE = path.join(WORK, NAME);      // filled here, and zipped from here
const KEPT = path.join(OUT, NAME), ZIP = path.join(OUT, NAME + '-windows.zip');     // what is there at the end
const tar = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe');
if (!fs.existsSync(tar)) refuse('tar.exe was not found in the Windows folder. It comes with Windows 10 (version 1803 or newer) and Windows 11.');
if (inside(KEPT, SRC) || inside(WORK, SRC)) refuse('With this --out the packed folder would land on top of the source folder. Choose another --out folder.');
if (fs.existsSync(OUT) && !fs.statSync(OUT).isDirectory()) refuse(OUT + ' is a file, not a folder. Choose another --out folder.');
// A folder inside the source is left out of the zip as a whole. So it must be a folder of its own: one that
// holds nothing but what this script makes. (With --out public, the zip would have no "public" folder.)
if (inside(SRC, OUT) && fs.existsSync(OUT)) {
  const others = fs.readdirSync(OUT).filter(n => !lower(n).startsWith('talkmix-'));
  if (others.length) {
    refuse('--out is a folder of the source that already holds other files (' + others.slice(0, 3).join(', ') + (others.length > 3 ? ', ...' : '') + ').\n'
      + 'Everything in --out is left out of the zip, so the zip would not be complete. Choose a folder of its own, for example one called "dist".');
  }
}
// Only a folder this script made earlier is ever replaced: one that has node\VERSION.txt in it.
if (fs.existsSync(KEPT) && !fs.existsSync(path.join(KEPT, 'node', 'VERSION.txt'))) {
  refuse('The folder ' + KEPT + ' is already there and was not made by this script. Move it away or choose another --out folder.');
}
fs.mkdirSync(OUT, { recursive: true });
try { fs.rmSync(WORK, { recursive: true, force: true }); }      // left by a run that was stopped half-way, or holding an earlier folder that was in use
catch (e) {
  refuse('The work folder ' + WORK + ' of an earlier run cannot be deleted, because something in it is in use.\n'
    + 'Close TalkMix if it was started from a folder this script made, close windows that show that folder, and run this again.\n'
    + 'Nothing was changed.\nWindows said: ' + e.message);
}
work = WORK;
fs.mkdirSync(STAGE, { recursive: true });

// --- the files of the source folder ---
const files = [], left = [];
walk(SRC, '', inside(SRC, OUT) ? [OUT] : [], files, left);
for (const b of BUILT) if (!files.includes(b)) refuse(b.replace(/\//g, '\\') + ' was not found by the walk through the source folder.');
if (!files.includes(START_PAGE)) refuse('"' + START_PAGE + '" was not found by the walk through the source folder.');
const gone = MUST_HAVE.filter(f => !files.includes(f));
if (gone.length) refuse('TalkMix cannot work without ' + gone.join(', ').replace(/\//g, '\\') + ', and the walk through the source folder did not find ' + (gone.length > 1 ? 'them' : 'it') + '. The source folder is not complete.');
for (const f of files) {
  const from = path.join(SRC, f), to = path.join(STAGE, f);
  if (!inside(SRC, fs.realpathSync(from))) refuse(f + ' does not really lie in the source folder. Nothing from outside it is packed.');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
const hits = privateHits(STAGE, files, !args.noNameCheck);
if (hits.length) {
  refuse('Details of this PC were found in files that would be packed:\n  ' + hits.join('\n  ') + '\nTake them out of those files, then run this again.\n'
    + '(If your sign-in name or the PC\'s name is an everyday word that the files use anyway, add --no-name-check.)');
}

// --- Node.js, its licence, and a note saying what it is ---
const nodeDir = path.join(STAGE, 'node');
fs.mkdirSync(nodeDir);
fs.copyFileSync(nodeExe, path.join(nodeDir, 'node.exe'));
fs.writeFileSync(path.join(nodeDir, 'LICENSE'), licence);
const nodeSha = sha256(path.join(nodeDir, 'node.exe'));
if (nodeSha !== sha256(nodeExe)) refuse('node.exe was not copied correctly.');
fs.writeFileSync(path.join(nodeDir, 'VERSION.txt'), [
  'Node.js ' + nodeVersion + ' for 64-bit Windows (x64)',
  '',
  'This folder holds Node.js, the program TalkMix runs on. It is here so that TalkMix',
  'starts without Node.js being installed on the PC. TalkMix.exe uses it.',
  'Nothing else does.',
  '',
  'node.exe is the unchanged program from nodejs.org. The TalkMix authors did not build',
  'it and did not change it. You can check that yourself: right-click node.exe, choose',
  'Properties and open the tab "Digital Signatures". When this download was made,',
  'Windows said that the signature was valid.',
  '',
  'Signed by: ' + signer,
  'SHA-256 of node.exe:',
  nodeSha,
  '',
  'Node.js is a separate program with its own licence. It is not part of TalkMix and it',
  'is not under the licence of TalkMix. Its licence text is the file LICENSE in this',
  'folder.',
  'Its source: https://nodejs.org and https://github.com/nodejs/node (tag ' + nodeVersion + ').',
  '',
].join('\r\n'));
const packed = files.concat(['node/node.exe', 'node/LICENSE', 'node/VERSION.txt']);

// --- the zip ---
const NEW_ZIP = path.join(WORK, NAME + '-windows.zip');
const made = spawnSync(tar, ['-a', '-c', '-f', NEW_ZIP, '-C', WORK, NAME], { encoding: 'utf8', windowsHide: true });
if (made.status !== 0 || !fs.existsSync(NEW_ZIP)) refuse('tar.exe could not make the zip.\n' + String(made.stderr || made.error || '').trim());
// read it back: everything in it must lie in the one folder, and every packed file must be there
const listed = spawnSync(tar, ['-t', '-f', NEW_ZIP], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 });
if (listed.status !== 0) refuse('The zip was made, but tar.exe could not read it back.\n' + String(listed.stderr || '').trim());
const inZip = listed.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
const outside = inZip.filter(l => !(l + '/').startsWith(NAME + '/'));
const zipFiles = inZip.filter(l => !l.endsWith('/')).map(l => l.slice(NAME.length + 1)).sort();
const want = packed.slice().sort();
const notInZip = want.filter(f => !zipFiles.includes(f)), extra = zipFiles.filter(f => !want.includes(f));
if (outside.length || notInZip.length || extra.length) {
  refuse('The zip does not hold what it should.'
    + (outside.length ? '\n  Not inside ' + NAME + ': ' + outside.join(', ') : '')
    + (notInZip.length ? '\n  Missing: ' + notInZip.join(', ') : '')
    + (extra.length ? '\n  Not expected: ' + extra.join(', ') : ''));
}

// --- all is well: put the zip and the folder where they belong, in place of the ones from an earlier run ---
// Nothing of the earlier run is deleted before the new zip and folder are in place. The old ones are first
// moved aside into the work folder. When Windows refuses to move one of them because it is in use, both are
// put back and nothing has changed. When Windows lets the old folder be moved although a program in it is
// still running, the new zip and folder are put in place, and the old ones stay in the work folder until
// they can be deleted.
const OLD_KEPT = path.join(WORK, 'old-folder'), OLD_ZIP = path.join(WORK, 'old.zip');
let movedKept = false, movedZip = false;
const putBack = () => {
  let ok = true;
  if (movedKept) try { if (fs.existsSync(KEPT)) fs.renameSync(KEPT, STAGE); fs.renameSync(OLD_KEPT, KEPT); movedKept = false; } catch { ok = false; }
  if (movedZip) try { if (fs.existsSync(ZIP)) fs.renameSync(ZIP, NEW_ZIP); fs.renameSync(OLD_ZIP, ZIP); movedZip = false; } catch { ok = false; }
  return ok;
};
const stopSwap = (what, e) => {
  if (!putBack()) {
    work = '';      // the earlier zip or folder is still in there: do not take it away
    refuse(what + '\nThe earlier zip or folder could not be put back. Look in ' + WORK + ' : "old-folder" and "old.zip" are the earlier ones.\nWindows said: ' + (e && e.message ? e.message : e));
  }
  refuse(what + '\nThe zip and the folder of the earlier run are still there, unchanged.\nWindows said: ' + (e && e.message ? e.message : e));
};
try { if (fs.existsSync(KEPT)) { fs.renameSync(KEPT, OLD_KEPT); movedKept = true; } }
catch (e) { stopSwap('The folder ' + KEPT + ' from an earlier run is in use, so it cannot be replaced. Close TalkMix if it was started from that folder, close windows that show it, and run this again.', e); }
try { if (fs.existsSync(ZIP)) { fs.renameSync(ZIP, OLD_ZIP); movedZip = true; } }
catch (e) { stopSwap('The zip ' + ZIP + ' from an earlier run is in use, so it cannot be replaced. Close the program that has it open and run this again.', e); }
try { fs.renameSync(STAGE, KEPT); fs.renameSync(NEW_ZIP, ZIP); }
catch (e) { stopSwap('The new zip and folder could not be moved to ' + OUT + '.', e); }
work = '';
let leftover = false;
try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { leftover = true; }

// --- what was made ---
const size = fs.statSync(ZIP).size;
const shown = f => f.replace(/\//g, '\\');
say('Zip:      ' + ZIP);
say('Size:     ' + size + ' bytes (' + (size / (1024 * 1024)).toFixed(1) + ' MB)');
say('SHA-256:  ' + sha256(ZIP));
say('Node.js:  ' + nodeVersion + ' x64, signed by ' + signer + ', copied from ' + nodeExe);
say('Files:    ' + packed.length + ' (' + files.length + ' from the source folder, 3 in the folder "node")');
say('');
say('The zip unpacks to one folder, ' + NAME + '. At its top:');
for (const e of fs.readdirSync(KEPT, { withFileTypes: true }).sort((a, b) => (a.isDirectory() === b.isDirectory() ? (lower(a.name) < lower(b.name) ? -1 : 1) : a.isDirectory() ? 1 : -1))) {
  say('  ' + e.name + (e.isDirectory() ? '\\' : ''));
}
say('');
say('Packed from the source folder (' + files.length + '). Read this list before you send the zip to anyone:');
for (const f of files) say('  ' + shown(f));
say('');
say(left.length ? 'Left out of the source folder (' + left.length + '):' : 'Nothing in the source folder was left out.');
for (const l of left) say('  ' + shown(l));
const unusual = [...new Set(files.map(f => f.split('/')[0]))].filter(t => !USUAL_TOP.includes(lower(t)));
if (unusual.length) {
  say('');
  say('LOOK AT THIS: ' + unusual.length + ' thing' + (unusual.length > 1 ? 's' : '') + ' at the top of the source folder went into the zip that TalkMix does not usually have there:');
  for (const t of unusual) say('  ' + t + (files.includes(t) ? '' : '\\'));
  say('If one of them does not belong in the download, take it out of the source folder and run this again.');
}
if (fs.existsSync(path.join(OUT, NAME + '-setup.exe'))) {
  say('');
  say('LOOK AT THIS: ' + path.join(OUT, NAME + '-setup.exe') + ' was made from an earlier zip. Run helper\\make-setup.js again, so that the two belong together.');
}
say('');
say('Not checked by this script: that ' + licenceFile + ' is the licence text of exactly Node.js ' + nodeVersion + '.');
say('It only checks that the file starts like Node\'s licence. Make sure yourself that it is the file LICENSE of that version.');
say('');
say('The same files, not zipped, are in ' + KEPT);
if (leftover) {
  say('');
  say('The work folder ' + WORK + ' could not be deleted, because something in it is still in use (TalkMix started from the earlier folder?).');
  say('It holds only the zip and the folder of the EARLIER run. Close what uses it, then delete it. The next run also deletes it.');
}
