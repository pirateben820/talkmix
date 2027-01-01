'use strict';
// The installer: helper\make-setup.js and the two programs it makes, TalkMix-<version>-setup.exe and uninstall.exe.
//   node test\setup-test.js [--zip <TalkMix-<version>-windows.zip>]
// Everything happens in a throwaway folder. The programs run quietly, and always with --no-shortcuts, --no-registry
// and a --folder in that throwaway folder: no window, nothing in the Start menu, on the Desktop or in the registry.
// APPDATA, LOCALAPPDATA and TEMP point into the throwaway folder too. No TalkMix is started and no port is used.
// Most checks use a small made-up TalkMix, packed here. With --zip (or a zip in dist\) the real download is
// installed, compared file for file and removed as well; without one, that part is skipped and the test says so.
// A few checks make the window's form in memory, to read what is on it. It is never shown.
// Not checked here, because it needs a PC where that may be changed: the window in a person's hands, the Start menu and Desktop
// shortcuts in their real places, the entry in the list of installed apps, and "Start TalkMix now".
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const CSC = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'talkmix-setup-'));
const at = (...p) => path.join(tmp, ...p);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(100); } return false; };
const J = x => JSON.stringify(x);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + String(detail).slice(0, 400) + ']' : '')); };

// ---- a zip, made and read here ----
function crc32(b) { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; }
function makeZip(files) {
  const parts = [], list = [];
  let pos = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), packed = zlib.deflateRawSync(data), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(8, 4); h.writeUInt16LE(0x5c21, 8); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(packed.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), h, n, packed]);
    const c = Buffer.alloc(46); c.write('PK\x01\x02', 0, 'latin1'); c.writeUInt16LE(20, 4); h.copy(c, 6, 0, 26); c.writeUInt32LE(pos, 42);
    list.push(Buffer.concat([c, n])); parts.push(local); pos += local.length;
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(pos, 16);
  return Buffer.concat([...parts, dir, end]);
}
function zipSums(z, top) {
  const out = {};
  let p = z.length - 22; while (z.readUInt32LE(p) !== 0x06054b50) p--;
  for (let i = z.readUInt16LE(p + 10), o = z.readUInt32LE(p + 16); i > 0; i--) {
    const n = z.readUInt16LE(o + 28), name = z.toString('utf8', o + 46, o + 46 + n), l = z.readUInt32LE(o + 42);
    const from = l + 30 + z.readUInt16LE(l + 26) + z.readUInt16LE(l + 28), raw = z.subarray(from, from + z.readUInt32LE(o + 20));
    if (!name.endsWith('/')) out[name.slice(top.length).replace(/\//g, '\\')] = sha(z.readUInt16LE(o + 10) === 8 ? zlib.inflateRawSync(raw) : raw);
    o += 46 + n + z.readUInt16LE(o + 30) + z.readUInt16LE(o + 32);
  }
  return out;
}

// ---- folders ----
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
function sums(dir, rel, out) {                 // every file below dir, links not followed
  out = out || {}; rel = rel || '';
  if (!fs.existsSync(dir)) return out;
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n), r = rel ? rel + '\\' + n : n;
    if (isLink(p)) out[r] = 'link'; else if (fs.statSync(p).isDirectory()) sums(p, r, out); else out[r] = sha(fs.readFileSync(p));
  }
  return out;
}
const sorted = o => J(Object.keys(o).sort().map(k => [k, o[k]]));
const same = (a, b) => sorted(a) === sorted(b);
const without = (o, ...names) => { const c = Object.assign({}, o); for (const n of names) delete c[n]; return c; };
const OWN = ['uninstall.exe', 'installed-files.txt'];
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const beside = target => fs.readdirSync(path.dirname(target)).filter(n => n.startsWith(path.basename(target) + '.'));      // work folders that were left

// ---- the programs ----
const env = Object.assign({}, process.env, { APPDATA: at('appdata'), LOCALAPPDATA: at('localappdata'), TEMP: at('temp'), TMP: at('temp') });
// The only way this test starts a setup. It refuses to do so without the four things that keep it away from this PC.
let runs = 0;
function run(exe, folder, more, opt) {
  if (!folder.startsWith(tmp + '\\') || !exe.startsWith(tmp + '\\')) throw new Error('not in the throwaway folder');
  const log = at('logs', ++runs + '.log');
  const args = ['--quiet', '--no-shortcuts', '--no-registry', '--folder', folder, '--log', log].concat(more || []);
  const r = spawnSync(exe, args, { env: Object.assign({}, env, opt), stdio: 'ignore', windowsHide: true, timeout: 120000, cwd: tmp });
  if (r.error) console.log('  (' + path.basename(exe) + ' did not run: ' + r.error.message + ')');
  return { code: r.status, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}
const lastLines = r => 'code ' + r.code + ' | ' + r.log.trim().split(/\r?\n/).slice(-3).map(l => l.slice(21)).join(' | ');

// A copy of the build script with a version of its own, so that "the next version" is tried as well.
function makeSetup(version, zipFile, out) {
  const src = at('src-' + version);
  if (!fs.existsSync(src)) {
    for (const f of ['helper/make-setup.js', 'helper/setup.cs', 'public/icon.svg']) { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), path.join(src, f)); }
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); p.version = version;
    write(path.join(src, 'package.json'), J(p));
  }
  const r = spawnSync(process.execPath, [path.join(src, 'helper', 'make-setup.js'), '--zip', zipFile, '--out', out], { env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, text: r.stdout + r.stderr, exe: path.join(out, 'TalkMix-' + version + '-setup.exe') };
}
function build(name, version, files) {
  const zip = makeZip(files.map(([f, d]) => ['TalkMix-' + version + '/' + f, Buffer.from(d)]));
  write(at('zips', name + '.zip'), zip);
  const r = makeSetup(version, at('zips', name + '.zip'), at('out', name));
  if (r.code !== 0) throw new Error('make-setup: ' + r.text);
  return { exe: r.exe, text: r.text, want: zipSums(zip, 'TalkMix-' + version + '/'), zip };
}

// What Windows really has, only looked at: the entry in the list of apps, and shortcuts called TalkMix.
function pcNow() {
  const reg = spawnSync(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TalkMix', '/s'], { encoding: 'utf8', windowsHide: true });
  const places = [path.join(process.env.APPDATA || tmp, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), path.join(os.homedir(), 'Desktop')];
  const links = places.map(d => { try { return fs.readdirSync(d).filter(n => /^talkmix.*\.lnk$/i.test(n)).map(n => n + ' ' + fs.statSync(path.join(d, n)).mtimeMs); } catch { return 'no folder'; } });
  const programs = path.join(process.env.LOCALAPPDATA || tmp, 'Programs', 'TalkMix');
  return J([reg.status, reg.stdout, links, fs.existsSync(programs) ? fs.statSync(programs).mtimeMs : 'none']);
}

// ---- parts of setup.cs that are only used with a window, or need a full disk: called one by one ----
const PARTS = `
using System; using System.Diagnostics; using System.IO; using System.Reflection; using System.Windows.Forms;
static class Parts
{
    static void Say(string name, object value) { Console.WriteLine(name + "=" + value); }
    static string Refused(string path) { try { Setup.CheckPath(path); return "taken"; } catch (SetupError e) { return "refused " + e.Number; } }
    const BindingFlags Hidden = BindingFlags.Instance | BindingFlags.NonPublic;
    static object Get(object o, string name) { return o.GetType().GetField(name, Hidden).GetValue(o); }
    static void Call(object o, string name) { o.GetType().GetMethod(name, Hidden, null, new Type[0], null).Invoke(o, null); }
    static string Text(object o, string name) { return ((Control)Get(o, name)).Text; }
    static string First(string file) { return File.Exists(file) ? "there" : "gone"; }

    // The setup in this program, and in the middle of its work the setup in a file, for the same folder.
    static string Two(string setup, string place, string sameElse)
    {
        string other = "did not run";
        var job = new Job();
        job.Report = delegate (double part, string what)
        {
            if (part < 0.2 || other != "did not run") return;
            var psi = new ProcessStartInfo(setup, "--quiet --no-shortcuts --no-registry --folder \\"" + sameElse + "\\"") { UseShellExecute = false, CreateNoWindow = true };
            using (Process p = Process.Start(psi)) { p.WaitForExit(); other = p.ExitCode.ToString(); }
        };
        string mine;
        try { mine = Setup.Install(place, false, false, false, job).NotFinished ? "8" : "0"; } catch (SetupError e) { mine = e.Number.ToString(); }
        return "first " + mine + ", second " + other;
    }

    [STAThread] static void Main(string[] a)
    {
        string dir = a[0];
        // shortcuts, in a throwaway folder
        string links = Path.Combine(dir, "links"), one = Path.Combine(dir, "one"), two = Path.Combine(dir, "two");
        Directory.CreateDirectory(links);
        Shortcut.Make(links, one);
        Say("made", File.Exists(Path.Combine(links, "TalkMix.lnk")) && Shortcut.PointsAt(Path.Combine(links, "TalkMix.lnk")) == Path.Combine(one, "TalkMix.exe"));
        Shortcut.Make(links, one);
        Say("again", Directory.GetFiles(links).Length);
        Shortcut.Make(links, two);
        Say("second", File.Exists(Path.Combine(links, "TalkMix (installed).lnk")) && Shortcut.PointsAt(Path.Combine(links, "TalkMix.lnk")) == Path.Combine(one, "TalkMix.exe"));
        try { Shortcut.Make(links, Path.Combine(dir, "three")); Say("third", "made"); } catch (IOException) { Say("third", "refused"); }
        Shortcut.Remove(links, two);
        Say("removed", Directory.GetFiles(links).Length == 1 && File.Exists(Path.Combine(links, "TalkMix.lnk")));
        // folders that may not be used
        Say("paths", string.Join(",", Refused("TalkMix"), Refused("C:"), Refused("C:\\\\"), Refused("\\\\\\\\server\\\\share\\\\TalkMix"), Refused(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + "\\\\TalkMix"),
            Refused(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)), Refused(Setup.DataFolder()), Refused(Path.Combine(Setup.DataFolder(), "x")), Refused("C:\\\\a\\\\..\\\\..\\\\"), Refused("C:\\\\a:b"), Refused(dir + "\\\\nul"),
            Refused(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads")), Refused(Path.GetTempPath()), Refused(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData)), Refused(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"))));
        Say("fine", Refused(dir + "\\\\TalkMix") + "," + Refused("\\"" + dir + "\\\\Talk Mix\\\\\\""));
        // a full disk
        try { Disk.NeedSpace(Path.Combine(dir, "x", "y"), 1L << 60); Say("space", "enough"); } catch (SetupError e) { Say("space", e.Number); }
        // Cancel, pressed while the files are copied
        var job = new Job();
        double far = 0;
        job.Report = delegate (double part, string what) { far = part; if (part > 0.2) job.Cancel = true; };
        try { Setup.Install(Path.Combine(dir, "place", "TalkMix"), false, false, false, job); Say("cancel", "installed"); }
        catch (SetupError e) { Say("cancel", e.Number + " " + (far > 0.2) + " " + Directory.Exists(Path.Combine(dir, "place"))); }
        // something takes a new file away at the last moment
        string robbed = Path.Combine(dir, "robbed", "TalkMix");
        job = new Job();
        job.Report = delegate (double part, string what) { if (what.StartsWith("Putting")) File.Delete(robbed + ".setup-new\\\\public\\\\app.js"); };
        try { Setup.Install(robbed, false, false, false, job); Say("robbed", "installed"); }
        catch (SetupError e) { Say("robbed", e.Number + " " + Directory.Exists(Path.GetDirectoryName(robbed))); }
        // two setups for one folder: by the same name, and by another name of it (a junction further up)
        Say("twoSame", Two(a[3], Path.Combine(a[4], "pair", "TalkMix"), Path.Combine(a[4], "pair", "TalkMix")));
        Say("twoNames", Two(a[3], Path.Combine(a[4], "pair2", "TalkMix"), Path.Combine(a[5], "pair2", "TalkMix")));
        // which folders count as an installed TalkMix when a run was cut off
        string cut = Path.Combine(dir, "cut", "TalkMix");
        Setup.Install(cut, false, false, false, new Job());
        string known = Setup.Known(cut) + " " + Setup.CutOff(cut);
        Directory.Move(cut, cut + ".setup-old");
        known += ", " + Setup.Known(cut) + " " + Setup.CutOff(cut);
        Directory.Move(cut + ".setup-old", cut);
        Say("known", known + ", " + Setup.Known(Path.Combine(dir, "one")));
        // the pages, in memory
        var opt = new Options { NoShortcuts = true, NoRegistry = true, Folder = cut };
        using (var w = new SetupWindow(opt, false, cut))
        {
            string same = Text(w, "go");
            string list = Path.Combine(cut, "installed-files.txt"), was = File.ReadAllText(list);
            File.WriteAllText(list, was.Replace("version 1.0.0", "version 1.0.10"));
            Call(w, "Describe");
            Say("older", same + " " + Text(w, "go") + " " + Text(w, "about").Contains("This setup is older"));
            File.WriteAllText(list, was);
            typeof(SetupWindow).GetField("installedIn", Hidden).SetValue(w, cut);
            var n = new Outcome();
            for (int i = 0; i < 4; i++) n.Note("This is a long note, about as long as the longest one that the setup can put on its last page when something was not done: " + cut + ".", true);
            w.PageDone(n);
            var page = (FlowLayoutPanel)Get(w, "page");
            int low = 0;
            foreach (Control c in page.Controls) low = Math.Max(low, c.Bottom);
            Say("notes", low <= page.ClientSize.Height || page.AutoScroll);
        }
        string sounds = a[1];
        Environment.SetEnvironmentVariable("APPDATA", Path.GetDirectoryName(sounds));      // so that this throwaway folder is the one of the sounds and settings
        using (var w = new SetupWindow(opt, true, cut))
        {
            var box = (CheckBox)Get(w, "data");
            string start = box.Checked + " " + (w.ActiveControl == Get(w, "go"));
            int asked = 0;
            w.Ask = delegate (string text) { asked++; return false; };
            box.Checked = true;
            Call(w, "StartRemove");
            Say("ask", start + " " + asked + " " + (Get(w, "job") == null) + " " + First(Path.Combine(cut, "server.js")) + " " + First(Path.Combine(sounds, "state.json")));
        }
        Environment.SetEnvironmentVariable("TALKMIX_DATA", dir);
        using (var w = new SetupWindow(opt, true, cut)) Say("elsewhere", ((CheckBox)Get(w, "data")).Enabled);
        Environment.SetEnvironmentVariable("TALKMIX_DATA", null);
        // the box ticked while another copy uses the sounds: that is noticed before anything is removed
        using (new FileStream(Path.Combine(sounds, "window-profile", "lockfile"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            try { Setup.Uninstall(cut, false, false, true, new Job()); Say("inUse", "removed"); }
            catch (SetupError e) { Say("inUse", e.Number + " " + First(Path.Combine(cut, "server.js")) + " " + First(Path.Combine(sounds, "state.json"))); }
        // sounds and settings: another copy open, then not, with a junction in them
        string data = a[1];
        var o = new Outcome();
        using (new FileStream(Path.Combine(data, "window-profile", "lockfile"), FileMode.Open, FileAccess.ReadWrite, FileShare.None)) Setup.DeleteData(data, o);
        Say("dataOpen", o.NotFinished + " " + File.Exists(Path.Combine(data, "state.json")));
        o = new Outcome();
        Setup.DeleteData(data, o);
        Say("data", o.NotFinished + " " + Directory.Exists(data));
        o = new Outcome();
        Setup.DeleteData(a[2], o);
        Say("dataLink", o.NotFinished + " " + Directory.Exists(a[2]));
    }
}`;
// Starts a program and lists every DLL it loads.
const SAMPLER = `
using System; using System.Collections.Generic; using System.Diagnostics;
static class Sampler
{
    static int Main(string[] a)
    {
        var seen = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
        using (Process p = Process.Start(new ProcessStartInfo(a[0], a[1]) { UseShellExecute = false, CreateNoWindow = true }))
        {
            while (!p.HasExited) try { p.Refresh(); foreach (ProcessModule m in p.Modules) seen.Add(m.FileName); } catch { }
            Console.WriteLine("exit " + p.ExitCode);
        }
        foreach (string s in seen) Console.WriteLine(s);
        return 0;
    }
}`;
const LAUNCHER = 'static class Words { static void Main(string[] a) { System.Console.Write(Launcher.Repair(a[0], "zip")); } }';

(async () => {
  let sleeper = null;
  const helpers = [];                          // programs this test started and has to end
  const helper = (...a) => { const p = spawn(...a); helpers.push(p); return p; };
  const over = p => p.exitCode !== null || p.signalCode !== null;
  const end = async p => { if (!over(p)) p.kill(); await until(() => over(p), 5000); };
  try {
    if (!fs.existsSync(CSC)) { console.log('SKIP the C# compiler that comes with Windows was not found, so there is nothing to test with.'); process.exit(1); }
    for (const d of ['temp', 'appdata', 'localappdata', 'logs', 'place']) fs.mkdirSync(at(d));
    const pcBefore = pcNow();
    write(at('appdata', 'TalkMix', 'state.json'), 'the settings');        // must never be touched by a quiet run
    const settings = () => fs.existsSync(at('appdata', 'TalkMix', 'state.json')) && fs.readFileSync(at('appdata', 'TalkMix', 'state.json'), 'utf8') === 'the settings';

    // --- a small made-up TalkMix. Its "tmhelper.exe" only waits, so that something can run from the folder ---
    write(at('wait.cs'), 'static class W { static void Main() { System.Threading.Thread.Sleep(120000); } }');
    const c = spawnSync(CSC, ['/nologo', '/target:winexe', '/out:wait.exe', 'wait.cs'], { cwd: tmp, encoding: 'utf8', windowsHide: true });
    if (c.status !== 0) throw new Error('compiler: ' + c.stdout);
    const wait = fs.readFileSync(at('wait.exe'));
    const deck = (version, more) => [['TalkMix.exe', 'not a program ' + version], ['bin/tmhelper.exe', wait], ['server.js', '// ' + version], ['node/node.exe', 'node'], ['node/LICENSE', 'licence'], ['LICENSE', 'gpl'],
      ['START HERE.txt', 'start ' + version], ['package.json', J({ version })], ['public/app.js', 'app ' + version]].concat(more);
    const v1 = build('v1', '1.0.0', deck('1.0.0', [['old/gone.js', 'only in the old one'], ['public/gone.js', 'only in the old one'], ['deep/er/file.txt', 'x']]));
    const v2 = build('v2', '1.0.1', deck('1.0.1', [['public/new.js', 'only in the new one'], ['notes.txt', 'ours now']]));

    // --- make-setup ---
    fs.writeFileSync(at('src-1.0.0', 'START HERE.txt'), 'start 1.0.0\r\n'.trim()); const sameGuide = makeSetup('1.0.0', at('zips', 'v1.zip'), at('out', 'guide')).text;
    fs.writeFileSync(at('src-1.0.0', 'START HERE.txt'), 'a newer guide'); const otherGuide = makeSetup('1.0.0', at('zips', 'v1.zip'), at('out', 'guide')).text;
    fs.rmSync(at('src-1.0.0', 'START HERE.txt'));
    check('make-setup says so when the guide in the zip is not the one in the source folder', !/START HERE/.test(sameGuide) && /LOOK AT THIS: the START HERE\.txt/.test(otherGuide));
    const exe = fs.readFileSync(v1.exe);
    check('make-setup prints the name, the size and the SHA-256 of the setup it made', v1.text.includes(v1.exe) && v1.text.includes(exe.length + ' bytes') && v1.text.includes(sha(exe)));
    check('the setup holds the zip byte for byte, asks for no administrator rights, and leaves nothing in the folder for temporary files',
      exe.includes(v1.zip) && exe.includes('requestedExecutionLevel level="asInvoker"') && !exe.includes('requireAdministrator') && fs.readdirSync(at('temp')).length === 0);
    const wrong = [makeSetup('1.0.1', at('zips', 'v1.zip'), at('out', 'wrong'))];
    write(at('zips', 'inner.zip'), makeZip(deck('1.0.0', []).map(([f, d]) => ['TalkMix-1.0.1/' + f, Buffer.from(d)]))); wrong.push(makeSetup('1.0.1', at('zips', 'inner.zip'), at('out', 'wrong')));
    write(at('zips', 'out.zip'), makeZip(deck('1.0.1', [['../../evil.txt', 'x']]).map(([f, d]) => ['TalkMix-1.0.1/' + f, Buffer.from(d)]))); wrong.push(makeSetup('1.0.1', at('zips', 'out.zip'), at('out', 'wrong')));
    write(at('zips', 'cable.zip'), makeZip(deck('1.0.1', [['VBCABLE_Setup_x64.exe', 'x']]).map(([f, d]) => ['TalkMix-1.0.1/' + f, Buffer.from(d)]))); wrong.push(makeSetup('1.0.1', at('zips', 'cable.zip'), at('out', 'wrong')));
    write(at('zips', 'half.zip'), v2.zip.subarray(0, v2.zip.length - 200)); wrong.push(makeSetup('1.0.1', at('zips', 'half.zip'), at('out', 'wrong')));
    check('make-setup refuses a zip of another version (by its folder, and by the package.json in it), one with a path that leads outside, one with VB-CABLE in it and half a zip',
      wrong.every(w => w.code === 1 && /No setup was made/.test(w.text)) && !fs.existsSync(at('out', 'wrong')), wrong.map(w => w.code).join(' '));

    // --- a fresh install ---
    const T = at('place', 'My TalkMix');
    let r = run(v1.exe, T);
    let now = sums(T);
    check('a fresh install is the zip, file for file, plus uninstall.exe and the list of files', r.code === 0 && same(without(now, ...OWN), v1.want) && OWN.every(f => now[f]), lastLines(r));
    // Looked at now, while it is installed: after an uninstall, shortcuts that should never have been made are gone again.
    const pcClean = pcNow() === pcBefore;
    check('with --no-shortcuts and --no-registry, an install changes nothing else on this PC', pcClean);
    if (!pcClean) { run(path.join(T, 'uninstall.exe'), T); throw new Error('Stopped, so that nothing more of this PC is changed. Look for a shortcut called TalkMix and for TalkMix in the list of installed apps.'); }
    const listed = fs.readFileSync(path.join(T, 'installed-files.txt'), 'utf8').split(/\r?\n/).filter(l => l.startsWith('file ')).map(l => l.slice(5)).sort();
    check('the list names exactly the files that are there, and no work folder is left', J(listed) === J(Object.keys(now).sort()) && beside(T).length === 0);

    // --- an update ---
    write(path.join(T, 'my notes.txt'), 'mine'); write(path.join(T, 'public', 'mine.js'), 'mine too'); write(path.join(T, 'notes.txt'), 'mine as well'); write(path.join(T, 'my folder', 'in', 'it.txt'), 'x'); fs.mkdirSync(path.join(T, 'my empty folder'));
    fs.mkdirSync(at('elsewhere')); write(at('elsewhere', 'keep.txt'), 'keep'); fs.symlinkSync(at('elsewhere'), path.join(T, 'my link'), 'junction');
    r = run(v2.exe, T);
    now = sums(T);
    const mine = { 'my notes.txt': sha('mine'), 'public\\mine.js': sha('mine too'), 'notes.txt.kept': sha('mine as well'), 'my folder\\in\\it.txt': sha('x'), 'my link': 'link' };
    check('an update brings the new files and takes away the ones only the old version had, folders too', r.code === 0 && Object.keys(v2.want).every(f => now[f] === v2.want[f]) && !now['old\\gone.js'] && !now['public\\gone.js'] && !fs.existsSync(path.join(T, 'old')) && !fs.existsSync(path.join(T, 'deep')), lastLines(r));
    check('an update keeps every file, folder and link that setup did not install. One whose name the new version needs is kept as "notes.txt.kept"',
      same(without(now, ...OWN), Object.assign({}, v2.want, mine)) && fs.existsSync(path.join(T, 'my empty folder')) && fs.existsSync(at('elsewhere', 'keep.txt')) && beside(T).length === 0, Object.keys(now).filter(f => !v2.want[f]).join(', '));

    // --- updates that fail: everything stays as it was ---
    const before = sums(T);
    const fails = (name, code, r, want) => check(name, r.code === code && same(sums(T), want || before) && beside(T).length === 0, lastLines(r));
    const patched = (name, from, edit) => { const b = Buffer.from(fs.readFileSync(from)); edit(b); write(at('out', name, 'setup.exe'), b); return at('out', name, 'setup.exe'); };
    const damaged = patched('damaged', v1.exe, b => { b[b.indexOf(v1.zip) + Math.floor(v1.zip.length / 2)] ^= 1; });
    fails('a setup with one changed bit in its zip is refused (code 6), and the version that was there is unchanged', 6, run(damaged, T));
    const N = at('place', 'New');
    r = run(damaged, N);
    check('the same damaged setup installs nothing in a new place either', r.code === 6 && !fs.existsSync(N) && beside(N).length === 0, lastLines(r));

    // the same setup with a zip that wants to write outside the folder, and with the right SHA-256 for it
    const evil = (name, bad) => patched(name, build(name, '1.0.0', deck('1.0.0', [['x'.repeat(bad.length), 'evil']])).exe, b => {
      const zip = fs.readFileSync(at('zips', name + '.zip')), start = b.indexOf(zip), good = sha(zip), stand = 'x'.repeat(bad.length);
      for (let i = zip.indexOf(stand); i >= 0; i = zip.indexOf(stand, i + 1)) b.write(bad, start + i, 'latin1');
      b.write(sha(b.subarray(start, start + zip.length)), b.indexOf(good), 'latin1');
    });
    const tricks = ['../evil.txt', '../../evil.txt', 'a/../../../evil.txt', '..\\..\\evil.txt', '/evil.txt', 'C:/evil.txt', 'public/con.txt', 'app.js:hidden', 'uninstall.exe', 'server.JS'];
    const tried = tricks.map((t, i) => run(evil('evil' + i, t), T));
    check('a zip with the right SHA-256 but a file that would land outside the folder, has a name Windows cannot use or is in it twice is refused before anything is written', tried.every(x => x.code === 6 && /outside the folder|in it twice/.test(x.log))
      && same(sums(T), before) && beside(T).length === 0 && !fs.existsSync(at('evil.txt')) && !fs.existsSync(at('place', 'evil.txt')) && !fs.existsSync('C:\\evil.txt'), tried.map(x => x.code).join(' '));

    // held by another program: a file that is open keeps Windows from moving its folder
    const hold = helper(process.execPath, ['-e', 'const f=require("fs").openSync(process.argv[1],"r+");console.log("held");setTimeout(()=>{},60000)', path.join(T, 'server.js')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    await new Promise(done => { hold.stdout.once('data', done); hold.once('exit', done); });
    r = run(v1.exe, T);
    await end(hold);
    fails('an update that Windows stops, because a file of the old version is open, leaves the old version as it was (code 3)', 3, r);
    // later still: the new version is in place already, and then one file of your own cannot be moved along
    const rights = (...a) => spawnSync(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'icacls.exe'), a, { windowsHide: true, stdio: 'ignore' }).status === 0;
    const held = path.join(T, 'public', 'mine.js');
    const set = rights(held, '/deny', '*S-1-1-0:(DE)') && rights(path.join(T, 'public'), '/deny', '*S-1-1-0:(DC)');
    r = run(v1.exe, T);
    rights(path.join(T, 'public'), '/remove:d', '*S-1-1-0'); rights(held, '/remove:d', '*S-1-1-0');
    fails('an update that fails when the new version is already in place, because one file of your own cannot be moved along, is taken back completely (code 1)', set ? 1 : 'rights not set', r);

    // --- TalkMix is open ---
    const start = file => new Promise((done, bad) => { const p = helper(file, [], { stdio: 'ignore', windowsHide: true }); p.once('error', bad); p.once('spawn', () => done(p)); });
    fs.mkdirSync(at('other', 'bin'), { recursive: true }); fs.copyFileSync(at('wait.exe'), at('other', 'bin', 'tmhelper.exe'));
    sleeper = await start(path.join(T, 'bin', 'tmhelper.exe'));
    r = run(v2.exe, T);
    const u = run(path.join(T, 'uninstall.exe'), T);
    fails('while a program of this TalkMix runs, install and uninstall both stop with code 3, change nothing and do not end it', 3, r);
    check('... the uninstaller too, and the program still runs', u.code === 3 && sleeper.exitCode === null && /tmhelper\.exe/.test(u.log), lastLines(u));
    await end(sleeper);
    sleeper = await start(at('other', 'bin', 'tmhelper.exe'));
    r = run(v2.exe, T);
    check('a program with the same name in another folder does not matter', r.code === 0 && same(without(sums(T), ...OWN), without(before, ...OWN)), lastLines(r));
    await end(sleeper); sleeper = null;

    // --- a run that was cut off (as by a power loss) ---
    fs.renameSync(T, T + '.setup-old');
    fs.mkdirSync(T + '.setup-new'); fs.copyFileSync(path.join(T + '.setup-old', 'installed-files.txt'), path.join(T + '.setup-new', 'installed-files.txt')); write(path.join(T + '.setup-new', 'server.js'), 'half');
    r = run(damaged, T);
    const stillAside = fs.existsSync(T + '.setup-old');
    r = run(v2.exe, T);
    check('after a run that was cut off between two steps, the next run puts the old version back, updates it and leaves no work folder', stillAside && r.code === 0 && same(without(sums(T), ...OWN), without(before, ...OWN)) && beside(T).length === 0, lastLines(r));

    // cut off later: the new version is in place, and files of your own still wait in the old folder
    const O2 = T + '.setup-old';
    const beforeCut = sums(T);
    fs.mkdirSync(O2); fs.copyFileSync(path.join(T, 'installed-files.txt'), path.join(O2, 'installed-files.txt')); write(path.join(O2, 'server.js'), 'old'); write(path.join(O2, 'late notes.txt'), 'mine, late'); write(path.join(O2, 'my sounds', 'a.wav'), 'mine, loud'); write(path.join(O2, 'public', 'late.js'), 'mine, inside');
    r = run(v2.exe, T);
    check('after a run that was cut off when the new version was in place already, the next run brings your own files along and leaves no work folder',
      r.code === 0 && same(without(sums(T), ...OWN), Object.assign(without(beforeCut, ...OWN), { 'late notes.txt': sha('mine, late'), 'my sounds\\a.wav': sha('mine, loud'), 'public\\late.js': sha('mine, inside') })) && beside(T).length === 0, lastLines(r));
    fs.rmSync(path.join(T, 'late notes.txt')); fs.rmSync(path.join(T, 'my sounds'), { recursive: true }); fs.rmSync(path.join(T, 'public', 'late.js'));

    // --- folders that Windows marks as read-only (it does that when a folder gets an icon of its own) ---
    const attrib = (...a) => spawnSync(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'attrib.exe'), a, { windowsHide: true, stdio: 'ignore' }).status === 0;
    const RO = at('place', 'Marked');
    run(v1.exe, RO);
    const mark = () => ['public', 'old', 'deep', '.'].filter(d => fs.existsSync(path.join(RO, d))).every(d => attrib('+R', path.join(RO, d), '/D'));
    let marked = mark();
    r = run(v2.exe, RO);
    const roLeft = beside(RO).length;
    fs.mkdirSync(path.join(RO + '.setup-old', 'public'), { recursive: true }); attrib('+R', path.join(RO + '.setup-old', 'public'), '/D');       // what an earlier setup could leave
    const r2 = run(v1.exe, RO);
    check('folders that are marked read-only do not stop an update, and nothing is left beside it, so the next update works too', marked && r.code === 0 && roLeft === 0 && r2.code === 0 && beside(RO).length === 0 && same(without(sums(RO), ...OWN), v1.want), lastLines(r) + ' / ' + lastLines(r2));
    marked = mark();
    r = run(path.join(RO, 'uninstall.exe'), RO);
    check('... and an uninstall takes them away as well', marked && r.code === 0 && !fs.existsSync(RO), lastLines(r));

    // --- the list of files is lost (a power loss can do that) ---
    const B = at('place', 'Lost list'), listFile = path.join(B, 'installed-files.txt'), lost = [];
    for (const harm of [() => fs.rmSync(listFile), () => write(listFile, ''), () => write(listFile, Buffer.alloc(3000))]) {
      run(v1.exe, B); write(path.join(B, 'my notes.txt'), 'mine');
      harm();
      const no = run(path.join(B, 'uninstall.exe'), B), kept = same(without(sums(B), ...OWN), Object.assign({ 'my notes.txt': sha('mine') }, v1.want));
      const again = run(v2.exe, B), good = Object.keys(v2.want).every(f => sums(B)[f] === v2.want[f]) && !Object.keys(sums(B)).some(f => /\.kept/.test(f)) && beside(B).length === 0;
      const off = run(path.join(B, 'uninstall.exe'), B);
      lost.push([no.code, /Run the TalkMix setup again/.test(no.log), kept, again.code, good, off.code, J(Object.keys(sums(B)).sort())].join(' '));
      fs.rmSync(B, { recursive: true, force: true });
    }
    check('with the list of files missing, empty or full of zeros, the uninstaller removes nothing and says what to do, and the setup puts it right and keeps your own files',
      lost.every(l => l === '4 true true 0 true 0 ' + J(['deep\\er\\file.txt', 'my notes.txt', 'old\\gone.js', 'public\\gone.js'])), lost.join(' | '));
    fs.mkdirSync(B + '.setup-new'); write(path.join(B + '.setup-new', 'installed-files.txt'), Buffer.alloc(3000)); write(path.join(B + '.setup-new', 'server.js'), 'half');
    r = run(v1.exe, B);
    check('a work folder with a damaged list, from a run that was cut off, does not stop the next install', r.code === 0 && beside(B).length === 0 && same(without(sums(B), ...OWN), v1.want), lastLines(r));

    // --- a file of your own whose path is almost as long as Windows allows ---
    const long = path.join(B, 'public', 'n'.repeat(255 - path.join(B, 'public').length - 5) + '.txt');
    write(long, 'mine');
    const beforeLong = sums(B);
    r = run(v2.exe, B);
    check('a file of your own with a path that is too long for the update is named, and nothing is changed', r.code === 1 && r.log.includes(long) && /too long/.test(r.log) && same(sums(B), beforeLong) && beside(B).length === 0, lastLines(r));
    fs.rmSync(long);

    // --- removing, with something in the way ---
    const work = helper(process.execPath, ['-e', 'console.log("here");setTimeout(()=>{},60000)'], { cwd: B, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    await new Promise(done => { work.stdout.once('data', done); work.once('exit', done); });
    const beforeWork = sums(B);
    r = run(path.join(B, 'uninstall.exe'), B);
    check('while a Node.js from another place works in the folder, the uninstaller stops with code 3 and removes nothing', r.code === 3 && same(sums(B), beforeWork) && !over(work), lastLines(r));
    await end(work);
    fs.mkdirSync(B + '.setup-old'); fs.copyFileSync(listFile, path.join(B + '.setup-old', 'installed-files.txt')); write(path.join(B + '.setup-old', 'late notes.txt'), 'mine');
    r = run(path.join(B, 'uninstall.exe'), B);
    check('uninstalling after an update that was cut off names the folder that is left (code 8) and does not touch your file in it', r.code === 8 && r.log.includes(B + '.setup-old') && !fs.existsSync(B) && fs.readFileSync(path.join(B + '.setup-old', 'late notes.txt'), 'utf8') === 'mine', lastLines(r));

    // --- not enough space: a zip whose files say that they are far bigger than the drive ---
    const free = fs.statfsSync(tmp), many = Math.ceil(free.bavail * free.bsize / 0xf0000000) + 2;
    const huge = makeZip(deck('1.0.0', Array.from({ length: many }, (_, i) => ['big/' + i, 'x'])).map(([f, d]) => ['TalkMix-1.0.0/' + f, Buffer.from(d)]));
    for (let e = huge.length - 22, o = huge.readUInt32LE(e + 16), i = huge.readUInt16LE(e + 10); i > 0; i--) { const n = huge.readUInt16LE(o + 28); if (huge.toString('latin1', o + 46, o + 46 + n).includes('/big/')) huge.writeUInt32LE(0xf0000000, o + 24); o += 46 + n; }
    write(at('zips', 'huge.zip'), huge);
    const hs = makeSetup('1.0.0', at('zips', 'huge.zip'), at('out', 'huge')), H = at('place', 'Huge', 'TalkMix');
    r = run(hs.exe, H);
    check('a setup that needs more space than there is stops with code 5 before anything is written', r.code === 5 && !fs.existsSync(path.dirname(H)), lastLines(r));

    // --- DLLs with the names of Windows' own, dropped next to the programs (here: harmless copies) ---
    const S = at('dropped'), sys = path.join(process.env.WINDIR || 'C:\\Windows', 'System32');
    write(path.join(S, 'sampler.cs'), SAMPLER);
    const sc = spawnSync(CSC, ['/nologo', '/platform:x64', '/target:exe', '/out:sampler.exe', 'sampler.cs'], { cwd: S, encoding: 'utf8', windowsHide: true });
    if (sc.status !== 0) throw new Error('compiler: ' + sc.stdout);
    const drop = dir => { fs.mkdirSync(dir, { recursive: true }); for (const n of ['cryptbase', 'cryptsp', 'rsaenh', 'bcrypt', 'profapi', 'version', 'propsys', 'uxtheme', 'dwmapi', 'userenv', 'sspicli', 'kernel32', 'user32', 'shell32']) if (fs.existsSync(path.join(sys, n + '.dll'))) fs.copyFileSync(path.join(sys, n + '.dll'), path.join(dir, n + '.dll')); };
    const loaded = (exe, folder) => {
      const o = spawnSync(path.join(S, 'sampler.exe'), [exe, '--quiet --no-shortcuts --no-registry --folder "' + folder + '"'], { env, encoding: 'utf8', windowsHide: true, timeout: 120000 }).stdout.trim().split(/\r?\n/);
      return { code: o[0], all: o.length, own: o.slice(1).filter(m => m.toLowerCase().startsWith(path.dirname(exe).toLowerCase() + '\\') && /\.dll$/i.test(m)).map(m => path.basename(m)) };
    };
    const P = at('place', 'Dropped');
    drop(path.join(S, 'setup')); fs.copyFileSync(v1.exe, path.join(S, 'setup', 'setup.exe'));
    const l1 = loaded(path.join(S, 'setup', 'setup.exe'), P);
    drop(P);
    const l2 = loaded(path.join(P, 'uninstall.exe'), P);
    check('neither the setup nor uninstall.exe loads a DLL that lies next to it', l1.code === 'exit 0' && l2.code === 'exit 0' && l1.all > 10 && l2.all > 10 && l1.own.length + l2.own.length === 0, l1.code + ' ' + l1.own.join(' ') + ' / ' + l2.code + ' ' + l2.own.join(' '));

    // --- what TalkMix.exe says when something is missing. Only the words: TalkMix.exe is not started ---
    const LW = at('words'); write(path.join(LW, 'words.cs'), LAUNCHER); fs.copyFileSync(path.join(ROOT, 'helper', 'launcher.cs'), path.join(LW, 'launcher.cs'));
    const lc = spawnSync(CSC, ['/nologo', '/target:exe', '/main:Words', '/r:System.Windows.Forms.dll', '/out:words.exe', 'words.cs', 'launcher.cs'], { cwd: LW, encoding: 'utf8', windowsHide: true });
    if (lc.status !== 0) throw new Error('compiler: ' + lc.stdout);
    const words = d => spawnSync(path.join(LW, 'words.exe'), [d], { encoding: 'utf8', windowsHide: true }).stdout;
    write(path.join(LW, 'a', 'uninstall.exe'), 'x'); write(path.join(LW, 'b', 'installed-files.txt'), 'x'); fs.mkdirSync(path.join(LW, 'c'));
    check('an installed TalkMix that is not complete tells people to run the setup again, one from the zip to unpack the zip again', ['a', 'b'].every(d => /^Run the TalkMix setup again/.test(words(path.join(LW, d)))) && words(path.join(LW, 'c')) === 'zip');

    // --- folders that are not for TalkMix ---
    const F = at('place', 'Photos'); write(path.join(F, 'holiday.jpg'), 'a picture');
    const L = at('place', 'Link'); fs.symlinkSync(at('elsewhere'), L, 'junction');
    const X = at('place', 'Fake'); write(path.join(X, 'installed-files.txt'), 'file ..\\Photos\\holiday.jpg'); write(path.join(X, 'TalkMix.exe'), 'x');
    const refused = [run(v1.exe, F), run(v1.exe, L), run(v1.exe, X), run(v1.exe, F, ['--uninstall']), run(v1.exe, L, ['--uninstall']), run(v1.exe, X, ['--uninstall'])];
    check('a folder with other files, a folder that is a link and one with a made-up list of files are refused (code 4), for installing and for removing, and stay as they are',
      refused.every(x => x.code === 4) && J(fs.readdirSync(F)) === '["holiday.jpg"]' && J(fs.readdirSync(at('elsewhere'))) === '["keep.txt"]' && fs.readdirSync(X).length === 2, refused.map(x => x.code).join(' '));
    const E = at('place', 'Empty', 'deeper', 'TalkMix'); fs.mkdirSync(E, { recursive: true });
    r = run(v1.exe, E);
    check('an empty folder is taken', r.code === 0 && same(without(sums(E), ...OWN), v1.want), lastLines(r));
    const bad = [run(v1.exe, E, ['--nonsense']), run(v1.exe, E, ['--folder'])];
    check('a command line it does not know gives code 2 and changes nothing', bad.every(x => x.code === 2) && same(without(sums(E), ...OWN), v1.want), bad.map(x => x.code).join(' '));

    // --- uninstall ---
    fs.rmSync(path.join(T, 'my link')); fs.rmSync(path.join(T, 'public'), { recursive: true });
    write(at('elsewhere', 'app.js'), 'not yours'); fs.symlinkSync(at('elsewhere'), path.join(T, 'public'), 'junction');
    r = run(path.join(T, 'uninstall.exe'), T);
    check('the uninstaller does not go through a junction: what a "public" folder of someone else leads to is untouched', r.code === 0 && isLink(path.join(T, 'public')) && fs.readFileSync(at('elsewhere', 'app.js'), 'utf8') === 'not yours' && fs.existsSync(at('elsewhere', 'keep.txt')), lastLines(r));
    check('it removes its own files, itself too, and leaves every file it did not install', same(sums(T), Object.assign(without(mine, 'public\\mine.js', 'my link'), { public: 'link' })), Object.keys(sums(T)).join(', '));
    r = run(path.join(E, 'uninstall.exe'), E);
    check('with nothing of your own in it, the folder is gone when the uninstaller has ended', r.code === 0 && !fs.existsSync(E) && fs.existsSync(path.dirname(E)), lastLines(r));
    check('the uninstaller leaves nothing of itself in the folder for temporary files', await until(() => fs.readdirSync(at('temp')).length === 0, 20000), fs.readdirSync(at('temp')).join(', '));
    // no folder for temporary files on the same drive: here, one that cannot be made at all
    write(at('not a folder'), 'x');
    run(v1.exe, E);
    r = run(path.join(E, 'uninstall.exe'), E, [], { TEMP: at('not a folder', 'x'), TMP: at('not a folder', 'x') });
    check('when it cannot move itself away first, it is still gone a moment later, and its folder too', r.code === 0 && await until(() => !fs.existsSync(E), 20000), lastLines(r));
    // a folder name with letters that mean something to a command window
    const O = at('place', "A & B %TEMP% (x) 'q' ^! \u00e9");
    const oi = run(v1.exe, O), oGood = same(without(sums(O), ...OWN), v1.want);
    r = run(path.join(O, 'uninstall.exe'), O);
    check('a folder with & % ( ) ^ and an accent in its name works, for installing and for removing', oi.code === 0 && oGood && r.code === 0 && !fs.existsSync(O), lastLines(oi) + ' / ' + lastLines(r));
    run(v1.exe, E);
    r = run(v1.exe, E, ['--uninstall']);
    check('the setup itself can remove it as well (--uninstall)', r.code === 0 && !fs.existsSync(E), lastLines(r));
    run(v1.exe, E);
    const hold2 = helper(path.join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', '$f=[IO.File]::Open($env:HOLD,"Open","Read","None"); "held"; Start-Sleep 60'], { env: Object.assign({}, process.env, { HOLD: path.join(E, 'LICENSE') }), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    await new Promise(done => { hold2.stdout.once('data', done); hold2.once('exit', done); });
    const stuck = run(path.join(E, 'uninstall.exe'), E), kept = fs.readdirSync(E).sort();
    await end(hold2);
    r = run(path.join(E, 'uninstall.exe'), E);
    check('a file that is in use when uninstalling gives code 8 and stays on the list with the uninstaller, so that a second try finishes', stuck.code === 8 && J(kept) === J(['LICENSE', 'installed-files.txt', 'uninstall.exe']) && r.code === 0 && !fs.existsSync(E), lastLines(stuck));
    check('no quiet run touched the sounds and settings', settings());

    // --- parts that need no whole run ---
    const D = at('data', 'TalkMix'), W = at('parts');
    write(path.join(D, 'state.json'), 'x'); write(path.join(D, 'window-profile', 'lockfile'), ''); write(path.join(D, 'library', 'a.wav'), 'x'); fs.symlinkSync(at('elsewhere'), path.join(D, 'library', 'link'), 'junction');
    fs.symlinkSync(at('elsewhere'), at('datalink'), 'junction');
    fs.symlinkSync(at('place'), at('place2'), 'junction');
    fs.mkdirSync(W); write(path.join(W, 'parts.cs'), PARTS); write(path.join(W, 'built.cs'), 'static class Built { public const string Version = "1.0.0"; }'); fs.copyFileSync(path.join(ROOT, 'helper', 'setup.cs'), path.join(W, 'setup.cs'));
    run(v1.exe, E); fs.copyFileSync(path.join(E, 'uninstall.exe'), path.join(W, 'uninstall.exe')); run(v1.exe, E, ['--uninstall']);
    write(path.join(W, 'payload.zip'), v1.zip); write(path.join(W, 'sums.txt'), sha(v1.zip) + '\n' + sha(fs.readFileSync(path.join(W, 'uninstall.exe'))));
    const pc = spawnSync(CSC, ['/nologo', '/platform:x64', '/target:exe', '/main:Parts', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.IO.Compression.dll', '/resource:payload.zip,payload.zip', '/resource:sums.txt,sums.txt', '/resource:uninstall.exe,uninstall.exe', '/out:parts.exe', 'parts.cs', 'setup.cs', 'built.cs'], { cwd: W, encoding: 'utf8', windowsHide: true });
    const p = spawnSync(path.join(W, 'parts.exe'), [W, D, at('datalink'), v1.exe, at('place'), at('place2')], { env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    const got = Object.fromEntries(String(p.stdout || '').split(/\r?\n/).filter(Boolean).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    if (p.status !== 0) console.log('  (parts: ' + (pc.stdout || '') + (p.stderr || '') + ')');
    check('shortcuts, in a throwaway folder: one is made and points at this install; one that leads to another copy is neither changed nor removed', got.made === 'True' && got.again === '1' && got.second === 'True' && got.third === 'refused' && got.removed === 'True', J(got));
    check('a drive, a network folder, Program Files, your user folder, the folder of the sounds and settings, Downloads, the folder for temporary files and the like, and names Windows cannot use are refused as a place', got.paths === Array(15).fill('refused 4').join(',') && got.fine === 'taken,taken', got.paths);
    check('Cancel while the files are copied (code 7) leaves nothing behind, not even the folders above that were made for it', got.cancel === '7 True False', got.cancel);
    check('too little free space is noticed (code 5)', got.space === '5');
    check('when something takes a new file away before it is in place, nothing is installed (code 1)', got.robbed === '1 False', got.robbed);
    check('of two setups for one folder, the second stops with code 3 and the first finishes, also when the second knows the folder by another name',
      got.twoSame === 'first 0, second 3' && got.twoNames === 'first 0, second 3' && ['pair', 'pair2'].every(d => same(without(sums(at('place', d, 'TalkMix')), ...OWN), v1.want)), [got.twoSame, got.twoNames].join(' | '));
    check('a folder of your own choice is found again when a run was cut off there', got.known === 'True False, True True, False', got.known);
    check('window: a setup that is older than what is installed says so', got.older === '&Update &Replace True', got.older);
    check('window: a last page with four long notes can be read to its end', got.notes === 'True', got.notes);
    check('window: the box that deletes the sounds starts without a tick and is not where the keyboard starts, and a No to the question after it removes nothing', got.ask === 'False True 1 True there there', got.ask);
    check('window: that box is off when TALKMIX_DATA names another folder', got.elsewhere === 'False', got.elsewhere);
    check('with that box ticked while another copy of TalkMix uses the sounds, the uninstaller stops before it removes anything (code 3)', got.inUse === '3 there there', got.inUse);
    check('"Also delete my sounds and settings": refused while another copy of TalkMix has them open, else all of it goes, but not what a link in it leads to, and not when the folder itself is a link',
      got.dataOpen === 'True True' && got.data === 'False False' && got.dataLink === 'True True' && fs.existsSync(at('elsewhere', 'keep.txt')), [got.dataOpen, got.data, got.dataLink].join(' | '));

    // --- the real download ---
    const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, i = process.argv.indexOf('--zip');
    const zipFile = i > 0 ? path.resolve(process.argv[i + 1] || '') : path.join(ROOT, 'dist', 'TalkMix-' + real + '-windows.zip');
    if (i < 0 && !fs.existsSync(zipFile)) console.log('SKIP the real download: no ' + path.relative(ROOT, zipFile) + ' and no --zip');
    else {
      const m = makeSetup(real, zipFile, at('out', 'real')), R = at('place', 'Real');
      if (m.code !== 0) throw new Error(m.text);
      r = run(m.exe, R);
      const want = zipSums(fs.readFileSync(zipFile), 'TalkMix-' + real + '/');
      check('the real download ' + real + ': installed, it is the zip file for file (' + Object.keys(want).length + ' files)', r.code === 0 && same(without(sums(R), ...OWN), want), lastLines(r));
      r = run(path.join(R, 'uninstall.exe'), R);
      check('... and removed again, nothing is left', r.code === 0 && !fs.existsSync(R) && await until(() => fs.readdirSync(at('temp')).length === 0, 20000), lastLines(r));
    }

    check('with --no-shortcuts and --no-registry this PC is as it was: the list of installed apps, the Start menu, the Desktop and the usual install folder', pcNow() === pcBefore);
  } catch (e) { check('test run', false, e.stack || e.message); }
  for (const p of helpers) await end(p);
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log('(the throwaway folder ' + tmp + ' could not be deleted: ' + e.message + ')'); }
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
