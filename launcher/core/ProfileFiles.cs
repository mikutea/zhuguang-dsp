using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Zhuguang;

internal sealed record Stamp(string Path, string Sha256, long Size);
internal sealed record Tree(Dictionary<string, Stamp> Files, HashSet<string> Directories)
{
    public bool Matches(Tree other) => Directories.SetEquals(other.Directories)
        && Files.Count == other.Files.Count && Files.Values.All(f => other.Files.GetValueOrDefault(f.Path) == f);

    // Bind an outgoing backup to the exact files and empty directories actually copied to its successor.
    internal string Fingerprint() => ProfileFiles.Hash(JsonSerializer.SerializeToUtf8Bytes(new
    {
        Directories = Directories.Order(StringComparer.Ordinal),
        Files = Files.Values.OrderBy(f => f.Path, StringComparer.Ordinal)
    }));

    internal Tree WithFiles(Dictionary<string, Stamp> files)
    {
        var dirs = new HashSet<string>(Directories, ProfileFiles.Names) { "BepInEx" };
        foreach (var path in files.Keys)
            for (int i = path.LastIndexOf('/'); i > 0; i = path.LastIndexOf('/', i - 1))
                dirs.Add(path[..i]);
        return new(files, dirs);
    }
}

internal static class ProfileFiles
{
    internal static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    internal const string Preloader = "BepInEx/core/BepInEx.Preloader.dll";
    internal const long MaxFile = 256L << 20;
    internal static string Hash(ReadOnlySpan<byte> bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    internal static bool Digest(string? hash) => hash is { Length: 64 } && hash.All(char.IsAsciiHexDigit);
    internal static bool Same(string a, string b) => Names.Equals(a, b);

    private static void Segment(string part)
    {
        // Apply Windows rules on every platform, including DOS devices and alternate data streams.
        if (part is "" or "." or ".." || part.Length > 255 || part.EndsWith(' ') || part.EndsWith('.')
            || part.Any(c => char.IsControl(c) || "<>:\"/\\|?*".Contains(c))
            || Regex.IsMatch(part.Split('.')[0].TrimEnd(), @"^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            throw new InvalidOperationException("运行档中存在不安全的文件名或路径。");
    }

    private static void ClientOnly(string part)
    {
        Segment(part);
        if (GameOrSave(part)) throw new InvalidOperationException("档案包含游戏或存档文件，请选择独立的玩家档案。");
        if (Same(part, "dyson-control") || part.Contains("DysonControlBridge", StringComparison.OrdinalIgnoreCase)
            || part.Contains("dyson-control.bridge", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("检测到服务器 Bridge，禁止将它装入客户端。请选择玩家档案。");
    }

    internal static void ManagedPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Length > 600)
            throw new InvalidOperationException("清单文件路径无效。");
        var parts = path.Split('/');
        foreach (var part in parts) ClientOnly(part);
        var name = parts[^1];
        var ext = Path.GetExtension(name).ToLowerInvariant();
        if (parts.Length < 3 || parts[0] != "BepInEx" || parts[1] is not ("core" or "plugins" or "patchers")
            || parts[1] == "plugins" && parts.Length < 4
            || parts.Any(p => Disabled(p) || Same(p, "config") || Same(p, "saves"))
            || !(ext is ".dll" or ".pdb" or ".xml" or ".license" or ".md" or ".txt" or ".json"
                || name.EndsWith(".dll.mdb", StringComparison.OrdinalIgnoreCase)
                || name.ToLowerInvariant() is "commonapi" or "nebulabundle" or "license"))
            throw new InvalidOperationException($"清单含不允许更新的文件「{name}」。");
    }

    internal static bool Disabled(string name) => name.EndsWith(".old", StringComparison.OrdinalIgnoreCase)
        || name.EndsWith(".disabled", StringComparison.OrdinalIgnoreCase);

    private static bool GameOrSave(string name) => Same(name, "DSPGAME.exe") || Same(name, "DSPGAME_Data")
        || Path.GetExtension(name).ToLowerInvariant() is ".dsv" or ".server" or ".moddsv";

    internal static string LocalRoot(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path)
            || path.StartsWith(@"\\") || path.StartsWith("//", StringComparison.Ordinal))
            throw new InvalidOperationException("请选择独立的本机档案目录。");
        var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
        if (full == Path.GetPathRoot(full) || OperatingSystem.IsWindows()
            && new DriveInfo(Path.GetPathRoot(full)!).DriveType == DriveType.Network)
            throw new InvalidOperationException("运行档必须使用独立的本机子目录。");
        CheckPath(full);
        return full;
    }

    internal static void CheckPath(string full)
    {
        var root = Path.GetPathRoot(full)!;
        var current = root;
        foreach (var part in full[root.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            Segment(part);
            current = Path.Join(current, part);
            try { NoLinks(File.GetAttributes(current)); }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
    }

    internal static void NoLinks(FileAttributes attributes)
    {
        if ((attributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
            throw new InvalidOperationException("运行档路径含链接、联接点或设备文件。为保护原文件，已停止操作。");
    }

    internal static void CheckImport(string source, string root)
    {
        var sep = Path.DirectorySeparatorChar;
        CheckPath(Path.Join(source, "BepInEx"));
        if ((source + sep).StartsWith(root + sep, StringComparison.OrdinalIgnoreCase)
            || (root + sep).StartsWith(source + sep, StringComparison.OrdinalIgnoreCase)
            || !Directory.Exists(Path.Join(source, "BepInEx"))
            || Directory.EnumerateFileSystemEntries(source).Select(Path.GetFileName)
                .Any(name => GameOrSave(name!) || Same(name!, "Save") || Same(name!, "Saves")))
            throw new InvalidOperationException("请选择包含 BepInEx 的独立玩家档案。不能使用游戏目录或启动器自身目录。");
    }

    internal static Tree ReadTree(string? profile, CancellationToken token)
    {
        var tree = new Tree(new(Names), new(Names));
        if (profile is null) return tree;
        CheckPath(profile);
        Visit("BepInEx", 0);
        return tree;

        void Visit(string relative, int depth)
        {
            token.ThrowIfCancellationRequested();
            var full = Path.Join(profile, relative);
            var attributes = File.GetAttributes(full);
            NoLinks(attributes);
            if (depth > 64 || tree.Files.Count + tree.Directories.Count >= 100_000
                || tree.Files.ContainsKey(relative) || tree.Directories.Contains(relative))
                throw new InvalidOperationException("运行档层级过深、文件过多或存在同名路径。");
            if ((attributes & FileAttributes.Directory) != 0)
            {
                tree.Directories.Add(relative);
                foreach (var path in Directory.EnumerateFileSystemEntries(full))
                {
                    var name = Path.GetFileName(path);
                    ClientOnly(name);
                    Visit(relative + "/" + name, depth + 1);
                }
            }
            else
            {
                if (depth == 0) throw new InvalidOperationException("玩家档案的 BepInEx 目录无效。");
                using var input = File.OpenRead(full);
                tree.Files.Add(relative, new(relative, Convert.ToHexStringLower(SHA256.HashData(input)), input.Length));
            }
        }
    }

    internal static void Copy(string source, string target, Stamp from, string to)
    {
        var path = Path.Combine(source, from.Path);
        CheckPath(Path.GetFullPath(path));
        using var input = File.OpenRead(path);
        using var output = NewFile(target, to);
        input.CopyTo(output);
        output.Flush(true);
    }

    // Writes never open an existing file. This also isolates the new tree from any source hard links.
    internal static FileStream NewFile(string target, string relative)
    {
        var full = Path.GetFullPath(Path.Join(target, relative));
        if (!full.StartsWith(target + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("文件超出运行档目录。");
        CheckPath(full);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        return new FileStream(full, FileMode.CreateNew, FileAccess.Write, FileShare.None);
    }
}
