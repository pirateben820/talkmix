// TalkMix.exe: starts the TalkMix server (Node) without a console window.
// The server opens the app window itself. If TalkMix is already running, this
// brings its window to the front instead.
using System;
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

    [STAThread]
    static void Main()
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(dir, "server.js");
        if (!File.Exists(script))
        {
            MessageBox.Show("server.js is missing next to TalkMix.exe.", "TalkMix", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        IntPtr win = FindWindow();
        if (win != IntPtr.Zero)
        {
            if (IsIconic(win)) ShowWindow(win, 9);   // SW_RESTORE
            SetForegroundWindow(win);
            if (ServerUp()) return;                  // running, and now in front
        }

        Process p;
        try
        {
            var psi = new ProcessStartInfo("node", "\"" + script + "\"");
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            // a window left over from a copy that died reconnects by itself: do not open a second one
            if (win != IntPtr.Zero) psi.EnvironmentVariables["TALKMIX_EXPECT_WINDOW"] = "1";
            p = Process.Start(psi);
        }
        catch (Exception e)
        {
            MessageBox.Show("TalkMix needs Node.js and could not start it.\n\n" + e.Message, "TalkMix", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        // The server keeps running for as long as the window is open. If it stops straight
        // away with an error, say why instead of doing nothing.
        try
        {
            if (p != null && p.WaitForExit(4000))
            {
                if (p.ExitCode == 3)
                    MessageBox.Show("Another program is using port " + Port + ", so TalkMix cannot start.\n\nClose that program and try again.", "TalkMix", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                else if (p.ExitCode != 0)
                    MessageBox.Show("TalkMix stopped as soon as it started (code " + p.ExitCode + ").\n\nOpen a terminal in the TalkMix folder and run \"node server.js\" to see why.", "TalkMix", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
        catch { }
    }
}
