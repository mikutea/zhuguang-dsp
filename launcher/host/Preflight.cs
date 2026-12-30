using System.Security.Cryptography;

namespace Zhuguang;

// The summary has a deliberately narrow allow-list. All row text is local copy;
// never include raw messages, paths, hostnames, manifest values or device data.
internal sealed record CheckRow(string Title, string Status, string Hint, string Level = "notice");
internal sealed record JoinReport(string Server, CheckRow[] Rows)
{
    public string Summary => "逐光入服检查 · " + AppUpdates.DisplayVersion + Environment.NewLine
        + string.Join(Environment.NewLine, Rows.Select(r => r.Title + " · " + r.Status));
    internal bool Rejected { get; init; }
    internal bool DeviceMatches { get; init; }
}

internal static class Preflight
{
    internal static async Task<JoinReport> Run(string root, Preferences? prefs, HttpClient http, SyncEngine engine,
        GameStatus installation, CancellationToken stop)
    {
        var game = installation.Kind switch
        {
            "busy" => new CheckRow("Steam 游戏", "游戏运行中", "退出游戏后可完整检查引导和模组。"),
            "ready" or "missing" or "conflict" => new CheckRow("Steam 游戏", "已找到", "请使用拥有游戏的 Steam 账号登录。", "ok"),
            _ => new CheckRow("Steam 游戏", "未能确认", "在 Steam 库中确认游戏已安装，并核对安装位置。", "error")
        };
        var bootstrap = installation.Kind switch
        {
            "ready" => new CheckRow("联机引导", "已就绪", "已检测到兼容的 BepInEx 引导。", "ok"),
            "missing" => new CheckRow("联机引导", "尚未安装", "首次启动时可确认安装，这次检查不会安装。"),
            "conflict" => new CheckRow("联机引导", "需要核对", "请检查游戏目录和原有模组管理器，保留已有文件。", "error"),
            _ => new CheckRow("联机引导", "暂未检查", "确认安装位置并退出游戏后再检查。")
        };

        Invite? invite = null;
        Manifest? manifest = null;
        var rejected = false;
        var access = new CheckRow("个人邀请", "尚未绑定", "请在首次设置中粘贴个人邀请并同步。");
        if (prefs != null)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
            timeout.CancelAfter(TimeSpan.FromSeconds(12));
            try
            {
                invite = Invite.Parse(prefs.Invitation);
                manifest = await new Feed(invite, http).Fetch(timeout.Token).ConfigureAwait(false);
                access = new("个人邀请", "清单签名有效", "邀请可以获取房主的签名清单。", "ok");
            }
            catch (InvitationRejected)
            {
                rejected = true;
                access = new("个人邀请", "邀请已失效", "请向房主索取新邀请，再到启动器设置更换。", "error");
            }
            catch (Exception e) when (e is HttpRequestException or IOException or FeedUnavailable or OperationCanceledException)
            {
                stop.ThrowIfCancellationRequested();
                access = new("个人邀请", "暂未验证", "请检查网络或稍后重试，无需解除绑定。");
            }
            catch (LauncherError)
            {
                access = invite == null
                    ? new("个人邀请", "无法读取", "请核对个人邀请，必要时向房主申请换发。", "error")
                    : new("个人邀请", "清单校验失败", "请核对电脑时间，仍未通过时联系房主。", "error");
            }
        }
        stop.ThrowIfCancellationRequested();
        var device = DeviceStatus(root, invite, manifest, rejected);
        var mods = ModStatus(engine, manifest, installation.Kind == "busy", stop);
        string server;
        try { server = JoinDefaults.Server(new Uri(Invite.TrustedOrigin)); }
        catch (Exception e) when (e is InvalidDataException or UriFormatException) { server = ""; }
        var address = AddressStatus(engine, server);
        return new(server, [game, bootstrap, access, device, mods, address])
        {
            Rejected = rejected,
            DeviceMatches = device.Level == "ok"
        };
    }

    private static CheckRow DeviceStatus(string root, Invite? invite, Manifest? manifest, bool rejected)
    {
        if (rejected) return new("设备授权", "邀请已被拒绝", "换发邀请并重新同步后再试。", "error");
        if (invite == null) return new("设备授权", "尚未验证", "房主启用设备验证时，首次同步会绑定本机。本次检查不会绑定。");
        if (manifest != null && !manifest.Packages.Any(p => p.Id == "Zhuguang-Entry"))
            return new("设备授权", "未要求验证", "请按房主提供的方式加入。");
        try
        {
            if (!Device.Matches(root, invite)) return new("设备授权", "未找到本机凭据", "请使用原 Windows 账号重新同步。");
        }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException
            or CryptographicException or LauncherError)
        {
            return new("设备授权", "本机凭据异常", "使用原 Windows 账号重新同步，仍失败时联系房主。", "error");
        }
        return manifest == null
            ? new("设备授权", "仅本机凭据匹配", "本次未能确认邀请有效性，请稍后再试。")
            : new("设备授权", "本机凭据匹配", "同步和入服时仍需在线验证设备。", "ok");
    }

    private static CheckRow ModStatus(SyncEngine engine, Manifest? manifest, bool running, CancellationToken stop)
    {
        if (running) return new("联机模组", "暂未核对", "请先退出游戏，再检查当前独立档案。");
        if (manifest == null) return new("联机模组", "缺少有效清单", "验证个人邀请后再核对模组。");
        try
        {
            return engine.Matches(manifest.Packages, stop)
                ? new("联机模组", "与清单一致", "已核对独立档案中的版本和受管文件。", "ok")
                : new("联机模组", "需要同步", "请同步模组以补齐或更新联机文件。");
        }
        catch (InvalidOperationException)
        {
            return new("联机模组", "无法核对", "请检查独立档案中的文件冲突、汉化版本和访问权限。", "error");
        }
    }

    private static CheckRow AddressStatus(SyncEngine engine, string server)
    {
        if (server.Length == 0) return new("房间地址", "未能确认", "请向房主确认加入地址。", "error");
        try
        {
            var profile = engine.Current();
            var match = profile == null ? null : JoinDefaults.Matches(profile.ProfilePath, server);
            return match switch
            {
                true => new("房间地址", "地址一致", "已保存的域名与房主地址一致。", "ok"),
                false => new("房间地址", "地址不同", "请复制下方地址，在游戏中手动粘贴。已保留原设置。"),
                null => new("房间地址", "尚未预填", "进游戏后请核对地址，必要时手动粘贴。")
            };
        }
        catch (Exception e) when (e is InvalidOperationException or InvalidDataException or IOException or UnauthorizedAccessException)
        {
            return new("房间地址", "未能读取", "请在游戏中手动核对地址。原设置已保留。");
        }
    }
}
