using System.Diagnostics;

namespace Zhuguang;

// Share the original launcher mutex with the site client. Hand it off only to a verified
// executable, with a fresh per-start ticket and an acknowledgement from the visible form.
internal sealed class LanTransfer(string instance = @"Local\ZhuguangLauncher-63C17573-B588-4BD4-A2F2-175FBE6B9457") : IDisposable
{
    private readonly Mutex mutex = new(false, instance);
    private bool owner;
    private string Ticket(Guid id) => instance + "-lan-" + id.ToString("N");

    internal bool Enter(bool child)
    {
        try { owner = mutex.WaitOne(child ? 7000 : 0); }
        catch (AbandonedMutexException) { owner = true; }
        return owner;
    }

    internal void Ready(Guid id)
    {
        using var ready = EventWaitHandle.OpenExisting(Ticket(id));
        using var committed = EventWaitHandle.OpenExisting(Ticket(id) + "-saved");
        ready.Set();
        committed.WaitOne(7000);
    }

    internal bool Start(Func<Guid, Process> start, Action approve)
    {
        var id = Guid.NewGuid();
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, Ticket(id));
        using var committed = new EventWaitHandle(false, EventResetMode.ManualReset, Ticket(id) + "-saved");
        using var process = start(id);
        mutex.ReleaseMutex();
        owner = false;
        try
        {
            var clock = Stopwatch.StartNew();
            while (clock.Elapsed < TimeSpan.FromSeconds(30))
            {
                if (ready.WaitOne(100))
                {
                    try { approve(); }
                    catch { /* The original entry remains available if selection cannot be persisted. */ }
                    finally { committed.Set(); }
                    return true;
                }
                if (process.HasExited) break;
            }
            // Never interrupt a slow process or race a third launcher for the Steam installation.
            return !process.HasExited || !Enter(false);
        }
        catch { return !owner; }
    }

    public void Dispose()
    {
        if (owner) mutex.ReleaseMutex();
        mutex.Dispose();
    }
}
