using System;
using System.Globalization;
using System.Runtime.InteropServices;

internal static class Capacity
{
    [StructLayout(LayoutKind.Sequential)]
    private struct PerformanceInformation
    {
        internal uint Size;
        internal UIntPtr CommitTotal, CommitLimit, CommitPeak;
        internal UIntPtr PhysicalTotal, PhysicalAvailable, SystemCache;
        internal UIntPtr KernelTotal, KernelPaged, KernelNonpaged, PageSize;
        internal uint HandleCount, ProcessCount, ThreadCount;
    }

    [DllImport("kernel32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool K32GetPerformanceInfo(out PerformanceInformation info, uint size);

    public static int Main(string[] args)
    {
        if (args.Length != 0 || !Environment.Is64BitProcess) return 2;
        PerformanceInformation info;
        if (!K32GetPerformanceInfo(out info, (uint)Marshal.SizeOf(typeof(PerformanceInformation)))) return 3;
        ulong pageBytes = info.PageSize.ToUInt64();
        ulong total = info.CommitTotal.ToUInt64();
        ulong limit = info.CommitLimit.ToUInt64();
        if (limit == 0 || total > limit || pageBytes == 0 || info.PhysicalAvailable.ToUInt64() > info.PhysicalTotal.ToUInt64()) return 4;
        const ulong MiB = 1024 * 1024;
        checked {
            ulong physical = info.PhysicalAvailable.ToUInt64() * pageBytes / MiB;
            ulong commit = (limit - total) * pageBytes / MiB;
            Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "{0} {1}", physical, commit));
        }
        return 0;
    }
}
