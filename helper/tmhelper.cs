// TalkMix native helper. Built with the C# compiler that ships with Windows
// (see build.cmd), so it needs no SDK. Two jobs:
//   tmhelper tap <process-name>   capture the sound of one program (and its child
//                                 processes) and write it to stdout as raw
//                                 48 kHz stereo 32-bit float samples
//   tmhelper hotkeys              register system-wide hotkeys; commands on stdin,
//                                 "hit <id>" lines on stdout
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class Program
{
    static int Main(string[] args)
    {
        if (args.Length >= 1 && args[0] == "tap")
            return Tap.Run(args.Length >= 2 ? args[1] : "firefox");
        if (args.Length >= 1 && args[0] == "hotkeys")
            return Hotkeys.Run();
        if (args.Length >= 1 && args[0] == "defmic")
            return DefMic.Run(args);
        Console.Error.WriteLine("usage: tmhelper tap <process-name> | tmhelper hotkeys | tmhelper defmic hold <device>");
        return 2;
    }
}

static class Tap
{
    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler
    {
        void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op);
    }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation
    {
        void GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService([In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [DllImport("Mmdevapi.dll", ExactSpelling = true)]
    static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [In] ref Guid riid,
        IntPtr activationParams,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")]
    static extern uint GetFileType(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("avrt.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr AvSetMmThreadCharacteristicsW(string task, ref uint index);
    [DllImport("avrt.dll")]
    static extern bool AvRevertMmThreadCharacteristics(IntPtr handle);

    // When a process was started (0 = could not be read).
    static long Created(uint pid)
    {
        IntPtr h = OpenProcess(0x1000 /*QUERY_LIMITED_INFORMATION*/, false, pid);
        if (h == IntPtr.Zero) return 0;
        try { long c, e, k, u; return GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; }
        finally { CloseHandle(h); }
    }

    class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public int Hr;
        public object Client;
        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            try { op.GetActivateResult(out Hr, out Client); }
            catch (Exception e) { Hr = Marshal.GetHRForException(e); }
            Done.Set();
        }
    }

    const int Rate = 48000;
    const int Channels = 2;

    static void Status(string s)
    {
        try { Console.Error.WriteLine(s); Console.Error.Flush(); } catch { }
    }

    // The top process of the program's process tree: the one called <name>
    // whose parent is not also called <name>. With several, the biggest tree.
    static uint FindRoot(string name)
    {
        uint direct;
        if (uint.TryParse(name, out direct)) return Alive(direct) ? direct : 0;   // a process id instead of a name
        string want = name.ToLowerInvariant();
        if (!want.EndsWith(".exe")) want += ".exe";
        var parent = new Dictionary<uint, uint>();
        var match = new HashSet<uint>();
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return 0;
        try
        {
            var pe = new PROCESSENTRY32W();
            pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (Process32FirstW(snap, ref pe))
            {
                do
                {
                    parent[pe.th32ProcessID] = pe.th32ParentProcessID;
                    if (pe.szExeFile != null && pe.szExeFile.ToLowerInvariant() == want) match.Add(pe.th32ProcessID);
                } while (Process32NextW(snap, ref pe));
            }
        }
        finally { CloseHandle(snap); }

        // Windows hands out old process ids again, so a "parent id" can belong to a newer,
        // unrelated process of the same name. A real parent was started before its child.
        var born = new Dictionary<uint, long>();
        foreach (uint pid in match) born[pid] = Created(pid);
        var count = new Dictionary<uint, int>();
        foreach (uint pid in match)
        {
            uint cur = pid;
            var seen = new HashSet<uint>();
            while (seen.Add(cur))
            {
                uint p;
                if (!parent.TryGetValue(cur, out p) || !match.Contains(p) || p == cur) break;
                if (born[p] != 0 && born[cur] != 0 && born[p] > born[cur]) break;
                cur = p;
            }
            int c;
            count.TryGetValue(cur, out c);
            count[cur] = c + 1;
        }
        uint best = 0;
        int bestCount = 0;
        foreach (var kv in count)
            if (kv.Value > bestCount) { best = kv.Key; bestCount = kv.Value; }
        return best;
    }

    static bool Alive(uint pid)
    {
        try { using (var p = Process.GetProcessById((int)pid)) return !p.HasExited; }
        catch { return false; }
    }

    static IAudioClient Activate(uint pid)
    {
        IntPtr pParams = Marshal.AllocHGlobal(12);
        IntPtr pVariant = Marshal.AllocHGlobal(24);
        try
        {
            Marshal.WriteInt32(pParams, 0, 1);          // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
            Marshal.WriteInt32(pParams, 4, (int)pid);   // TargetProcessId
            Marshal.WriteInt32(pParams, 8, 0);          // PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
            for (int i = 0; i < 24; i++) Marshal.WriteByte(pVariant, i, 0);
            Marshal.WriteInt16(pVariant, 0, 65);        // VT_BLOB
            Marshal.WriteInt32(pVariant, 8, 12);        // blob.cbSize
            Marshal.WriteIntPtr(pVariant, 16, pParams); // blob.pBlobData

            var handler = new Handler();
            Guid iid = typeof(IAudioClient).GUID;
            IActivateAudioInterfaceAsyncOperation op;
            int hr = ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, pVariant, handler, out op);
            if (hr < 0) throw new COMException("ActivateAudioInterfaceAsync", hr);
            if (!handler.Done.WaitOne(5000)) throw new TimeoutException("activation timed out");
            if (handler.Hr < 0) throw new COMException("activation failed", handler.Hr);
            return (IAudioClient)handler.Client;
        }
        finally
        {
            Marshal.FreeHGlobal(pVariant);
            Marshal.FreeHGlobal(pParams);
        }
    }

    static IntPtr MakeFormat(bool isFloat)
    {
        int bits = isFloat ? 32 : 16;
        int align = Channels * bits / 8;
        IntPtr p = Marshal.AllocHGlobal(18);
        Marshal.WriteInt16(p, 0, (short)(isFloat ? 3 : 1));
        Marshal.WriteInt16(p, 2, (short)Channels);
        Marshal.WriteInt32(p, 4, Rate);
        Marshal.WriteInt32(p, 8, Rate * align);
        Marshal.WriteInt16(p, 12, (short)align);
        Marshal.WriteInt16(p, 14, (short)bits);
        Marshal.WriteInt16(p, 16, 0);
        return p;
    }

    public static int Run(string name)
    {
        // Leave when whoever started us goes away, even while waiting for the program to appear:
        // our stdin pipe closes then. Only done when stdin really is a pipe.
        var watch = new Thread(delegate ()
        {
            if (GetFileType(GetStdHandle(-10)) != 3) return;   // STD_INPUT_HANDLE, FILE_TYPE_PIPE
            try
            {
                Stream stdin = Console.OpenStandardInput();
                var one = new byte[64];
                while (stdin.Read(one, 0, one.Length) > 0) { }
            }
            catch { return; }
            Environment.Exit(0);
        });
        watch.IsBackground = true;
        watch.Start();

        Stream stdout = Console.OpenStandardOutput();
        bool waitingShown = false;
        while (true)
        {
            uint pid = FindRoot(name);
            if (pid == 0)
            {
                if (!waitingShown) { Status("waiting"); waitingShown = true; }
                Thread.Sleep(1500);
                continue;
            }
            waitingShown = false;
            try
            {
                if (!Capture(pid, stdout)) return 0;   // stdout closed: our reader went away
            }
            catch (Exception e)
            {
                Status("error " + e.Message.Replace('\r', ' ').Replace('\n', ' '));
                Thread.Sleep(1500);
            }
        }
    }

    // Returns false when stdout is gone, true when the target went away.
    static bool Capture(uint pid, Stream stdout)
    {
        const uint flags = 0x00020000 /*LOOPBACK*/ | 0x00040000 /*EVENTCALLBACK*/ | 0x80000000 /*AUTOCONVERTPCM*/ | 0x08000000 /*SRC_DEFAULT_QUALITY*/;
        // A one-second buffer: room for the sound to wait when this thread is held up (a game
        // using every core), instead of being dropped. It adds no delay. Falls back to the
        // small buffer, and to 16-bit samples, if Windows refuses.
        IAudioClient client = null;
        bool isFloat = true;
        int hr = -1;
        foreach (bool f in new[] { true, false })
        {
            foreach (long dur in new[] { 10000000L, 200000L })
            {
                client = Activate(pid);
                IntPtr fmt = MakeFormat(f);
                hr = client.Initialize(0, flags, dur, 0, fmt, IntPtr.Zero);
                Marshal.FreeHGlobal(fmt);
                if (hr >= 0) { isFloat = f; break; }
                Marshal.ReleaseComObject(client);
                client = null;
            }
            if (client != null) break;
        }
        if (client == null) throw new COMException("IAudioClient.Initialize", hr);

        // Run this thread as audio work, so a busy PC does not starve it.
        IntPtr mm = IntPtr.Zero;
        try { uint idx = 0; mm = AvSetMmThreadCharacteristicsW("Audio", ref idx); } catch { }
        if (mm == IntPtr.Zero) { try { Thread.CurrentThread.Priority = ThreadPriority.Highest; } catch { } }

        var evt = new AutoResetEvent(false);
        hr = client.SetEventHandle(evt.SafeWaitHandle.DangerousGetHandle());
        if (hr < 0) throw new COMException("SetEventHandle", hr);
        Guid capIid = typeof(IAudioCaptureClient).GUID;
        object capObj;
        hr = client.GetService(ref capIid, out capObj);
        if (hr < 0) throw new COMException("GetService", hr);
        var cap = (IAudioCaptureClient)capObj;
        hr = client.Start();
        if (hr < 0) throw new COMException("Start", hr);
        Status("attached " + pid);

        int inAlign = Channels * (isFloat ? 4 : 2);
        long lost = 0;
        byte[] raw = new byte[inAlign * Rate];
        byte[] outBuf = new byte[8 * Rate];
        float[] conv = new float[Channels * Rate];
        var lastCheck = Stopwatch.StartNew();
        try
        {
            while (true)
            {
                evt.WaitOne(200);
                bool wrote = false;
                while (true)
                {
                    uint next;
                    hr = cap.GetNextPacketSize(out next);
                    if (hr < 0) throw new COMException("GetNextPacketSize", hr);
                    if (next == 0) break;
                    IntPtr data; uint frames; uint bufFlags; ulong p1, p2;
                    hr = cap.GetBuffer(out data, out frames, out bufFlags, out p1, out p2);
                    if (hr < 0) throw new COMException("GetBuffer", hr);
                    int bytes = (int)frames * inAlign;
                    if (bytes > raw.Length) { raw = new byte[bytes]; outBuf = new byte[(int)frames * 8]; conv = new float[(int)frames * Channels]; }
                    if ((bufFlags & 1) != 0 && ++lost % 50 == 1) Status("attached " + pid + " (sound was lost " + lost + " times)");
                    bool silent = (bufFlags & 2) != 0;
                    if (silent) Array.Clear(raw, 0, bytes); else Marshal.Copy(data, raw, 0, bytes);
                    cap.ReleaseBuffer(frames);
                    try
                    {
                        if (isFloat) stdout.Write(raw, 0, bytes);
                        else
                        {
                            int n = (int)frames * Channels;
                            for (int i = 0; i < n; i++) conv[i] = BitConverter.ToInt16(raw, i * 2) / 32768f;
                            Buffer.BlockCopy(conv, 0, outBuf, 0, n * 4);
                            stdout.Write(outBuf, 0, n * 4);
                        }
                        wrote = true;
                    }
                    catch (IOException) { return false; }
                }
                if (wrote)
                {
                    try { stdout.Flush(); } catch (IOException) { return false; }
                }
                if (lastCheck.ElapsedMilliseconds > 1500)
                {
                    lastCheck.Restart();
                    if (!Alive(pid)) { Status("waiting"); return true; }
                }
            }
        }
        finally
        {
            if (mm != IntPtr.Zero) { try { AvRevertMmThreadCharacteristics(mm); } catch { } }
            else { try { Thread.CurrentThread.Priority = ThreadPriority.Normal; } catch { } }
            try { client.Stop(); } catch { }
            try { Marshal.ReleaseComObject(cap); } catch { }
            try { Marshal.ReleaseComObject(client); } catch { }
        }
    }
}

static class Hotkeys
{
    [StructLayout(LayoutKind.Sequential)]
    struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    const uint WM_HOTKEY = 0x0312;
    const uint WM_APP = 0x8000;
    const uint WM_QUIT = 0x0012;
    const uint MOD_NOREPEAT = 0x4000;

    static readonly Queue<string> Pending = new Queue<string>();
    static readonly HashSet<int> Registered = new HashSet<int>();

    static void Say(string s)
    {
        lock (Console.Out) { Console.Out.WriteLine(s); Console.Out.Flush(); }
    }

    public static int Run()
    {
        MSG msg;
        PeekMessage(out msg, IntPtr.Zero, 0, 0, 0);   // make this thread's message queue exist
        uint tid = GetCurrentThreadId();
        var reader = new Thread(delegate ()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                lock (Pending) Pending.Enqueue(line);
                PostThreadMessage(tid, WM_APP, IntPtr.Zero, IntPtr.Zero);
            }
            PostThreadMessage(tid, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        });
        reader.IsBackground = true;
        reader.Start();
        Say("ready");

        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            if (msg.message == WM_HOTKEY) Say("hit " + msg.wParam.ToInt32());
            else if (msg.message == WM_APP) Drain();
        }
        foreach (int id in Registered) UnregisterHotKey(IntPtr.Zero, id);
        return 0;
    }

    static void Drain()
    {
        while (true)
        {
            string line;
            lock (Pending)
            {
                if (Pending.Count == 0) return;
                line = Pending.Dequeue();
            }
            string[] parts = line.Trim().Split(' ');
            if (parts[0] == "clear")
            {
                foreach (int id in Registered) UnregisterHotKey(IntPtr.Zero, id);
                Registered.Clear();
            }
            else if (parts[0] == "reg" && parts.Length == 4)
            {
                int id; uint mods, vk;
                if (!int.TryParse(parts[1], out id) || !uint.TryParse(parts[2], out mods) || !uint.TryParse(parts[3], out vk)) continue;
                if (RegisterHotKey(IntPtr.Zero, id, (mods & 0xF) | MOD_NOREPEAT, vk)) { Registered.Add(id); Say("ok " + id); }
                else Say("fail " + id);
            }
        }
    }
}
