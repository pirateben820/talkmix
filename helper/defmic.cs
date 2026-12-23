// Part of tmhelper.exe (see build.cmd).
//   tmhelper defmic hold <recording device name>
//       Makes that recording device (the far end of the virtual cable) the Windows
//       default microphone, prints what the defaults were, then waits. When stdin
//       closes (TalkMix quit, or was killed) or Windows logs off, it puts the old
//       defaults back.
//   tmhelper defmic restore <recording device name> <id0> <id1> <id2>
//       Puts saved defaults back after a crash. Only touches a role whose default is
//       still the cable, so a choice the user made in the meantime is left alone.
//   tmhelper defmic list
//       Prints the default recording devices and all active ones.
// Roles: 0 = default device, 1 = multimedia, 2 = communications.
using System;
using System.Runtime.InteropServices;
using System.Threading;

static class DefMic
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
    [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigClient { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int Item(int index, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate([In] ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }
    [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
    [StructLayout(LayoutKind.Explicit, Size = 24)] struct PROPVARIANT { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int index, out PROPERTYKEY key);
        [PreserveSig] int GetValue([In] ref PROPERTYKEY key, out PROPVARIANT value);
    }
    [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPolicyConfig
    {
        [PreserveSig] int GetMixFormat();
        [PreserveSig] int GetDeviceFormat();
        [PreserveSig] int ResetDeviceFormat();
        [PreserveSig] int SetDeviceFormat();
        [PreserveSig] int GetProcessingPeriod();
        [PreserveSig] int SetProcessingPeriod();
        [PreserveSig] int GetShareMode();
        [PreserveSig] int SetShareMode();
        [PreserveSig] int GetPropertyValue();
        [PreserveSig] int SetPropertyValue();
        [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string deviceId, int role);
    }

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT v);
    delegate bool CtrlHandler(uint type);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(CtrlHandler handler, bool add);

    // A hidden window, only so that Windows tells us when the user logs off or shuts down.
    delegate IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASS
    {
        public uint style;
        public WndProc lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern ushort RegisterClassW(ref WNDCLASS wc);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowExW(uint exStyle, string cls, string title, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProcW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessageW(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG msg);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
    const uint WM_QUERYENDSESSION = 0x0011, WM_ENDSESSION = 0x0016;
    static WndProc keepProc;

    static IntPtr SessionProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == WM_QUERYENDSESSION) { Restore(); return new IntPtr(1); }
        if (msg == WM_ENDSESSION) { if (wParam != IntPtr.Zero) Restore(); return IntPtr.Zero; }
        return DefWindowProcW(hwnd, msg, wParam, lParam);
    }

    static void WatchSession()
    {
        var t = new Thread(delegate ()
        {
            try
            {
                keepProc = SessionProc;
                var wc = new WNDCLASS();
                wc.lpfnWndProc = keepProc;
                wc.hInstance = GetModuleHandleW(null);
                wc.lpszClassName = "TalkMixDefMicWatch";
                if (RegisterClassW(ref wc) == 0) return;
                if (CreateWindowExW(0, wc.lpszClassName, "TalkMix", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, wc.hInstance, IntPtr.Zero) == IntPtr.Zero) return;
                MSG m;
                while (GetMessageW(out m, IntPtr.Zero, 0, 0) > 0) DispatchMessageW(ref m);
            }
            catch { }
        });
        t.IsBackground = true;
        t.Start();
    }

    const int Capture = 1;
    const int Active = 1;
    static IMMDeviceEnumerator en;
    static readonly object Gate = new object();
    static string target;                       // device id of the cable's recording end
    static readonly string[] prev = new string[3];
    static bool restored;
    static CtrlHandler keep;                    // keeps the delegate alive

    static void Say(string s)
    {
        try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { }
    }

    static string Name(IMMDevice d)
    {
        IPropertyStore ps;
        if (d.OpenPropertyStore(0, out ps) < 0) return "";
        var key = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };   // friendly name
        PROPVARIANT v;
        if (ps.GetValue(ref key, out v) < 0 || v.vt != 31) return "";
        string s = Marshal.PtrToStringUni(v.p);
        PropVariantClear(ref v);
        return s ?? "";
    }

    static string DefaultId(int role)
    {
        IMMDevice d; string id;
        if (en.GetDefaultAudioEndpoint(Capture, role, out d) < 0 || d == null) return "";
        if (d.GetId(out id) < 0) return "";
        return id ?? "";
    }

    static string NameOf(string id)
    {
        IMMDevice d;
        if (string.IsNullOrEmpty(id) || en.GetDevice(id, out d) < 0 || d == null) return "";
        return Name(d);
    }

    static bool IsActive(string id)
    {
        IMMDevice d; int state;
        if (string.IsNullOrEmpty(id) || en.GetDevice(id, out d) < 0 || d == null) return false;
        return d.GetState(out state) >= 0 && state == Active;
    }

    static string FindByName(string name)
    {
        IMMDeviceCollection c; int n;
        if (en.EnumAudioEndpoints(Capture, Active, out c) < 0 || c.GetCount(out n) < 0) return "";
        string partial = "";
        for (int i = 0; i < n; i++)
        {
            IMMDevice d; string id;
            if (c.Item(i, out d) < 0 || d.GetId(out id) < 0) continue;
            string nm = Name(d);
            if (string.Equals(nm, name, StringComparison.OrdinalIgnoreCase)) return id;
            if (partial == "" && nm.StartsWith(name, StringComparison.OrdinalIgnoreCase)) partial = id;
        }
        return partial;
    }

    // A real microphone to fall back on: the one TalkMix itself uses if it is there, else the
    // first that is not a virtual cable (a Bluetooth headset's microphone only as a last resort,
    // because using it drops the headset to call quality).
    static string wanted = "";
    static string RealMic()
    {
        IMMDeviceCollection c; int n;
        if (en.EnumAudioEndpoints(Capture, Active, out c) < 0 || c.GetCount(out n) < 0) return "";
        string first = "", headset = "";
        for (int i = 0; i < n; i++)
        {
            IMMDevice d; string id;
            if (c.Item(i, out d) < 0 || d.GetId(out id) < 0 || id == target) continue;
            string nm = Name(d), low = nm.ToLowerInvariant();
            if (nm == "" || low.Contains("cable") || low.Contains("voicemeeter") || low.Contains("vb-audio") || low.Contains("virtual")) continue;
            if (wanted != "" && wanted.StartsWith(nm, StringComparison.OrdinalIgnoreCase)) return id;
            if (low.Contains("headset") || low.Contains("hands-free")) { if (headset == "") headset = id; }
            else if (first == "") first = id;
        }
        return first != "" ? first : headset;
    }

    // Puts the old default back for every role that still points at the cable.
    static int Restore()
    {
        lock (Gate)
        {
            if (restored) return 0;
            restored = true;
            int bad = 0;
            var pc = (IPolicyConfig)new PolicyConfigClient();
            for (int role = 0; role < 3; role++)
            {
                string old = prev[role];
                if (DefaultId(role) != target) continue;      // the user picked something else meanwhile
                // The old default is gone (unplugged), or was this cable itself: leaving the cable as
                // the default would give every app a silent microphone, so use a real one instead.
                if (string.IsNullOrEmpty(old) || old == target || !IsActive(old)) old = RealMic();
                if (old == "") continue;                      // no real microphone on this PC at all
                if (pc.SetDefaultEndpoint(old, role) < 0) bad++;
            }
            return bad;
        }
    }

    public static int Run(string[] a)
    {
        en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        string mode = a.Length >= 2 ? a[1] : "";

        if (mode == "list")
        {
            string[] roles = { "default", "multimedia", "communications" };
            for (int r = 0; r < 3; r++) { string id = DefaultId(r); Say("default\t" + roles[r] + "\t" + id + "\t" + NameOf(id)); }
            IMMDeviceCollection c; int n;
            if (en.EnumAudioEndpoints(Capture, Active, out c) >= 0 && c.GetCount(out n) >= 0)
                for (int i = 0; i < n; i++) { IMMDevice d; string id; if (c.Item(i, out d) >= 0 && d.GetId(out id) >= 0) Say("device\t" + id + "\t" + Name(d)); }
            return 0;
        }

        if ((mode != "hold" && mode != "restore") || a.Length < 3)
        {
            Console.Error.WriteLine("usage: tmhelper defmic hold <name> [microphone in use] | restore <name> <id0> <id1> <id2> | list");
            return 2;
        }
        target = FindByName(a[2]);
        if (target == "") { Say("error no recording device called " + a[2]); return 3; }

        if (mode == "restore")
        {
            for (int r = 0; r < 3; r++) prev[r] = a.Length > 3 + r && a[3 + r] != "-" ? a[3 + r] : "";
            int bad = Restore();
            Say(bad == 0 ? "restored" : "error could not restore");
            return bad == 0 ? 0 : 4;
        }

        // hold
        if (a.Length > 3) wanted = a[3];
        for (int r = 0; r < 3; r++)
        {
            prev[r] = DefaultId(r);
            // The cable is already the default (Windows picks it by itself when the usual
            // microphone is unplugged): what to go back to is then a real microphone.
            if (prev[r] == "" || prev[r] == target) { string real = RealMic(); if (real != "") prev[r] = real; }
            Say("prev\t" + r + "\t" + (prev[r] == "" ? "-" : prev[r]) + "\t" + NameOf(prev[r]));
        }
        keep = delegate (uint type) { Restore(); return false; };   // Ctrl+C, console closed, log off, shut down
        SetConsoleCtrlHandler(keep, true);
        WatchSession();
        var pc = (IPolicyConfig)new PolicyConfigClient();
        int failed = 0;
        for (int r = 0; r < 3; r++) if (pc.SetDefaultEndpoint(target, r) < 0) failed++;
        if (failed > 0) { Restore(); Say("error Windows refused the change"); return 4; }
        Say("held\t" + target + "\t" + NameOf(target));

        try { while (Console.In.ReadLine() != null) { } } catch { }
        int left = Restore();
        Say(left == 0 ? "restored" : "error could not restore");
        return left == 0 ? 0 : 4;
    }
}
