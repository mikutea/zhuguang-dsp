using System.Security.Cryptography;
using System.Text;

namespace Zhuguang;

// Only install the two standard BepInEx bootstrap files. The core, mods and
// per-player configuration remain in the existing signed, isolated profile.
internal sealed class ModSetup(string root, Func<bool> running)
{
    private const string Library = "winhttp.dll";
    private const string Config = "doorstop_config.ini";
    private const string Resource = "BepInEx.UnityDoorstop";
    private const string Conflict = "游戏目录已有其他模组或配置，未覆盖文件。请先检查原有的模组管理器。";
    private static LauncherError Unsafe() => new("引导文件或安装记录已变化，已停止操作。请保留原文件并检查游戏目录。");
    private static byte[] Settings(Guid id) => Encoding.UTF8.GetBytes(
        "# Zhuguang " + id.ToString("N") + "\r\n[UnityDoorstop]\r\nenabled=false\r\n" +
        "targetAssembly=BepInEx\\core\\BepInEx.Preloader.dll\r\nredirectOutputLog=false\r\n" +
        "ignoreDisableSwitch=false\r\ndllSearchPathOverride=\r\n");

    private string Receipt(string game)
    {
        var location = Path.GetFullPath(game).TrimEnd(Path.DirectorySeparatorChar).ToUpperInvariant();
        return Path.Join(root, "game-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(location))) + ".txt");
    }

    private static byte[] Component()
    {
        using var stream = typeof(ModSetup).Assembly.GetManifestResourceStream(Resource)
            ?? throw new LauncherError("此构建未附带 BepInEx 引导，请向房主索取完整启动器。");
        if (stream.Length != 25088) throw Unsafe();
        var data = new byte[25088];
        stream.ReadExactly(data);
        if (Convert.ToHexStringLower(SHA256.HashData(data)) != SteamGame.LoaderHash) throw Unsafe();
        return data;
    }

    private static bool Present(string path)
    {
        try { _ = File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static bool Regular(string path) =>
        (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) == 0;

    private static void CheckFolder(string path)
    {
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal)) throw Unsafe();
        var info = new DirectoryInfo(path);
        if (info.Parent == null || new DriveInfo(info.Root.FullName).DriveType != DriveType.Fixed) throw Unsafe();
        for (var dir = info; dir != null; dir = dir.Parent)
            if (!dir.Exists || dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw Unsafe();
    }

    private void CheckGame(string game)
    {
        CheckFolder(root);
        CheckFolder(game);
        var exe = new DirectoryInfo(game);
        var apps = exe.Parent?.Parent;
        if (apps == null || !apps.Name.Equals("steamapps", StringComparison.OrdinalIgnoreCase) ||
            !exe.Parent!.Name.Equals("common", StringComparison.OrdinalIgnoreCase) ||
            !exe.Name.Equals("Dyson Sphere Program", StringComparison.OrdinalIgnoreCase) ||
            !Regular(Path.Join(apps.FullName, "appmanifest_1366540.acf")) || !Regular(Path.Join(game, "DSPGAME.exe")))
            throw Unsafe();
    }

    private static bool OtherMods(string game) =>
        new[] { "BepInEx", "doorstop_libs", "version.dll", "dobby.dll", "MelonLoader", "winmm.dll" }
            .Any(name => Present(Path.Join(game, name)));

    private static bool Same(string path, byte[] content) =>
        Present(path) && Regular(path) && new FileInfo(path).Length == content.Length &&
        File.ReadAllBytes(path).SequenceEqual(content);

    private bool Owned(string game)
    {
        var receipt = Receipt(game);
        if (!Present(receipt) || !Regular(receipt) || new FileInfo(receipt).Length > 128) return false;
        var values = File.ReadAllText(receipt).Split('|');
        var dll = Path.Join(game, Library);
        return values.Length == 2 && Guid.TryParseExact(values[0], "N", out var id)
            && long.TryParse(values[1], out var born) && Same(Path.Join(game, Config), Settings(id))
            && SteamGame.ValidLoader(dll) && File.GetCreationTimeUtc(dll).Ticks == born;
    }

    internal GameStatus Inspect(string game)
    {
        try
        {
            CheckGame(game);
            var dll = Path.Join(game, Library);
            var existing = Present(Receipt(game));
            if (existing && (!Owned(game) || OtherMods(game))) return new("conflict", Conflict);
            if (Present(dll) && Regular(dll) && SteamGame.ValidLoader(dll))
                return new("ready", existing ? "逐光已准备好联机引导" : "已检测到兼容的游戏引导", existing);
            if (Present(dll) || Present(Path.Join(game, Config)) || OtherMods(game)) return new("conflict", Conflict);
            return new("missing", "首次启动需要安装 BepInEx 引导。");
        }
        catch { return new("conflict", "未能确认游戏目录或组件，请检查安装位置与访问权限。"); }
    }

    private void Idle()
    {
        if (running()) throw new LauncherError("请先退出游戏，联机引导只能在游戏关闭时调整。");
    }

    // Same-directory, no-replace rename. A competing manager always wins.
    private static void Create(string target, byte[] bytes)
    {
        var path = Path.Join(Path.GetDirectoryName(target)!, ".zhuguang-" + Guid.NewGuid().ToString("N") + ".tmp");
        var created = false;
        try
        {
            using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                created = true;
                file.Write(bytes);
                file.Flush(true);
            }
            File.Move(path, target, overwrite: false);
            created = false;
        }
        finally
        {
            if (created && Same(path, bytes)) File.Delete(path);
        }
    }

    internal void Install(string game)
    {
        Idle();
        if (Inspect(game).Kind != "missing") throw Unsafe();
        var module = Component();
        var id = Guid.NewGuid();
        var ini = Settings(id);
        var config = Path.Join(game, Config);
        var library = Path.Join(game, Library);
        bool wroteConfig = false, wroteLibrary = false;
        try
        {
            CheckGame(game);
            Idle();
            Create(config, ini);
            wroteConfig = true;
            CheckGame(game);
            Idle();
            if (!Same(config, ini) || OtherMods(game)) throw Unsafe();
            Create(library, module);
            wroteLibrary = true;
            if (!Same(library, module) || !Same(config, ini)) throw Unsafe();
            var record = id.ToString("N") + "|" + File.GetCreationTimeUtc(library).Ticks;
            Create(Receipt(game), Encoding.ASCII.GetBytes(record));
        }
        catch
        {
            // Never roll back an inherited or edited file.
            try
            {
                CheckGame(game);
                Idle();
                if (wroteLibrary && Same(library, module)) File.Delete(library);
                if (wroteConfig && !Present(library) && Same(config, ini)) File.Delete(config);
            }
            catch { throw Unsafe(); }
            throw new LauncherError("未能安装联机引导，请检查目录权限和游戏状态。不要关闭系统防护。");
        }
        if (!Inspect(game).Managed) throw Unsafe();
    }

    internal void Remove(string game)
    {
        Idle();
        if (!Inspect(game).Managed) throw Unsafe();
        var dll = Path.Join(game, Library);
        var config = Path.Join(game, Config);
        var receipt = Receipt(game);
        try
        {
            var originalConfig = File.ReadAllBytes(config);
            var originalRecord = File.ReadAllBytes(receipt);
            CheckGame(game);
            Idle();
            if (!Owned(game) || OtherMods(game)) throw Unsafe();
            File.Delete(dll);
            CheckGame(game);
            if (Present(dll) || !Same(config, originalConfig)) throw Unsafe();
            File.Delete(config);
            if (!Same(receipt, originalRecord)) throw Unsafe();
            File.Delete(receipt);
        }
        catch { throw Unsafe(); }
    }
}
