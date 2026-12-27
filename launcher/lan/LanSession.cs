using static Zhuguang.ProfileFiles;

namespace Zhuguang;

internal sealed record LaunchResult(SyncResult Profile, bool Started);

internal sealed class LanSession
{
    private readonly string root;
    private readonly IManagedGame game;
    private readonly string application;

    internal LanSession(string storage, IManagedGame game, string executable)
    {
        this.game = game;
        root = WorldBundle.LocalPath(storage);
        application = Path.GetDirectoryName(WorldBundle.LocalPath(executable))!;
        CheckSeparateFolder(root);
    }

    private void CheckSeparateFolder(string path)
    {
        if (Same(application, path) || (application + "\\").StartsWith(path + "\\", StringComparison.OrdinalIgnoreCase)
            || path.StartsWith(Path.TrimEndingDirectorySeparator(application) + "\\", StringComparison.OrdinalIgnoreCase))
            throw new LauncherError("请将逐光放在游戏和运行档以外的独立文件夹。");
    }

    private GameStatus Inspect()
    {
        var status = game.Inspect();
        if (status.GamePath != null) CheckSeparateFolder(status.GamePath);
        return status;
    }

    internal bool Remove(Func<GameStatus, bool> confirm)
    {
        if (!Directory.Exists(root)) throw new LauncherError("本机没有局域网版的引导安装记录。");
        var status = Inspect();
        if (!status.Managed || status.Kind != "ready")
            throw new LauncherError(status.Kind == "ready" ? "这个引导由其他程序安装，已保持原样。" : status.Summary);
        if (!confirm(status)) return false;
        game.Remove(status);
        return true;
    }

    // A local profile may contain personal plug-ins outside the host's ZIP. They need
    // their own approval. The online access plug-ins must never be carried into LAN play.
    private static Stamp[] Personal(string? source, SyncPackage[] packages, CancellationToken token)
    {
        var pinned = packages.SelectMany(p => p.Files).ToDictionary(f => f.Path, Names);
        var extra = new List<Stamp>();
        foreach (var file in ReadTree(source, token).Files.Values)
        {
            if (!file.Path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) continue;
            if (WorldBundle.Reserved(file.Path))
                throw new LauncherError("玩家档案包含直连、准入、服务器或游戏引导组件，请改用独立的纯客户端档案。");
            if (!pinned.TryGetValue(file.Path, out var supplied) || !Same(supplied.Sha256, file.Sha256))
                extra.Add(file);
        }
        return extra.OrderBy(f => f.Path, Names).ToArray();
    }

    internal async Task<LaunchResult> Run(Selection selected, string expected, bool trusted, string? import,
        Func<Stamp[], bool> allowPersonal, Func<GameStatus, bool> allowInstall,
        IProgress<SyncProgress>? progress, CancellationToken token)
    {
        var bundle = await Task.Run(() => WorldBundle.Verify(selected, expected, trusted, progress, token), token);
        var world = bundle.Selection.Manifest;
        var engine = new SyncEngine(Path.Join(root, world.WorldId), game.Running);
        var packages = world.Packages;
        if (game.Running()) throw new LauncherError("请先退出游戏，再同步模组。");
        var current = engine.Current();
        if (import != null)
        {
            if (current != null) throw new LauncherError("该房间已建档。请取消导入，继续使用现有档案。");
            import = WorldBundle.LocalPath(import);
            CheckImport(import, root);
        }
        progress?.Report(new("正在检查个人档案", 0, 0));
        await Task.Run(() => Personal(current?.ProfilePath ?? import, packages, token), token);
        var profile = await engine.SyncAsync(packages, import, bundle.Packet, progress, token);
        var personal = await Task.Run(() => Personal(profile.ProfilePath, packages, token), token);
        if (personal.Length != 0 && !allowPersonal(personal)) return new(profile, false);

        token.ThrowIfCancellationRequested();
        var status = Inspect();
        if (status.Kind == "missing")
        {
            if (!allowInstall(status)) return new(profile, false);
            token.ThrowIfCancellationRequested();
            game.Install(status);
            status = Inspect();
        }
        if (status.Kind != "ready") throw new LauncherError("档案已同步。" + status.Summary);
        progress?.Report(new("正在复核档案并启动 Steam", 0, 0));
        var unchanged = await Task.Run(() =>
            engine.Matches(packages, token) && Same(engine.Current()!.ProfilePath, profile.ProfilePath)
            && personal.SequenceEqual(Personal(profile.ProfilePath, packages, token)), token);
        if (!unchanged) throw new LauncherError("档案在确认后发生变化，请检查文件并重新同步。");
        token.ThrowIfCancellationRequested();
        await game.Start(profile.ProfilePath);
        return new(profile, true);
    }
}
