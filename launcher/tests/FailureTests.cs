using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using Zhuguang;

static partial class Tests
{
    private static async Task BadPackages(string root)
    {
        var engine = new SyncEngine(root, () => false);
        var original = await Sync(engine, [Base, V1]);
        // Give a malformed ZIP a valid outer digest, just as if the distributor had made a packaging error.
        static Payload Repack(Payload payload)
        {
            return payload with { Package = V2.Package with { Sha256 = Hash(payload.Data), Size = payload.Data.Length } };
        }
        static Payload SymlinkPayload()
        {
            using var buffer = new MemoryStream();
            buffer.Write(V2.Data);
            buffer.Position = 0;
            using (var zip = new ZipArchive(buffer, ZipArchiveMode.Update, true))
                zip.Entries[0].ExternalAttributes = unchecked((int)0xa1ff0000);
            return Repack(V2 with { Data = buffer.ToArray() });
        }
        Payload[] invalid =
        [
            V2 with { Data = [.. V2.Data[..^1]] },
            V2 with { Package = V2.Package with { Sha256 = Hash("wrong") } },
            V2.File(0, f => f with { Sha256 = Hash("invalid") }),
            V2.File(0, f => f with { Size = f.Size + 1 }),
            Repack(Pack("broken", "1", (Mod, "v2"), (Asset, "xxx"))), // bad unchanged resource
            Repack(Pack("broken", "1", (Mod, "v2"), (Mod, "v2"))),
            Repack(Pack("broken", "1", (Mod, "v2"), ("../escape.dll", "doc"))),
            Repack(Pack("broken", "1", (Mod, "v2"), (Asset, "doc"), ("extra.dll", "extra"))),
            Repack(Pack("broken", "1", (Mod, "v2"))),
            Repack(V2 with { Data = [0, 1, 2] }),
            SymlinkPayload(),
        ];
        foreach (var bad in invalid)
        {
            await Fails(() => Sync(engine, [Base, bad]));
            Assert(engine.Current()!.ProfilePath == original.ProfilePath && Read(original.ProfilePath, Mod) == "v1"
                && Directory.EnumerateDirectories(root, "profile-*").Count() == 1, "published corrupted package");
        }
    }

    private static async Task UnsafePaths(string root)
    {
        var runtime = Path.Join(root, "runtime");
        var engine = new SyncEngine(runtime, () => false);
        string[] blocked =
        [
            "BepInEx/plugins/A/../../outside.dll", "BepInEx/plugins/A/NUL.dll", "BepInEx/plugins/A/file:stream.dll",
            "BepInEx/plugins/A/dir. /ok.dll", "BepInEx/plugins/A/COM1.dll", "BepInEx/plugins/A/.old/ok.dll",
            "BepInEx/plugins/A/evil.exe", "BepInEx/plugins/A/evil.ps1", "BepInEx/plugins/A/personal.cfg",
            "BepInEx/plugins/A/DysonControlBridge.dll", "BepInEx/plugins/dyson-control/custom.dll",
            "BepInEx/config/personal.json", "BepInEx/plugins/A/save.dsv", "BepInEx/plugins/A/evil.dll.old",
            "winhttp.dll", "BepInEx/plugins/A/symlink\\file.dll", "/BepInEx/plugins/A/plugin.dll",
            "C:/BepInEx/plugins/A/evil.dll", "BepInEx/plugins/A/aux.xml"
        ];
        foreach (var path in blocked)
            await Fails(() => Sync(engine, [Base, V1.File(0, f => f with { Path = path })],
                download: _ => throw new Exception("downloaded a blocked package")));
        await Fails(() => Sync(engine, [V1]), "预加载器");
        await Fails(() => Sync(engine, [Base, V1, Pack("Another-Plugin", "1", ("BepInEx/plugins/Other/DEMO.dll", "dup"))]),
            "重复");
        var source = Path.Join(root, "source");
        Directory.CreateDirectory(Path.Join(source, "BepInEx"));
        foreach (var marker in new[] { "DSPGAME.exe", "save.dsv", "map.server", "map.moddsv",
            "BepInEx/plugins/archive/map.dsv", "BepInEx/plugins/DysonControlBridge.dll" })
        {
            Save(source, marker, "fixture");
            await Fails(() => Sync(engine, [Base], source));
            Assert(Read(source, marker) == "fixture", "changed rejected source");
            File.Delete(Path.Join(source, marker));
        }
        var nested = new SyncEngine(Path.Join(source, "runtime"), () => false);
        await Fails(() => Sync(nested, [Base], source));
        Assert(!Directory.Exists(Path.Join(source, "runtime")), "wrote to import directory");
        var resources = Pack("Other-Mod", "1",
            ("BepInEx/plugins/Foo-Bar/commonapi", "1"), ("BepInEx/plugins/Baz-Mod/nebulabundle", "2"),
            ("BepInEx/plugins/Baz-Mod/LICENSE", "3"), ("BepInEx/patchers/Mod/Example.dll.mdb", "4"),
            ("BepInEx/core/Mono.LICENSE", "5"));
        var ok = await Sync(engine, [Base, resources]);
        Assert(ok.Changed == 6, "asset validation too strict");
    }

    private static async Task Concurrency(string root)
    {
        bool running = false;
        var engine = new SyncEngine(root, () => running);
        var original = await Sync(engine, [Base, V1]);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancel = new CancellationTokenSource();
        var syncing = Sync(engine, [Base, V2], download: async p =>
        {
            entered.SetResult();
            await resume.Task.WaitAsync(TimeSpan.FromSeconds(15));
            return p.Data;
        }, token: cancel.Token);
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        try
        {
            var other = new SyncEngine(root, () => false);
            await Fails(() => Sync(other, [Base, V3]), "占用");
            await Fails(() => Task.FromResult(other.Rollback()), "占用");
            Assert(other.Current()!.ProfilePath == original.ProfilePath, "exposed half-built profile");
        }
        finally { cancel.Cancel(); resume.SetResult(); }
        try { await syncing; throw new Exception("ignored cancellation"); }
        catch (OperationCanceledException) { }

        await Fails(() => Sync(engine, [Base, V2], download: p =>
        {
            running = true;
            return Task.FromResult(p.Data);
        }), "正在运行");
        await Fails(() => Sync(engine, [Base, V1]), "正在运行");
        await Fails(() => Task.FromResult(engine.Rollback()), "正在运行");
        running = false;
        await Fails(() => Sync(engine, [Base, V2], download: p =>
        {
            Save(original.ProfilePath, Config, "player edited during update");
            return Task.FromResult(p.Data);
        }), "发生变化");
        await Fails(() => Sync(engine, [Base, V2], download: _ => throw new IOException("fixture disk error")));
        Assert(engine.Current()!.ProfilePath == original.ProfilePath
            && Read(original.ProfilePath, Config) == "player edited during update", "failed sync changed active tree");
        var ok = await Sync(engine, [Base, V2]);
        Assert(Read(ok.ProfilePath, Config) == "player edited during update", "failed sync held lock or lost changes");
    }

    private static async Task Recovery(string root)
    {
        var engine = new SyncEngine(root, () => false);
        var first = await Sync(engine, [Base, V1]);
        Save(root, "test-only.marker", "fixture");
        var info = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true };
        if (string.Equals(Path.GetFileNameWithoutExtension(info.FileName), "dotnet", StringComparison.OrdinalIgnoreCase))
            info.ArgumentList.Add(Assembly.GetExecutingAssembly().Location);
        info.ArgumentList.Add("--interrupt");
        info.ArgumentList.Add(root);
        using var process = Process.Start(info)!;
        await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));
        Assert(process.ExitCode == 23, "interruption fixture did not exit during staging");
        var restarted = new SyncEngine(root, () => false);
        Assert(restarted.Current()!.ProfilePath == first.ProfilePath && Read(first.ProfilePath, Mod) == "v1",
            "interrupted update promoted unfinished files");
        var current = await Sync(restarted, [Base, V2]);
        Assert(Directory.EnumerateDirectories(root, "profile-*").Count() == 2
            && !Directory.EnumerateFiles(root, ".pending-*").Any(), "interrupted generation leaked");
        Save(first.ProfilePath, Mod, "tampered backup");
        await Fails(() => Task.FromResult(restarted.Rollback()), "上一版");
        Assert(engine.Current()!.ProfilePath == current.ProfilePath, "rollback trusted corrupt backup");
        Save(current.ProfilePath, ".zhuguang.json", "{}");
        await Fails(() => Sync(restarted, [Base, V3]), "记录");
        Assert(Read(current.ProfilePath, Mod) == "v2", "damaged receipt allowed update");
    }

    private static async Task Retention(string root)
    {
        var engine = new SyncEngine(root, () => false);
        var first = await Sync(engine, [Base, V1]);
        Save(first.ProfilePath, Config, "copied into successor");
        var second = await Sync(engine, [Base, V2]);
        Save(second.ProfilePath, Config, "latest setting");
        var third = await Sync(engine, [Base, V3]);
        Assert(Directory.EnumerateDirectories(root, "profile-*").Count() == 2 && !Directory.Exists(first.ProfilePath)
            && Read(third.ProfilePath, Config) == "latest setting", "did not rotate untouched backup");
        Save(second.ProfilePath, Config, "manually edited the old copy");
        var rollback = engine.Rollback();
        Assert(Read(rollback.ProfilePath, Config) == "latest setting"
            && Read(second.ProfilePath, Config) == "manually edited the old copy", "lost an unsynced backup edit");
        Save(third.ProfilePath, "unknown.txt", "foreign");
        await Sync(engine, [Base, V1]);
        Assert(Read(third.ProfilePath, "unknown.txt") == "foreign", "deleted a foreign file");
        Directory.CreateSymbolicLink(Path.Join(rollback.ProfilePath, "BepInEx/extra"), third.ProfilePath);
        await Sync(engine, [Base, V3]);
        Assert(Directory.Exists(rollback.ProfilePath) && Read(third.ProfilePath, "unknown.txt") == "foreign",
            "retired a linked generation");
    }

    private static async Task Links(string root)
    {
        var elsewhere = Path.Join(root, "protected");
        Save(elsewhere, "file.txt", "never change me");
        var source = Path.Join(root, "source");
        var plugins = Path.Join(source, "BepInEx/plugins");
        Directory.CreateDirectory(plugins);
        var link = Path.Join(plugins, "linked");
        Directory.CreateSymbolicLink(link, elsewhere);
        var runtime = Path.Join(root, "runtime");
        var engine = new SyncEngine(runtime, () => false);
        await Fails(() => Sync(engine, [Base, V1], source), "链接");
        await Fails(() => Task.FromResult(new SyncEngine(Path.Join(link, "runtime"), () => false)), "链接");
        var original = await Sync(engine, [Base, V1]);
        var activeLink = Path.Join(original.ProfilePath, "BepInEx/linked");
        File.CreateSymbolicLink(activeLink, Path.Join(elsewhere, "file.txt"));
        await Fails(() => Sync(engine, [Base, V2]), "链接");
        File.Delete(activeLink);
        await Fails(() => Sync(engine, [Base, V2], download: p =>
        {
            var staging = Directory.EnumerateDirectories(runtime, "profile-*").Single(d => d != original.ProfilePath);
            Directory.CreateSymbolicLink(Path.Join(staging, "BepInEx/link"), elsewhere);
            return Task.FromResult(p.Data);
        }), "链接");
        Assert(Read(elsewhere, "file.txt") == "never change me" && !Directory.Exists(Path.Join(elsewhere, "runtime")),
            "followed link");
    }
}
