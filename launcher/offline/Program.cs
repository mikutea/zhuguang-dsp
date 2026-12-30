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
            await AutoJoin(Path.Join(fixture.FullName, "player sites"));
            await LauncherUpdates(Path.Join(fixture.FullName, "launcher"));
            JoinDefaultsChecks.Run(Path.Join(fixture.FullName, "addresses"));
            PlayerNicknameChecks.Run();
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

        Require(app.State is { AutoJoin: true, CanAutoJoin: false, AutoUpdate: true }, "first run defaults");
        Require(JsonSerializer.Deserialize<Preferences>("{\"Invitation\":\"test\"}") is { LegacyStart: false, AutoJoin: true, AutoUpdate: true },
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
        Require(settings.Read() is { LegacyStart: false, AutoJoin: true, AutoUpdate: true } && app.State.CanAutoJoin, "sync only on first use");
        var requests = server.Manifests;
        var reopened = await Open();
        for (int i = 0; i < 6; i++) await reopened.Tick();
        Require(reopened.State.Phase == "ready" && game.Starts == 0
            && server.Manifests == requests, "cold start must wait for the player");
        var state = JsonSerializer.SerializeToElement(reopened.State, JsonSerializerOptions.Web);
        Require(!state.TryGetProperty("autoLaunch", out _) && !state.TryGetProperty("seconds", out _)
            && state.GetProperty("autoJoin").GetBoolean(), "retired launch fields in the WebView state");
        await reopened.Handle(new("launch"));
        Require(reopened.State is { Phase: "nickname", LaunchAfterNickname: true, Nickname: "" } && game.Starts == 0,
            "explicit launch must prompt for an ID");
        await reopened.Handle(new("launch"));
        await reopened.Handle(new("saveNickname", Nickname: "  "));
        Require(reopened.State is { Phase: "nickname", NicknameError.Length: > 0 } && game.Starts == 0, "no bypass");
        await reopened.Handle(new("cancel"));
        Require(reopened.State.Phase == "ready" && game.Starts == 0 && !File.ReadAllText(Path.Join(app.ActiveFolder()!, "BepInEx/config/nebula.cfg")).Contains("Nickname ="), "cancel name");
        Console.WriteLine("PASS first sync only / idle cold start / explicit launch and cancellation");
        var current = app.ActiveFolder()!;
        var config = Path.Join(current, "BepInEx", "config", "nebula.cfg");
        await Send("editNickname");
        Require(app.State is { Phase: "nickname", LaunchAfterNickname: false }, "manual edit");
        await app.Handle(new("saveNickname", Nickname: "  星河  "));
        Require(app.State is { Phase: "ready", Nickname: "星河" } && game.Starts == 0 && (await Open()).State.Nickname == "星河", "persist name only");
        await Send("editNickname");
        PlayerNickname.Write(current, "星河二号", "星河");
        await app.Handle(new("saveNickname", Nickname: "overwritten"));
        Require(app.State.NicknameError.Length > 0 && PlayerNickname.Read(current) == "星河二号", "external edit protected");
        await Send("cancel");
        await Send("editNickname");
        await app.Handle(new("saveNickname", Nickname: "星河三号"));
        Require(app.State.Nickname == "星河三号" && game.Starts == 0, "manual rename");
        Console.WriteLine("PASS nickname required on explicit launch, cancel, rename, concurrent edits and cold start");
        var ok = await Inspect();
        Require(ok.Rows.All(r => r.Level == "ok"), "expected clean fixture");
        Require(!JsonSerializer.Serialize(ok).Contains(JsonSerializer.Serialize("星河三号").Trim('"')), "nickname in shared report");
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
        settings.Save(settings.Read()! with { Hold = true, LegacyStart = true });
        app = await Open();
        Require(app.State.Phase == "ready" && app.State.Message.Contains("核对当前档案")
            && settings.Read() is { Hold: true, LegacyStart: false }, "legacy unconfirmed hold");
        File.WriteAllBytes(previous, saved);
        await Send("rollback");
        Require(app.State.Phase == "rolledBack" && app.ActiveFolder() != active, "rollback");
        app = await Open();
        Require(app.State.Phase == "rolledBack" && Status(await Inspect(), "联机模组") == "需要同步", "committed rollback");
        await Send("sync");
        app = await Open();
        Require(app.State.Phase == "ready" && !settings.Read()!.Hold, "post-rollback sync");
        Console.WriteLine("PASS damaged backup restart / 1.5 legacy hold / confirmed rollback survives restart / resync");

        await Inspect();
        for (int i = 0; i < 7; i++) await app.Tick();
        Require(app.State.Phase == "ready" && game.Starts == 1, "inspection must remain idle");
        app = await Open();
        server.WaitForCancel = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var inspect = Send("preflight");
        await server.WaitForCancel.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Require(app.Busy && app.State.Inspecting, "no pending check");
        await Send("closePreflight");
        await inspect.WaitAsync(TimeSpan.FromSeconds(5));
        Require(!app.Busy && !app.State.Inspecting && app.State.Preflight == null
            && app.State.Phase == "ready" && game.Starts == 1 && game.Installs == 0, "cancelled inspection");
        Console.WriteLine("PASS explicit and cancelled inspections never start the game");
    }

    private static async Task AutoJoin(string local)
    {
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var server = new FixtureServer(signer) { EntryVersion = "1.0.1" };
        using var client = new HttpClient(server);
        var game = new TestGame();
        var root = Invite.SiteFolder(local, Invite.TrustedOrigin);
        var settings = new SettingsStore(root);
        var other = new SettingsStore(Invite.SiteFolder(local, "https://other.example.invalid"));
        other.Save(new("other"));
        async Task<Coordinator> Open()
        {
            var coordinator = new Coordinator(root, null, client, game, _ => { });
            await coordinator.Handle(new("ready"));
            return coordinator;
        }
        var app = await Open();
        await app.Handle(new("setup", server.Invitation, AutoJoin: false));
        Require(app.State is { Phase: "ready", CanAutoJoin: true, AutoJoin: false } && game.Starts == 0, "setup join opt-out");
        app = await Open();
        Require(app.State is { Phase: "ready", AutoJoin: false, CanAutoJoin: true, DeviceBound: false }
            && other.Read() is { AutoJoin: true, LegacyStart: false }, "site preference on cold start before device validation");
        static Command Read(string json) => JsonSerializer.Deserialize<Command>(json, JsonSerializerOptions.Web)!;
        await app.Handle(Read("""{"action":"autoJoin"}"""));
        Require(!settings.Read()!.AutoJoin, "missing join choice changed the preference");
        try { _ = Read("""{"action":"autoJoin","autoJoin":"true"}"""); throw new Exception("non-boolean join choice"); }
        catch (JsonException) { }
        await app.Handle(Read("""{"action":"autoJoin","autoJoin":true}"""));
        Require(app.State is { Phase: "ready", AutoJoin: true } && game.Starts == 0, "join preference launched the game");
        await app.Handle(new("autoJoin", AutoJoin: false));
        await app.Handle(new("editNickname"));
        await app.Handle(new("saveNickname", Nickname: "测试玩家"));
        Require(settings.Read() is { AutoJoin: false, LegacyStart: false, AutoUpdate: true } && game.Starts == 0,
            "saving the join preference must not launch anything");
        Console.WriteLine("PASS auto-join setup, separate sites, old profile and JSON command");

        // An old shortcut may start the new build with the original encrypted
        // settings. The player already has a nickname and could launch immediately.
        var data = Path.Join(root, "player.dat");
        var original = JsonSerializer.SerializeToUtf8Bytes(new { Invitation = server.Invitation,
            AutoLaunch = true, AutoJoin = false, AutoUpdate = false, UpdateChannel = "beta" });
        File.WriteAllBytes(data, ProtectedData.Protect(original, [], DataProtectionScope.CurrentUser));
        var manifests = server.Manifests;
        app = await Open();
        for (int tick = 0; tick < 12; tick++) await app.Tick();
        Require(app.State is { Phase: "ready", Nickname: "测试玩家", AutoJoin: false, AutoUpdate: false, UpdateChannel: "beta" }
            && game.Starts == 0 && server.Manifests == manifests, "legacy start preference launched, synced or lost settings");
        var converted = JsonNode.Parse(ProtectedData.Unprotect(File.ReadAllBytes(data), [], DataProtectionScope.CurrentUser))!;
        Require(!converted["AutoLaunch"]!.GetValue<bool>() && converted["Invitation"]!.GetValue<string>() == server.Invitation
            && !converted["AutoJoin"]!.GetValue<bool>() && !converted["AutoUpdate"]!.GetValue<bool>()
            && converted["UpdateChannel"]!.GetValue<string>() == "beta", "legacy reader would still launch or lost preferences");
        var after = Snapshot(root);
        app = await Open();
        Require(after.SequenceEqual(Snapshot(root)) && game.Starts == 0, "repeated migration on ordinary reopen");
        Console.WriteLine("PASS legacy start opt-in retired once for old shortcuts, player settings preserved, zero unsolicited starts");

        async Task Launch(string? version, bool join)
        {
            server.EntryVersion = version;
            var starts = game.Starts;
            await app.Handle(new("launch"));
            var preloader = Path.Combine(app.ActiveFolder()!, "BepInEx", "core", "BepInEx.Preloader.dll");
            List<string> expected = ["-applaunch", "1366540", "--doorstop-enable", "true", "--doorstop-target", preloader];
            if (join) expected.Add("--zhuguang-auto-join");
            Require(app.State.Phase == "running" && game.Starts == starts + 1 && game.Arguments.SequenceEqual(expected)
                && app.State.Message.Contains("尝试自动入服") == join, "unexpected launch arguments for Entry " + version);
            await app.Tick();
        }
        await Launch("1.0.2", false); // Old profile opted out before receiving this update.
        await app.Handle(new("autoJoin", AutoJoin: true));
        app = await Open();
        for (int tick = 0; tick < 12; tick++) await app.Tick();
        Require(app.State is { Phase: "ready", AutoJoin: true, CanAutoJoin: true } && game.Starts == 1, "join opt-in started game");
        await Launch("1.0.2", true);
        await Launch("1.1.1", true);
        foreach (var old in new[] { "1.0.0", "1.0.1", "1.1.0", "unknown" }) await Launch(old, false);
        Device.Mismatch = true;
        await Launch("1.0.2", false);
        Device.Mismatch = false;
        await Launch(null, false);
        app = await Open();
        Require(app.State is { CanAutoJoin: false, AutoJoin: true, DeviceBound: false }, "ordinary profile offered auto-join");
        await app.Handle(new("autoJoin", AutoJoin: false));
        Require(settings.Read()!.AutoJoin, "ordinary profile accepted stale join command");
        await app.Handle(new("rollback"));
        Require(app.State is { Phase: "rolledBack", CanAutoJoin: true } && server.Unexpected == 0, "Entry rollback lost preference");
        Console.WriteLine("PASS exact Steam arguments, supported Entry versions, manual fallback, missing device, ordinary profile and rollback");
    }

    private static async Task LauncherUpdates(string root)
    {
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var server = new FixtureServer(signer);
        using var client = new HttpClient(server);
        var pin = SiteBinding.Fingerprint(signer.ExportSubjectPublicKeyInfo());
        var game = new TestGame();
        var settings = new SettingsStore(root);
        var stable = new FixtureServer.Offer("1.6.4");
        var beta = new FixtureServer.Offer("1.6.5", "1.6.4-beta.1", "beta");
        var checks = server.LauncherChecks;
        var downloads = server.LauncherDownloads;
        var windows = new List<bool>();
        async Task<Coordinator> Open(bool trial = false)
        {
            var coordinator = new Coordinator(root, null, client, game, _ => { })
                { Updates = new AppUpdates(root, pin, game.Running) { Trial = trial } };
            coordinator.LaunchedGameChanged += windows.Add;
            await coordinator.Handle(new("ready"));
            return coordinator;
        }
        var app = await Open();
        Task Send(string action) => app.Handle(new(action));
        Task Channel(string channel) => app.Handle(new("updateChannel", UpdateChannel: channel));

        Require(AppUpdates.Order("1.6.3") < AppUpdates.Order("1.6.4-beta.1")
            && AppUpdates.Order("1.6.4-beta.2") < AppUpdates.Order("1.6.4-beta.10")
            && AppUpdates.Order("1.6.4-beta.65534") < AppUpdates.Order("1.6.4"), "numeric beta ordering and final release");
        Require(JsonSerializer.Deserialize<Preferences>("""{"Invitation":"old","AutoLaunch":true,"AutoUpdate":false}""")
            is { UpdateChannel: "follow", LegacyStart: true, AutoJoin: true, AutoUpdate: false }, "legacy update preferences");
        await app.Handle(new("setup", server.Invitation));
        await Send("editNickname");
        await app.Handle(new("saveNickname", Nickname: "更新测试"));
        Require(settings.Read() is { UpdateChannel: "follow", AutoUpdate: true } && app.State.Nickname == "更新测试",
            "default update preferences");
        settings.Save(settings.Read()! with { LegacyStart = true });
        var beforeTrial = server.Manifests;
        app = await Open(trial: true);
        for (int tick = 0; tick < 8; tick++) await app.Tick();
        Require(app.State is { Phase: "ready", AutoJoin: true, AutoUpdate: true } && !settings.Read()!.LegacyStart &&
            game.Starts == 0 && windows.Count == 0 && server.Manifests == beforeTrial && checks.Count == 0,
            "activation reopened the game or started another update");
        Console.WriteLine("PASS update activation retires old start preference without a launch, sync or second update");
        server.Launcher = beta;
        game.Kind = "busy";
        app = await Open();
        await app.Tick();
        Require(app.State.Phase == "running" && checks.Count == 0, "checked while playing");
        game.Kind = "ready";
        var before = Snapshot(root);
        var manifests = server.Manifests;
        await app.Tick();
        await app.Tick();
        Require(windows.Count == 0, "externally started game changed window state");
        Require(app.State is { Phase: "ready", UpdateChannel: "follow", HostChannel: "beta" }
            && app.State.AvailableVersion == beta.DisplayVersion && !app.Busy && checks is ["follow"]
            && downloads.Count == 0 && before.SequenceEqual(Snapshot(root)), "exit must only check signed metadata once");
        await Send("launch");
        await Send("launch");
        await Send("sync");
        Require(app.State.Phase == "updateChoice" && app.State.AvailableVersion == beta.DisplayVersion
            && game.Starts == 0 && server.Manifests == manifests && downloads.Count == 0, "duplicate launch bypassed update choice");
        await Send("cancel");
        await Send("acceptUpdate");
        await Send("skipUpdate");
        Require(app.State.Phase == "ready" && game.Starts == 0 && server.Manifests == manifests
            && downloads.Count == 0, "closed choice must ignore stale commands");
        await Send("launch");
        server.Version++;
        await Send("skipUpdate");
        await Send("skipUpdate");
        Require(app.State is { Phase: "running", AvailableVersion: "" } && game.Starts == 1
            && server.Manifests == manifests + 1 && downloads.Count == 0 && settings.Read()!.AutoUpdate
            && File.ReadAllText(Path.Join(app.ActiveFolder()!, FixtureServer.TestMod)).EndsWith(" 2", StringComparison.Ordinal),
            "skip once must still sync changed mods and start exactly once");
        Console.WriteLine("PASS exit notification / repeated clicks / dismissal / skip once with signed mod sync");
        Require(windows.SequenceEqual(new[] { true }), "minimize once after a successful launch");

        server.HoldLauncher = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var count = checks.Count;
        var exit = app.Tick();
        Require(windows.SequenceEqual(new[] { true, false }), "restore before the exit update probe completes");
        var launch = Send("launch");
        await Send("launch");
        Require(!exit.IsCompleted && !launch.IsCompleted && checks.Count == count + 1 && game.Starts == 1,
            "launch did not share the pending exit check");
        server.HoldLauncher.SetResult();
        await Task.WhenAll(exit, launch).WaitAsync(TimeSpan.FromSeconds(5));
        server.HoldLauncher = null;
        Require(app.State.Phase == "updateChoice" && app.State.AvailableVersion == beta.DisplayVersion
            && app.State.HostChannel == "beta" && checks.Count == count + 1,
            $"late exit response: phase={app.State.Phase}, version={app.State.AvailableVersion}, " +
            $"host={app.State.HostChannel}, requests={checks.Count - count}, starts={game.Starts}");
        server.Launcher = stable;
        await Send("acceptUpdate");
        Require(app.State.Phase == "ready" && checks.Count == count + 2 && downloads.Count == 0
            && game.Starts == 1, "changed offer downloaded without renewed consent");
        server.Launcher = stable with { Legacy = true };
        await Send("launch");
        Require(app.State is { Phase: "updateChoice", HostChannel: "stable" } && app.State.AvailableVersion == stable.Version,
            "legacy signed offer should reset the host channel to stable");
        await Send("skipUpdate");
        Console.WriteLine("PASS in-flight exit check shared with launch / changed release refused / legacy signed offer");

        foreach (var invalid in new[]
        {
            stable with { Fault = FixtureServer.OfferFault.BadChannelSignature },
            stable with { Fault = FixtureServer.OfferFault.BadReleaseSignature },
            stable with { Fault = FixtureServer.OfferFault.Expired },
            stable with { Echo = "beta" },
            beta with { DefaultChannel = "stable" },
            beta with { DisplayVersion = "1.6.4-beta.01" },
            beta with { DisplayVersion = "1.6.3-beta.1" },
            stable with { Version = "1.6.2" },
            stable with { Version = AppUpdates.VersionText },
            stable with { Fault = FixtureServer.OfferFault.Offline }
        })
        {
            server.Launcher = invalid;
            count = checks.Count;
            manifests = server.Manifests;
            var starts = game.Starts;
            await app.Tick();
            Require(app.State is { Phase: "ready", AvailableVersion: "" } && checks.Count == count + 1
                && !app.State.Message.Contains("private"), "invalid exit notification: " + invalid);
            await Send("launch");
            Require(app.State.Phase == "running" && game.Starts == starts + 1 && server.Manifests == manifests + 1
                && checks.Count == count + 2 && downloads.Count == 0, "failed check must allow normal sync: " + invalid);
        }
        server.Launcher = new(AppUpdates.VersionText);
        await app.Tick();
        server.Launcher = stable;
        await Send("launch");
        Require(app.State.Phase == "updateChoice" && app.State.AvailableVersion == stable.Version,
            "launch missed a release published after exit");
        await Send("cancel");
        Console.WriteLine("PASS forged signatures / expiry / channel mismatch / downgrade / offline fallback / fresh launch check");

        await Channel("stable");
        await Channel("unsupported");
        server.Launcher = beta;
        app = await Open();
        Require(app.State is { UpdateChannel: "stable", AvailableVersion: "" } && checks[^1] == "stable"
            && downloads.Count == 0, "stable preference accepted beta on cold start");
        await Send("launch");
        Require(app.State.Phase == "running" && downloads.Count == 0, "stable preference prompted for beta");
        server.Launcher = stable;
        server.HoldLauncher = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var late = app.Tick();
        Require(!late.IsCompleted && !app.Busy, "background exit check blocked the settings");
        await app.Handle(new("updatePreference", AutoUpdate: false));
        server.HoldLauncher.SetResult();
        await late.WaitAsync(TimeSpan.FromSeconds(5));
        server.HoldLauncher = null;
        Require(app.State is { AutoUpdate: false, AvailableVersion: "" }, "late response restored a disabled offer");
        await Channel("beta");
        count = checks.Count;
        await Send("launch");
        await app.Tick();
        app = await Open();
        await Send("launch");
        Require(app.State is { AutoUpdate: false, UpdateChannel: "beta", Phase: "running", AvailableVersion: "" }
            && checks.Count == count && downloads.Count == 0, "disabled updates still checked on exit, reopen or launch");
        await app.Handle(new("updatePreference", AutoUpdate: true));
        server.Launcher = beta with { DefaultChannel = "stable" };
        await app.Tick();
        Require(app.State.HostChannel == "stable" && app.State.AvailableVersion == beta.DisplayVersion
            && checks[^1] == "beta" && downloads.Count == 0, "explicit beta preference ignored");
        await Send("launch");
        count = checks.Count;
        await Send("acceptUpdate");
        Require(checks.Count == count + 1 && checks[^1] == "beta" && downloads is ["beta"]
            && app.State.Phase == "ready" && app.Updates!.Pending == null, "accept must recheck, use same channel and reject bad ZIP");
        server.Launcher = stable;
        await Send("launch");
        Require(app.State.Phase == "updateChoice" && app.State.AvailableVersion == stable.Version && checks[^1] == "beta",
            "beta subscribers should still see a newer stable build");
        await Send("cancel");
        var installed = new FixtureServer.Offer("1.6.6", "1.6.5-beta.1", "beta");
        server.SeedSelection(root, app.Updates!, installed);
        await Channel("stable");
        app = await Open();
        await Send("launch");
        Require(app.State is { Phase: "running", AvailableVersion: "", UpdateChannel: "stable" }
            && app.Updates!.Installed()?.Release.Version == installed.DisplayVersion && downloads is ["beta"],
            "leaving beta attempted to downgrade the selected build");
        await Channel("follow");
        Require(settings.Read() is { UpdateChannel: "follow", AutoUpdate: true, LegacyStart: false }
            && server.Unexpected == 0 && game.Installs == 0, "channel round trip or unexpected service calls");
        Console.WriteLine("PASS channel preferences / opt out / explicit download with fresh verification / no downgrade leaving beta");
    }
}
