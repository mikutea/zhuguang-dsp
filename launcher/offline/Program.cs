using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Zhuguang;

internal static class Tests
{
    private static void Require(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    private static string[] Snapshot(string root) => Directory.EnumerateFileSystemEntries(root, "*", SearchOption.AllDirectories)
        .Select(path => Path.GetRelativePath(root, path) + " " + File.GetLastWriteTimeUtc(path).Ticks + " "
            + (File.Exists(path) ? Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))) : "dir"))
        .Order(StringComparer.Ordinal).ToArray();

    private static string Status(JoinReport report, string key) => report.Rows.Single(r => r.Title == key).Status;

    private static async Task Main(string[] args)
    {
        var fixture = Directory.CreateTempSubdirectory("zhuguang-offline-");
        try
        {
            if (args is ["--feed", var source])
            {
                await NativeFeed.Check(source, fixture.FullName);
                return;
            }
            if (args.Length != 0) throw new ArgumentException();
            await Exercise(fixture.FullName);
            JoinDefaultsChecks.Run(Path.Join(fixture.FullName, "addresses"));
        }
        finally
        {
            if (fixture.Parent?.FullName == Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath()))
                && fixture.Name.StartsWith("zhuguang-offline-", StringComparison.Ordinal)) fixture.Delete(true);
        }
    }

    private static async Task Exercise(string root)
    {
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var server = new FixtureServer(signer);
        var trusted = Invite.Parse(server.Invitation);
        var digest = Convert.ToHexStringLower(SHA256.HashData(signer.ExportSubjectPublicKeyInfo()));
        Invite.CheckPublisher(trusted.PublicKey, digest);
        using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        try { Invite.CheckPublisher(other.ExportSubjectPublicKeyInfo(), digest); throw new Exception("accepted another site's key"); }
        catch (LauncherError) { }
        Console.WriteLine("PASS publisher pin accepts only the intended signing key");
        using var client = new HttpClient(server);
        var game = new TestGame { Kind = "missing" };
        var settings = new SettingsStore(root);
        var emitted = new List<View>();
        async Task<Coordinator> Open()
        {
            var coordinator = new Coordinator(root, null, client, game, emitted.Add);
            await coordinator.Handle(new("ready"));
            return coordinator;
        }
        var app = await Open();
        Task Send(string command) => app.Handle(new(command));

        async Task<JoinReport> Inspect()
        {
            var snapshot = Snapshot(root);
            var before = (server.Downloads, Device.Bindings, Device.Activations, game.Starts, game.Installs);
            var manifests = server.Manifests;
            var bound = app.State.Bound;
            await Send("preflight");
            var report = app.State.Preflight ?? throw new InvalidOperationException("Missing report");
            Require(report.Rows.Length == 6 && !app.State.Inspecting && !app.Busy, "inspection lifecycle");
            Require(report.Server == "room.example.invalid" && !report.Summary.Contains(report.Server)
                && !report.Summary.Contains("private") && !report.Summary.Contains("ZG1.")
                && !report.Summary.Contains(Invite.Parse(server.Invitation).Token)
                && !report.Summary.Contains(root) && report.Summary.StartsWith("逐光入服检查 · " + AppUpdates.VersionText + Environment.NewLine, StringComparison.Ordinal),
                "summary must only contain the version and outcome labels");
            Require(!JsonSerializer.Serialize(report).Contains("private"), "report leaked private text");
            await Send("launch"); // stale UI command while the modal is present
            Require(app.State.Preflight == report, "report accepted a launch");
            await Send("closePreflight");
            Require(server.Unexpected == 0 && server.Manifests == manifests + (bound ? 1 : 0), "unexpected service calls");
            Require(before == (server.Downloads, Device.Bindings, Device.Activations, game.Starts, game.Installs)
                && snapshot.SequenceEqual(Snapshot(root)) && app.State.Preflight == null, "inspection caused a write or mutation");
            return report;
        }

        Require(!app.State.AutoLaunch && app.State.AutoUpdate, "first run must require an explicit launch");
        Require(JsonSerializer.Deserialize<Preferences>("{\"Invitation\":\"test\"}") is { AutoLaunch: false, AutoUpdate: true },
            "missing preferences must not enable auto launch");
        var first = await Inspect();
        Require(app.State.Phase == "setup" && Status(first, "个人邀请") == "尚未绑定"
            && Status(first, "联机引导") == "尚未安装" && !Directory.EnumerateFileSystemEntries(root).Any(), "first-run inspection");
        game.Kind = "conflict";
        Require(Status(await Inspect(), "联机引导") == "需要核对", "bootstrap conflict");
        game.Kind = "unavailable";
        Require(Status(await Inspect(), "Steam 游戏") == "未能确认", "unavailable Steam");
        game.Kind = "ready";
        await app.Handle(new("setup", server.Invitation));
        Require(app.State.Phase == "ready" && app.State.DeviceBound && game.Starts == 0 && server.Downloads == 5, "setup");
        Require(settings.Read() is { AutoLaunch: false, AutoUpdate: true }, "sync only by default");
        var requests = server.Manifests;
        var reopened = await Open();
        for (int i = 0; i < 6; i++) await reopened.Tick();
        Require(reopened.State is { Phase: "ready", Seconds: 0, AutoLaunch: false } && game.Starts == 0
            && server.Manifests == requests, "cold start must wait for the player");
        await reopened.Handle(new("settings", AutoLaunch: true));
        reopened = await Open();
        Require(reopened.State is { Phase: "countdown", Seconds: 5, AutoLaunch: true }, "explicit opt-in must survive restart");
        await reopened.Handle(new("settings", AutoLaunch: false));
        Require(reopened.State is { Phase: "ready", Seconds: 0 } && !settings.Read()!.AutoLaunch, "opt-out must cancel countdown");
        Console.WriteLine("PASS default sync only / idle cold start / explicit auto launch and cancellation");
        var current = app.ActiveFolder()!;
        var config = Path.Join(current, "BepInEx", "config", "nebula.cfg");
        var ok = await Inspect();
        Require(ok.Rows.All(r => r.Level == "ok"), "expected clean fixture");
        var text = File.ReadAllText(config);
        File.WriteAllText(config, text.Replace("room.example.invalid", "private-host.invalid") + "\nPassword = private-value");
        Require(Status(await Inspect(), "房间地址") == "地址不同", "existing address");
        File.WriteAllText(config, text.Replace("RememberLastIP = true", "RememberLastIP = false"));
        Require(Status(await Inspect(), "房间地址") == "尚未预填", "disabled address");
        File.WriteAllText(config, text);
        Device.Mismatch = true;
        Require(Status(await Inspect(), "设备授权") == "未找到本机凭据" && !app.State.DeviceBound, "wrong device");
        Device.Mismatch = false;
        game.Kind = "busy";
        Require(Status(await Inspect(), "联机模组") == "暂未核对", "running");
        game.Kind = "ready";
        server.BadSignature = true;
        Require(Status(await Inspect(), "个人邀请") == "清单校验失败", "tampered signature");
        server.BadSignature = false;
        server.Busy = true;
        Require(Status(await Inspect(), "个人邀请") == "暂未验证", "503 is not a revocation");
        server.Busy = false;
        Console.WriteLine("PASS setup / bound / Steam / bootstrap / signed inventory / device / address / redaction / read-only");

        server.Offline = true;
        await Send("sync");
        Require(app.State is { Phase: "error", Retry: "sync", DeviceBound: false }
            && !app.State.NeedsInvite && app.State.Message.Contains("网络") && game.Starts == 0, "sync-only retry intent");
        var offline = await Inspect();
        Require(Status(offline, "个人邀请") == "暂未验证" && app.State.Retry == "sync", "offline diagnosis");
        server.Offline = false;
        await Send(app.State.Retry!);
        Require(game.Starts == 0, "sync-only retry launched");
        Require(app.State is { Phase: "ready", DeviceBound: true }, "retry: " + app.State.Phase + " " + app.State.Message);
        game.BlockStart = true;
        await Send("launch");
        Require(app.State is { Phase: "error", Retry: "launch" }, "launch retry intent");
        game.BlockStart = false;
        await Send(app.State.Retry!);
        Require(game.Starts == 1 && app.State.Phase == "running", "launch retry");
        await app.Tick();
        Console.WriteLine("PASS sync failure -> retry sync, zero starts / launch failure -> retry launch, one start");

        server.Rejected = true;
        var bindings = Device.Bindings;
        emitted.Clear();
        await Send("sync");
        Require(app.State.Phase == "error" && app.State.Message.Contains("邀请无效")
            && app.State.NeedsInvite && Device.Bindings == bindings && emitted.All(x => !x.DeviceBound), "401 retained verified label");
        Require(Status(await Inspect(), "个人邀请") == "邀请已失效" && !app.State.DeviceBound, "revoked inspection");
        server.Rejected = false;
        await Send("sync");
        app.Updates = new AppUpdates(root, new string('0', 64), game.Running);
        server.Rejected = true;
        await Send("checkUpdate");
        Require(!app.State.DeviceBound && app.State.NeedsInvite && app.State.Message.Contains("邀请无效"), "updater retained verified label");
        server.Rejected = false;
        app.Updates = null;
        await Send("sync");
        server.Version = 2;
        Require(Status(await Inspect(), "联机模组") == "需要同步", "outdated profile");
        server.RejectDownload = true;
        await Send("sync");
        Require(!app.State.DeviceBound && app.ActiveFolder() == current && app.State.Retry == "sync", "package refusal");
        server.RejectDownload = false;
        await Send("sync");
        Require(!app.State.NeedsInvite && app.State.DeviceBound && game.Starts == 1 && app.State.CanRollback, "recovery");
        Console.WriteLine("PASS no stale verification on manifest, package or launcher HTTP 401 / independent network failures");

        var active = app.ActiveFolder()!;
        var mod = Path.Join(active, FixtureServer.TestMod);
        var original = File.ReadAllBytes(mod);
        File.WriteAllText(mod, "private edit");
        Require(Status(await Inspect(), "联机模组") == "无法核对", "modified managed file");
        File.WriteAllBytes(mod, original);
        var previous = Path.Join(current, FixtureServer.TestMod);
        var saved = File.ReadAllBytes(previous);
        File.WriteAllText(previous, "broken backup");
        await Send("rollback");
        Require(app.State.Phase == "error" && app.ActiveFolder() == active && !settings.Read()!.Hold, "failed rollback");
        app = await Open();
        Require(app.State.Phase == "ready" && app.ActiveFolder() == active, "false rollback on restart");
        var index = Path.Join(root, "runtime", "active.json");
        var old = JsonNode.Parse(File.ReadAllText(index))!.AsObject();
        old.Remove("RolledBack");
        File.WriteAllText(index, old.ToJsonString());
        settings.Save(settings.Read()! with { Hold = true, AutoLaunch = true });
        app = await Open();
        Require(app.State.Phase == "ready" && app.State.Message.Contains("暂停"), "legacy unconfirmed hold");
        File.WriteAllBytes(previous, saved);
        await Send("rollback");
        Require(app.State.Phase == "rolledBack" && app.ActiveFolder() != active, "rollback");
        app = await Open();
        Require(app.State.Phase == "rolledBack" && Status(await Inspect(), "联机模组") == "需要同步", "committed rollback");
        await Send("sync");
        app = await Open();
        Require(app.State.Phase == "countdown" && !settings.Read()!.Hold, "post-rollback sync");
        Console.WriteLine("PASS damaged backup restart / 1.5 legacy hold / confirmed rollback survives restart / resync");

        await Inspect();
        for (int i = 0; i < 7; i++) await app.Tick();
        Require(app.State.Phase == "ready" && settings.Read()!.AutoLaunch && game.Starts == 1, "countdown resumed");
        app = await Open();
        server.WaitForCancel = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var inspect = Send("preflight");
        await server.WaitForCancel.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Require(app.Busy && app.State.Inspecting, "no pending check");
        await Send("closePreflight");
        await inspect.WaitAsync(TimeSpan.FromSeconds(5));
        Require(!app.Busy && !app.State.Inspecting && app.State.Preflight == null
            && app.State.Phase == "ready" && game.Starts == 1 && game.Installs == 0, "cancelled inspection");
        Console.WriteLine("PASS explicit and cancelled inspections suppress this countdown only");
    }
}
