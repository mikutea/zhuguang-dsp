using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using static Zhuguang.ProfileFiles;

namespace Zhuguang;

internal sealed class LauncherError(string message) : Exception(message);
internal sealed record WorldManifest(int Schema, string Kind, string WorldId, string Name, string Address,
    SyncPackage[] Packages);

internal sealed record Selection(string Path, string Sha256, WorldManifest Manifest)
{
    internal bool Matches(string expected) => Digest(expected.Trim()) && Same(expected.Trim(), Sha256);
}

// Only the program's local file reader provides package bytes. A check of the outer ZIP alone
// is insufficient: validate the entire set, including members a delta sync would skip.
internal sealed class WorldBundle
{
    internal const int MaxBytes = 192 << 20;
    private const string Loader = "xiaoye97-BepInEx";
    private const string Mod = "nebula-NebulaMultiplayerMod";
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
        MaxDepth = 12
    };

    private readonly Dictionary<string, byte[]> packets = new(StringComparer.Ordinal);
    internal Selection Selection { get; }
    private WorldBundle(Selection selection) => Selection = selection;
    private static LauncherError Invalid() => new("房间包的清单、路径或文件校验失败。请向房主索取完整的原包。");

    internal static string LocalPath(string path)
    {
        // No UNC/device paths, mapped shares or junctions. Reject before opening the file.
        if (path.Length < 3 || !char.IsAsciiLetter(path[0]) || path[1] != ':' || path[2] is not ('/' or '\\')
            || new DriveInfo(path[..1]).DriveType is not (DriveType.Fixed or DriveType.Removable))
            throw new LauncherError("请选择本机磁盘的普通文件或目录。请先把共享盘上的文件复制到本机。");
        return LocalRoot(path);
    }

    internal static bool PrivateAddress(string? address)
    {
        if (address is not { Length: > 0 and <= 21 } || address.Count(c => c == ':') != 1) return false;
        var pair = address.Split(':');
        var octets = pair[0].Split('.');
        static bool Decimal(string text, int max) => text.Length is > 0 and <= 5 && text.All(char.IsAsciiDigit)
            && (text.Length == 1 || text[0] != '0') && int.Parse(text) <= max;
        return octets.Length == 4 && octets.All(value => Decimal(value, 255))
            && (octets[0] == "10" || octets[0] == "192" && octets[1] == "168"
                || octets[0] == "172" && int.Parse(octets[1]) is >= 16 and <= 31)
            && Decimal(pair[1], 65535) && pair[1] != "0";
    }

    internal static bool Reserved(string name) =>
        Regex.IsMatch(name, @"bridge|zhuguang[-_. ]*(?:direct|access|entry)|winhttp\.dll|doorstop",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static bool HasUnsafeText(string value) => value.EnumerateRunes().Any(rune =>
        Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control or UnicodeCategory.Format
            or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator);

    private static void CheckManifest(WorldManifest world, long manifestSize)
    {
        if (world.Schema != 1 || world.Kind != "zhuguang-lan"
            || !Regex.IsMatch(world.WorldId ?? "", @"\A[0-9a-f]{32}\z")
            || world.Name is not { Length: > 0 and <= 36 } || world.Name.Trim() != world.Name
            || HasUnsafeText(world.Name) || !PrivateAddress(world.Address))
            throw Invalid();
        var packages = Packages.Validate(world.Packages);
        var ids = packages.Select(p => p.Id).ToHashSet(StringComparer.Ordinal);
        if (!ids.IsSupersetOf([Loader, Mod, Mod + "Api"]) || packages.Sum(p => p.Size) + manifestSize > MaxBytes)
            throw Invalid();
        foreach (var package in packages)
        {
            if (package.Size > 96 << 20 || package.Sha256 != package.Sha256.ToLowerInvariant()
                || !Regex.IsMatch(package.Id, @"\A[A-Za-z0-9_]{1,80}-[A-Za-z0-9_]{1,96}\z")
                || !Regex.IsMatch(package.Version, @"\A(?:0|[1-9][0-9]{0,7})(?:\.(?:0|[1-9][0-9]{0,7})){2}\z")
                || Reserved(package.Id)
                || !package.Files.Any(f => f.Path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)))
                throw Invalid();
            var prefix = package.Id == Loader ? "BepInEx/core/" : $"BepInEx/plugins/{package.Id}/";
            foreach (var file in package.Files)
            {
                if (!file.Path.StartsWith(prefix, StringComparison.Ordinal) || file.Path.Length > 220
                    || file.Path.Split('/').Any(part => part.StartsWith('.') || part.Length > 180)
                    || Reserved(file.Path) || HasUnsafeText(file.Path)
                    || Same(Path.GetExtension(file.Path), ".json")
                        && file.Path != $"BepInEx/plugins/{package.Id}/manifest.json"
                    || file.Size == 0 || file.Sha256 != file.Sha256.ToLowerInvariant())
                    throw Invalid();
            }
        }
    }

    // The server emits ordinary ZIPs with no archive comment. Bound the central directory
    // before ZipArchive materialises it (including for deliberately corrupt ZIPs).
    private static void CheckDirectory(ReadOnlySpan<byte> bytes, int max)
    {
        if (bytes.Length < 22 || !bytes.StartsWith("PK\u0003\u0004"u8)) throw Invalid();
        var trailer = bytes[^22..];
        var count = BinaryPrimitives.ReadUInt16LittleEndian(trailer[10..]);
        var size = BinaryPrimitives.ReadUInt32LittleEndian(trailer[12..]);
        var offset = BinaryPrimitives.ReadUInt32LittleEndian(trailer[16..]);
        if (!trailer.StartsWith("PK\u0005\u0006"u8) || BinaryPrimitives.ReadUInt16LittleEndian(trailer[20..]) != 0
            || count == 0 || count > max || size > count * 1024 || (long)offset + size != bytes.Length - 22)
            throw Invalid();
    }

    private static byte[] ReadMember(ZipArchiveEntry entry, long expected)
    {
        if (entry.Length != expected || entry.IsEncrypted || ((entry.ExternalAttributes >> 16) & 0xf000) is not (0 or 0x8000)
            || (entry.ExternalAttributes & (int)(FileAttributes.ReparsePoint | FileAttributes.Device | FileAttributes.Directory)) != 0)
            throw Invalid();
        var data = new byte[expected];
        using var input = entry.Open();
        input.ReadExactly(data);
        if (input.ReadByte() != -1) throw Invalid();
        return data;
    }

    internal static Selection Preview(string path, CancellationToken token = default) =>
        Read(path, null, null, token).Selection;

    internal static WorldBundle Verify(Selection selected, string expected, bool trusted,
        IProgress<SyncProgress>? progress, CancellationToken token)
    {
        if (!trusted || !selected.Matches(expected))
            throw new LauncherError("请向房主独立核对完整的 SHA-256，并确认信任该来源。");
        return Read(selected.Path, selected.Sha256, progress, token);
    }

    private static WorldBundle Read(string path, string? approvedHash, IProgress<SyncProgress>? progress,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        path = LocalPath(path);
        if (!Same(Path.GetExtension(path), ".zglan")) throw new LauncherError("请选择房主发来的 .zglan 文件。");
        byte[] data;
        using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            if (file.Length is <= 0 or > MaxBytes) throw new LauncherError("房间包为空或超过 192 MiB。");
            data = new byte[file.Length];
            file.ReadExactly(data);
            if (file.ReadByte() != -1) throw Invalid();
        }
        var hash = Hash(data);
        if (approvedHash != null && hash != approvedHash)
            throw new LauncherError("所选文件已更改，请重新选择并核对校验值。");
        CheckDirectory(data, 513);
        using var zip = new ZipArchive(new MemoryStream(data, writable: false), ZipArchiveMode.Read);
        var json = zip.GetEntry("manifest.json");
        if (json == null || json.Length is <= 0 or > 2 << 20) throw Invalid();
        var world = JsonSerializer.Deserialize<WorldManifest>(ReadMember(json, json.Length), Json) ?? throw Invalid();
        CheckManifest(world, json.Length);
        if (zip.Entries.Count != world.Packages.Length + 1) throw Invalid();
        var bundle = new WorldBundle(new(path, hash, world));
        var paths = new HashSet<string>(StringComparer.Ordinal);
        foreach (var package in world.Packages)
        {
            token.ThrowIfCancellationRequested();
            var member = zip.GetEntry($"packages/{package.Sha256}.zip");
            if (member == null || !paths.Add(member.FullName) || member.Length != package.Size) throw Invalid();
            if (approvedHash == null) continue;
            progress?.Report(new($"正在校验 {package.Id}", bundle.packets.Count, world.Packages.Length));
            var bytes = ReadMember(member, package.Size);
            CheckDirectory(bytes, package.Files.Length);
            Packages.Extract(package, bytes, string.Empty, [], token);
            bundle.packets.Add(package.Sha256, bytes);
        }
        return bundle;
    }

    internal Task<byte[]> Packet(SyncPackage package, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        return Task.FromResult(packets[package.Sha256]);
    }
}
