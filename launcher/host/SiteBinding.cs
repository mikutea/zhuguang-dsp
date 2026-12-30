using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Zhuguang;

// A portable template has no network target. Embedded site builds keep their
// original trust anchor, ignoring any site.json placed next to the program.
internal sealed record SiteBinding(string Origin, string Pin)
{
    internal const string FileName = "site.json";
    private sealed record Document(int Schema, string Version, string Origin, string PublicKey);
    private static readonly JsonSerializerOptions Strict = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase, MaxDepth = 2,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow, AllowDuplicateProperties = false
    };
    private static string Metadata(string name) => typeof(SiteBinding).Assembly
        .GetCustomAttributes<AssemblyMetadataAttribute>().SingleOrDefault(a => a.Key == name)?.Value ?? "";
    private static readonly SiteBinding Embedded = new(Metadata("Origin"), Metadata("UpdateKeySHA256"));
    internal static bool Generic => Embedded is { Origin.Length: 0, Pin.Length: 0 };
    internal static SiteBinding Current { get; private set; } = Embedded;
    internal static string Fingerprint(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    internal static Uri ValidateOrigin(string origin)
    {
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var site) || site.GetLeftPart(UriPartial.Authority) != origin)
            throw new InvalidDataException();
        _ = JoinDefaults.Server(site);
        return site;
    }

    internal static void ValidateKey(byte[] bytes)
    {
        using var key = ECDsa.Create();
        key.ImportSubjectPublicKeyInfo(bytes, out int read);
        if (read != bytes.Length || key.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value ||
            !key.ExportSubjectPublicKeyInfo().AsSpan().SequenceEqual(bytes)) throw new InvalidDataException();
    }

    internal static SiteBinding Read(Stream input, long length, string version)
    {
        if (length is < 1 or > 2048) throw new InvalidDataException();
        var bytes = new byte[length];
        input.ReadExactly(bytes);
        if (input.ReadByte() != -1) throw new InvalidDataException();
        var data = JsonSerializer.Deserialize<Document>(bytes, Strict);
        if (data is not { Schema: 1 } || data.Version != version) throw new InvalidDataException();
        _ = ValidateOrigin(data.Origin);
        var key = Invite.Decode(data.PublicKey);
        ValidateKey(key);
        return new(data.Origin, Fingerprint(key));
    }

    private static void Plain(string path, bool folder)
    {
        var flags = File.GetAttributes(path);
        if ((flags & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0 ||
            flags.HasFlag(FileAttributes.Directory) != folder) throw new InvalidDataException();
    }

    // These markers contain no token. Bind each protected record to its location
    // so a different portable folder cannot silently switch an existing shortcut.
    private static byte[] Scope(string path) => Encoding.UTF8.GetBytes("Zhuguang:Publisher:1\n" + path.ToUpperInvariant());
    private static SiteBinding? Marker(string path)
    {
        try { Plain(path, false); }
        catch (FileNotFoundException) { return null; }
        using var input = File.OpenRead(path);
        if (input.Length is < 1 or > 4096) throw new InvalidDataException();
        var bytes = new byte[input.Length];
        input.ReadExactly(bytes);
        var clear = ProtectedData.Unprotect(bytes, Scope(path), DataProtectionScope.CurrentUser);
        return JsonSerializer.Deserialize<SiteBinding>(clear, Strict) ?? throw new InvalidDataException();
    }

    private void Remember(string path)
    {
        if (Marker(path) is { } previous)
        {
            if (previous != this) throw new InvalidDataException();
            return;
        }
        var bytes = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(this, Strict), Scope(path), DataProtectionScope.CurrentUser);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                output.Write(bytes);
                output.Flush(true);
            }
            File.Move(temp, path);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    private static SiteBinding? Previous(string root)
    {
        var marker = Marker(Path.Join(root, "publisher.dat"));
        var prefs = new SettingsStore(root).Read();
        if (prefs == null) return marker;
        var saved = Invite.SavedPublisher(prefs.Invitation);
        if (marker != null && marker != saved) throw new InvalidDataException();
        return saved;
    }

    private static SiteBinding Cached(string local, string exe)
    {
        var dir = new FileInfo(exe).Directory ?? throw new InvalidDataException();
        var updates = dir.Parent;
        var root = updates?.Parent;
        if (root == null || updates!.Name != "updates" || !dir.Name.StartsWith("build-", StringComparison.Ordinal) ||
            !Guid.TryParseExact(dir.Name[6..], "N", out _) || Path.GetFileName(exe) != "Zhuguang.exe" ||
            root.Name.Length != 24 || !root.Name.All(char.IsAsciiHexDigitLower) ||
            !root.FullName.Equals(Path.Join(local, "ZhuguangLauncher", "sites", root.Name), StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        for (var part = dir; part != null; part = part.Parent) Plain(part.FullName, true);
        // Read trust from the player's old DPAPI invitation or an earlier
        // authenticated boot. Never bootstrap a pin from the ZIP or its proof.
        var site = Previous(root.FullName) ?? throw new InvalidDataException();
        if (!Invite.SiteFolder(local, site.Origin).Equals(root.FullName, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        AppUpdates.VerifyChild(dir.FullName, site);
        return site;
    }

    internal static (SiteBinding Site, string Root, bool MayOpenCache) Resolve(string local, string exe, bool child, SiteBinding? embedded)
    {
        SiteBinding site;
        string? entryMarker = null;
        if (embedded != null) site = embedded;
        else if (child) site = Cached(local, exe);
        else
        {
            var path = Path.Join(Path.GetDirectoryName(exe), FileName);
            Plain(path, false);
            using var input = File.OpenRead(path);
            site = Read(input, input.Length, AppUpdates.LegacyVersion);
        }
        var root = Invite.SiteFolder(local, site.Origin);
        if (embedded == null && !child)
        {
            var folder = Directory.CreateDirectory(Path.Join(local, "ZhuguangLauncher", "bindings"));
            Plain(folder.FullName, true);
            var id = Fingerprint(Encoding.UTF8.GetBytes(Path.GetFullPath(exe).ToUpperInvariant()));
            entryMarker = Path.Join(folder.FullName, id + ".dat");
            // Reject a changed shortcut before even opening a different site's credentials.
            if (Marker(entryMarker) is { } prior && prior != site) throw new InvalidDataException();
        }
        Directory.CreateDirectory(root);
        _ = Invite.SiteFolder(local, site.Origin);
        if (embedded != null) return (site, root, true);
        var previous = Previous(root);
        if (previous != null && previous != site) throw new InvalidDataException();
        if (entryMarker != null) site.Remember(entryMarker);
        // A loose binding alone can open only the invitation screen. It cannot
        // authorize pre-existing update files, even if their signatures match.
        if (previous != null) site.Remember(Path.Join(root, "publisher.dat"));
        return (site, root, previous != null);
    }

    internal static (string Root, bool MayOpenCache) Initialize(string local, string exe, bool child)
    {
        try
        {
            var resolved = Resolve(local, exe, child, Generic ? null : Embedded);
            Current = resolved.Site;
            return (resolved.Root, resolved.MayOpenCache);
        }
        catch
        {
            throw new LauncherError("启动器缺少有效的站点绑定，或与本机记录不符。请向房主索取本站专用压缩包，核对后完整解压到新的本机文件夹。");
        }
    }
}
