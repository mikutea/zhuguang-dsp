namespace Zhuguang;

public sealed record SyncFile(string Path, string Sha256, long Size, string[] Previous, string[]? Alternatives = null);
public sealed record SyncPackage(string Id, string Version, string Sha256, long Size, SyncFile[] Files);
public sealed record SyncProgress(string Message, int Completed, int Total);
public sealed record SyncResult(string ProfilePath, int Changed, int Preserved, bool CanRollback, bool RolledBack = false)
{
    public const string EntryPath = "BepInEx/plugins/Zhuguang-Entry/ZhuguangEntry.dll";
    public bool HasEntry { get; init; }
}

/// <summary>Only the BepInEx subtree is replicated. The game and the source profile are never destinations.</summary>
public sealed class SyncEngine(string root, Func<bool> isGameRunning)
{
    private readonly ProfileStore store = Guard(() => new ProfileStore(root, isGameRunning));

    public Task<SyncResult> SyncAsync(SyncPackage[] packages, string? importProfile,
        Func<SyncPackage, CancellationToken, Task<byte[]>> download, IProgress<SyncProgress>? progress,
        CancellationToken cancellationToken) =>
        Task.Run(async () =>
        {
            try
            {
                return await store.SyncAsync(packages, importProfile, download, progress, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (Exception ex) when (StorageError(ex)) { throw Failed(ex); }
        }, cancellationToken);

    public SyncResult? Current() => Guard(store.Current);
    public bool Matches(SyncPackage[] packages, CancellationToken token) => Guard(() => store.Matches(packages, token));
    public SyncResult Rollback() => Guard(store.Rollback);

    private static T Guard<T>(Func<T> work)
    {
        try { return work(); }
        catch (Exception ex) when (StorageError(ex)) { throw Failed(ex); }
    }

    private static bool StorageError(Exception ex) => ex is IOException or InvalidDataException or ArgumentException
        or NotSupportedException or System.Text.Json.JsonException or UnauthorizedAccessException;
    private static InvalidOperationException Failed(Exception ex) =>
        new("无法安全读取或写入运行档。请检查文件是否损坏、被占用，或磁盘空间是否充足。", ex);
}
