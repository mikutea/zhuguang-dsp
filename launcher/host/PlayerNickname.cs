using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Zhuguang;

internal static class PlayerNickname
{
    private const string Section = "[Nebula - Settings]";
    private const int Limit = 256 * 1024;
    private const FileAttributes Unsafe = FileAttributes.ReparsePoint | FileAttributes.Device;
    private static readonly Encoding[] WithBom = [new UTF32Encoding(false, true, true), new UTF32Encoding(true, true, true),
        new UnicodeEncoding(false, true, true), new UnicodeEncoding(true, true, true), new UTF8Encoding(true, true)];

    internal static string Validate(string? input)
    {
        var name = input?.Trim() ?? "";
        if (name.Length == 0) throw new InvalidOperationException("请填写玩家 ID。");
        if (name.Length > 32) throw new InvalidOperationException("玩家 ID 最多 32 个字符。");
        if (!Safe(input!) || name.Contains('\\'))
            throw new InvalidOperationException("玩家 ID 不能包含换行、控制字符、尖括号或反斜杠。");
        return name;
    }

    private static bool Safe(string name)
    {
        bool visible = false;
        for (int i = 0; i < name.Length;)
        {
            if (!Rune.TryGetRuneAt(name, i, out var rune) || rune.Value is '<' or '>') return false;
            var category = Rune.GetUnicodeCategory(rune);
            if (category is UnicodeCategory.Control or UnicodeCategory.Format
                or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator) return false;
            if (category is not (UnicodeCategory.SpaceSeparator or UnicodeCategory.NonSpacingMark
                or UnicodeCategory.EnclosingMark)) visible = true;
            i += rune.Utf16SequenceLength;
        }
        return visible;
    }

    // BepInEx unescapes quotes and control sequences, except in unescaped drive paths.
    // Preserve older, longer names. Don't expose control characters or rich text to the UI.
    private static string Decode(string value)
    {
        if (value.Contains('\\') && !Regex.IsMatch(value, """^"?\w:\\(?!\\)(?!.+\\\\)"""))
            value = Regex.Replace(value, """\\([0abfnrtv'"\\])""", m =>
                m.Value[1] is '"' or '\'' or '\\' ? m.Value[1].ToString() : "\0");
        return Safe(value) ? value : "";
    }

    internal static string Read(string profile)
    {
        try
        {
            var config = Path.Join(Profile(profile), "BepInEx", "config");
            CheckFolder(config);
            return Settings(Load(Path.Join(config, "nebula.cfg")), null).Name;
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return ""; }
        catch (Exception e) when (StorageError(e))
        {
            throw new InvalidOperationException("无法读取玩家 ID，请检查逐光独立档案中的 nebula.cfg。");
        }
    }

    internal static void Write(string profile, string nickname, string expected = "")
    {
        var name = Validate(nickname);
        try
        {
            var root = Profile(profile);
            var marker = Path.Join(root, ".zhuguang.json");
            PlainFile(marker);
            // Serialize editors without writing to the receipt or adding a permanent lock file.
            using var lease = File.Open(marker, FileMode.Open, FileAccess.Read, FileShare.None);
            var bep = Path.Join(root, "BepInEx");
            CheckFolder(bep);
            var config = Path.Join(bep, "config");
            Directory.CreateDirectory(config);
            CheckFolder(config);
            var target = Path.Join(config, "nebula.cfg");
            var before = Load(target);
            var (current, updated) = Settings(before, name);
            if (current == name) return;
            if (current != expected) throw Changed();

            var temp = Path.Join(config, $"nickname-{Guid.NewGuid():N}.tmp");
            var created = false;
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    output.Write(updated);
                    output.Flush(true);
                }

                CheckFolder(config);
                PlainFile(temp);
                if (before == null) File.Move(temp, target, overwrite: false);
                else
                {
                    // Recheck the whole file, keeping writers out until the same-directory replacement.
                    PlainFile(target);
                    using var latest = File.Open(target, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
                    if (!Bytes(latest).AsSpan().SequenceEqual(before)) throw Changed();
                    File.Replace(temp, target, null);
                }
                created = false;
                if (Read(root) != name) throw Changed();
            }
            finally
            {
                if (created) { CheckFolder(config); File.Delete(temp); }
            }
        }
        catch (Exception e) when (StorageError(e))
        {
            throw new InvalidOperationException("无法保存玩家 ID，请退出游戏并检查逐光独立档案的配置和写入权限。");
        }
    }

    private static InvalidOperationException Changed() =>
        new("玩家 ID 或联机配置已变化，请重新打开设置。");

    private static bool StorageError(Exception e) => e is IOException or InvalidDataException
        or UnauthorizedAccessException or ArgumentException or NotSupportedException or System.Security.SecurityException;

    private static string Profile(string path)
    {
        if (!Path.IsPathFullyQualified(path)) throw new InvalidDataException();
        var root = new DirectoryInfo(path);
        if (root.Parent == null || root.Root.FullName.StartsWith(@"\\", StringComparison.Ordinal)
            || new DriveInfo(root.Root.FullName).DriveType == DriveType.Network) throw new InvalidDataException();
        CheckFolder(root.FullName);
        return root.FullName;
    }

    private static void CheckFolder(string path)
    {
        var parents = new Stack<DirectoryInfo>();
        for (var part = new DirectoryInfo(path); part != null; part = part.Parent) parents.Push(part);
        foreach (var parent in parents)
            if ((File.GetAttributes(parent.FullName) & (Unsafe | FileAttributes.Directory)) != FileAttributes.Directory)
                throw new InvalidDataException();
    }

    private static void PlainFile(string path)
    {
        if ((File.GetAttributes(path) & (Unsafe | FileAttributes.Directory)) != 0) throw new InvalidDataException();
    }

    private static byte[]? Load(string path)
    {
        try
        {
            PlainFile(path);
            using var input = File.OpenRead(path);
            return Bytes(input);
        }
        catch (FileNotFoundException) { return null; }
    }

    private static byte[] Bytes(FileStream input)
    {
        if (input.Length > Limit) throw new InvalidDataException();
        var bytes = new byte[input.Length];
        input.ReadExactly(bytes);
        return bytes;
    }

    // Match ConfigFile.Reload: trimmed lines, case-sensitive section/key, split only at the first '='.
    // Keep original offsets so a save changes just the value or inserts one line below the section.
    private static (string Name, byte[] Updated) Settings(byte[]? bytes, string? replacement)
    {
        bytes ??= [];
        var encoding = WithBom.FirstOrDefault(e => bytes.AsSpan().StartsWith(e.Preamble)) ?? new UTF8Encoding(false, true);
        var text = encoding.GetString(bytes.AsSpan(encoding.Preamble.Length));
        if (text.Contains('\0')) throw new InvalidDataException();
        int section = -1, start = -1, length = 0;
        bool settings = false;
        string? newline = null;
        for (int offset = 0; offset < text.Length;)
        {
            int separator = text.AsSpan(offset).IndexOfAny('\r', '\n');
            int end = separator < 0 ? text.Length : offset + separator;
            var raw = text.AsSpan(offset, end - offset);
            var line = raw.Trim();
            int equals = raw.IndexOf('=');
            int next = end;
            if (next < text.Length)
            {
                next += text.AsSpan(next).StartsWith("\r\n") ? 2 : 1;
                newline ??= text[end..next];
            }
            if (line.StartsWith("[") && line.EndsWith("]"))
            {
                settings = line.SequenceEqual(Section);
                if (settings)
                {
                    if (section >= 0) throw Duplicate();
                    section = next;
                }
            }
            else if (settings && equals >= 0 && raw[..equals].Trim().SequenceEqual("Nickname"))
            {
                if (start >= 0) throw Duplicate();
                var value = raw[(equals + 1)..].TrimStart();
                start = end - value.Length;
                length = value.TrimEnd().Length;
            }
            offset = next;
        }
        var name = start < 0 ? "" : Decode(text.Substring(start, length));
        if (replacement == null || replacement == name) return (name, bytes);
        var escaped = replacement.Replace("'", "\\'").Replace("\"", "\\\"");
        if (start >= 0) text = text.Remove(start, length).Insert(start, escaped);
        else
        {
            newline ??= Environment.NewLine;
            var at = section < 0 ? text.Length : section;
            var terminated = at == 0 || text[at - 1] is '\r' or '\n';
            var prefix = (terminated ? "" : newline) + (section < 0 ? Section + newline : "");
            text = text.Insert(at, prefix + "Nickname = " + escaped + (terminated ? newline : ""));
        }
        if (encoding.Preamble.Length + encoding.GetByteCount(text) > Limit) throw new InvalidDataException();
        return (name, [.. encoding.Preamble, .. encoding.GetBytes(text)]);
    }

    private static InvalidOperationException Duplicate() =>
        new("nebula.cfg 中有重复的联机设置分区或玩家 ID，请先核对配置。");
}
