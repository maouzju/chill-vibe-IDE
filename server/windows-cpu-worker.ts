// Run in one hidden Windows PowerShell process. Add-Type lives in memory; no helper executable
// to install, no polling WMI. Only numeric PID, registration time and pressure cross stdin.
// A Job limits work already underway without rewriting shell commands or suspending a lock owner.
export const windowsCpuWorker = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class AgentCpu {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public uint size, usage;
        public int pid;
        public UIntPtr heap;
        public uint module, threads;
        public int parent, priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Rate { public uint flags, units; }
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll")] static extern bool Process32FirstW(IntPtr h, ref Entry e);
    [DllImport("kernel32.dll")] static extern bool Process32NextW(IntPtr h, ref Entry e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int info, [Out] byte[] data, int size, IntPtr returned);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int info, ref Rate rate, int size);

    static readonly HashSet<string> workers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "node.exe","nodejs.exe","python.exe","python3.exe","pythonw.exe","deno.exe","bun.exe",
        "java.exe","javaw.exe","dotnet.exe","rustc.exe","esbuild.exe","ffmpeg.exe","chrome-headless-shell.exe","electron.exe"
    };
    class Root { public long registered; public int action; public IntPtr scope; }
    static Dictionary<int, Root> tracked = new Dictionary<int, Root>();
    class Sample { public long start, clock; public double cpu; }
    class Budget {
        public IntPtr job;
        public int root, rate, baseline;
        public long registered;
        public bool Set(int value) {
            // JobObjectCpuRateControlInformation: 1/100 percent of total machine time.
            // ENABLE | HARD_CAP only. Never KILL_ON_JOB_CLOSE.
            var r = new Rate { flags = value == 0 ? 0u : 5u, units = (uint)value };
            if (!SetInformationJobObject(job, 15, ref r, 8)) return false;
            rate = value;
            return true;
        }
        public void Close() {
            if (rate != 0) Set(0);
            CloseHandle(job);
        }
    }
    static Dictionary<int, Sample> last = new Dictionary<int, Sample>();
    static Dictionary<int, Budget> jobs = new Dictionary<int, Budget>();
    static readonly double core = 10000.0 / Environment.ProcessorCount;
    static readonly int floor = Math.Max(1, (int)(core * 0.30));

    // Filter unrelated processes using the snapshot alone, before opening any handles.
    static bool UnderRoot(Entry entry, Dictionary<int, Entry> tree, Dictionary<int, Root> roots) {
        for (int depth = 0; depth < 64; depth++) {
            if (roots.ContainsKey(entry.parent)) return true;
            if (entry.parent == 0 || !tree.TryGetValue(entry.parent, out entry)) return false;
        }
        return false;
    }

    sealed class ProcessTree : Dictionary<int, Entry> {
        public readonly long capturedAt = DateTime.UtcNow.Ticks;
    }

    static int FindRoot(Entry entry, long born, ProcessTree tree, Dictionary<int, Root> roots) {
        // 2026-12-17: a recycled child PID passed the parent-age check in both scans.
        // A live handle protects assignment only after open, not the earlier snapshot.
        if (born > tree.capturedAt) return 0;
        for (int depth = 0; depth < 64; depth++) {
            if (!tree.TryGetValue(entry.parent, out entry)) return 0;
            using (var p = Process.GetProcessById(entry.pid)) {
                long stamp = p.StartTime.ToUniversalTime().Ticks;
                if (stamp > born) return 0; // recycled parent PID
                born = stamp;
                Root root;
                if (roots.TryGetValue(entry.pid, out root))
                    return Registered(stamp, root) ? entry.pid : 0;
            }
        }
        return 0;
    }

    static bool Registered(long stamp, Root root) {
        return (stamp - 621355968000000000L) / 10000 <= root.registered;
    }

    static ProcessTree Snapshot() {
        var tree = new ProcessTree();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return tree;
        try {
            var e = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (Process32FirstW(snapshot, ref e)) do { tree[e.pid] = e; } while (Process32NextW(snapshot, ref e));
        } finally { CloseHandle(snapshot); }
        return tree;
    }

    // 2026-12-17: a background test outlived its shell before the first hot sample.
    // An uncapped Job follows the CLI's descendants across that gap. Never cap this Job:
    // chat and stop requests must remain responsive. Live ancestry still works without Jobs.
    static void Track(Dictionary<int, Root> roots) {
        foreach (var pair in tracked) {
            Root r;
            if (roots.TryGetValue(pair.Key, out r) && r.registered == pair.Value.registered)
                r.scope = pair.Value.scope;
            else if (pair.Value.scope != IntPtr.Zero) CloseHandle(pair.Value.scope);
        }
        var fresh = new Dictionary<int, Root>();
        foreach (var pair in roots) {
            Root old;
            if (tracked.TryGetValue(pair.Key, out old) && old.registered == pair.Value.registered) continue;
            try {
                using (var p = Process.GetProcessById(pair.Key)) {
                    var handle = p.Handle;
                    if (!Registered(p.StartTime.ToUniversalTime().Ticks, pair.Value)) continue;
                    var job = CreateJobObject(IntPtr.Zero, null);
                    if (job == IntPtr.Zero) continue;
                    if (!AssignProcessToJobObject(job, handle)) { CloseHandle(job); continue; }
                    pair.Value.scope = job;
                    fresh[pair.Key] = pair.Value;
                }
            } catch (ArgumentException) {} catch (InvalidOperationException) {} catch (System.ComponentModel.Win32Exception) {}
        }
        tracked = roots;
        if (fresh.Count == 0) return;
        // A CLI wrapper may already have spawned its real server while PowerShell was starting.
        var tree = Snapshot();
        foreach (var e in tree.Values) {
            if (roots.ContainsKey(e.pid) || !UnderRoot(e, tree, fresh)) continue;
            try {
                using (var p = Process.GetProcessById(e.pid)) {
                    var handle = p.Handle;
                    int id = FindRoot(e, p.StartTime.ToUniversalTime().Ticks, tree, roots);
                    Root r;
                    if (fresh.TryGetValue(id, out r)) AssignProcessToJobObject(r.scope, handle);
                }
            } catch (ArgumentException) {} catch (InvalidOperationException) {} catch (System.ComponentModel.Win32Exception) {}
        }
    }

    // JobObjectBasicProcessIdList: two DWORDs, then pointer-sized PIDs. Recheck membership
    // on the same live process handle before assignment, never trust a PID list alone.
    static Dictionary<int, int> Members(Dictionary<int, Root> roots) {
        var owners = new Dictionary<int, int>();
        var data = new byte[32768];
        foreach (var pair in roots) {
            if (pair.Value.scope == IntPtr.Zero) continue;
            if (!QueryInformationJobObject(pair.Value.scope, 3, data, data.Length, IntPtr.Zero)) continue;
            int count = BitConverter.ToInt32(data, 4);
            for (int i = 0; i < count; i++) owners[BitConverter.ToInt32(data, 8 + i * IntPtr.Size)] = pair.Key;
        }
        return owners;
    }

    static void Scan(Dictionary<int, Root> roots) {
        var tree = Snapshot();
        var owners = Members(roots);
        var next = new Dictionary<int, Sample>();
        foreach (var e in tree.Values) {
            if (!workers.Contains(e.name) || roots.ContainsKey(e.pid)) continue;
            int owner;
            if (!owners.TryGetValue(e.pid, out owner) && !UnderRoot(e, tree, roots)) continue;
            try {
                using (var p = Process.GetProcessById(e.pid)) {
                    IntPtr handle = p.Handle;
                    var s = new Sample { start = p.StartTime.ToUniversalTime().Ticks,
                        clock = Stopwatch.GetTimestamp(), cpu = p.TotalProcessorTime.TotalSeconds };
                    next[e.pid] = s;
                    Sample old;
                    if (!last.TryGetValue(e.pid, out old) || old.start != s.start) continue;
                    double dt = (s.clock - old.clock) / (double)Stopwatch.Frequency;
                    if (dt < 0.25 || dt > 5) continue;
                    double busy = (s.cpu - old.cpu) / dt;
                    if (busy < 0.45) continue;
                    bool memberOfScope;
                    int root = owner != 0 && IsProcessInJob(handle, roots[owner].scope, out memberOfScope) && memberOfScope
                        ? owner : FindRoot(e, s.start, tree, roots);
                    if (root == 0 || roots[root].action <= 0) continue;
                    Budget b;
                    if (!jobs.TryGetValue(e.pid, out b)) {
                        // The snapshot may predate a PID reuse. Keep the original handle through assignment.
                        if (p.HasExited || !workers.Contains(p.ProcessName + ".exe")) continue;
                        bool inherited = false;
                        foreach (var active in jobs.Values) {
                            bool member;
                            if (IsProcessInJob(handle, active.job, out member) && member) { inherited = true; break; }
                        }
                        if (inherited) continue;
                        var job = CreateJobObject(IntPtr.Zero, null);
                        if (job == IntPtr.Zero) continue;
                        if (!AssignProcessToJobObject(job, handle)) { CloseHandle(job); continue; }
                        jobs[e.pid] = b = new Budget { job = job, root = root, registered = roots[root].registered };
                    }
                    if (b.rate == 0) {
                        b.baseline = Math.Min(10000, (int)Math.Round(busy * core));
                        b.Set(Math.Max(floor, (int)(b.baseline * 0.70)));
                    }
                }
            } catch (ArgumentException) {} catch (InvalidOperationException) {} catch (System.ComponentModel.Win32Exception) {}
        }
        last = next;
    }

    public static string Step(string input) {
        var roots = new Dictionary<int, Root>();
        foreach (string part in input.Split(' ')) {
            var fields = part.Split(':');
            var root = new Root { registered = long.Parse(fields[1]), action = int.Parse(fields[2]) };
            roots[int.Parse(fields[0])] = root;
        }
        Track(roots);
        var recovering = new List<Budget>();
        foreach (int pid in new List<int>(jobs.Keys)) {
            var b = jobs[pid];
            Root root;
            if (!roots.TryGetValue(b.root, out root) || b.registered != root.registered || !Alive(pid, b)) {
                b.Close(); jobs.Remove(pid); continue;
            }
            if (b.rate == 0) continue;
            if (root.action > 0 && b.rate > floor) b.Set(Math.Max(floor, b.rate * 8 / 10));
            if (root.action < 0) recovering.Add(b);
        }
        // Slice 9: one recovery allowance across all roots, not +33% per process.
        // Even at its previous baseline a worker can fan out after uncapping.
        bool released = false;
        int share = Math.Max(1, 200 / Math.Max(1, recovering.Count));
        int remaining = 200;
        foreach (var b in recovering) {
            if (remaining == 0) break;
            int step = Math.Min(share, Math.Max(1, b.rate / 3));
            remaining -= step;
            int up = b.rate + step;
            if (up < b.baseline) b.Set(up);
            else if (!released) released = b.Set(0);
        }
        // Keep one baseline during quiet ticks or the first hot tick cannot act.
        Scan(roots);
        var activeRates = new List<string>();
        foreach (var pair in jobs) if (pair.Value.rate != 0) activeRates.Add(pair.Key + ":" + pair.Value.rate);
        return String.Join(" ", activeRates);
    }
    static bool Alive(int pid, Budget b) {
        try {
            using (var p = Process.GetProcessById(pid)) {
                bool member;
                return IsProcessInJob(p.Handle, b.job, out member) && member;
            }
        } catch { return false; }
    }
    public static void Release() {
        foreach (var b in jobs.Values) b.Close();
        jobs.Clear();
        foreach (var r in tracked.Values) if (r.scope != IntPtr.Zero) CloseHandle(r.scope);
        tracked.Clear();
    }
}
'@
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        [Console]::WriteLine([AgentCpu]::Step($line))
    }
} finally { [AgentCpu]::Release() }
`.replace(/^[ \t]*\/\/.*$/gm, '') // Leave room for UTF-16 base64 under the Windows command-line limit.
