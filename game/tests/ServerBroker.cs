using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Threading;

[assembly: InternalsVisibleTo("ServerChecks")]

internal static class AccessBroker
{
    internal static readonly Dictionary<string, string> Pending = new Dictionary<string, string>();
    internal static int Attempts, Beats, BeatThread;
    internal static readonly string Proof = "1700000000." + new string('C', 43) + "." + new string('D', 86);
    internal static bool Offline;

    internal static bool Authorize(string name, string password, out string certificate)
    {
        Interlocked.Increment(ref Attempts);
        certificate = null;
        if (Offline) throw new InvalidOperationException("fixture offline");
        lock (Pending)
        {
            if (password != Proof || !Pending.TryGetValue(name, out certificate)) return false;
            Pending.Remove(name);
            return true;
        }
    }

    internal static string Fingerprint(byte[] certificateBytes)
    {
        using (var hash = SHA256.Create())
            return Convert.ToBase64String(hash.ComputeHash(certificateBytes)).Replace('+','-').Replace('/','_').TrimEnd('=');
    }

    internal static void Heartbeat()
    {
        BeatThread = Thread.CurrentThread.ManagedThreadId;
        Interlocked.Increment(ref Beats);
    }
}
