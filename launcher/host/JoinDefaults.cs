using System.Text;

namespace Zhuguang;

internal static class JoinDefaults
{
    internal static string Server(Uri origin)
    {
        if (!origin.IsAbsoluteUri || origin.Scheme != Uri.UriSchemeHttps || origin.HostNameType != UriHostNameType.Dns
            || origin.Port < 1 || !origin.DnsSafeHost.Contains('.') || origin.DnsSafeHost.Length > 253
            || origin.DnsSafeHost.Split('.').Any(s => s.Length is < 1 or > 63 || s[0] == '-' || s[^1] == '-'
                || s.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-'))
            || origin.UserInfo.Length != 0 || origin.PathAndQuery != "/" || origin.Fragment.Length != 0)
            throw new InvalidDataException();
        return origin.DnsSafeHost;
    }

    // Never export a player's previous host or password, even when that host differs.
    internal static bool? Matches(string profile, string server)
    {
        try
        {
            var config = new DirectoryInfo(Path.Join(profile, "BepInEx", "config"));
            CheckPath(config);
            var path = Path.Join(config.FullName, "nebula.cfg");
            PlainFile(path);
            using var input = File.OpenRead(path);
            if (input.Length > 256 * 1024) throw new InvalidDataException();
            using var reader = new StreamReader(input);
            bool settings = false;
            bool? match = null;
            while (reader.ReadLine() is { } line)
            {
                line = line.Trim();
                if (line.StartsWith('[')) settings = line == "[Nebula - Settings]";
                if (!settings || line.StartsWith('#')) continue;
                var equals = line.IndexOf('=');
                if (equals < 0) continue;
                var name = line[..equals].Trim();
                var value = line[(equals + 1)..].Trim();
                if (name == "RememberLastIP" && !string.Equals(value, "true", StringComparison.OrdinalIgnoreCase))
                    return null;
                if (name != "LastIP") continue;
                if (match != null || value.Length == 0) return null;
                match = string.Equals(value, server, StringComparison.OrdinalIgnoreCase);
            }
            return match;
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
    }

    // Only for a newly synced, non-imported profile and the origin validated by Invite.Parse.
    internal static bool Seed(string profile, Uri origin)
    {
        try
        {
            var server = Server(origin);
            if (!Path.IsPathFullyQualified(profile)) throw new InvalidDataException();

            var root = new DirectoryInfo(profile);
            if (root.Parent == null || root.Root.FullName.StartsWith(@"\\", StringComparison.Ordinal)
                || new DriveInfo(root.Root.FullName).DriveType == DriveType.Network) throw new InvalidDataException();
            CheckPath(root);
            PlainFile(Path.Join(root.FullName, ".zhuguang.json"));
            var bep = new DirectoryInfo(Path.Join(root.FullName, "BepInEx"));
            CheckPath(bep);
            if (HasSettings(root)) return false;

            var config = bep.CreateSubdirectory("config");
            CheckPath(config);
            var target = Path.Join(config.FullName, "nebula.cfg");
            var temp = Path.Join(config.FullName, $"join-{Guid.NewGuid():N}.tmp");
            var settings = $"""
                [Nebula - Settings]
                RememberLastIP = true
                LastIP = {server}
                HostPort = 8469
                RememberLastClientPassword = false
                """;
            var created = false;
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    output.Write(Encoding.UTF8.GetBytes(settings + Environment.NewLine));
                    output.Flush(true);
                }
                CheckPath(config);
                PlainFile(temp);
                try { File.Move(temp, target, overwrite: false); }
                catch (IOException) when (File.Exists(target)) { PlainFile(target); return false; }
                created = false;
                return true;
            }
            finally
            {
                if (created) { CheckPath(config); File.Delete(temp); }
            }
        }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException
            or ArgumentException or NotSupportedException)
        {
            throw new LauncherError("无法安全预填联机地址，请检查逐光独立档案的目录和写入权限。");
        }
    }

    private const FileAttributes Unsafe = FileAttributes.ReparsePoint | FileAttributes.Device;

    private static void PlainFile(string path)
    {
        if ((File.GetAttributes(path) & (Unsafe | FileAttributes.Directory)) != 0) throw new InvalidDataException();
    }

    private static void CheckPath(DirectoryInfo folder)
    {
        var parents = new Stack<DirectoryInfo>();
        for (var part = folder; part != null; part = part.Parent) parents.Push(part);
        foreach (var parent in parents)
            if ((File.GetAttributes(parent.FullName) & (Unsafe | FileAttributes.Directory)) != FileAttributes.Directory)
                throw new InvalidDataException();
    }

    private static bool HasSettings(DirectoryInfo folder)
    {
        foreach (var entry in folder.EnumerateFileSystemInfos())
        {
            if ((entry.Attributes & Unsafe) != 0) throw new InvalidDataException();
            if (entry.Name.Equals("nebula.cfg", StringComparison.OrdinalIgnoreCase))
            {
                if (entry is not FileInfo) throw new InvalidDataException();
                return true;
            }
            if (entry is DirectoryInfo child && HasSettings(child)) return true;
        }
        return false;
    }
}
