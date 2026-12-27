using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using Zhuguang;

// All fixtures and ZIPs are synthetic. No app discovery, network, game or user profile is required.
static partial class Tests
{
    private const string Loader = "BepInEx/core/BepInEx.Preloader.dll";
    private const string Mod = "BepInEx/plugins/Demo-Mod/Demo.dll";
    private const string Asset = "BepInEx/plugins/Demo-Mod/README.md";
    private const string Extra = "BepInEx/plugins/Extra-Mod/Personal.dll";
    private const string Config = "BepInEx/config/personal.cfg";
    private const string Translated = "中文内容与英文版大小不同";
    private static readonly Payload Base = Pack("Demo-Loader", "1", (Loader, "loader"));
    private static readonly Payload V1 = Pack("Demo-Mod", "1", (Mod, "v1"), (Asset, "doc"));
    private static readonly Payload V2 = Pack("Demo-Mod", "2", (Mod, "v2"), (Asset, "doc"));
    private static readonly Payload V3 = Pack("Demo-Mod", "3", (Mod, "v3"));
    private sealed record Payload(SyncPackage Package, byte[] Data)
    {
        public Payload File(int index, Func<SyncFile, SyncFile> change)
        {
            var files = Package.Files.ToArray();
            files[index] = change(files[index]);
            return this with { Package = Package with { Files = files } };
        }
    }
    private sealed class Progress(Action<SyncProgress> callback) : IProgress<SyncProgress>
    {
        public void Report(SyncProgress value) => callback(value);
    }

    private static string Hash(byte[] data) => Convert.ToHexStringLower(SHA256.HashData(data));
    private static string Hash(string s) => Hash(Encoding.UTF8.GetBytes(s));

    private static Payload Pack(string id, string version, params (string path, string text)[] members)
    {
        using var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, true))
        {
            foreach (var (path, text) in members)
            {
                var entry = zip.CreateEntry(path);
                using var output = entry.Open();
                output.Write(Encoding.UTF8.GetBytes(text));
            }
        }
        var bytes = stream.ToArray();
        SyncFile[] files = members.Select(m =>
            new SyncFile(m.path, Hash(m.text), Encoding.UTF8.GetByteCount(m.text), [])).ToArray();
        return new(new(id, version, Hash(bytes), bytes.Length, files), bytes);
    }

    private static Task<SyncResult> Sync(SyncEngine engine, Payload[] payloads, string? source = null,
        Func<Payload, Task<byte[]>>? download = null, Action<SyncProgress>? report = null, CancellationToken token = default)
    {
        return engine.SyncAsync(payloads.Select(p => p.Package).ToArray(), source, (pkg, _) =>
        {
            var payload = payloads.Single(p => p.Package.Id == pkg.Id);
            return download == null ? Task.FromResult(payload.Data) : download(payload);
        }, report == null ? null : new Progress(report), token);
    }

    private static string Read(string folder, string path) => File.ReadAllText(Path.Join(folder, path));
    private static void Save(string folder, string path, string value)
    {
        var full = Path.Join(folder, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, value);
    }
    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }
    private static async Task Fails(Func<Task> work, string? message = null)
    {
        try { await work(); }
        catch (InvalidOperationException ex) when (message == null || ex.Message.Contains(message)) { return; }
        throw new Exception("An unsafe operation unexpectedly succeeded: " + message);
    }

    private static async Task Main(string[] args)
    {
        if (args is ["--interrupt", var root] && File.Exists(Path.Join(root, "test-only.marker")))
        {
            var engine = new SyncEngine(root, () => false);
            await Sync(engine, [Base, V2], report: p =>
            {
                if (p.Total > 0 && p.Completed == p.Total) Environment.Exit(23);
            });
            throw new Exception("Interruption hook was not reached");
        }
        if (args.Length > 0) throw new ArgumentException("Unexpected arguments");

        (string name, Func<string, Task> test)[] cases =
        [
            ("blank install, incremental update, downgrade, offline rollback", Versions),
            ("read-only import, alternate folder, previous hash", Import),
            ("localized variants and protected removal", Localized),
            ("manual changes, duplicate DLLs and disabled files", Conflicts),
            ("malformed archive, path traversal, member hash and size", BadPackages),
            ("rejected manifest paths, game and server profiles", UnsafePaths),
            ("concurrency, cancellation, game starts, concurrent edits", Concurrency),
            ("rollback integrity, state damage and process interruption", Recovery),
            ("bounded history and preservation of edited backups", Retention),
            ("links in import, root, active tree and staging", Links),
        ];
        foreach (var (name, test) in cases)
        {
            var dir = Directory.CreateTempSubdirectory("zhuguang-fixture-");
            try
            {
                await test(dir.FullName);
                Console.WriteLine("PASS " + name);
            }
            finally { dir.Delete(true); }
        }
        Console.WriteLine($"PASS {cases.Length} fixture groups");
    }

    private static async Task Versions(string root)
    {
        var engine = new SyncEngine(Path.Join(root, "runtime"), () => false);
        Assert(engine.Current() == null, "expected fresh root");
        var first = await Sync(engine, [Base, V1]);
        Assert(!first.CanRollback && first.Changed == 3 && Read(first.ProfilePath, Loader) == "loader", "first install");
        await Fails(() => Task.FromResult(engine.Rollback()), "还没有");
        Save(first.ProfilePath, Config, "pins");
        Save(first.ProfilePath, Extra, "private");
        Directory.CreateDirectory(Path.Join(first.ProfilePath, "BepInEx/empty"));
        var same = await Sync(engine, [Base, V1], "ignored", _ => throw new Exception("unexpected download"));
        Assert(same.Changed == 0 && same.Preserved == 2 && same.ProfilePath == first.ProfilePath, "idempotence");
        var fetched = new List<string>();
        var progress = new List<SyncProgress>();
        var second = await Sync(engine, [Base, V2], download: p =>
        {
            fetched.Add(p.Package.Id);
            return Task.FromResult(p.Data);
        }, report: progress.Add);
        Assert(second is { Changed: 1, CanRollback: true, Preserved: 2 } && fetched.SequenceEqual(["Demo-Mod"])
            && progress.Any(p => p is { Completed: 0, Total: 1 }) && progress[^1] is { Completed: 1, Total: 1 },
            "incremental transfer");
        Assert(Read(first.ProfilePath, Mod) == "v1" && Read(second.ProfilePath, Mod) == "v2", "immutable source");
        Save(second.ProfilePath, Config, "new pins");
        Save(second.ProfilePath, Extra, "custom");
        var rollback = engine.Rollback();
        Assert(Read(rollback.ProfilePath, Mod) == "v1" && Read(rollback.ProfilePath, Config) == "new pins"
            && Read(rollback.ProfilePath, Extra) == "custom"
            && Directory.Exists(Path.Join(rollback.ProfilePath, "BepInEx/empty")), "rollback lost personal data");
        var upgrade = await Sync(engine, [Base, V3]);
        Assert(upgrade.Changed == 2 && !File.Exists(Path.Join(upgrade.ProfilePath, Asset)), "remove old member");
        var downgrade = await Sync(engine, [Base, V1]);
        Assert(downgrade.Changed == 2 && Read(downgrade.ProfilePath, Asset) == "doc", "downgrade");
        var removed = await Sync(engine, [Base]);
        Assert(removed.Changed == 2 && !File.Exists(Path.Join(removed.ProfilePath, Mod))
            && Read(removed.ProfilePath, Extra) == "custom", "remove package");
        File.Delete(Path.Join(removed.ProfilePath, Loader));
        var repaired = await Sync(engine, [Base]);
        Assert(repaired.Changed == 1 && Read(repaired.ProfilePath, Loader) == "loader", "repair missing member");
    }

    private static async Task Import(string root)
    {
        var engine = new SyncEngine(Path.Join(root, "runtime"), () => false);
        var source = Path.Join(root, "source");
        const string oldPath = "BepInEx/plugins/Demo-Mod/bin/Demo.dll";
        Save(source, oldPath, "v1");
        Save(source, Asset, "old doc");
        Save(source, Extra, "private");
        Save(source, Config, "layout");
        Save(source, "mods.yml", "untouched");
        Save(source, "BepInEx/plugins/Foo-Bar/Foo.dll.old", "disabled");
        Save(source, "BepInEx/plugins/Foo-Bar/README.md", "other");
        var known = V1.File(1, file => file with { Previous = [Hash("old doc")] });
        var result = await Sync(engine, [Base, known], source);
        Assert(Read(result.ProfilePath, Mod) == "v1" && !File.Exists(Path.Join(result.ProfilePath, oldPath))
            && Read(result.ProfilePath, Asset) == "doc" && Read(result.ProfilePath, Config) == "layout"
            && Read(result.ProfilePath, Extra) == "private"
            && Read(result.ProfilePath, "BepInEx/plugins/Foo-Bar/Foo.dll.old") == "disabled"
            && Read(result.ProfilePath, "BepInEx/plugins/Foo-Bar/README.md") == "other"
            && !File.Exists(Path.Join(result.ProfilePath, "mods.yml")), "unexpected import result");
        Assert(Read(source, oldPath) == "v1" && !File.Exists(Path.Join(source, Mod)) && Read(source, Asset) == "old doc"
            && Read(source, "mods.yml") == "untouched", "modified import source");
        Save(source, Config, "changed independently");
        await Sync(engine, [Base, known], source, _ => throw new Exception("unexpected download"));
        Assert(Read(result.ProfilePath, Config) == "layout", "reimported user data");
    }

    private static async Task Localized(string root)
    {
        var engine = new SyncEngine(Path.Join(root, "runtime"), () => false);
        var source = Path.Join(root, "source");
        Save(source, Mod, Translated);
        Save(source, Asset, "doc");
        Save(source, Mod + ".zh-original", "v1");
        var localized = V1.File(0, f => f with { Alternatives = [Hash(Translated)] });
        var result = await Sync(engine, [Base, localized], source, p =>
            p == Base ? Task.FromResult(p.Data) : throw new Exception("unnecessary download"));
        Assert(engine.Matches([Base.Package, localized.Package], default), "preflight rejected approved localization");
        Assert(!engine.Matches([Base.Package, localized.Package with { Version = "2" }], default), "preflight ignored version");
        Assert(Read(result.ProfilePath, Mod) == Translated && Read(result.ProfilePath, Mod + ".zh-original") == "v1",
            "overwrote translation");
        var incompatible = V2.File(0, f => f with { Previous = [Hash(Translated)] });
        await Fails(() => Sync(engine, [Base, incompatible]), "汉化");
        await Fails(() => Sync(engine, [Base]), "汉化");
        var compatible = V3.File(0, f => f with { Alternatives = [Hash(Translated)] });
        var updated = await Sync(engine, [Base, compatible]);
        Assert(Read(updated.ProfilePath, Mod) == Translated && Read(engine.Rollback().ProfilePath, Mod) == Translated,
            "translation was not preserved");
        var manual = new SyncEngine(Path.Join(root, "manual"), () => false);
        var vanilla = await Sync(manual, [Base, localized]);
        Save(vanilla.ProfilePath, Mod, Translated);
        await Fails(() => Sync(manual, [Base, incompatible]), "汉化");
        Assert(Read(vanilla.ProfilePath, Mod) == Translated, "overwrote a manually installed translation");
    }

    private static async Task Conflicts(string root)
    {
        var engine = new SyncEngine(Path.Join(root, "runtime"), () => false);
        var source = Path.Join(root, "source");
        Save(source, Mod, "unreviewed translation");
        await Fails(() => Sync(engine, [Base, V1], source), "冲突");
        Save(source, Mod, "v1");
        Save(source, Mod + ".old", "disabled");
        await Fails(() => Sync(engine, [Base, V1], source), "禁用");
        File.Delete(Path.Join(source, Mod + ".old"));
        Save(source, "BepInEx/plugins/Foo/DEMO.DLL", "v1");
        await Fails(() => Sync(engine, [Base, V1], source), "多个");
        Assert(engine.Current() == null && Read(source, Mod) == "v1", "partial conflicting import");
        var ok = await Sync(engine, [Base, V1]);
        Save(ok.ProfilePath, Mod, "user modification");
        await Fails(() => Sync(engine, [Base, V2]), "冲突");
        await Fails(() => Sync(engine, [Base]), "冲突");
        Assert(Read(ok.ProfilePath, Mod) == "user modification", "deleted a custom replacement");
    }
}
