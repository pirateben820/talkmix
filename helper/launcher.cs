// TalkMix.exe: starts the TalkMix server (Node) without a console window.
// The server opens the app window itself. If TalkMix is already running, this
// brings its window to the front instead.
// Node: the ready-made download brings its own in the folder "node" next to TalkMix.exe, and that one
// is used when it is there. Otherwise "node" is looked for on the PATH (a copy you built yourself).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

static class Launcher
{
    const int Port = 38917;

    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);

    // The app window is a browser "app" window whose title is the page's title.
    static IntPtr FindWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            var cls = new StringBuilder(64);
            GetClassNameW(h, cls, 64);
            if (!cls.ToString().StartsWith("Chrome_WidgetWin")) return true;
            var title = new StringBuilder(128);
            GetWindowTextW(h, title, 128);
            if (title.ToString() != "TalkMix") return true;
            found = h;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    static bool ServerUp()
    {
        try
        {
            using (var c = new TcpClient())
            {
                IAsyncResult r = c.BeginConnect("127.0.0.1", Port, null, null);
                if (!r.AsyncWaitHandle.WaitOne(500)) return false;
                c.EndConnect(r);
                return true;
            }
        }
        catch { return false; }
    }

    // What the window cannot do without. Paths from the folder TalkMix.exe is in.
    static readonly string[] Needed = { "server.js", @"public\index.html", @"public\app.js", @"public\style.css" };

    const string Unpack = "Unpack the whole zip first: right-click the zip file and choose \"Extract All\". Then open the new folder and double-click TalkMix.exe there.";

    // Someone who used the setup has no zip to unpack. The setup leaves these files next to TalkMix.exe.
    static bool Installed(string dir) { return File.Exists(Path.Combine(dir, "installed-files.txt")) || File.Exists(Path.Combine(dir, "uninstall.exe")); }

    // What to do when something of TalkMix is missing or does not start.
    internal static string Repair(string dir, string withZip)
    {
        return Installed(dir) ? "Run the TalkMix setup again. It puts back what is missing. Your sounds and settings stay." : withZip;
    }

    static void Say(string text, MessageBoxIcon icon)
    {
        MessageBox.Show(text, "TalkMix", MessageBoxButtons.OK, icon);
    }

    // Zip programs that "open" a program from inside a zip unpack it into a throwaway folder under the
    // Windows temp folder and delete that folder later: "Temp1_<name>.zip" (Windows Explorer),
    // "7zO..." (7-Zip), "Rar$..." (WinRAR). A copy started from there would lose its files while it runs.
    // This is a best guess from the folder's name. When it cannot tell, TalkMix starts as usual.
    static bool InsideZipViewer(string dir)
    {
        try
        {
            string temp = Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\') + "\\";
            string full = Path.GetFullPath(dir).TrimEnd('\\') + "\\";
            if (!full.StartsWith(temp, StringComparison.OrdinalIgnoreCase)) return false;
            foreach (string part in full.Substring(temp.Length).Split('\\'))
            {
                if (part.StartsWith("Temp1_", StringComparison.OrdinalIgnoreCase)) return true;
                if (part.StartsWith("7zO", StringComparison.Ordinal)) return true;
                if (part.StartsWith("Rar$", StringComparison.OrdinalIgnoreCase)) return true;
                if (part.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) return true;
            }
        }
        catch { }
        return false;
    }

    [STAThread]
    static void Main()
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(dir, "server.js");
        if (!File.Exists(script))
        {
            Say("TalkMix cannot start, because its other files are not next to TalkMix.exe (server.js is missing).\n\n"
                + Repair(dir, "This happens when TalkMix.exe is started from inside the zip file, or when it was moved out of its folder.\n\n" + Unpack), MessageBoxIcon.Error);
            return;
        }

        // The most common mistake: started from inside the zip viewer, or a folder that is not complete.
        var missing = new List<string>();
        foreach (string f in Needed) if (!File.Exists(Path.Combine(dir, f))) missing.Add(f);
        bool inZip = InsideZipViewer(dir);
        if (inZip || missing.Count > 0)
        {
            Say((inZip
                    ? "TalkMix was started from inside the zip file. It cannot work from there: the zip program deletes its files again.\n\n"
                    : "This TalkMix folder is not complete. Missing: " + string.Join(", ", missing.ToArray()) + ".\n\n")
                + (inZip ? Unpack : Repair(dir, Unpack)) + "\n\nKeep all the files of that folder together.", MessageBoxIcon.Error);
            return;
        }

        IntPtr win = FindWindow();
        if (win != IntPtr.Zero)
        {
            if (IsIconic(win)) ShowWindow(win, 9);   // SW_RESTORE
            SetForegroundWindow(win);
            if (ServerUp()) return;                  // running, and now in front
        }

        // The Node that came in the ready-made download is tried first. If there is none, or Windows
        // cannot start it, "node" from the PATH is tried, as in a copy you built yourself.
        string own = Path.Combine(dir, "node", "node.exe");
        bool hasOwn = File.Exists(own);
        var nodes = new List<string>();
        if (hasOwn) nodes.Add(own);
        nodes.Add("node");

        Process p = null;
        bool usedOwn = false;
        bool ownFailed = false;      // the Node.js in the folder is there, but Windows could not start it
        string why = "";
        foreach (string node in nodes)
        {
            try
            {
                var psi = new ProcessStartInfo(node, "\"" + script + "\"");
                psi.WorkingDirectory = dir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                // a window left over from a copy that died reconnects by itself: do not open a second one
                if (win != IntPtr.Zero) psi.EnvironmentVariables["TALKMIX_EXPECT_WINDOW"] = "1";
                p = Process.Start(psi);
                usedOwn = node == own;
                break;
            }
            catch (Exception e)
            {
                p = null;
                if (node == own) ownFailed = true;
                if (why == "" || node == own) why = e.Message;      // what Windows said about the Node in the folder matters most
            }
        }
        if (p == null)
        {
            Say("TalkMix could not start, because it could not start Node.js, the program it runs on.\n\n"
                + (hasOwn
                    ? "The Node.js in the folder \"node\" next to TalkMix.exe did not start, and no other Node.js was found on this PC. " + Repair(dir, "Unpack the whole zip again into a new folder and start TalkMix.exe from there.")
                    : Repair(dir, "If you got TalkMix as a ready-made zip: it brings its own Node.js in the folder \"node\", and that folder is missing here. Unpack the whole zip again (right-click the zip file, \"Extract All\") and start TalkMix.exe from the new folder, not from inside the zip."))
                + (Installed(dir) ? "" : "\n\nIf you built TalkMix yourself: install Node.js from nodejs.org, then start TalkMix again.")
                + "\n\nWindows said: " + why, MessageBoxIcon.Error);
            return;
        }

        // The server keeps running for as long as the window is open. If it stops straight
        // away with an error, say why instead of doing nothing.
        try
        {
            if (p.WaitForExit(4000))
            {
                if (p.ExitCode == 3)
                    Say("Another program on this PC is already using port " + Port + ", which TalkMix needs. So TalkMix cannot start.\n\n"
                        + "If you know which program it is, close it and try again. If you do not, restart the PC and try again.\n\n"
                        + "If it still happens, tell the person who gave you TalkMix what this message says.", MessageBoxIcon.Warning);
                else if (p.ExitCode != 0)
                    Say("TalkMix stopped as soon as it started (code " + p.ExitCode + ").\n\n"
                        + (ownFailed
                            ? "The Node.js in the folder \"node\" next to TalkMix.exe could not be started, so the Node.js that is installed on this PC was used. It may be too old. " + Repair(dir, "Unpack the whole zip again into a new folder and start TalkMix.exe from there.") + "\n\n"
                            : "")
                        + "Please tell the person who gave you TalkMix, with that number.\n\n"
                        + "If you know your way around a terminal: open one in the TalkMix folder and run  "
                        + (usedOwn ? "node\\node.exe server.js" : "node server.js") + "  there. It shows the reason.", MessageBoxIcon.Error);
            }
        }
        catch { }
    }
}
