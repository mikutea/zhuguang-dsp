using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Zhuguang;

internal class LauncherError(string message) : Exception(message);
internal sealed class InvitationRejected() : LauncherError("邀请无效或已撤销。请向房主索取新邀请，在设置中重新绑定。");
internal sealed class FeedUnavailable(string message) : LauncherError(message);

internal sealed record Invite(Uri Origin, byte[] PublicKey, string Token)
{
    internal static string TrustedOrigin => SiteBinding.Current.Origin;

    // Also used by the self-hosted entry plug-in. Hash the exact canonical
    // HTTPS origin including a non-default port, never the invitation itself.
    internal static string SiteFolder(string local, string origin)
    {
        if (string.IsNullOrEmpty(local) || !Path.IsPathFullyQualified(local)) throw new InvalidDataException();
        _ = SiteBinding.ValidateOrigin(origin);
        var id = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(origin)))[..24];
        var folder = Path.Join(local, "ZhuguangLauncher", "sites", id);
        for (var part = new DirectoryInfo(folder); part != null; part = part.Parent)
            if (part.Exists && part.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        return folder;
    }

    internal static void CheckPublisher(byte[] publicKey, string pin)
    {
        if (pin.Length != 64 || Convert.ToHexStringLower(SHA256.HashData(publicKey)) != pin)
            throw new LauncherError("签名密钥与启动器不匹配。请向房主核对版本。");
    }

    internal static byte[] Decode(string value)
    {
        if (string.IsNullOrEmpty(value) || value.Any(c => !(char.IsAsciiLetterOrDigit(c) || c == '-' || c == '_')))
            throw new FormatException();
        var bytes = Convert.FromBase64String(value.Replace('-', '+').Replace('_', '/').PadRight((value.Length + 3) / 4 * 4, '='));
        if (Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') != value) throw new FormatException();
        return bytes;
    }
    // Only the public identity can be recovered before selecting a site.
    // No token leaves this class unless Parse has checked the active binding.
    internal static SiteBinding SavedPublisher(string input)
    {
        var invite = DecodeInvitation(input);
        return new(invite.Origin.GetLeftPart(UriPartial.Authority), SiteBinding.Fingerprint(invite.PublicKey));
    }

    internal static Invite Parse(string input)
    {
        var invite = DecodeInvitation(input);
        if (invite.Origin.GetLeftPart(UriPartial.Authority) != TrustedOrigin)
            throw new LauncherError("邀请口令不属于此启动器，请核对房主站点。");
        // Only the fixture projects have an unpinned .invalid origin.
        if (AppUpdates.PinnedKey.Length > 0 || !invite.Origin.Host.EndsWith(".invalid", StringComparison.Ordinal))
            CheckPublisher(invite.PublicKey, AppUpdates.PinnedKey);
        return invite;
    }

    private static Invite DecodeInvitation(string input)
    {
        try
        {
            var parts = input.Trim().Split('.');
            if (input.Length > 2048 || parts.Length != 4 || parts[0] != "ZG1" || Decode(parts[3]).Length != 32) throw new FormatException();
            var origin = Encoding.UTF8.GetString(Decode(parts[1]));
            var site = SiteBinding.ValidateOrigin(origin);
            byte[] publicKey = Decode(parts[2]);
            SiteBinding.ValidateKey(publicKey);
            return new Invite(site, publicKey, parts[3]);
        }
        catch (Exception e) when (e is CryptographicException or FormatException or ArgumentException or InvalidDataException)
        {
            throw new LauncherError("邀请口令不完整或不属于此启动器，请重新复制房主发来的口令。");
        }
    }
}
internal sealed record Manifest(int Schema, long IssuedAt, long ExpiresAt, string Game, SyncPackage[] Packages);
internal sealed record Envelope(string Payload, string Signature);
internal sealed partial class Feed(Invite invite, HttpClient http, string updateChannel = "follow")
{
    private static readonly JsonSerializerOptions Strict = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        AllowDuplicateProperties = false,
        MaxDepth = 12,
        NumberHandling = JsonNumberHandling.Strict
    };

    internal static HttpClient Connect() => new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseDefaultCredentials = false,
        AutomaticDecompression = DecompressionMethods.None
    })
    { Timeout = TimeSpan.FromSeconds(95) };

    private async Task<byte[]> Read(string path, long max, CancellationToken stop)
    {
        using var output = new MemoryStream();
        await ReadTo(path, max, output, null, stop).ConfigureAwait(false);
        return output.ToArray();
    }

    private async Task ReadTo(string path, long max, Stream output, IProgress<int>? progress, CancellationToken stop)
    {
        using var bound = CancellationTokenSource.CreateLinkedTokenSource(stop);
        bound.CancelAfter(TimeSpan.FromMinutes(2));
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(invite.Origin, "/api/player/" + path));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", invite.Token);
        if (path == "launcher" || path.StartsWith("launcher/", StringComparison.Ordinal))
        {
            if (updateChannel is not ("follow" or "stable" or "beta")) throw new InvalidDataException();
            request.Headers.Add("X-Zhuguang-Channel", updateChannel);
        }
        if (deviceSession != null && path.StartsWith("packages/", StringComparison.Ordinal))
            request.Headers.Add("X-Zhuguang-Session", deviceSession);
        request.Headers.UserAgent.ParseAdd("Zhuguang/" + AppUpdates.VersionText);
        request.Headers.AcceptEncoding.ParseAdd("identity");
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, bound.Token).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new InvitationRejected();
        if (response.StatusCode != HttpStatusCode.OK) throw new FeedUnavailable(response.StatusCode switch
        {
            HttpStatusCode.Forbidden => "本次请求未通过授权，请重新同步或联系房主。",
            HttpStatusCode.TooManyRequests => "请求过于频繁，请稍后再试。",
            HttpStatusCode.Conflict => "房主的模组清单刚刚调整，请重新同步。",
            _ => "分发服务暂时不可用，请稍后重试或联系房主。"
        });
        if (max < 1 || max > 192L * 1024 * 1024 || response.Content.Headers.ContentLength > max ||
            response.Content.Headers.ContentRange != null || response.Content.Headers.ContentEncoding.Count != 0)
            throw new LauncherError("下载响应与已核准的内容不符。");
        await using var body = await response.Content.ReadAsStreamAsync(bound.Token).ConfigureAwait(false);
        var previous = -1;
        var buffer = new byte[81920];
        int n;
        while ((n = await body.ReadAsync(buffer, bound.Token).ConfigureAwait(false)) != 0)
        {
            if (output.Length + n > max) throw new LauncherError("下载文件超过清单声明的大小。");
            await output.WriteAsync(buffer.AsMemory(0, n), bound.Token).ConfigureAwait(false);
            var percent = (int)(100L * output.Length / max);
            if (percent != previous) progress?.Report(previous = percent);
        }
    }

    internal async Task<Manifest> Fetch(CancellationToken stop)
    {
        var raw = await Read("manifest", 3 * 1024 * 1024, stop).ConfigureAwait(false);
        return Verify(raw, invite, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
    }

    internal static Manifest Verify(byte[] raw, Invite invite, long now)
    {
        try
        {
            var signed = JsonSerializer.Deserialize<Envelope>(raw, Strict) ?? throw new FormatException();
            var bytes = Invite.Decode(signed.Payload);
            using var key = ECDsa.Create();
            key.ImportSubjectPublicKeyInfo(invite.PublicKey, out _);
            if (!key.VerifyData(bytes, Invite.Decode(signed.Signature), HashAlgorithmName.SHA256,
                                DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) throw new FormatException();
            var view = JsonSerializer.Deserialize<Manifest>(bytes, Strict) ?? throw new FormatException();
            if (view.Schema != 1 || view.IssuedAt < now - 300 || view.IssuedAt > now + 90 ||
                view.ExpiresAt < now || view.ExpiresAt > view.IssuedAt + 300 || view.ExpiresAt <= view.IssuedAt)
                throw new LauncherError("同步清单已失效，请核对电脑时间或稍后重新同步。");
            if (view.Game is null or { Length: > 64 } || view.Packages is not { Length: > 0 and <= 512 } ||
                view.Packages.Any(p => p is null || !Regex.IsMatch(p.Sha256 ?? "", @"\A[a-f0-9]{64}\z") ||
                    p.Files is not { Length: > 0 and <= 8192 } || p.Files.Any(f => f is null || string.IsNullOrEmpty(f.Path))) ||
                !new[] { "xiaoye97-BepInEx", "nebula-NebulaMultiplayerMod", "nebula-NebulaMultiplayerModApi", "Zhuguang-Direct" }
                    .All(id => view.Packages.Any(p => p.Id == id))) throw new FormatException();
            return view;
        }
        catch (Exception e) when (e is JsonException or CryptographicException or FormatException or ArgumentException)
        {
            throw new LauncherError("无法核对房主签名或清单格式。未采用这份更新。");
        }
    }

    internal Task<byte[]> Download(SyncPackage package, CancellationToken stop)
    {
        if (!Regex.IsMatch(package.Sha256, @"\A[a-f0-9]{64}\z")) throw new LauncherError("无效的模组摘要。");
        return Read("packages/" + package.Sha256, package.Size, stop);
    }
}

// The complete invitation stays inside the native host after enrollment.
// The file is encrypted with the current Windows user's DPAPI key.
internal sealed record Preferences(string Invitation, bool Hold = false, bool AutoUpdate = true,
    string UpdateChannel = "follow", bool AutoJoin = true)
{
    // Old shortcuts may fall back to an older executable. Write an explicit
    // false for those readers even if they used a different default.
    [JsonPropertyName("AutoLaunch")] public bool LegacyStart { get; init; }
}
internal sealed class SettingsStore(string root)
{
    private static readonly byte[] Entropy = "Zhuguang:Player:1"u8.ToArray();
    private readonly string path = Path.Join(root, "player.dat");
    internal Preferences? Read()
    {
        if (!File.Exists(path)) return null;
        var fi = new FileInfo(path);
        if (fi.Length > 8192 || fi.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        var clear = ProtectedData.Unprotect(File.ReadAllBytes(path), Entropy, DataProtectionScope.CurrentUser);
        try { return JsonSerializer.Deserialize<Preferences>(clear) ?? throw new InvalidDataException(); }
        finally { CryptographicOperations.ZeroMemory(clear); }
    }
    internal void Save(Preferences? value)
    {
        Directory.CreateDirectory(root);
        if (File.Exists(path) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        if (value == null) { File.Delete(path); return; }
        var clear = JsonSerializer.SerializeToUtf8Bytes(value);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var ciphertext = ProtectedData.Protect(clear, Entropy, DataProtectionScope.CurrentUser);
            using (var f = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                f.Write(ciphertext);
                f.Flush(true);
            }
            File.Move(temp, path, true);
        }
        finally { CryptographicOperations.ZeroMemory(clear); if (File.Exists(temp)) File.Delete(temp); }
    }
}

// Older entry points authenticate this exact three-part payload. Keep it opaque to the UI and update ordering.
internal sealed record LegacyRelease(int Schema, string Kind, string Origin, string Version, string Sha256,
    long Size, long IssuedAt, long ExpiresAt);
internal sealed record LauncherRelease(string Version, LegacyRelease Wire)
{
    internal string Sha256 => Wire.Sha256;
    internal long Size => Wire.Size;
    internal long ExpiresAt => Wire.ExpiresAt;
}
// Old parents read PublicKey and Signed. New parents also authenticate the original channel envelope offline.
internal sealed record ReleaseProof(string PublicKey, Envelope Signed,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Envelope? Channel = null);

internal sealed partial class Feed
{
    private sealed record ChannelOffer(int Schema, string Kind, string Channel, string DefaultChannel,
        string DisplayVersion, Envelope Offer);
    internal string? HostChannel { get; private set; }

    internal async Task<ReleaseProof> Offer(CancellationToken stop)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(9));
        var raw = await Read("launcher", 12 * 1024, timeout.Token).ConfigureAwait(false);
        var outer = JsonSerializer.Deserialize<Envelope>(raw, Strict) ?? throw new InvalidDataException();
        var publisher = Convert.ToBase64String(invite.PublicKey);
        HostChannel = null;
        var bytes = VerifySignature(invite.PublicKey, outer);
        using var doc = JsonDocument.Parse(bytes);
        // Older sites serve a plain, signed numeric release. Keep the stored proof readable by older parents.
        if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("kind", out var kind)
            && kind.ValueKind == JsonValueKind.String && kind.GetString() == "zhuguang-launcher-win-x64")
            return new(publisher, outer);
        var route = ParseRoute(bytes);
        if (route.Channel != updateChannel) throw new InvalidDataException();
        HostChannel = route.DefaultChannel;
        return new(publisher, route.Offer, outer);
    }

    private static ChannelOffer ParseRoute(byte[] bytes)
    {
        var route = JsonSerializer.Deserialize<ChannelOffer>(bytes, Strict) ?? throw new InvalidDataException();
        if (route.Schema != 1 || route.Kind != "zhuguang-channel-v1" || route.Channel is not ("follow" or "stable" or "beta") ||
            route.DefaultChannel is not ("stable" or "beta") || route.Offer == null ||
            string.IsNullOrEmpty(route.DisplayVersion)) throw new InvalidDataException();
        _ = AppUpdates.Order(route.DisplayVersion);
        var selected = route.Channel == "follow" ? route.DefaultChannel : route.Channel;
        if (selected == "stable" && route.DisplayVersion.Contains("-beta.", StringComparison.Ordinal))
            throw new LauncherError("当前通道仅接收正式版。");
        return route;
    }

    internal Task GetLauncher(LauncherRelease release, Stream output, IProgress<int> progress, CancellationToken stop)
        => ReadTo("launcher/" + release.Sha256, release.Size, output, progress, stop);

    // Stored offers remain proof of the publisher for already installed versions.
    // A newly downloaded offer must also have a current, short validity window.
    internal static LauncherRelease VerifyRelease(ReleaseProof proof, string pin, long? now, string? expectedOrigin = null)
    {
        var publicKey = Convert.FromBase64String(proof.PublicKey);
        Invite.CheckPublisher(publicKey, pin);
        var raw = VerifySignature(publicKey, proof.Signed);
        var wire = ParseRelease(raw, now, expectedOrigin);
        if (proof.Channel == null) return new(wire.Version, wire);
        var route = ParseRoute(VerifySignature(publicKey, proof.Channel));
        if (route.Offer != proof.Signed) throw new InvalidDataException();
        return new(route.DisplayVersion, wire);
    }

    private static byte[] VerifySignature(byte[] publicKey, Envelope signed)
    {
        var raw = Invite.Decode(signed.Payload);
        using var key = ECDsa.Create();
        key.ImportSubjectPublicKeyInfo(publicKey, out var n);
        if (n != publicKey.Length || key.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value ||
            !key.VerifyData(raw, Invite.Decode(signed.Signature), HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
            throw new LauncherError("启动器更新签名校验失败。");
        return raw;
    }

    private static LegacyRelease ParseRelease(byte[] raw, long? now, string? expectedOrigin)
    {
        var r = JsonSerializer.Deserialize<LegacyRelease>(raw, Strict) ?? throw new InvalidDataException();
        if (r.Schema != 1 || r.Kind != "zhuguang-launcher-win-x64" || r.Origin != (expectedOrigin ?? Invite.TrustedOrigin) ||
            !Version.TryParse(r.Version, out var version) || version.Build < 0 || version.Revision != -1 ||
            version.ToString(3) != r.Version || version.Major > 65534 || version.Minor > 65534 || version.Build > 65534 ||
            r.Size is < 1 or > 192L * 1024 * 1024 || !Regex.IsMatch(r.Sha256 ?? "", @"\A[a-f0-9]{64}\z") ||
            r.IssuedAt < 1 || r.ExpiresAt <= r.IssuedAt || r.ExpiresAt - r.IssuedAt > 300 ||
            (now is long t && (r.IssuedAt > t + 90 || r.ExpiresAt <= t)))
            throw new LauncherError("更新信息无效或过期，请核对电脑时间。");
        return r;
    }
}
