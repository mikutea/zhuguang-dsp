using System.Collections.Concurrent;

namespace Zhuguang;

internal sealed record Command(string Action, string? Invite = null, bool ImportProfile = false,
    bool AutoUpdate = true, string? Nickname = null, string? UpdateChannel = null, bool? AutoJoin = null);
internal sealed record Item(string Id, string Version, bool Changed);
internal sealed record View
{
    public string Type => "state";
    public string Site => new Uri(Invite.TrustedOrigin).Authority;
    public string Phase { get; init; } = "setup";
    public bool Bound { get; init; }
    public bool DeviceBound { get; init; }
    public bool NeedsInvite { get; init; }
    public string? Retry { get; init; }
    public bool Inspecting { get; init; }
    public JoinReport? Preflight { get; init; }
    public GameStatus? Installation { get; init; }
    public string Profile { get; init; } = "";
    public string Nickname { get; init; } = "";
    public bool LaunchAfterNickname { get; init; }
    public string NicknameError { get; init; } = "";
    public bool AutoJoin { get; init; } = true;
    public bool CanAutoJoin { get; init; }
    public bool HasProfile { get; init; }
    public bool CanRollback { get; init; }
    public string Message { get; init; } = "";
    public int Completed { get; init; }
    public int Total { get; init; }
    public int Changed { get; init; }
    public string Game { get; init; } = "";
    public Item[] Mods { get; init; } = [];
    public bool AutoUpdate { get; init; } = true;
    public string AvailableVersion { get; init; } = "";
    public string UpdateChannel { get; init; } = "follow";
    public string HostChannel { get; init; } = "";
    public string Version => AppUpdates.VersionText;
}

internal sealed class Coordinator(string root, string? profile, HttpClient http, IGame game, Action<View> publish)
{
    // Keep UI callbacks on their dispatcher. With no dispatcher, report inline
    // so a queued thread-pool progress event cannot replace a completed state.
    private sealed class UiProgress<T>(Action<T> report) : IProgress<T>
    {
        private readonly SynchronizationContext? ui = SynchronizationContext.Current;
        public void Report(T value)
        {
            if (ui == null) report(value);
            else ui.Post(_ => report(value), null);
        }
    }

    private readonly SyncEngine engine = new(Path.Join(root, "runtime"), game.Running);
    private readonly SettingsStore store = new(root);
    private Preferences? prefs;
    private CancellationTokenSource? operation;
    private bool initialized, rollbackConfirmed, launchedHere;
    internal event Action<bool>? LaunchedGameChanged;
    private string? source = profile;
    private string? editingProfile;
    private sealed record ProbeResult(LauncherRelease? Release, string? Host);
    private readonly object probeGate = new();
    private Task<ProbeResult>? probe;
    private LauncherRelease? offered;
    private string hostChannel = "";
    internal AppUpdates? Updates { get; set; }
    internal View State { get; private set; } = new();
    internal bool Busy => operation != null;
    internal string? ActiveFolder() => engine.Current()?.ProfilePath;
    internal void Cancel() => operation?.Cancel();
    private void Show(View next)
    {
        State = next with { UpdateChannel = prefs?.UpdateChannel ?? "follow", HostChannel = hostChannel };
        publish(State);
    }
    private void Remember(Preferences? next)
    {
        store.Save(next);
        if (next?.Invitation != prefs?.Invitation) hostChannel = "";
        if (next?.Invitation != prefs?.Invitation || next?.AutoUpdate != prefs?.AutoUpdate ||
            next?.UpdateChannel != prefs?.UpdateChannel) ClearOffer();
        prefs = next;
    }
    private void Setup(string? chosen, string message = "")
    {
        source = chosen;
        Show(new View
        {
            Installation = game.Inspect(),
            Profile = source == null ? "" : new DirectoryInfo(source).Name,
            Message = message,
            Phase = message.Length == 0 ? "setup" : "error",
            HasProfile = engine.Current() != null
        });
    }
    private async Task Initialize()
    {
        if (initialized) { Show(State); return; }
        initialized = true;
        try { prefs = store.Read(); if (prefs != null) _ = Invite.Parse(prefs.Invitation); }
        catch { prefs = null; Setup(source, "本机绑定信息无法读取，请重新粘贴邀请。独立档案会保留。"); return; }
        var running = game.Running();
        var active = engine.Current();
        if (prefs == null) { Setup(source); return; }
        // Only migrate a validated binding, never the publisher lookup used by an old shortcut.
        var migrationFailed = false;
        if (prefs.LegacyStart)
        {
            prefs = prefs with { LegacyStart = false };
            try { store.Save(prefs); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException
                or System.Security.Cryptography.CryptographicException) { migrationFailed = true; }
        }
        // Hold also exists in 1.5 settings, where a failed rollback could set it.
        // Only a committed generation can confirm that a rollback took place.
        rollbackConfirmed = prefs.Hold && active?.RolledBack == true;
        var first = new View
        {
            Phase = running ? "running" : rollbackConfirmed ? "rolledBack" : "ready",
            Bound = true,
            HasProfile = active != null,
            Nickname = CurrentName(active?.ProfilePath),
            Installation = game.Inspect(),
            CanRollback = active?.CanRollback ?? false,
            AutoJoin = prefs.AutoJoin,
            CanAutoJoin = active?.HasEntry == true,
            AutoUpdate = prefs.AutoUpdate,
            Message = running ? "请正常退出游戏后再同步。" :
            rollbackConfirmed ? "已回退档案，下次同步会重新应用房主版本。" :
            prefs.Hold ? "请核对当前档案后再同步。" : "启动前会自动检查模组。"
        };
        if (Updates?.StartupNotice.Length > 0 && !running)
            first = first with { Message = Updates.StartupNotice };
        if (migrationFailed)
            first = first with { Message = "旧版启动设置未能清除，请检查本机配置目录的写入权限，暂时避免打开旧版启动器。" };
        if (Updates is { Trial: false } && prefs.AutoUpdate && !running)
            await CheckUpdate(first, false);
        else Show(first);
    }

    private void ClearOffer()
    {
        lock (probeGate)
        {
            probe = null;
            offered = null;
        }
    }

    // Only look up signed metadata. A launch while the exit check is in flight joins the same request.
    private async Task<LauncherRelease?> ProbeUpdate()
    {
        if (prefs is not { AutoUpdate: true } current || Updates is not { } updates || game.Running()) return null;
        Task<ProbeResult> attempt;
        lock (probeGate)
        {
            if (offered != null && offered.ExpiresAt > DateTimeOffset.UtcNow.ToUnixTimeSeconds()) return offered;
            attempt = probe ??= ReadOffer();
        }
        var result = await attempt;
        lock (probeGate)
        {
            if (probe == attempt)
            {
                offered = result.Release;
                hostChannel = result.Host ?? hostChannel;
                probe = null;
            }
            return offered;
        }

        async Task<ProbeResult> ReadOffer()
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            try
            {
                var client = new Feed(Invite.Parse(current.Invitation), http, current.UpdateChannel);
                var release = await updates.Available(client, timeout.Token);
                return new(release, client.HostChannel ?? "stable");
            }
            // The normal mod and device checks still run even if launcher updates are unavailable.
            catch (Exception ex) when (ex is LauncherError or OperationCanceledException or HttpRequestException
                or IOException or InvalidDataException or UnauthorizedAccessException or FormatException
                or System.Text.Json.JsonException or System.Security.Cryptography.CryptographicException) { return new(null, null); }
        }
    }

    private async Task Launch(Preferences current)
    {
        if (current.AutoUpdate && Updates != null)
        {
            using var active = new CancellationTokenSource();
            operation = active;
            try
            {
                var offer = ProbeUpdate();
                if (!offer.IsCompleted)
                    Show(State with { Phase = "checking", Completed = 0, Total = 0, Message = "正在检查启动器版本…" });
                var release = await offer;
                if (active.IsCancellationRequested)
                {
                    Show(State with { Phase = "ready", Message = "本次启动已取消。" });
                    return;
                }
                if (game.Running()) throw new LauncherError("游戏已在运行，请先正常退出。");
                if (release != null)
                {
                    Show(State with { Phase = "updateChoice", AvailableVersion = release.Version,
                        Message = "有新版启动器可用。" });
                    return;
                }
            }
            finally { operation = null; }
        }
        await Synchronize(current, true, null);
    }

    private async Task CheckUpdate(View resume, bool manual, LauncherRelease? expected = null)
    {
        var updates = Updates;
        if (prefs == null || updates == null || game.Running()) { Show(resume); return; }
        using var active = new CancellationTokenSource();
        operation = active;
        ClearOffer();
        var idle = resume with { Phase = rollbackConfirmed ? "rolledBack" : "ready", Completed = 0, Total = 0, AvailableVersion = "" };
        try
        {
            Show(idle with { Phase = "updating", Message = "正在检查启动器版本…" });
            var client = new Feed(Invite.Parse(prefs.Invitation), http, prefs.UpdateChannel);
            var progress = new UiProgress<int>(pct =>
            {
                if (operation == active && updates.Pending == null)
                    Show(State with { Completed = pct, Total = 100,
                        Message = pct == 100 ? "正在校验安装包…" : "正在下载启动器，完成后将自动重新打开。" });
            });
            var result = await updates.Check(client, manual, progress, active.Token, expected);
            hostChannel = client.HostChannel ?? "stable";
            if (updates.Pending != null)
                Show(State with { Message = result, Completed = 100, Total = 100 });
            else if (active.IsCancellationRequested) Show(idle with { Message = "已跳过本次更新。" });
            else if (game.Running()) Show(idle with { Phase = "running", Message = "请退出游戏后再更新启动器。" });
            else Show(manual ? idle with { Message = result } : resume);
        }
        catch (OperationCanceledException) when (active.IsCancellationRequested)
        {
            Show(idle with { Message = "已跳过本次更新，继续使用当前版本。" });
        }
        catch (Exception e)
        {
            var detail = e switch
            {
                LauncherError => e.Message,
                OperationCanceledException => "检查或下载超时。",
                HttpRequestException => "无法连接更新服务。",
                _ => "未能验证或保存新版。"
            };
            Show(idle with { Message = detail + " 本次继续使用当前启动器。",
                NeedsInvite = idle.NeedsInvite || e is InvitationRejected,
                DeviceBound = idle.DeviceBound && e is not (InvitationRejected or FeedUnavailable) });
        }
        finally { operation = null; }
    }

    private async Task CheckEntry()
    {
        using var active = new CancellationTokenSource();
        operation = active;
        var resume = State;
        try
        {
            resume = resume with { Preflight = null, Inspecting = false, Installation = game.Inspect() };
            Show(resume with { Inspecting = true, DeviceBound = false });
            var report = await Task.Run(() => Preflight.Run(root, prefs, http, engine, resume.Installation, active.Token), active.Token);
            active.Token.ThrowIfCancellationRequested();
            Show(resume with
            {
                Preflight = report,
                DeviceBound = resume.DeviceBound && report.DeviceMatches,
                NeedsInvite = resume.NeedsInvite || report.Rejected,
                Message = report.Rejected ? new InvitationRejected().Message : resume.Message
            });
        }
        catch (OperationCanceledException) when (active.IsCancellationRequested) { Show(resume); }
        finally { operation = null; }
    }

    internal async Task Tick()
    {
        if (!initialized || Busy) return;
        if (State.Phase == "running" && !game.Running())
        {
            if (launchedHere)
            {
                launchedHere = false;
                LaunchedGameChanged?.Invoke(false);
            }
            ClearOffer();
            var exited = State with { Phase = "ready", Nickname = CurrentName(ActiveFolder()), Installation = game.Inspect(),
                AvailableVersion = "", Message = "游戏已退出，可以重新同步。" };
            Show(exited);
            exited = State;
            var available = await ProbeUpdate();
            if (ReferenceEquals(State, exited) && !Busy && !game.Running())
                Show(available == null ? exited : exited with { AvailableVersion = available.Version, Message = "发现新版启动器，可在下次启动游戏前更新。" });
        }
    }

    // Nebula is the single source of truth. Never put a name in the invitation or the launcher settings.
    private static string CurrentName(string? path)
    {
        try { return path == null ? "" : PlayerNickname.Read(path); }
        catch (InvalidOperationException) { return ""; } // A write still needs a successful read.
    }

    private void AskName(View view, string path, bool launch)
    {
        editingProfile = path;
        Show(view with { Phase = "nickname", LaunchAfterNickname = launch, NicknameError = "",
            Message = launch ? "填写玩家 ID 后即可继续启动。" : "可在这里修改联机昵称。" });
    }

    private async Task HandleName(Command action, Preferences current)
    {
        var next = State with { Phase = rollbackConfirmed ? "rolledBack" : "ready", NicknameError = "", LaunchAfterNickname = false };
        if (action.Action == "cancel")
        {
            editingProfile = null;
            Show(next with { Nickname = CurrentName(ActiveFolder()), Message = State.LaunchAfterNickname
                ? "本次启动已取消，已同步的模组会保留。" : "未修改玩家 ID。" });
            return;
        }
        if (action.Action != "saveNickname") { Show(State); return; }
        if (game.Running()) throw new LauncherError("请先正常退出游戏，再修改玩家 ID。");
        var path = ActiveFolder();
        if (path == null || path != editingProfile) throw new LauncherError("独立档案已切换，请重新打开玩家 ID 设置。");
        string name;
        try
        {
            PlayerNickname.Write(path, action.Nickname ?? "", State.Nickname);
            name = PlayerNickname.Read(path);
        }
        catch (InvalidOperationException error)
        {
            Show(State with { NicknameError = error.Message });
            return;
        }
        editingProfile = null;
        // Recheck access and the current profile after the user has had the dialog open.
        if (State.LaunchAfterNickname) await Synchronize(current, true, null);
        else Show(next with { Nickname = name, Message = "已保存玩家 ID，下次启动游戏时生效。" });
    }

    internal async Task Handle(Command action, string? chosen = null)
    {
        try
        {
            if (action.Action == "ready") { await Initialize(); return; }
            if (!initialized) return;
            if (action.Action == "closePreflight")
            {
                if (State.Inspecting) Cancel();
                else Show(State with { Preflight = null });
                return;
            }
            if (State.Inspecting || (State.Preflight != null && action.Action != "preflight")) { Show(State); return; }
            if (!Busy && State.Phase == "updateChoice" && prefs != null && offered != null)
            {
                if (action.Action == "cancel")
                    Show(State with { Phase = rollbackConfirmed ? "rolledBack" : "ready", Message = "本次启动已取消。" });
                else if (action.Action == "acceptUpdate")
                    await CheckUpdate(State, true, offered);
                else if (action.Action == "skipUpdate")
                {
                    if (game.Running()) throw new LauncherError("游戏已在运行，请先正常退出。");
                    ClearOffer();
                    await Synchronize(prefs, true, null);
                }
                else Show(State);
                return;
            }
            if (action.Action is "acceptUpdate" or "skipUpdate") { Show(State); return; }
            if (!Busy && State.Phase == "nickname" && prefs != null)
            {
                await HandleName(action, prefs);
                return;
            }
            if (!Busy && State.Phase == "consent" && prefs != null)
            {
                if (action.Action == "cancel")
                {
                    Show(State with { Phase = "ready",
                        Message = "已保留同步结果，未安装引导。下次点「开始游戏」可继续。" });
                }
                else if (action.Action == "installLaunch" && State.Installation is { Kind: "missing" } approved)
                {
                    if (game.Running()) throw new LauncherError("请先退出游戏。");
                    // Recheck access and profile integrity in case this dialog was left open.
                    await Synchronize(prefs, true, null, approved);
                }
                else Show(State);
                return;
            }
            if (action.Action == "installLaunch") { Show(State); return; }
            if (action.Action == "cancel")
            {
                Cancel();
                return;
            }
            if (Busy) { Show(State); return; }
            if (action.Action == "preflight")
            {
                await CheckEntry();
                return;
            }
            if (action.Action == "rescan")
            {
                if (prefs == null) Setup(source);
                else Show(State with { Installation = game.Inspect() });
                return;
            }
            if (action.Action == "browse" && prefs == null && !State.HasProfile)
            {
                Setup(chosen ?? source); return;
            }
            if (action.Action == "updateChannel" && prefs != null)
            {
                if (action.UpdateChannel is not ("follow" or "stable" or "beta")) { Show(State); return; }
                Remember(prefs with { UpdateChannel = action.UpdateChannel });
                ClearOffer();
                Show(State with { AvailableVersion = "", Message = "已保存更新通道。联机模组仍按所选服务器同步。" });
                return;
            }
            if (action.Action == "updatePreference" && prefs != null)
            {
                Remember(prefs with { AutoUpdate = action.AutoUpdate });
                Show(State with { AutoUpdate = action.AutoUpdate, AvailableVersion = action.AutoUpdate ? State.AvailableVersion : "" });
                return;
            }
            if (action.Action == "checkUpdate" && prefs != null && !game.Running())
            {
                await CheckUpdate(State, true);
                return;
            }
            if (action.Action == "autoJoin")
            {
                if (prefs != null && State.CanAutoJoin && action.AutoJoin is bool enabled)
                    Remember(prefs with { AutoJoin = enabled });
                Show(State with { AutoJoin = prefs?.AutoJoin ?? State.AutoJoin });
                return;
            }
            if (game.Running()) throw new LauncherError("请先正常退出《戴森球计划》，再同步或启动。");
            if (action.Action == "editNickname" && prefs != null && State.Phase is "ready" or "rolledBack"
                && ActiveFolder() is { } path)
            {
                AskName(State with { Nickname = CurrentName(path) }, path, false);
                return;
            }
            if (action.Action == "removeBootstrap" && game is IManagedGame manager
                && State.Installation is { Managed: true } owned && State.Phase is "ready" or "error" or "rolledBack" or "setup")
            {
                manager.Remove(owned);
                if (prefs == null) { Setup(source); return; }
                Show(State with { Phase = "ready", Installation = game.Inspect(),
                    Message = "已撤销逐光安装的引导。模组档案与存档已保留。" });
                return;
            }
            if (action.Action == "forget" && prefs != null)
            {
                Device.Detach(root);
                Remember(null); Setup(null); return;
            }
            if (action.Action == "rollback" && prefs != null && State.CanRollback)
            {
                using var rollback = new CancellationTokenSource();
                operation = rollback;
                try
                {
                    Show(State with { Phase = "rollingBack", Message = "正在核对上一个版本…", Completed = 0, Total = 0 });
                    // Restore the original preference on a rejected rollback.
                    // The engine commits the success marker atomically with the active generation.
                    var original = prefs;
                    if (!original.Hold) Remember(original with { Hold = true });
                    SyncResult result;
                    try { result = await Task.Run(engine.Rollback); }
                    catch
                    {
                        if (!original.Hold) Remember(original);
                        throw;
                    }
                    rollbackConfirmed = result.RolledBack;
                    Show(State with
                    {
                        Phase = "rolledBack",
                        Nickname = CurrentName(result.ProfilePath),
                        CanAutoJoin = result.HasEntry,
                        Message = "已保留个人配置。再次同步会重新应用房主版本。",
                        CanRollback = result.CanRollback,
                        Changed = result.Changed,
                        Mods = []
                    });
                }
                finally { operation = null; }
                return;
            }
            if (action.Action == "setup" && prefs == null)
            {
                if (action.ImportProfile && source == null && !State.HasProfile) throw new LauncherError("请先选择要带入的档案。");
                await Synchronize(new Preferences(action.Invite?.Trim() ?? "", AutoJoin: action.AutoJoin ?? true), false,
                    action.ImportProfile ? source : null);
            }
            else if (action.Action == "launch" && prefs != null) await Launch(prefs);
            else if (action.Action == "sync" && prefs != null) await Synchronize(prefs, false, null);
            else Show(State);
        }
        catch (Exception error)
        {
            var message = error switch
            {
                LauncherError => error.Message,
                InvalidOperationException when error.Message.Length <= 200 && error.Message.Any(c => c > 127) && !error.Message.Contains(@":\") => error.Message,
                OperationCanceledException => "连接超时，请检查网络后重试。",
                HttpRequestException => "无法通过 HTTPS 连接房主的分发服务，请检查网络后重试。",
                _ => "操作未完成。请检查磁盘空间、档案权限和 Steam 状态后再试。"
            };
            var retry = action.Action switch
            {
                "sync" => "sync",
                "launch" or "installLaunch" or "skipUpdate" => "launch",
                "saveNickname" when State.LaunchAfterNickname => "launch",
                "setup" when prefs != null => "sync",
                _ => null
            };
            Show(State with { Phase = "error", Bound = prefs != null, Installation = game.Inspect(),
                Inspecting = false, Preflight = null, Retry = retry,
                NeedsInvite = State.NeedsInvite || error is InvitationRejected,
                DeviceBound = State.DeviceBound && error is not (InvitationRejected or FeedUnavailable),
                Message = message });
        }
    }

    // Older Entry profiles can save the preference before their first update.
    // Only a supported version in this launch's signed manifest may use it.
    private static bool SupportsAutoJoin(SyncPackage entry) =>
        entry.Files.Any(f => f.Path == SyncResult.EntryPath) &&
        Version.TryParse(entry.Version, out var version) && version.Revision == -1 && version.Build >= 0 &&
        version.ToString(3) == entry.Version && version >= new Version(1, 0, 2) && version != new Version(1, 1, 0);

    private async Task Synchronize(Preferences next, bool start, string? import, GameStatus? approved = null)
    {
        var invitation = Invite.Parse(next.Invitation);
        var client = new Feed(invitation, http);
        var freshProfile = import == null && engine.Current() == null;
        using var active = new CancellationTokenSource();
        operation = active;
        try
        {
            Show(State with
            {
                Phase = "checking",
                AvailableVersion = "",
                NicknameError = "",
                LaunchAfterNickname = false,
                Bound = true,
                DeviceBound = false,
                Retry = null,
                AutoJoin = next.AutoJoin,
                AutoUpdate = next.AutoUpdate,
                Message = "正在验证房主签名和版本清单…",
                Completed = 0,
                Total = 0,
                Changed = 0,
                Mods = []
            });
            var manifest = await client.Fetch(active.Token);
            Device? device = null;
            var entry = manifest.Packages.FirstOrDefault(p => p.Id == "Zhuguang-Entry");
            if (entry != null)
            {
                Show(State with { DeviceBound = false, Message = "正在验证本机入服资格…" });
                device = await client.BindDevice(active.Token);
            }
            var changes = new ConcurrentDictionary<string, bool>();
            Item[] Rows() => manifest.Packages.Where(p => p.Id is not ("Zhuguang-Direct" or "Zhuguang-Entry")).Select(p => new Item(p.Id, p.Version, changes.ContainsKey(p.Id))).ToArray();
            Show(State with { Phase = "syncing", Game = manifest.Game, Mods = Rows(), Message = "核对独立档案…" });
            var progress = new UiProgress<SyncProgress>(step =>
            {
                if (operation == active && State.Phase == "syncing")
                    Show(State with { Message = step.Message, Completed = step.Completed, Total = step.Total, Mods = Rows() });
            });
            var result = await engine.SyncAsync(manifest.Packages, import, async (p, stop) =>
            {
                changes[p.Id] = true;
                return await client.Download(p, stop).ConfigureAwait(false);
            }, progress, active.Token);
            var seeded = freshProfile && !active.IsCancellationRequested && !game.Running()
                && JoinDefaults.Seed(result.ProfilePath, invitation.Origin);
            if (device != null) device.Activate(root);
            if (prefs != next || next.Hold) Remember(next with { Hold = false });
            rollbackConfirmed = false;
            var launch = start && !active.IsCancellationRequested;
            var installation = game.Inspect();
            var synced = State with
            {
                Nickname = CurrentName(result.ProfilePath),
                Phase = launch ? "launching" : "ready",
                DeviceBound = device != null,
                CanAutoJoin = device != null && result.HasEntry,
                NeedsInvite = false,
                Installation = installation,
                HasProfile = true,
                CanRollback = result.CanRollback,
                Changed = result.Changed,
                Mods = Rows(),
                Message = launch ? "正在通过 Steam 启动独立档案…" :
                    seeded ? "已准备联机模组并预填房间地址，可以启动游戏。" :
                    result.Changed == 0 ? "当前联机模组已是房主要求的版本。" : "同步完成，已更新 " + result.Changed + " 个文件。"
            };
            if (launch && synced.Nickname.Length == 0)
            {
                AskName(synced, result.ProfilePath, true);
                return;
            }
            Show(synced);
            if (launch)
            {
                if (installation.Kind == "missing" && game is IManagedGame manager)
                {
                    if (approved == null)
                    {
                        Show(State with { Phase = "consent", Message = "联机模组已同步，正在等待你确认安装。" });
                        return;
                    }
                    active.Token.ThrowIfCancellationRequested();
                    manager.Install(approved);
                    installation = game.Inspect();
                    Show(State with { Installation = installation, Message = "引导已就绪，正在通过 Steam 启动…" });
                }
                if (installation.Kind != "ready") throw new LauncherError(installation.Summary);
                active.Token.ThrowIfCancellationRequested();
                if (PlayerNickname.Read(result.ProfilePath).Length == 0)
                {
                    AskName(State with { Nickname = "" }, result.ProfilePath, true);
                    return;
                }
                var autoJoin = next.AutoJoin && synced.CanAutoJoin && entry != null && SupportsAutoJoin(entry)
                    && Device.Matches(root, invitation);
                active.Token.ThrowIfCancellationRequested();
                await game.Start(result.ProfilePath, autoJoin);
                Show(State with { Phase = "running", Message = autoJoin
                    ? "游戏进入主菜单后会尝试自动入服。若未加入，可在「多人游戏 → 加入游戏」中手动加入。"
                    : device != null
                    ? "在「多人游戏 → 加入游戏」确认 " + invitation.Origin.DnsSafeHost + "，密码留空。"
                    : "请在「多人游戏 → 加入游戏」中按房主指引加入。" });
                launchedHere = true;
                LaunchedGameChanged?.Invoke(true);
            }
        }
        catch (OperationCanceledException) when (active.IsCancellationRequested)
        {
            if (prefs == null) Setup(source);
            else Show(State with { Phase = "ready", Message = "已取消同步。" });
        }
        finally { operation = null; }
    }
}
