using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Zhuguang;

internal sealed record GameStatus(string Kind, string Summary, bool Managed = false)
{
    // Never accept a path from the UI. Re-resolve and match the approved Steam installation.
    internal string? GamePath { get; init; }
}

internal interface IGame
{
    bool Running();
    GameStatus Inspect();
    Task Start(string profile);
    // The standalone LAN launcher has no site-bound Entry client.
    Task Start(string profile, bool autoJoin) => autoJoin
        ? throw new InvalidOperationException("当前启动方式不支持自动入服。") : Start(profile);
}

internal interface IManagedGame : IGame
{
    void Install(GameStatus approved);
    void Remove(GameStatus approved);
}

internal sealed class SteamGame(string storage) : IManagedGame
{
    private ModSetup Installer => new(storage, Running);
    private static string Resolve(GameStatus approved)
    {
        var current = FindGame(InstallRoot());
        if (!current.Equals(approved.GamePath, StringComparison.OrdinalIgnoreCase))
            throw new LauncherError("检测到游戏位置已变更，请重新检查后再确认。");
        return current;
    }
    public void Install(GameStatus approved) => Installer.Install(Resolve(approved));
    public void Remove(GameStatus approved) => Installer.Remove(Resolve(approved));
    public bool Running()
    {
        var live = Process.GetProcessesByName("DSPGAME");
        foreach (var p in live) p.Dispose();
        return live.Length > 0;
    }

    internal static string InstallRoot()
    {
        using var local = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry32);
        using var valve = local.OpenSubKey(@"SOFTWARE\Valve\Steam");
        var path = valve?.GetValue("InstallPath") as string ??
            Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath", null) as string;
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") ||
            !File.Exists(Path.Join(path, "Steam.exe")))
            throw new LauncherError("未找到 Steam。请先安装并登录拥有《戴森球计划》的 Steam 账号。");
        return Path.GetFullPath(path);
    }

    internal static string FindGame(string steam)
    {
        var libs = new List<string> { steam };
        var config = new FileInfo(Path.Join(steam, "steamapps", "libraryfolders.vdf"));
        if (config.Exists && config.Length < 2_000_000)
        {
            foreach (Match entry in Regex.Matches(File.ReadAllText(config.FullName), @"(?im)^\s*""path""\s+""([^""\r\n]+)"""))
            {
                var root = entry.Groups[1].Value.Replace(@"\\", @"\");
                if (Path.IsPathFullyQualified(root) && !root.StartsWith(@"\\"))
                    libs.Add(Path.GetFullPath(root));
            }
        }
        var games = libs.Select(folder => Path.Join(folder, "steamapps")).Distinct(StringComparer.OrdinalIgnoreCase)
            .Where(folder => File.Exists(Path.Join(folder, "appmanifest_1366540.acf")))
            .Select(folder => Path.Join(folder, "common", "Dyson Sphere Program"))
            .Where(folder => File.Exists(Path.Join(folder, "DSPGAME.exe"))).ToArray();
        if (games.Length != 1)
            throw new LauncherError("无法唯一确认 Steam 版《戴森球计划》的安装位置，请在 Steam 中核对游戏。");
        return games[0];
    }

    internal const string LoaderHash = "cf9dd372ca0ddbe01153502c49f8f756197bb260001792fe766f6c0242dc7fc0";
    internal static bool ValidLoader(string path)
    {
        var loader = new FileInfo(path);
        return loader.Exists && loader.Length == 25088 && !loader.Attributes.HasFlag(FileAttributes.ReparsePoint)
            && Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(loader.FullName))) == LoaderHash;
    }
    public GameStatus Inspect()
    {
        try
        {
            if (Running()) return new("busy", "请先退出游戏，再重新检测。");
            var game = FindGame(InstallRoot());
            return Installer.Inspect(game) with { GamePath = game };
        }
        catch (LauncherError e) { return new("unavailable", e.Message); }
        catch { return new("unavailable", "请确认 Steam 版游戏安装完整，本机账号可访问游戏目录。"); }
    }
    internal static ProcessStartInfo Build(string steam, string profile, bool autoJoin = false)
    {
        if (!ValidLoader(Path.Join(FindGame(steam), "winhttp.dll")))
            throw new LauncherError("未检测到兼容的 BepInEx 5.4.17 联机引导，请重新检查游戏环境。");
        var preloader = Path.Combine(profile, "BepInEx", "core", "BepInEx.Preloader.dll");
        if (!File.Exists(preloader)) throw new LauncherError("独立档案缺少启动组件，请重新同步。");
        return LaunchInfo(steam, preloader, autoJoin);
    }

    internal static ProcessStartInfo LaunchInfo(string steam, string preloader, bool autoJoin)
    {
        var info = new ProcessStartInfo(Path.Join(steam, "Steam.exe")) { UseShellExecute = false, WorkingDirectory = steam };
        foreach (var argument in new[] { "-applaunch", "1366540", "--doorstop-enable", "true", "--doorstop-target", preloader })
            info.ArgumentList.Add(argument);
        if (autoJoin) info.ArgumentList.Add("--zhuguang-auto-join");
        return info;
    }

    public Task Start(string profile) => Start(profile, false);
    public async Task Start(string profile, bool autoJoin)
    {
        var status = Inspect();
        if (status.Kind != "ready") throw new LauncherError(status.Summary);
        var args = Build(InstallRoot(), profile, autoJoin);
        if (Running()) throw new LauncherError("游戏已经运行，未重复启动。");
        using var start = Process.Start(args) ?? throw new LauncherError("未能打开 Steam。");
        for (var i = 0; i < 100; i++)
        {
            await Task.Delay(500);
            if (Running()) return;
        }
        throw new LauncherError("尚未检测到游戏进程。请在 Steam 中确认启动提示或更新状态。");
    }
}
