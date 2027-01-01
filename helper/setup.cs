// TalkMix-<version>-setup.exe and uninstall.exe: puts TalkMix on this PC, updates it, and takes it away again.
// helper\make-setup.js builds both programs from this one file, with the C# compiler that comes with Windows:
//   - the setup carries the ready-made zip and uninstall.exe inside it,
//   - uninstall.exe is the same program with nothing inside. It is installed next to TalkMix.exe.
// For the person who is signed in only. No administrator rights, no driver, nothing is downloaded.
// VB-CABLE is never installed from here: the last page only has a button that opens its maker's page.
//
// Command line (all of it can be left out):
//   --quiet            no window at all; the exit code says how it went. Never deletes sounds and settings.
//   --folder <folder>  where TalkMix goes, or, with --uninstall, where it is. A full path.
//   --no-shortcuts     leave the Start menu and the Desktop alone
//   --no-registry      leave the list of installed apps in Windows alone
//   --uninstall        take TalkMix away (uninstall.exe always does this)
//   --log <file>       add what was done to this text file
// Exit codes: see the class Code below.
//
// How an install works: the zip is checked against its SHA-256 and unpacked into a new folder next to the
// target, "<target>.setup-new". Only when that is complete does it take the target's place. The earlier
// version waits in "<target>.setup-old" for that moment and is put back if anything goes wrong. A run that was
// cut off (power loss) is put right by the next run. Files in the folder that setup did not install are kept.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

static class Code
{
    public const int Ok = 0;            // done
    public const int Failed = 1;        // something went wrong; an earlier version is still there, unchanged, unless the message says that it could not be put back
    public const int BadCommand = 2;    // the command line was not understood, or the log file cannot be written
    public const int InUse = 3;         // TalkMix is open, or something else is using its folder
    public const int BadFolder = 4;     // the folder cannot be used; with --uninstall: setup did not install TalkMix there
    public const int NoSpace = 5;       // not enough free space
    public const int Damaged = 6;       // the setup file is damaged
    public const int Cancelled = 7;     // closed without installing or removing
    public const int NotFinished = 8;   // done, except for something the log (or the last page) names
}

// A problem that is explained to the person in plain words.
sealed class SetupError : Exception
{
    public readonly int Number;
    public SetupError(int number, string text) : base(text) { Number = number; }
}

sealed class Options
{
    public bool Quiet, Uninstall, NoShortcuts, NoRegistry;
    public string Folder, LogFile;

    public static bool SaysQuiet(string[] args)
    {
        foreach (string a in args) if (a.Equals("--quiet", StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    public static Options Read(string[] args)
    {
        var o = new Options();
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i].ToLowerInvariant())
            {
                case "--quiet": o.Quiet = true; break;
                case "--uninstall": o.Uninstall = true; break;
                case "--no-shortcuts": o.NoShortcuts = true; break;
                case "--no-registry": o.NoRegistry = true; break;
                case "--folder":
                case "--log":
                    if (i + 1 >= args.Length || args[i + 1].Trim() == "" || args[i + 1].StartsWith("--"))
                        throw new SetupError(Code.BadCommand, args[i] + " needs a value after it.");
                    if (args[i].ToLowerInvariant() == "--folder") o.Folder = args[++i]; else o.LogFile = args[++i];
                    break;
                default:
                    throw new SetupError(Code.BadCommand, "\"" + args[i] + "\" is not something this program knows. It knows: --quiet, --folder <folder>, --no-shortcuts, --no-registry, --uninstall, --log <file>.");
            }
        }
        return o;
    }
}

static class Log
{
    static string file;
    public static void To(string path)
    {
        try
        {
            string full = Path.GetFullPath(path);
            File.AppendAllText(full, "");
            file = full;
        }
        catch (Exception e) { throw new SetupError(Code.BadCommand, "The log file " + path + " cannot be written.\nWindows said: " + e.Message); }
    }
    public static void Say(string line)
    {
        if (file == null) return;
        try { File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line.Replace("\r", "").Replace("\n", " ") + "\r\n"); } catch { }
    }
}

// What a running job tells the window, and the other way round.
sealed class Job
{
    public Action<double, string> Report;       // how far (0 to 1), and what is being done
    public volatile bool Cancel;
    public volatile bool TooLate;               // from here on it cannot be cancelled any more
    public void Say(double part, string what) { if (Report != null) Report(part, what); }
    public void StopIfCancelled() { if (Cancel && !TooLate) throw new SetupError(Code.Cancelled, "Cancelled. Nothing was changed."); }
}

// What came out: things the person should know, and whether something is still to be done.
sealed class Outcome
{
    public readonly List<string> Notes = new List<string>();
    public bool NotFinished;
    public void Note(string text, bool unfinished)
    {
        Notes.Add(text);
        if (unfinished) NotFinished = true;
        Log.Say((unfinished ? "NOT DONE: " : "Note: ") + text);
    }
}

// ---------------------------------------------------------------------------------------------------------
// Files and folders
static class Disk
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct FindData
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint SizeHigh, SizeLow, Tag, Reserved;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr FindFirstFileW(string path, out FindData data);
    [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetDiskFreeSpaceExW(string dir, out ulong free, out ulong total, out ulong allFree);

    // A junction or a symbolic link: something that leads to another place. (A file kept by OneDrive also has the
    // "reparse point" mark, but it leads nowhere else. The highest bits of the tag tell the two apart.)
    public static bool IsLink(string path)
    {
        FileAttributes a;
        try { a = File.GetAttributes(path); }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
        if ((a & FileAttributes.ReparsePoint) == 0) return false;
        FindData d;
        IntPtr h = FindFirstFileW(path, out d);
        if (h == new IntPtr(-1)) return true;       // cannot tell: treat it as a link, so it is not followed
        FindClose(h);
        return (d.Tag & 0x20000000) != 0;
    }

    public static bool Exists(string path)
    {
        try { File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
        catch { return true; }
    }
    public static bool IsEmptyFolder(string dir)
    {
        foreach (string s in Directory.EnumerateFileSystemEntries(dir)) return false;
        return true;
    }

    // Is there a link between root and this file? (Links above root are the person's own choice.)
    public static bool LinkOnTheWay(string root, string rel)
    {
        string at = root;
        string[] parts = rel.Split('\\');
        for (int i = 0; i < parts.Length - 1; i++)
        {
            at = Path.Combine(at, parts[i]);
            if (IsLink(at)) return true;
        }
        return false;
    }

    // A path that can only mean a file below the folder it is put after.
    public static bool SafeRelative(string rel)
    {
        if (string.IsNullOrEmpty(rel)) return false;
        foreach (string part in rel.Split('\\'))
        {
            if (part == "" || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;      // also ":", "/" and control characters
            if (part.EndsWith(".") || part.EndsWith(" ") || part.StartsWith(" ")) return false;         // also "." and ".."
            string stem = part.Split('.')[0].TrimEnd().ToUpperInvariant();
            if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL") return false;
            if (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) && char.IsDigit(stem[3])) return false;
        }
        return true;
    }

    public static bool Same(string a, string b) { return string.Equals(Trim(a), Trim(b), StringComparison.OrdinalIgnoreCase); }
    public static bool Below(string dir, string path) { return path.StartsWith(Trim(dir) + "\\", StringComparison.OrdinalIgnoreCase); }
    static string Trim(string p) { return (p ?? "").TrimEnd('\\'); }

    // An antivirus program often holds a new file for a moment, so Windows is asked a few times.
    public static void Again(Action what)
    {
        for (int i = 0; ; i++)
        {
            try { what(); return; }
            catch (Exception e)
            {
                if (i >= 15 || !(e is IOException || e is UnauthorizedAccessException)) throw;
                Thread.Sleep(200);
            }
        }
    }
    public static void MoveFolder(string from, string to) { Again(delegate { Directory.Move(from, to); }); }
    public static void DeleteFile(string path)
    {
        FileAttributes a = File.GetAttributes(path);
        if ((a & FileAttributes.ReadOnly) != 0) File.SetAttributes(path, a & ~FileAttributes.ReadOnly);
        Again(delegate { File.Delete(path); });
    }
    // Windows does not delete a folder that is marked read-only.
    public static void Writable(string dir)
    {
        FileAttributes a = File.GetAttributes(dir);
        if ((a & FileAttributes.ReadOnly) != 0) File.SetAttributes(dir, a & ~FileAttributes.ReadOnly);
    }
    public static bool DeleteIfEmpty(string dir)
    {
        try
        {
            if (!Directory.Exists(dir) || IsLink(dir) || !IsEmptyFolder(dir)) return false;
            Writable(dir);
            Again(delegate { Directory.Delete(dir, false); });
            return true;
        }
        catch (Exception e) { Log.Say("The empty folder " + dir + " could not be removed: " + e.Message); return false; }
    }

    // The same for a folder that holds nothing but empty folders. A file or a link in it stays, and so does its folder.
    public static bool DeleteEmptyTree(string dir)
    {
        try { if (!Directory.Exists(dir) || IsLink(dir)) return false; foreach (string d in Directory.GetDirectories(dir)) DeleteEmptyTree(d); }
        catch (Exception e) { Log.Say("Could not look into " + dir + ": " + e.Message); return false; }
        return DeleteIfEmpty(dir);
    }

    public static string NearestFolder(string path)
    {
        string p = path;
        while (p != null && !Directory.Exists(p)) p = Path.GetDirectoryName(p);
        return p;
    }
    public static void NeedSpace(string path, long bytes)
    {
        ulong free, total, all;
        string dir = NearestFolder(path);
        if (dir == null) throw new SetupError(Code.BadFolder, "The drive of this folder was not found:\n" + path);
        if (!GetDiskFreeSpaceExW(dir.TrimEnd('\\') + "\\", out free, out total, out all)) return;        // cannot tell: a full disk still stops the unpacking, and that changes nothing
        if (free < (ulong)bytes)
            throw new SetupError(Code.NoSpace, "There is not enough free space. TalkMix needs about " + Mb(bytes) + " MB there, and " + Mb((long)free) + " MB are free. Nothing was changed.");
    }
    static string Mb(long bytes) { return ((bytes + 1048575) / 1048576).ToString(); }
}

// The list of installed files. It lies in the install folder, and only what is on it is ever removed.
sealed class FileList
{
    public const string Name = "installed-files.txt";
    const string First = "The files that TalkMix setup put here. Uninstalling removes these files and no others. Please leave this file as it is.";
    public string Version = "";
    public bool Damaged;        // TalkMix is there, but its list is missing or cannot be read
    public readonly List<string> Files = new List<string>();

    public HashSet<string> Set() { return new HashSet<string>(Files, StringComparer.OrdinalIgnoreCase); }

    public void Write(string dir)
    {
        var s = new StringBuilder(First + "\r\n" + "version " + Version + "\r\n");
        foreach (string f in Files) s.Append("file ").Append(f).Append("\r\n");
        byte[] text = new UTF8Encoding(false).GetBytes(s.ToString());
        using (var f = new FileStream(Path.Combine(dir, Name), FileMode.Create, FileAccess.Write, FileShare.None)) { f.Write(text, 0, text.Length); f.Flush(true); }
    }

    // null when there is no list, or one that setup did not write like this. One line that leads out of the
    // folder makes the whole list worthless.
    public static FileList Read(string dir)
    {
        try
        {
            string path = Path.Combine(dir, Name);
            if (!File.Exists(path) || Disk.IsLink(path) || new FileInfo(path).Length > 4 << 20) return null;
            string[] lines = File.ReadAllLines(path, Encoding.UTF8);
            if (lines.Length < 3 || lines[0] != First || !lines[1].StartsWith("version ")) return null;
            var list = new FileList();
            list.Version = lines[1].Substring(8);
            for (int i = 2; i < lines.Length; i++)
            {
                if (lines[i] == "") continue;
                if (!lines[i].StartsWith("file ") || !Disk.SafeRelative(lines[i].Substring(5))) return null;
                list.Files.Add(lines[i].Substring(5));
            }
            return list;
        }
        catch { return null; }
    }

    // Removes the files on the list, then the folders they were in and dir itself, but a folder only when it is
    // empty. Never goes through a link. Returns the files that are still there although they should be gone.
    public List<string> Remove(string dir, string except)
    {
        var stuck = new List<string>();
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string f in Files)
        {
            for (string up = Path.GetDirectoryName(f); !string.IsNullOrEmpty(up); up = Path.GetDirectoryName(up)) folders.Add(up);
            if (except != null && f.Equals(except, StringComparison.OrdinalIgnoreCase)) continue;
            string full = Path.Combine(dir, f);
            try
            {
                if (Disk.LinkOnTheWay(dir, f)) { Log.Say("Left alone, it lies behind a link: " + full); continue; }
                if (!File.Exists(full)) continue;                                   // gone already, or a folder of the person's own
                if (Disk.IsLink(full)) { Log.Say("Left alone, it is a link: " + full); continue; }
                Disk.DeleteFile(full);
            }
            catch (Exception e) { stuck.Add(f); Log.Say("Could not be removed: " + full + " (" + e.Message + ")"); }
        }
        var deepest = new List<string>(folders);
        deepest.Sort(delegate (string a, string b) { return b.Length.CompareTo(a.Length); });
        foreach (string f in deepest) if (!Disk.LinkOnTheWay(dir, f)) Disk.DeleteIfEmpty(Path.Combine(dir, f));
        if (except == null) Disk.DeleteIfEmpty(dir);
        return stuck;
    }
}

// ---------------------------------------------------------------------------------------------------------
// Programs that run from a folder, told by the full path of their file. Never by a name or a port.
static class Running
{
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder path, ref int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileW(string path, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetFinalPathNameByHandleW(IntPtr h, StringBuilder path, uint size, uint flags);

    // The same folder can be written in more than one way (a link further up, a short name). Windows names a
    // running program by its real path, so the real path of the folder is compared too.
    public static string RealPath(string dir)
    {
        IntPtr h = CreateFileW(dir, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (h == new IntPtr(-1)) return dir;
        try
        {
            var s = new StringBuilder(1024);
            uint n = GetFinalPathNameByHandleW(h, s, 1024, 0);
            if (n == 0 || n >= 1024) return dir;
            string p = s.ToString();
            if (p.StartsWith(@"\\?\UNC\")) return @"\\" + p.Substring(8);
            return p.StartsWith(@"\\?\") ? p.Substring(4) : p;
        }
        finally { CloseHandle(h); }
    }

    // Is this the folder a program works in? TalkMix always works in its own folder, also with a Node.js from another
    // place. Windows then refuses the right to delete the folder. Only the right is asked for; nothing is changed.
    static bool WorkedIn(string dir)
    {
        for (int i = 0; ; i++)
        {
            IntPtr h = CreateFileW(dir, 0x00010000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
            if (h != new IntPtr(-1)) { CloseHandle(h); return false; }
            if (Marshal.GetLastWin32Error() != 32) return false;        // 32: in use
            if (i >= 5) return true;
            Thread.Sleep(200);
        }
    }
    public static void RefuseWorkedIn(string dir)
    {
        if (WorkedIn(dir)) throw new SetupError(Code.InUse, "Something is still using the TalkMix folder. Close TalkMix, and close windows and programs that work in this folder. Then try again:\n" + dir + "\n\nNothing was removed.");
    }

    public static List<string> From(string dir)
    {
        var found = new List<string>();
        if (!Directory.Exists(dir)) return found;
        string real = RealPath(dir);
        int me = Process.GetCurrentProcess().Id;
        foreach (Process p in Process.GetProcesses())
        {
            using (p)
            {
                if (p.Id == me) continue;
                IntPtr h = OpenProcess(0x1000, false, p.Id);        // PROCESS_QUERY_LIMITED_INFORMATION: may only be asked, not changed
                if (h == IntPtr.Zero) continue;
                try
                {
                    int size = 2048;
                    var s = new StringBuilder(size);
                    if (!QueryFullProcessImageNameW(h, 0, s, ref size)) continue;
                    if (Disk.Below(dir, s.ToString()) || Disk.Below(real, s.ToString())) found.Add(s.ToString());
                }
                finally { CloseHandle(h); }
            }
        }
        return found;
    }

    // Nothing is ever ended from here: ending TalkMix by force can leave the PC's default microphone changed.
    public static void Refuse(string dir)
    {
        List<string> open = From(dir);
        if (open.Count == 0) return;
        foreach (string s in open) Log.Say("Running: " + s);
        throw new SetupError(Code.InUse, "TalkMix is open. Close its window, wait ten seconds and try again.\n\nTalkMix quits a few seconds after its window is closed, and puts your normal microphone back.\n\nNothing was changed.");
    }
}

// ---------------------------------------------------------------------------------------------------------
// Shortcuts. One that points at something else is never changed or removed.
static class Shortcut
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink { }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, IntPtr findData, uint flags);
        void GetIDList(out IntPtr list);
        void SetIDList(IntPtr list);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
    }

    // The second name is used when the first is taken by a shortcut to another copy of TalkMix.
    static readonly string[] Names = { "TalkMix.lnk", "TalkMix (installed).lnk" };

    public static string StartMenu { get { return Environment.GetFolderPath(Environment.SpecialFolder.Programs); } }
    public static string Desktop { get { return Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory); } }

    // What the shortcut points at, as it is written in it. "" when it cannot be read.
    public static string PointsAt(string lnk)
    {
        object o = new ShellLink();
        try
        {
            ((System.Runtime.InteropServices.ComTypes.IPersistFile)o).Load(lnk, 0);
            var s = new StringBuilder(1024);
            ((IShellLinkW)o).GetPath(s, 1024, IntPtr.Zero, 4);       // 4: the path as it is written, not looked up
            return s.ToString();
        }
        catch { return ""; }
        finally { Marshal.ReleaseComObject(o); }
    }

    // The shortcut in this folder that belongs to the install in dir, or null.
    public static string Find(string folder, string dir)
    {
        if (string.IsNullOrEmpty(folder)) return null;
        foreach (string n in Names)
        {
            string lnk = Path.Combine(folder, n);
            if (File.Exists(lnk) && Disk.Same(PointsAt(lnk), Path.Combine(dir, "TalkMix.exe"))) return lnk;
        }
        return null;
    }

    public static void Make(string folder, string dir)
    {
        if (string.IsNullOrEmpty(folder)) throw new IOException("Windows did not say where that folder is.");
        string lnk = Find(folder, dir);
        foreach (string n in Names) if (lnk == null && !Disk.Exists(Path.Combine(folder, n))) lnk = Path.Combine(folder, n);
        if (lnk == null) throw new IOException("Shortcuts called TalkMix are already there, and they lead to something else.");
        Directory.CreateDirectory(folder);
        object o = new ShellLink();
        try
        {
            var link = (IShellLinkW)o;
            link.SetPath(Path.Combine(dir, "TalkMix.exe"));
            link.SetWorkingDirectory(dir);
            link.SetDescription("Soundboard: pads and music, mixed with your voice");
            link.SetIconLocation(Path.Combine(dir, Setup.UninstallExe), 0);      // the program that carries the icon
            ((System.Runtime.InteropServices.ComTypes.IPersistFile)o).Save(lnk, true);
        }
        finally { Marshal.ReleaseComObject(o); }
        Log.Say("Shortcut: " + lnk);
    }

    public static void Remove(string folder, string dir)
    {
        for (string lnk = Find(folder, dir); lnk != null; lnk = Find(folder, dir)) { Disk.DeleteFile(lnk); Log.Say("Shortcut removed: " + lnk); }
    }
}

// The entry in the list of installed apps, for the person who is signed in.
static class AppEntry
{
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TalkMix";

    public static string Folder()
    {
        try { using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Key)) return k == null ? null : k.GetValue("InstallLocation") as string; }
        catch { return null; }
    }
    public static void Write(string dir, string version, long bytes)
    {
        string exe = Path.Combine(dir, Setup.UninstallExe);
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Key))
        {
            k.SetValue("DisplayName", "TalkMix");
            k.SetValue("DisplayVersion", version);
            k.SetValue("Publisher", "TalkMix project");
            k.SetValue("DisplayIcon", exe + ",0");
            k.SetValue("InstallLocation", dir);
            k.SetValue("UninstallString", "\"" + exe + "\"");
            k.SetValue("QuietUninstallString", "\"" + exe + "\" --quiet");
            k.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, (bytes + 1023) / 1024), RegistryValueKind.DWord);
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        Log.Say("Entry in the list of installed apps written.");
    }
    public static void Remove(string dir)
    {
        if (!Disk.Same(Folder(), dir)) return;      // it belongs to TalkMix in another folder
        Registry.CurrentUser.DeleteSubKeyTree(Key, false);
        Log.Say("Entry in the list of installed apps removed.");
    }
}

// ---------------------------------------------------------------------------------------------------------
static class Setup
{
    public const string UninstallExe = "uninstall.exe";
    const string NewEnding = ".setup-new", OldEnding = ".setup-old";

    public static Stream Inside(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }
    public static bool HasPayload { get { return Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip") != null; } }

    // Where TalkMix keeps the sounds and settings. server.js looks at TALKMIX_DATA first (see DataElsewhere).
    public static string DataFolder()
    {
        string roaming = Environment.GetEnvironmentVariable("APPDATA");
        return string.IsNullOrEmpty(roaming) ? null : Path.Combine(roaming, "TalkMix");
    }
    // Somebody told TalkMix to keep them in another place. Setup never deletes anything there.
    public static string DataElsewhere()
    {
        string s = Environment.GetEnvironmentVariable("TALKMIX_DATA");
        return string.IsNullOrEmpty(s) ? null : s;
    }
    public static string DefaultFolder()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "TalkMix");
    }
    // Where it is installed now, or the usual place.
    public static string FirstChoice(Options o)
    {
        string now = o.NoRegistry ? null : AppEntry.Folder();
        return !string.IsNullOrEmpty(now) && Known(now) ? now.TrimEnd('\\') : DefaultFolder();
    }
    // TalkMix that setup installed, although its list is gone: an unpacked zip has no uninstall.exe.
    static bool LooksInstalled(string dir)
    {
        return Directory.Exists(dir) && !Disk.IsLink(dir) && File.Exists(Path.Combine(dir, "TalkMix.exe")) && File.Exists(Path.Combine(dir, UninstallExe))
            && (File.Exists(Path.Combine(dir, "server.js")) || File.Exists(Path.Combine(dir, "node", "node.exe")));
    }
    public static bool IsInstalled(string dir) { return FileList.Read(dir) != null || LooksInstalled(dir); }
    // The same, or a run was cut off there and only its work folders are left. The next run puts that right.
    public static bool Known(string dir)
    {
        foreach (string ending in new[] { "", OldEnding, NewEnding }) if (IsInstalled(dir.TrimEnd('\\') + ending)) return true;
        return false;
    }
    public static bool CutOff(string dir) { return !Directory.Exists(dir) && Known(dir); }
    // Is version a older than version b? Only the numbers are compared.
    public static bool Older(string a, string b)
    {
        Version x, y;
        return Version.TryParse(a.Split('-')[0], out x) && Version.TryParse(b.Split('-')[0], out y) && x < y;
    }

    // --- the folder ---------------------------------------------------------------------------------------
    static SetupError Bad(string text) { return new SetupError(Code.BadFolder, text); }

    static SetupError JustFor(string full) { return Bad("Choose a folder just for TalkMix, for example " + Path.Combine(full, "TalkMix") + "."); }

    // The folder as a full path, or a refusal that says why.
    public static string CheckPath(string text)
    {
        string p = (text ?? "").Trim().Trim('"').Trim();
        if (p.StartsWith("\\\\") || p.StartsWith("//")) throw Bad("Choose a folder on this PC, not one on a network.");
        if (p.Length < 3 || !char.IsLetter(p[0]) || p[1] != ':' || (p[2] != '\\' && p[2] != '/')) throw Bad("Type the whole path of the folder, for example C:\\Apps\\TalkMix.");
        string full;
        try { full = Path.GetFullPath(p).TrimEnd('\\'); }
        catch { throw Bad("Windows cannot use this as the name of a folder:\n" + p); }
        if (full.Length < 4) throw Bad("Choose a folder on the drive, not the drive itself.");
        if (!Disk.SafeRelative(full.Substring(3))) throw Bad("Windows cannot use this as the name of a folder:\n" + p);
        if (!Directory.Exists(full.Substring(0, 3))) throw Bad("There is no drive " + full.Substring(0, 2) + " on this PC.");
        try { if (new DriveInfo(full.Substring(0, 1)).DriveType == DriveType.Network) throw Bad("Choose a folder on this PC, not one on a network."); }
        catch (IOException) { }

        foreach (var f in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.Windows })
        {
            string s = Environment.GetFolderPath(f);
            if (s != "" && (Disk.Same(s, full) || Disk.Below(s, full))) throw Bad("That folder needs administrator rights, and TalkMix is installed without them. Choose another folder.");
        }
        foreach (var f in new[] { Environment.SpecialFolder.UserProfile, Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.MyDocuments,
            Environment.SpecialFolder.MyMusic, Environment.SpecialFolder.MyPictures, Environment.SpecialFolder.MyVideos, Environment.SpecialFolder.LocalApplicationData,
            Environment.SpecialFolder.ApplicationData, Environment.SpecialFolder.Programs, Environment.SpecialFolder.StartMenu })
        {
            string s = Environment.GetFolderPath(f);
            if (s != "" && Disk.Same(s, full)) throw JustFor(full);
        }
        foreach (string s in new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), Path.GetTempPath() })
            if (Disk.Same(s, full)) throw JustFor(full);
        string data = DataFolder();
        if (data != null && (Disk.Same(data, full) || Disk.Below(data, full) || Disk.Below(full, data)))
            throw Bad("TalkMix keeps your sounds and settings in that place. Choose another folder for the program.");
        return full;
    }

    // What is in the target now? null: nothing. A list: TalkMix, put there by setup. Anything else is refused.
    public static FileList CheckTarget(string target)
    {
        if (!Disk.Exists(target)) return null;
        if (Disk.IsLink(target)) throw Bad("This folder is a link to another place. Choose the real folder:\n" + target);
        if (!Directory.Exists(target)) throw Bad("There is already a file with this name:\n" + target);
        FileList list = FileList.Read(target);
        if (list != null) return list;
        if (LooksInstalled(target)) return new FileList { Damaged = true };
        bool empty;
        try { empty = Disk.IsEmptyFolder(target); }
        catch (Exception e) { throw Bad("Windows does not let you look into this folder:\n" + target + "\nWindows said: " + e.Message); }
        if (empty) return null;
        throw Bad("This folder already holds files that TalkMix setup did not put there. Choose an empty folder or a new one:\n" + target);
    }

    // One setup at a time for the same folder, also when it is written in another way (through a link further up).
    static IDisposable Alone(string target)
    {
        string near = Disk.NearestFolder(target), id;
        if (near != null) target = Running.RealPath(near).TrimEnd('\\') + target.Substring(near.TrimEnd('\\').Length);
        using (SHA256 sha = SHA256.Create()) id = Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(target.ToLowerInvariant()))).Substring(0, 24);
        var m = new Mutex(false, "Local\\TalkMix-setup-" + id);
        bool mine;
        try { mine = m.WaitOne(0); } catch (AbandonedMutexException) { mine = true; }
        if (!mine) { m.Close(); throw new SetupError(Code.InUse, "Another TalkMix setup is working on this folder. Wait until it is done, or close it. Then try again."); }
        return new Held(m);
    }
    sealed class Held : IDisposable
    {
        readonly Mutex m;
        public Held(Mutex mutex) { m = mutex; }
        public void Dispose() { m.ReleaseMutex(); m.Close(); }
    }

    // --- what the setup carries ---------------------------------------------------------------------------
    static string Hex(byte[] b)
    {
        var s = new StringBuilder();
        foreach (byte x in b) s.Append(x.ToString("x2"));
        return s.ToString();
    }
    static SetupError Broken(string why)
    {
        Log.Say("The setup file is damaged: " + why);
        return new SetupError(Code.Damaged, "This setup file is damaged, so nothing was installed or changed. Download it again.");
    }

    // The two things inside must be byte for byte what was put in when the setup was built.
    static void CheckInside()
    {
        string[] want;
        using (Stream s = Inside("sums.txt"))
        {
            if (s == null) throw Broken("its checksums are missing");
            using (var r = new StreamReader(s)) want = r.ReadToEnd().Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
        }
        string[] names = { "payload.zip", UninstallExe };
        for (int i = 0; i < names.Length; i++)
            using (Stream s = Inside(names[i]))
            using (SHA256 sha = SHA256.Create())
                if (s == null || want.Length != names.Length || Hex(sha.ComputeHash(s)) != want[i]) throw Broken("the SHA-256 of " + names[i] + " is not the one stored when it was built");
    }

    // Every file of the zip and where it goes. All of them are looked at before the first one is written.
    static Dictionary<string, ZipArchiveEntry> Plan(ZipArchive zip)
    {
        string top = "TalkMix-" + Built.Version + "/";
        var files = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (ZipArchiveEntry e in zip.Entries)
        {
            string n = e.FullName;
            if (n.IndexOf('\\') >= 0 || !n.StartsWith(top, StringComparison.Ordinal)) throw Broken("it holds a file that would land outside the folder: " + n);
            string rel = n.Substring(top.Length);
            if (rel == "") continue;
            bool folder = rel.EndsWith("/");
            rel = rel.TrimEnd('/').Replace('/', '\\');
            if (!Disk.SafeRelative(rel)) throw Broken("it holds a file that would land outside the folder, or has a name Windows cannot use: " + n);
            if (folder) continue;       // folders are made when a file needs them
            if (files.ContainsKey(rel) || rel.Equals(FileList.Name, StringComparison.OrdinalIgnoreCase) || rel.Equals(UninstallExe, StringComparison.OrdinalIgnoreCase)) throw Broken("a file is in it twice: " + n);
            files.Add(rel, e);
        }
        if (!files.ContainsKey("TalkMix.exe") || !files.ContainsKey("server.js")) throw Broken("it does not hold TalkMix");
        return files;
    }

    static long size;
    public static long SizeInMb()
    {
        if (size == 0)
            try { using (var zip = new ZipArchive(Inside("payload.zip"), ZipArchiveMode.Read)) foreach (ZipArchiveEntry e in zip.Entries) size += e.Length; }
            catch { size = 100 << 20; }      // a damaged setup says so when Install is pressed
        return (size + (1 << 20) - 1) >> 20;
    }

    public static string Licence()
    {
        try
        {
            using (var zip = new ZipArchive(Inside("payload.zip"), ZipArchiveMode.Read))
            using (var r = new StreamReader(zip.GetEntry("TalkMix-" + Built.Version + "/LICENSE").Open()))
                return r.ReadToEnd().Replace("\r", "").Replace("\n", "\r\n");
        }
        catch { return "The licence could not be read from this setup file. It is the GNU General Public License, version 3: https://www.gnu.org/licenses/gpl-3.0.html"; }
    }

    // --- install and update -------------------------------------------------------------------------------
    public static Outcome Install(string folder, bool startMenu, bool desktop, bool registry, Job job)
    {
        var outcome = new Outcome();
        string target = CheckPath(folder), stage = target + NewEnding;
        Log.Say("Setup " + Built.Version + ", install into " + target);
        using (Alone(target))
        {
            job.Say(0, "Checking the setup file...");
            CheckInside();
            job.StopIfCancelled();
            Running.Refuse(target);
            Running.Refuse(target + OldEnding);

            FileList before;
            long total = 0;
            var list = new FileList();
            var madeAbove = new List<string>();
            list.Version = Built.Version;
            bool unpacked = false;
            using (var zip = new ZipArchive(Inside("payload.zip"), ZipArchiveMode.Read))
            {
                Dictionary<string, ZipArchiveEntry> plan = Plan(zip);
                using (Stream u = Inside(UninstallExe)) total = u.Length;
                list.Files.AddRange(plan.Keys);
                list.Files.Add(UninstallExe);
                list.Files.Add(FileList.Name);
                Recover(target, list);
                before = CheckTarget(target);
                Log.Say(before == null ? "Nothing is installed there yet." : before.Damaged ? "TalkMix is installed there, but its list of files is missing or damaged." : "Version " + before.Version + " is installed there.");
                foreach (KeyValuePair<string, ZipArchiveEntry> f in plan)
                {
                    total += f.Value.Length;
                    if (stage.Length + 1 + f.Key.Length > 247) throw Bad("The path of this folder is too long for Windows. Choose a shorter one:\n" + target);
                }
                Disk.NeedSpace(target, total + (16 << 20));
                try
                {
                    try
                    {
                        for (string up = Path.GetDirectoryName(target); up != null && !Directory.Exists(up); up = Path.GetDirectoryName(up)) madeAbove.Add(up);
                        Directory.CreateDirectory(stage);
                        list.Write(stage);      // first of all, so that the next run can clear away a run that was cut off
                    }
                    catch (Exception e) { throw Bad("Windows does not let you write in this place. Choose another folder:\n" + target + "\nWindows said: " + e.Message); }
                    long done = 0;
                    foreach (KeyValuePair<string, ZipArchiveEntry> f in plan)
                    {
                        using (Stream from = f.Value.Open()) Copy(from, stage, f.Key, f.Value.Length, ref done, total, job);
                        try { File.SetLastWriteTime(Path.Combine(stage, f.Key), f.Value.LastWriteTime.DateTime); } catch { }
                    }
                    using (Stream from = Inside(UninstallExe)) Copy(from, stage, UninstallExe, from.Length, ref done, total, job);
                    unpacked = true;

                    job.StopIfCancelled();
                    job.TooLate = true;
                    job.Say(1, "Putting it in place...");
                    Running.Refuse(target);
                    before = CheckTarget(target);
                    CheckStage(stage, plan, list);
                    // Without a list, what has the name of a file of this version counts as TalkMix's own. The rest is kept.
                    SwapIn(stage, target, before == null ? new FileList() : before.Damaged ? list : before, outcome);
                    if (before != null && before.Damaged) outcome.Note("The list of installed files was missing or damaged, so it was made again. If the earlier version had files that this one does not have, they are still in the folder.", false);
                }
                catch (Exception e)
                {
                    if (Directory.Exists(stage)) list.Remove(stage, null);
                    foreach (string up in madeAbove) Disk.DeleteIfEmpty(up);
                    if (e is SetupError) throw;
                    Log.Say(e.ToString());
                    throw new SetupError(Code.Failed, "TalkMix could not be " + (unpacked ? "put in place" : "unpacked") + ". " + (before == null ? "Nothing was installed." : "The earlier version is still there, unchanged.") + "\nWindows said: " + e.Message);
                }
            }
            Log.Say("Installed: " + list.Files.Count + " files, " + total + " bytes.");

            // TalkMix is in place now. What goes wrong from here is told, but does not undo it.
            if (startMenu) Try(outcome, "The Start menu entry could not be made.", delegate { Shortcut.Make(Shortcut.StartMenu, target); });
            if (desktop) Try(outcome, "The Desktop shortcut could not be made.", delegate { Shortcut.Make(Shortcut.Desktop, target); });
            if (registry)
            {
                string other = AppEntry.Folder();
                if (!string.IsNullOrEmpty(other) && !Disk.Same(other, target) && FileList.Read(other) != null)
                    outcome.Note("Your earlier copy is still in " + other + ". To remove it, start " + UninstallExe + " in that folder.", false);
                Try(outcome, "TalkMix could not be added to the list of installed apps in Windows. To remove it later, start " + UninstallExe + " in its folder.", delegate { AppEntry.Write(target, Built.Version, total); });
            }
        }
        return outcome;
    }

    // The last look before the new folder takes its place: is everything there, in full?
    static void CheckStage(string stage, Dictionary<string, ZipArchiveEntry> plan, FileList list)
    {
        string bad = null;
        foreach (KeyValuePair<string, ZipArchiveEntry> f in plan)
        {
            var i = new FileInfo(Path.Combine(stage, f.Key));
            if (!i.Exists || i.Length != f.Value.Length) { bad = f.Key; break; }
        }
        FileList there = FileList.Read(stage);
        if (bad == null && !File.Exists(Path.Combine(stage, UninstallExe))) bad = UninstallExe;
        if (bad == null && (there == null || there.Files.Count != list.Files.Count)) bad = FileList.Name;
        if (bad == null) return;
        Log.Say("Not complete any more: " + Path.Combine(stage, bad));
        throw new SetupError(Code.Failed, "Something on this PC removed or changed new files before they were in place (" + bad + "). An antivirus program can do that. Nothing was installed or changed.");
    }

    static void Try(Outcome outcome, string failed, Action what)
    {
        try { what(); } catch (Exception e) { outcome.Note(failed + " (" + e.Message + ")", true); }
    }

    static void Copy(Stream from, string stage, string rel, long size, ref long done, long total, Job job)
    {
        string to = Path.GetFullPath(Path.Combine(stage, rel));
        if (!Disk.Below(stage, to)) throw Broken("it holds a file that would land outside the folder: " + rel);
        Directory.CreateDirectory(Path.GetDirectoryName(to));
        var buf = new byte[1 << 18];
        long got = 0;
        using (var f = new FileStream(to, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            for (int n = from.Read(buf, 0, buf.Length); n > 0; n = from.Read(buf, 0, buf.Length))
            {
                job.StopIfCancelled();
                f.Write(buf, 0, n);
                got += n; done += n;
                job.Say(total > 0 ? Math.Min(1, (double)done / total) : 0, "Copying the files...");
            }
            f.Flush(true);
        }
        if (got != size) throw Broken(rel + " has the wrong size");
    }

    // An earlier run may have been cut off in the middle. Put things right before anything else is done.
    // ours: the files of this version. They stand in for a list that a power loss damaged.
    static void Recover(string target, FileList ours)
    {
        string stage = target + NewEnding, old = target + OldEnding;
        if (Disk.Exists(stage))
        {
            FileList l = Disk.IsLink(stage) ? null : FileList.Read(stage);
            if (l == null && !Disk.IsLink(stage) && File.Exists(Path.Combine(stage, FileList.Name))) l = ours;
            if (l != null) l.Remove(stage, null);
            if (Disk.Exists(stage) && !Disk.DeleteEmptyTree(stage)) throw Bad("This folder is in the way. Look into it, move it away and try again:\n" + stage);
            Log.Say("Cleared away an earlier run that was cut off.");
        }
        if (!Disk.Exists(old)) return;
        FileList had = Disk.IsLink(old) ? null : FileList.Read(old);
        if (had == null && LooksInstalled(old)) had = ours;
        if (had == null && !Disk.DeleteEmptyTree(old)) throw Bad("This folder is in the way. Look into it, move it away and try again:\n" + old);
        if (had == null) return;
        if (Directory.Exists(target) && !Disk.IsLink(target)) Disk.DeleteIfEmpty(target);
        if (!Disk.Exists(target)) { Disk.MoveFolder(old, target); Log.Say("Put the earlier version back after a run that was cut off."); return; }
        if (CheckTarget(target) == null) return;
        MoveOthers(old, target, "", had.Set(), new List<string[]>(), new List<string>());
        had.Remove(old, null);
        if (Disk.Exists(old) && !Disk.DeleteEmptyTree(old)) throw Bad("This folder is in the way. Look into it, move it away and try again:\n" + old);
        Log.Say("Finished an earlier update that was cut off.");
    }

    // The new folder takes the place of the old one. Either all of it happens or none of it.
    // had: the files that setup put into the old one.
    static void SwapIn(string stage, string target, FileList had, Outcome outcome)
    {
        if (!Directory.Exists(target)) { Disk.MoveFolder(stage, target); return; }
        string old = target + OldEnding;
        try { Disk.MoveFolder(target, old); }
        catch (Exception e)
        {
            Log.Say(e.Message);
            throw new SetupError(Code.InUse, "Something is still using the TalkMix folder. Close TalkMix, and close windows and programs that show files of this folder. Then try again:\n" + target + "\n\nNothing was changed.");
        }
        var moved = new List<string[]>();
        var made = new List<string>();
        bool newIsIn = false;
        try
        {
            Disk.MoveFolder(stage, target);
            newIsIn = true;
            MoveOthers(old, target, "", had.Set(), moved, made);
        }
        catch (Exception e)
        {
            try
            {
                for (int i = moved.Count - 1; i >= 0; i--) MoveAny(moved[i][1], moved[i][0]);
                for (int i = made.Count - 1; i >= 0; i--) Disk.DeleteIfEmpty(made[i]);
                if (newIsIn) Disk.MoveFolder(target, stage);
                Disk.MoveFolder(old, target);
            }
            catch (Exception e2)
            {
                Log.Say(e2.ToString());
                throw new SetupError(Code.Failed, "The new version could not be put in place, and the earlier one could not be put back. Restart the PC and run this setup again: it then puts things right. The earlier version is in\n" + old + "\nWindows said: " + e.Message);
            }
            throw;
        }
        had.Remove(old, null);
        if (Disk.Exists(old)) outcome.Note("TalkMix is installed, but part of the earlier version could not be deleted. Restart the PC, then delete this folder: " + old, true);
    }

    static void MoveAny(string from, string to)
    {
        Disk.Again(delegate { if (Directory.Exists(from)) Directory.Move(from, to); else File.Move(from, to); });
    }
    // A free name for something of the person's own whose place is now taken by a file of TalkMix.
    static string Free(string path)
    {
        string p = path + ".kept";
        for (int i = 2; Disk.Exists(p); i++) p = path + ".kept" + i;
        return p;
    }
    static SetupError TooLong(string path)
    {
        return new SetupError(Code.Failed, "This file or folder of yours has a path that is too long for the update. Move it out of the TalkMix folder or give it a shorter name, and try again. The TalkMix that is there was not changed.\n" + path.Replace(OldEnding + "\\", "\\"));
    }
    // Everything setup did not install moves along into the new folder. Links are moved as links.
    static void MoveOthers(string from, string to, string rel, HashSet<string> listed, List<string[]> moved, List<string> made)
    {
        foreach (string path in Directory.GetFileSystemEntries(from))
            try { MoveOther(path, to, rel, listed, moved, made); } catch (PathTooLongException) { throw TooLong(path); }
    }
    static void MoveOther(string path, string to, string rel, HashSet<string> listed, List<string[]> moved, List<string> made)
    {
        string name = Path.GetFileName(path), r = rel == "" ? name : rel + "\\" + name, dest = Path.Combine(to, name);
        bool link = Disk.IsLink(path), folder = !link && Directory.Exists(path);
        if (!link && !folder && listed.Contains(r)) return;
        if (folder)
        {
            bool ours = false;
            foreach (string l in listed) if (l.StartsWith(r + "\\", StringComparison.OrdinalIgnoreCase)) { ours = true; break; }
            if (ours && !HasOthers(path, r, listed)) return;
            if (File.Exists(dest)) dest = Free(dest);
            if (ours || Directory.Exists(dest))
            {
                if (!Directory.Exists(dest)) { Directory.CreateDirectory(dest); made.Add(dest); }
                MoveOthers(path, dest, r, listed, moved, made);
                if (!ours) Disk.DeleteIfEmpty(path);
                return;
            }
        }
        else if (Disk.Exists(dest)) dest = Free(dest);
        MoveAny(path, dest);
        moved.Add(new[] { path, dest });
        Log.Say("Kept, not installed by setup: " + dest);
    }
    static bool HasOthers(string dir, string rel, HashSet<string> listed)
    {
        foreach (string path in Directory.GetFileSystemEntries(dir))
        {
            string r = rel + "\\" + Path.GetFileName(path);
            try { if (Disk.IsLink(path)) return true; } catch (PathTooLongException) { throw TooLong(path); }
            if (Directory.Exists(path)) { if (Disk.IsEmptyFolder(path) || HasOthers(path, r, listed)) return true; }
            else if (!listed.Contains(r)) return true;
        }
        return false;
    }

    // --- uninstall ----------------------------------------------------------------------------------------
    public static FileList Installed(string dir)
    {
        if (Disk.IsLink(dir)) throw Bad("This folder is a link to another place, so nothing was removed. Start " + UninstallExe + " in the real folder:\n" + dir);
        FileList list = FileList.Read(dir);
        if (list == null && LooksInstalled(dir)) throw Bad("The list of files that setup installed is missing or damaged, so nothing was removed. Run the TalkMix setup again for this folder: it makes the list again. Then uninstall TalkMix.\n" + dir);
        if (list == null) throw Bad("There is no TalkMix here that setup installed, so nothing was removed:\n" + dir);
        return list;
    }

    public static Outcome Uninstall(string folder, bool shortcuts, bool registry, bool deleteData, Job job)
    {
        var outcome = new Outcome();
        string dir = Path.GetFullPath(folder).TrimEnd('\\');
        Log.Say("Uninstall from " + dir);
        using (Alone(dir))
        {
            FileList list = Installed(dir);
            Running.Refuse(dir);
            Running.RefuseWorkedIn(dir);
            if (deleteData && DataInUse(DataFolder()))
                throw new SetupError(Code.InUse, "TalkMix is open. It was started from another folder, and it uses the sounds and settings that you want to delete.\n\nClose it, wait ten seconds and try again. Or start the uninstaller again and leave the box without a tick.\n\nNothing was removed.");
            job.TooLate = true;
            job.Say(0.1, "Removing TalkMix...");
            bool self = Disk.Same(Application.ExecutablePath, Path.Combine(dir, UninstallExe));

            // The list and this program go last: as long as something is left, uninstalling can be tried again.
            var rest = new FileList();
            rest.Version = list.Version;
            foreach (string f in list.Files) if (!f.Equals(FileList.Name, StringComparison.OrdinalIgnoreCase) && !f.Equals(UninstallExe, StringComparison.OrdinalIgnoreCase)) rest.Files.Add(f);
            List<string> stuck = rest.Remove(dir, FileList.Name);
            if (stuck.Count > 0)
            {
                rest.Files.Clear();
                rest.Files.AddRange(stuck);
                rest.Files.Add(UninstallExe);
                rest.Files.Add(FileList.Name);
                try { rest.Write(dir); } catch { }      // the longer list does the same job
                outcome.Note(stuck.Count + (stuck.Count == 1 ? " file" : " files") + " could not be removed, because something is using them. Restart the PC and uninstall TalkMix once more." + (deleteData ? " Your sounds and settings were not deleted." : ""), true);
                return outcome;
            }
            job.Say(0.6, "Removing TalkMix...");
            if (shortcuts)
            {
                Try(outcome, "The Start menu entry could not be removed.", delegate { Shortcut.Remove(Shortcut.StartMenu, dir); });
                Try(outcome, "The Desktop shortcut could not be removed.", delegate { Shortcut.Remove(Shortcut.Desktop, dir); });
            }
            if (registry) Try(outcome, "TalkMix could not be taken off the list of installed apps.", delegate { AppEntry.Remove(dir); });
            Try(outcome, "The list of installed files could not be removed.", delegate { File.Delete(Path.Combine(dir, FileList.Name)); });
            if (self) Self.Leave(dir);
            else
            {
                string exe = Path.Combine(dir, UninstallExe);
                if (File.Exists(exe) && !Disk.IsLink(exe)) Try(outcome, UninstallExe + " could not be removed.", delegate { Disk.DeleteFile(exe); });
                Disk.DeleteIfEmpty(dir);
            }
            // work folders of an update that was cut off
            FileList half = Disk.IsLink(dir + NewEnding) ? null : FileList.Read(dir + NewEnding);
            if (half != null) half.Remove(dir + NewEnding, null);
            foreach (string s in new[] { dir + NewEnding, dir + OldEnding })
                if (Disk.Exists(s) && !Disk.DeleteEmptyTree(s)) outcome.Note("An update was cut off earlier and left this folder. There can be files of your own in it. Look into it, then delete it: " + s, true);
            if (Directory.Exists(dir) && !Self.WillEmpty(dir)) outcome.Note("Files that setup did not install were left in " + dir + ".", false);
            if (deleteData)
            {
                job.Say(0.8, "Deleting your sounds and settings...");
                DeleteData(DataFolder(), outcome);
            }
            Log.Say("Removed.");
        }
        return outcome;
    }

    // Another copy of TalkMix (an unpacked zip) uses the same folder. The browser of its window holds this file.
    // There is no such sign when TalkMix runs in an ordinary browser tab, so the window asks people to close it too.
    static bool DataInUse(string data)
    {
        if (data == null) return false;
        string profile = Path.Combine(data, "window-profile"), held = Path.Combine(profile, "lockfile");
        if (Disk.IsLink(data) || Disk.IsLink(profile) || !File.Exists(held)) return false;
        try { using (new FileStream(held, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) return false; }
        catch (FileNotFoundException) { return false; }
        catch { return true; }
    }

    // The sounds and settings. Only from the window, only with the box ticked. Links in it are removed, but what
    // they lead to is not touched.
    public static void DeleteData(string data, Outcome outcome)
    {
        if (data == null || !Disk.Exists(data)) return;
        if (Disk.IsLink(data)) { outcome.Note("Your sounds and settings were not deleted: " + data + " is a link to another place.", true); return; }
        if (DataInUse(data)) { outcome.Note("Your sounds and settings were not deleted, because another copy of TalkMix is open and uses them. Close it, then delete this folder yourself: " + data, true); return; }
        int left = DeleteTree(data);
        if (left > 0) outcome.Note("Some of your sounds and settings could not be deleted, because something is using them. Restart the PC, then delete this folder yourself: " + data, true);
        else Log.Say("Sounds and settings deleted.");
    }
    static int DeleteTree(string dir)
    {
        int left = 0;
        foreach (string path in Directory.GetFileSystemEntries(dir))
        {
            try
            {
                bool folder = (File.GetAttributes(path) & FileAttributes.Directory) != 0;
                if (folder && !Disk.IsLink(path)) left += DeleteTree(path);
                else if (folder) Directory.Delete(path, false);     // the link, not what it leads to
                else Disk.DeleteFile(path);
            }
            catch { left++; }
        }
        if (left == 0 && !Disk.DeleteIfEmpty(dir)) left++;
        return left;
    }
}

// uninstall.exe removes itself. Windows does not delete a program while it runs, but lets it be moved. So it moves
// to the folder for temporary files, and a hidden command deletes it there when it has ended.
static class Self
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool MoveFileExW(string from, string to, uint flags);
    static string file, folder;

    public static void Leave(string dir)
    {
        string exe = Application.ExecutablePath;
        try
        {
            string away = Path.Combine(Path.GetTempPath(), "TalkMix-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(away);
            string to = Path.Combine(away, Setup.UninstallExe);
            if (MoveFileExW(exe, to, 0)) { file = to; folder = away; Disk.DeleteIfEmpty(dir); return; }
            Directory.Delete(away, false);
        }
        catch { }
        file = exe; folder = dir;       // on another drive: it is deleted where it is, and then its folder, when that is empty
    }
    // true when nothing but this program is left in dir, so that the last command takes the folder away too
    public static bool WillEmpty(string dir)
    {
        if (!Disk.Same(folder, dir)) return false;
        foreach (string s in Directory.GetFileSystemEntries(dir)) if (!Disk.Same(s, file)) return false;
        return true;
    }
    // Called as the very last thing.
    public static void Finish()
    {
        if (file == null) return;
        try { if (WillEmpty(folder)) Disk.Writable(folder); } catch { }
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            "/d /q /c for /l %i in (1,1,60) do (if exist \"%TALKMIX_GONE_FILE%\" (del /f /q \"%TALKMIX_GONE_FILE%\" & if exist \"%TALKMIX_GONE_FILE%\" ping -n 2 127.0.0.1)) & rmdir \"%TALKMIX_GONE_FOLDER%\"");
        psi.EnvironmentVariables["TALKMIX_GONE_FILE"] = file;       // as variables, so that no letter in the path can be taken for a command
        psi.EnvironmentVariables["TALKMIX_GONE_FOLDER"] = folder;
        psi.WorkingDirectory = Environment.SystemDirectory;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        Process.Start(psi).Dispose();
    }
}

// ---------------------------------------------------------------------------------------------------------
// The window: a head, one page at a time, and buttons at the bottom.
sealed class SetupWindow : Form
{
    const string CableUrl = "https://vb-audio.com/Cable/";

    readonly Options options;
    readonly bool removing;
    readonly float scale;
    readonly Label title, under;
    readonly FlowLayoutPanel page;
    readonly Button go, stop;
    Action onGo;

    TextBox folder;
    Label about;
    CheckBox startMenu, desktop, startNow, data;
    ProgressBar bar;
    Label doing;
    Job job;
    public Func<string, bool> Ask;      // a question with Yes and No
    string installedIn;
    public int Result = Code.Cancelled;

    int Px(int n) { return (int)Math.Round(n * scale); }

    public SetupWindow(Options o, bool uninstall, string where)
    {
        options = o; removing = uninstall; installedIn = where;
        Ask = delegate (string text) { return MessageBox.Show(this, text, Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes; };
        using (Graphics g = CreateGraphics()) scale = g.DpiX / 96f;
        SuspendLayout();
        AutoScaleMode = AutoScaleMode.None;         // sizes go through Px, and fonts are in points
        Font = new Font("Segoe UI", 9f);
        Text = uninstall ? "Remove TalkMix" : "TalkMix setup";
        ClientSize = new Size(Px(560), Px(452));
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;

        var head = new Panel { Dock = DockStyle.Top, Height = Px(76), BackColor = SystemColors.Window };
        int side = Px(44);
        var picture = new PictureBox { Location = new Point(Px(24), Px(16)), Size = new Size(side, side), SizeMode = PictureBoxSizeMode.Zoom, TabStop = false };
        try
        {
            using (Stream s = Setup.Inside("talkmix.ico")) Icon = new Icon(s);
            using (Stream s = Setup.Inside("talkmix.ico")) using (var big = new Icon(s, 96, 96)) picture.Image = big.ToBitmap();
        }
        catch { }
        title = new Label { AutoSize = true, Location = new Point(Px(82), Px(14)), Font = new Font("Segoe UI Semibold", 13f), ForeColor = SystemColors.WindowText, UseMnemonic = false };
        under = new Label { AutoSize = true, Location = new Point(Px(84), Px(44)), ForeColor = SystemColors.WindowText, UseMnemonic = false };
        head.Controls.Add(picture); head.Controls.Add(title); head.Controls.Add(under);

        var foot = new Panel { Dock = DockStyle.Bottom, Height = Px(54) };
        stop = new Button { Size = new Size(Px(96), Px(28)), Location = new Point(Px(560 - 24 - 96), Px(12)), TabIndex = 1 };
        go = new Button { Size = new Size(Px(96), Px(28)), Location = new Point(Px(560 - 24 - 96 - 8 - 96), Px(12)), TabIndex = 0 };
        go.Click += delegate { if (onGo != null) onGo(); };
        stop.Click += delegate { Close(); };
        foot.Controls.Add(go); foot.Controls.Add(stop);
        AcceptButton = go; CancelButton = stop;

        page = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true, Padding = new Padding(Px(24), Px(16), Px(24), 0), TabIndex = 0 };
        foot.TabIndex = 1;
        Controls.Add(page); Controls.Add(foot); Controls.Add(head);
        ResumeLayout(false);
        if (uninstall) PageRemove(); else PageStart();
    }

    // --- building a page ---
    int Wide { get { return Px(560 - 48); } }
    void Begin(string head, string sub)
    {
        while (page.Controls.Count > 0) page.Controls[0].Dispose();
        title.Text = head;
        under.Text = sub;
    }
    T Add<T>(T c, int above) where T : Control
    {
        c.Margin = new Padding(0, Px(above), 0, 0);
        page.Controls.Add(c);
        return c;
    }
    Label Line(string text, int above) { return Add(new Label { Text = text, AutoSize = true, MaximumSize = new Size(Wide, 0), UseMnemonic = false }, above); }
    CheckBox Tick(string text, bool on, int above) { return Add(new CheckBox { Text = text, Checked = on, AutoSize = true, MaximumSize = new Size(Wide, 0) }, above); }
    LinkLabel Link(string text, int above, Action click)
    {
        var l = Add(new LinkLabel { Text = text, AutoSize = true, MaximumSize = new Size(Wide, 0), UseMnemonic = false }, above);
        l.LinkClicked += delegate { click(); };
        return l;
    }
    // One button with a text of its own, or two. A null text hides the button.
    void Buttons(string goText, Action goDo, string stopText)
    {
        go.Visible = goText != null; go.Text = goText ?? ""; go.Enabled = goText != null; onGo = goDo;
        stop.Visible = stopText != null; stop.Text = stopText ?? ""; stop.Enabled = stopText != null;
        go.Left = stopText == null ? stop.Left : stop.Left - Px(8) - go.Width;
    }
    // Called when a page is complete. A page with several notes makes the window higher. If the screen has no room for
    // that, the page can be scrolled.
    void Fit()
    {
        page.PerformLayout();
        int low = 0;
        foreach (Control c in page.Controls) low = Math.Max(low, c.Bottom - page.AutoScrollPosition.Y);
        Rectangle room = (IsHandleCreated ? Screen.FromControl(this) : Screen.PrimaryScreen).WorkingArea;
        int most = room.Height - (Height - ClientSize.Height) - Px(16);
        ClientSize = new Size(ClientSize.Width, Math.Max(Px(452), Math.Min(most, Px(76) + Px(54) + low + Px(8))));
        if (IsHandleCreated && Bottom > room.Bottom) Top = Math.Max(room.Top, room.Bottom - Height);
    }
    void Open(string what)
    {
        try { Process.Start(new ProcessStartInfo(what) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show(this, "Windows could not open this:\n" + what + "\n\nWindows said: " + e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
    }

    // --- installing ---
    public void PageStart()
    {
        string first = options.Folder ?? Setup.FirstChoice(options);
        bool update = Setup.Known(first);
        SuspendLayout();
        Begin("TalkMix " + Built.Version, "A soundboard: pads and music, mixed with your voice.");
        Line("This installs TalkMix and its own copy of Node.js, the program it runs on. Both go into one folder. TalkMix is installed for you only, without administrator rights.", 0);
        Line("Folder", 14);
        var row = Add(new Panel { Size = new Size(Wide, Px(28)) }, 3);
        folder = new TextBox { Location = new Point(0, Px(2)), Width = Wide - Px(104), Text = first, AccessibleName = "Folder", TabIndex = 0 };
        var change = new Button { Text = "&Change...", Size = new Size(Px(96), Px(27)), Location = new Point(Wide - Px(96), 0), TabIndex = 1 };
        change.Click += delegate { Browse(); };
        row.Controls.Add(folder); row.Controls.Add(change);
        about = Line("", 5);
        about.MinimumSize = new Size(0, Px(48));
        folder.TextChanged += delegate { Describe(); };
        // for an update: as it is now, so that a shortcut you deleted does not come back unasked
        startMenu = Tick("Put TalkMix in the &Start menu", !options.NoShortcuts && (!update || Shortcut.Find(Shortcut.StartMenu, first) != null), 8);
        desktop = Tick("Put a shortcut on the &Desktop", !options.NoShortcuts && (!update || Shortcut.Find(Shortcut.Desktop, first) != null), 4);
        startMenu.Enabled = desktop.Enabled = !options.NoShortcuts;
        Line("TalkMix is free and open software under the GNU General Public License, version 3 (GPLv3). It comes with no warranty.", 16);
        Link("Read the licence", 3, ShowLicence);
        Buttons("&Install", StartInstall, "Cancel");
        Describe();
        ResumeLayout(true);
        Fit();
    }

    // One line under the folder: what will happen there.
    void Describe()
    {
        string text;
        bool ok = false;
        go.Text = "&Install";
        try
        {
            string full = Setup.CheckPath(folder.Text);
            FileList l = Setup.CheckTarget(full);
            ok = true;
            if (l == null) text = "TalkMix needs about " + Setup.SizeInMb() + " MB there." + (Setup.CutOff(full) ? " An earlier setup was cut off here. This one puts that right first." : "");
            else if (Setup.Older(Built.Version, l.Version))
            {
                text = "This setup is older: TalkMix " + l.Version + " is installed here. It will be replaced by the older " + Built.Version + ". Your sounds and settings stay as they are.";
                go.Text = "&Replace";
            }
            else
            {
                text = (l.Damaged ? "TalkMix is installed here, but its list of files is missing or damaged. This puts it right." : l.Version == Built.Version ? "TalkMix " + l.Version + " is already installed here. Its files will be put there again."
                    : "TalkMix " + l.Version + " is installed here. It will be replaced by " + Built.Version + ".") + " Your sounds and settings stay as they are.";
                go.Text = "&Update";
            }
        }
        catch (SetupError e) { text = e.Message; }
        catch (Exception e) { text = e.Message; }
        about.Text = text;
        about.ForeColor = ok ? SystemColors.ControlText : (SystemInformation.HighContrast ? SystemColors.ControlText : Color.FromArgb(176, 32, 32));
        go.Enabled = ok;
    }

    void Browse()
    {
        using (var d = new FolderBrowserDialog { Description = "Choose where TalkMix goes. It gets a folder of its own there.", SelectedPath = Disk.NearestFolder(SafeDir(folder.Text)) ?? "" })
        {
            if (d.ShowDialog(this) != DialogResult.OK) return;
            string p = d.SelectedPath;
            bool itself = false;
            try { itself = Setup.IsInstalled(p) || (Path.GetFileName(p).Equals("TalkMix", StringComparison.OrdinalIgnoreCase) && Disk.IsEmptyFolder(p)); } catch { }
            folder.Text = itself ? p : Path.Combine(p, "TalkMix");
        }
    }
    static string SafeDir(string text) { try { return Setup.CheckPath(text); } catch { return Setup.DefaultFolder(); } }

    void ShowLicence()
    {
        using (var f = new Form { Text = "TalkMix licence (GPLv3)", Icon = Icon, Font = Font, ClientSize = new Size(Px(640), Px(520)), StartPosition = FormStartPosition.CenterParent, MinimizeBox = false, ShowInTaskbar = false })
        {
            var t = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, Text = Setup.Licence(), Font = new Font("Consolas", 9f), BackColor = SystemColors.Window, ForeColor = SystemColors.WindowText };
            t.Select(0, 0);
            f.Controls.Add(t);
            f.KeyPreview = true;
            f.KeyDown += delegate (object s, KeyEventArgs e) { if (e.KeyCode == Keys.Escape) f.Close(); };
            f.ShowDialog(this);
        }
    }

    void StartInstall()
    {
        string where = folder.Text;
        bool menu = startMenu.Checked, desk = desktop.Checked;
        Work("Installing TalkMix", delegate (Job j)
        {
            Outcome o = Setup.Install(where, menu, desk, !options.NoRegistry, j);
            installedIn = Setup.CheckPath(where);
            return o;
        }, PageDone, "TalkMix was not installed", delegate { PageStart(); folder.Text = where; startMenu.Checked = menu; desktop.Checked = desk; StartInstall(); });
    }

    // The work runs beside the window, so that the window keeps answering.
    void Work(string head, Func<Job, Outcome> what, Action<Outcome> done, string failedHead, Action again)
    {
        PageWork(head);
        Job j = job = new Job();
        int shown = -1;
        j.Report = delegate (double part, string text)
        {
            int now = (int)(part * 1000);
            if (now == shown) return;
            shown = now;
            Later(delegate { if (bar != null && !bar.IsDisposed) { bar.Value = Math.Max(0, Math.Min(1000, now)); doing.Text = text; stop.Enabled = !j.TooLate && !j.Cancel; } });
        };
        var t = new Thread(delegate ()
        {
            Outcome o = null;
            SetupError error = null;
            try { o = what(j); }
            catch (SetupError e) { error = e; Log.Say("Stopped, code " + e.Number + ": " + e.Message); }
            catch (Exception e) { error = new SetupError(Code.Failed, "Something went wrong that this program did not expect.\nWindows said: " + e.Message); Log.Say(e.ToString()); }
            Later(delegate
            {
                job = null;
                if (error == null) { Result = o.NotFinished ? Code.NotFinished : Code.Ok; done(o); return; }
                Result = error.Number;
                if (error.Number == Code.Cancelled) Close(); else PageProblem(failedHead, error, again);
            });
        });
        t.SetApartmentState(ApartmentState.STA);        // shortcuts need it
        t.IsBackground = false;
        t.Start();
    }
    void Later(MethodInvoker what) { try { BeginInvoke(what); } catch (InvalidOperationException) { } }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (job != null)
        {
            if (!job.TooLate) { job.Cancel = true; stop.Enabled = false; doing.Text = "Stopping..."; }
            e.Cancel = true;        // the window closes by itself when the work has stopped
        }
        base.OnFormClosing(e);
    }

    public void PageWork(string head)
    {
        SuspendLayout();
        Begin(head, removing ? "This takes a few seconds." : "This takes a few seconds. Your sounds and settings are not touched.");
        doing = Line("Starting...", 12);
        bar = Add(new ProgressBar { Maximum = 1000, Size = new Size(Wide, Px(18)), Style = ProgressBarStyle.Continuous }, 8);
        Buttons(null, null, "Cancel");
        ResumeLayout(true);
    }

    public void PageDone(Outcome o)
    {
        SuspendLayout();
        Begin("TalkMix is installed", "Version " + Built.Version);
        Line(installedIn, 0);
        foreach (string n in o.Notes) Line(n, 8);
        Line("To be heard in calls you also need VB-CABLE", 14).Font = new Font("Segoe UI Semibold", 9.75f);
        Line("VB-CABLE is a separate program by VB-Audio. TalkMix sends its sound into it. It is not part of this setup, and you install it yourself. Without it, pads and music play for you only.", 4);
        var b = Add(new Button { Text = "Open the &VB-CABLE page", Size = new Size(Px(190), Px(30)) }, 8);
        b.Click += delegate { Open(CableUrl); };
        Line("It opens " + CableUrl + " in your browser.", 4);
        Link("Read the guide: how to install VB-CABLE, and what to set in Discord", 14, delegate { Open(Path.Combine(installedIn, "START HERE.txt")); });
        startNow = Tick("&Start TalkMix now", true, 16);
        Buttons("&Finish", Finish, null);
        CancelButton = null;
        ResumeLayout(true);
        Fit();
        go.Select();
    }
    void Finish()
    {
        if (startNow.Checked)
        {
            try { Process.Start(new ProcessStartInfo(Path.Combine(installedIn, "TalkMix.exe")) { UseShellExecute = true, WorkingDirectory = installedIn }); }
            catch (Exception e) { MessageBox.Show(this, "TalkMix is installed, but Windows did not start it.\n\nWindows said: " + e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        }
        Close();
    }

    // Also for "TalkMix is open": close it, and try again.
    public void PageProblem(string head, SetupError e, Action again)
    {
        SuspendLayout();
        Begin(e.Message.StartsWith("TalkMix is open") ? "Close TalkMix first" : head, "");
        Line(e.Message.Replace("\n", "\r\n"), 4);
        Buttons(e.Number == Code.Damaged ? null : "&Try again", again, "Close");
        ResumeLayout(true);
        Fit();
        (go.Visible ? go : stop).Select();
    }

    // --- removing ---
    public void PageRemove()
    {
        string where = Setup.DataFolder(), other = Setup.DataElsewhere();
        bool any = other == null && where != null && Directory.Exists(where);
        SuspendLayout();
        Begin("Remove TalkMix", "Close TalkMix first if it is open.");
        Line("This removes TalkMix and its shortcuts from this PC. Files in the folder that setup did not install are left alone.", 0);
        Line(installedIn, 8);
        data = Tick("&Also delete my sounds and settings", false, 22);
        data.Enabled = any;
        Line(any ? "This cannot be undone. It deletes the sounds you added, your pads, hotkeys and all settings, for every copy of TalkMix you use on this PC. They are in " + where + ". Without the tick they stay, and TalkMix finds them again if you install it later."
                 : other != null ? "TalkMix was told to keep them in a place of your own (TALKMIX_DATA). This program does not delete anything there: " + other
                 : "There are no sounds and settings of TalkMix on this PC.", 4);
        Line("VB-CABLE is a separate program. It stays, if you installed it.", 18);
        Buttons("&Remove", StartRemove, "Cancel");
        ResumeLayout(true);
        Fit();
        go.Select();        // not the box, so that a key pressed by mistake does not tick it
    }
    void StartRemove()
    {
        bool all = data.Checked;
        if (all && !Ask("Delete all your TalkMix sounds and settings too? This cannot be undone.\n\nIf another copy of TalkMix is open, close it first.")) return;
        Remove(all);
    }
    void Remove(bool all)
    {
        Work("Removing TalkMix", delegate (Job j) { return Setup.Uninstall(installedIn, !options.NoShortcuts, !options.NoRegistry, all, j); },
            delegate (Outcome o) { PageRemoved(o, all); }, "TalkMix was not removed", delegate { Remove(all); });
    }
    public void PageRemoved(Outcome o, bool all)
    {
        SuspendLayout();
        Begin(o.NotFinished ? "TalkMix is not completely removed" : "TalkMix is removed", "");
        foreach (string n in o.Notes) Line(n, 4);
        if (!o.NotFinished) Line(all ? "Your sounds and settings were deleted too." : "Your sounds and settings are still there, in case you install TalkMix again: " + (Setup.DataElsewhere() ?? Setup.DataFolder()), 4);
        Line("If you changed settings in Discord for TalkMix, put them back: under Voice & Video, switch on again what you switched off (such as Noise Suppression and \"Automatically determine input sensitivity\"), and set the input device to \"Default\" or to your microphone.", 14);
        Buttons("&Close", Close, null);
        CancelButton = null;
        ResumeLayout(true);
        Fit();
        go.Select();
    }
}

static class Program
{
    [DllImport("kernel32.dll")] static extern bool SetDefaultDllDirectories(uint flags);

    // The setup usually starts in the Downloads folder. A DLL that somebody dropped there under the name of one of
    // Windows' own must not be loaded: from here on, DLLs are taken from System32 only. This has to come first.
    public static void OnlyWindowsDlls() { try { SetDefaultDllDirectories(0x800); } catch { } }

    [STAThread]
    static int Main(string[] args)
    {
        OnlyWindowsDlls();
        bool quiet = Options.SaysQuiet(args);
        int result;
        try { result = Run(args); }
        catch (SetupError e)
        {
            Log.Say("Stopped, code " + e.Number + ": " + e.Message);
            if (!quiet) MessageBox.Show(e.Message, "TalkMix setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            result = e.Number;
        }
        catch (Exception e)
        {
            Log.Say(e.ToString());
            if (!quiet) MessageBox.Show("Something went wrong that this program did not expect.\n\nWindows said: " + e.Message, "TalkMix setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            result = Code.Failed;
        }
        Log.Say("Exit code " + result);
        try { Self.Finish(); } catch (Exception e) { Log.Say("The uninstaller could not remove itself: " + e.Message); }
        return result;
    }

    static int Run(string[] args)
    {
        Options o = Options.Read(args);
        if (o.LogFile != null) Log.To(o.LogFile);
        Environment.CurrentDirectory = Environment.SystemDirectory;     // so that this program does not hold the folder it was started in
        string mine = Path.GetDirectoryName(Application.ExecutablePath);
        bool remove = o.Uninstall || !Setup.HasPayload;
        string where = o.Folder != null ? Setup.CheckPath(o.Folder)
            : remove && !Setup.HasPayload ? mine
            : Setup.FirstChoice(o);

        if (o.Quiet)
        {
            var job = new Job();
            Outcome r = remove ? Setup.Uninstall(where, !o.NoShortcuts, !o.NoRegistry, false, job)      // false: a quiet run never deletes sounds and settings
                : Setup.Install(where, !o.NoShortcuts, !o.NoShortcuts, !o.NoRegistry, job);
            return r.NotFinished ? Code.NotFinished : Code.Ok;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (remove) Setup.Installed(where);     // says so when there is nothing to remove
        using (var w = new SetupWindow(o, remove, where)) { Application.Run(w); return w.Result; }
    }
}
