using System.Text.Json;
using static Zhuguang.ProfileFiles;

namespace Zhuguang;

// An immutable generation reference binds a directory to its managed-file receipt. The game can still
// write its own settings there. The only commit point is the same-directory rename of active.json.
internal sealed class ProfileStore(string rootDirectory, Func<bool> isGameRunning)
{
    private sealed record Generation(Guid Id, string Digest, string Snapshot);
    private sealed record Pointer(Generation Active, Generation? Previous, Generation? Retiring, bool RolledBack = false);
    private const string Index = "active.json";
    private const string State = ".zhuguang.json";
    private readonly string root = LocalRoot(rootDirectory);
    private string Location(Guid id) => Path.Join(root, $"profile-{id:N}");

    internal SyncResult? Current()
    {
        var state = ReadPointer();
        if (state is null) return null;
        return Result(state, ReadReceipt(state.Active), 0, 0);
    }

    // An imported or leftover DLL alone does not make this an Entry profile.
    private SyncResult Result(Pointer state, Receipt receipt, int changed, int preserved)
    {
        var path = Location(state.Active.Id);
        return new(path, changed, preserved, state.Previous != null, state.RolledBack)
        {
            HasEntry = receipt.Versions.Any(v => v?.StartsWith("Zhuguang-Entry@", StringComparison.Ordinal) == true)
                && receipt.Managed.Any(m => m.File.Path == SyncResult.EntryPath)
                && File.Exists(Path.Join(path, SyncResult.EntryPath))
        };
    }

    private static (SyncPlan Plan, byte[] Receipt) PlanSync(Tree tree, Receipt? receipt, SyncPackage[] packages)
    {
        var plan = new SyncPlan(tree, receipt, packages.SelectMany(p => p.Files).ToArray(), receipt == null);
        var versions = packages.Select(p => $"{p.Id}@{p.Version}").ToArray();
        return (plan, JsonSerializer.SerializeToUtf8Bytes(new Receipt(versions, plan.Managed.ToArray())));
    }

    // Reuse the actual delta / translation rules, without taking a writable lease,
    // recovering a pending operation, importing a profile or staging any files.
    internal bool Matches(SyncPackage[] packages, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        Packages.Validate(packages);
        var pointer = ReadPointer();
        if (pointer == null) return false;
        var receipt = ReadReceipt(pointer.Active);
        var tree = ReadTree(Location(pointer.Active.Id), token);
        var (plan, next) = PlanSync(tree, receipt, packages);
        token.ThrowIfCancellationRequested();
        return plan.Changed == 0 && Same(Hash(next), pointer.Active.Digest) && pointer == ReadPointer();
    }

    internal async Task<SyncResult> SyncAsync(SyncPackage[] packages, string? importProfile,
        Func<SyncPackage, CancellationToken, Task<byte[]>> download, IProgress<SyncProgress>? progress,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        Packages.Validate(packages);
        CheckGame();
        if (!File.Exists(Path.Join(root, Index)) && !string.IsNullOrWhiteSpace(importProfile))
            CheckImport(LocalRoot(importProfile), root);

        using var lease = Lock();
        var pointer = ReadPointer();
        Recover(pointer);
        var receipt = pointer == null ? null : ReadReceipt(pointer.Active);
        var source = pointer == null
            ? string.IsNullOrWhiteSpace(importProfile) ? null : LocalRoot(importProfile)
            : Location(pointer.Active.Id);
        if (pointer == null && source != null) CheckImport(source, root);
        progress?.Report(new("正在校验本地模组", 0, 0));
        var tree = ReadTree(source, token);
        var (plan, next) = PlanSync(tree, receipt, packages);
        if (pointer != null && plan.Changed == 0 && Same(Hash(next), pointer.Active.Digest))
        {
            progress?.Report(new("模组已是所需版本", 0, 0));
            token.ThrowIfCancellationRequested();
            CheckGame();
            return Result(pointer, receipt!, 0, plan.Preserved);
        }

        var downloads = packages.Where(p => p.Files.Any(f => plan.Needed.Contains(f.Path))).ToArray();
        using var stage = new Stage(this, pointer, tree, plan, next);
        stage.Prepare(source, plan, token);
        int completed = 0;
        foreach (var package in downloads)
        {
            token.ThrowIfCancellationRequested();
            CheckGame();
            progress?.Report(new($"正在下载 {package.Id}", completed, downloads.Length));
            var bytes = await download(package, token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            Packages.Extract(package, bytes, stage.Folder, plan.Needed, token);
            progress?.Report(new($"已校验 {package.Id}", ++completed, downloads.Length));
        }
        progress?.Report(new("正在核对运行档", completed, downloads.Length));
        return Commit(stage, pointer, source, tree, plan, token);
    }

    internal SyncResult Rollback()
    {
        CheckGame();
        using var lease = Lock();
        var pointer = ReadPointer();
        if (pointer?.Previous == null) throw new InvalidOperationException("还没有可回退的运行档。");
        Recover(pointer);
        var source = Location(pointer.Active.Id);
        var backup = Location(pointer.Previous.Id);
        var current = ReadReceipt(pointer.Active);
        var previous = ReadReceipt(pointer.Previous);
        var tree = ReadTree(source, default);
        var saved = ReadTree(backup, default);
        foreach (var m in previous.Managed)
            if (saved.Files.GetValueOrDefault(m.File.Path) != m.File)
                throw new InvalidOperationException($"上一版的「{m.File.Path}」已变化，不能安全回退。");

        // Keep settings and personal files as they are NOW, not as they were at the last update.
        var desired = previous.Managed.Select(m =>
            new SyncFile(m.File.Path, m.File.Sha256, m.File.Size, [], m.Alternatives)).ToArray();
        var localized = previous.Managed.Where(m => m.Localized).Select(m => m.File.Path).ToHashSet(Names);
        var plan = new SyncPlan(tree, current, desired, false, localized);
        var next = JsonSerializer.SerializeToUtf8Bytes(new Receipt(previous.Versions, plan.Managed.ToArray()));
        using var stage = new Stage(this, pointer, tree, plan, next, rollback: true);
        stage.Prepare(source, plan, default);
        foreach (var path in plan.Needed) Copy(backup, stage.Folder, saved.Files[path], path);
        return Commit(stage, pointer, source, tree, plan, default);
    }

    private SyncResult Commit(Stage stage, Pointer? pointer, string? source, Tree tree, SyncPlan plan,
        CancellationToken token)
    {
        if (!stage.Expected.Matches(ReadTree(stage.Folder, token)) || ReadPointer(stage.Pending) != stage.Next)
            throw new InvalidOperationException("运行档复核失败，未切换版本。");
        var receipt = ReadReceipt(stage.Next.Active);
        if (!tree.Matches(ReadTree(source, token)) || ReadPointer() != pointer)
            throw new InvalidOperationException("同步时档案发生变化，已停止更新。请关闭其他修改程序后重试。");
        CheckGame();
        token.ThrowIfCancellationRequested();
        File.Move(Path.Join(root, stage.Pending), Path.Join(root, Index), true);
        stage.Published = true;
        TryRetire(stage.Next.Retiring);
        return Result(stage.Next, receipt, plan.Changed, plan.Preserved);
    }

    private void CheckGame()
    {
        if (isGameRunning()) throw new InvalidOperationException("戴森球计划正在运行。请先退出游戏再同步或回退。");
    }

    private FileStream Lock()
    {
        var path = Path.Join(root, ".sync.lock");
        CheckPath(path);
        if (File.Exists(Path.Join(root, "DSPGAME.exe")) || Directory.Exists(Path.Join(root, "BepInEx")))
            throw new InvalidOperationException("启动器需要独立的运行档目录。");
        Directory.CreateDirectory(root);
        try { return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException ex) { throw new InvalidOperationException("运行档正在同步或被占用，请稍后再试。", ex); }
    }

    private Pointer? ReadPointer(string file = Index)
    {
        var path = Path.Join(root, file);
        CheckPath(path);
        if (!File.Exists(path)) return null;
        var state = JsonSerializer.Deserialize<Pointer>(Read(path, 4096));
        if (state?.Active == null || !Valid(state.Active)
            || state.Previous != null && (!Valid(state.Previous) || state.Previous.Id == state.Active.Id)
            || state.Retiring != null && (!Valid(state.Retiring)
                || state.Retiring.Id == state.Active.Id || state.Retiring.Id == state.Previous?.Id))
            throw BadState();
        return state;

        static bool Valid(Generation value) => value.Id != Guid.Empty && Digest(value.Digest) && Digest(value.Snapshot);
    }

    private Receipt ReadReceipt(Generation generation)
    {
        var folder = Location(generation.Id);
        var state = Path.Join(folder, State);
        CheckPath(state);
        CheckPath(Path.GetFullPath(Path.Join(folder, Preloader)));
        if (!Directory.Exists(Path.Join(folder, "BepInEx"))) throw BadState();
        var bytes = Read(state, 16 << 20);
        if (!Same(generation.Digest, Hash(bytes))) throw BadState();
        var receipt = JsonSerializer.Deserialize<Receipt>(bytes);
        if (receipt?.Versions == null || receipt.Managed is not { Length: > 0 }) throw BadState();
        var paths = new HashSet<string>(Names);
        foreach (var m in receipt.Managed)
        {
            if (m?.File == null || !Digest(m.File.Sha256) || m.File.Size < 0
                || m.Alternatives == null || !m.Alternatives.All(Digest) || !paths.Add(m.File.Path)) throw BadState();
            ManagedPath(m.File.Path);
        }
        if (!paths.Contains(Preloader)) throw BadState();
        return receipt;
    }

    private static InvalidOperationException BadState() =>
        new("运行档记录不完整或已被修改，不能安全切换。原档案已保留。");

    private static byte[] Read(string path, int limit)
    {
        using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        if (input.Length is <= 0 || input.Length > limit) throw BadState();
        var bytes = new byte[input.Length];
        input.ReadExactly(bytes);
        return bytes;
    }

    private static void Write(string directory, string file, byte[] bytes)
    {
        using var stream = NewFile(directory, file);
        stream.Write(bytes);
        stream.Flush(true);
    }

    // Only clean a generation recorded by the launcher, with its exact receipt, unmodified snapshot,
    // no foreign siblings and no links. Incomplete or edited copies stay on disk for manual recovery.
    private bool TryRetire(Generation? generation)
    {
        if (generation == null) return false;
        try
        {
            var folder = Location(generation.Id);
            if (!Directory.Exists(folder)) return false;
            _ = ReadReceipt(generation);
            if (Directory.EnumerateFileSystemEntries(folder).Any(p => Path.GetFileName(p) is not (State or "BepInEx"))
                || ReadTree(folder, default).Fingerprint() != generation.Snapshot) return false;
            Directory.Delete(folder, true);
            return true;
        }
        catch (Exception ex) when (CleanupError(ex)) { return false; }
    }

    private static bool CleanupError(Exception error) => error is InvalidOperationException or IOException
        or UnauthorizedAccessException or ArgumentException or JsonException or NotSupportedException;

    private void Recover(Pointer? pointer)
    {
        TryRetire(pointer?.Retiring);
        foreach (var path in Directory.EnumerateFiles(root, ".pending-*"))
        {
            var name = Path.GetFileName(path);
            if (!Guid.TryParseExact(name[".pending-".Length..], "N", out var id)
                || id == pointer?.Active.Id || id == pointer?.Previous?.Id) continue;
            try
            {
                var pending = ReadPointer(name);
                if (pending?.Active.Id == id && pending.Previous?.Id == pointer?.Active.Id && TryRetire(pending.Active))
                    File.Delete(path);
            }
            catch (Exception ex) when (CleanupError(ex)) { }
        }
    }

    private sealed class Stage : IDisposable
    {
        private readonly ProfileStore store;
        private readonly byte[] receipt;
        internal Tree Expected { get; }
        internal Pointer Next { get; }
        internal string Folder => store.Location(Next.Active.Id);
        internal string Pending => $".pending-{Next.Active.Id:N}";
        internal bool Published { get; set; }
        private bool created;
        private bool journaled;

        internal Stage(ProfileStore store, Pointer? current, Tree tree, SyncPlan plan, byte[] receipt, bool rollback = false)
        {
            this.store = store;
            this.receipt = receipt;
            Expected = tree.WithFiles(plan.Output);
            var active = new Generation(Guid.NewGuid(), Hash(receipt), Expected.Fingerprint());
            var previous = current == null ? null : current.Active with { Snapshot = tree.Fingerprint() };
            Next = new(active, previous, current?.Previous, rollback);
        }

        internal void Prepare(string? source, SyncPlan plan, CancellationToken token)
        {
            CheckPath(Folder);
            if (Directory.Exists(Folder)) throw BadState();
            Directory.CreateDirectory(Path.Join(Folder, "BepInEx"));
            created = true;
            Write(Folder, State, receipt);
            Write(store.root, Pending, JsonSerializer.SerializeToUtf8Bytes(Next));
            journaled = true;
            foreach (var relative in Expected.Directories)
            {
                var path = Path.GetFullPath(Path.Join(Folder, relative));
                CheckPath(path);
                Directory.CreateDirectory(path);
            }
            foreach (var (to, from) in plan.CopyFrom)
            {
                token.ThrowIfCancellationRequested();
                Copy(source!, Folder, from, to);
            }
        }

        public void Dispose()
        {
            // A power loss can leave an unpublished folder. It is never considered active, even on first run.
            if (Published || !created) return;
            try
            {
                CheckPath(Folder);
                if (Directory.Exists(Folder)) Directory.Delete(Folder, true);
                if (journaled) File.Delete(Path.Join(store.root, Pending));
            }
            catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException) { }
        }
    }
}
