using System.Buffers.Text;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Zhuguang;

// A stable manifest carries no executable URLs. Only the embedded public key can authenticate
// the exact UTF-8 payload, both for an offline import and for a GitHub release.
internal sealed record LanRelease(string Version, string Sha256, long Size)
{
    internal const int MaxManifest = 16 << 10;
    internal const int MaxZip = 192 << 20;
    internal const string Manifest = "zhuguang-stable.json";
    internal string Name => $"Zhuguang-LAN-{Version}-win-x64.zip";
    private sealed record PublicKey(string Spki);
    private sealed record Envelope(string Payload, string Signature);
    private sealed record Asset(string Name, string Sha256, long Size);
    private sealed record Assets(Asset Host, Asset Lan, Asset Site);
    private sealed record Payload(int Schema, string Kind, string Version, long PublishedAt, Assets Assets);
    internal static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        MaxDepth = 6
    };

    private static byte[] Decode(string text)
    {
        var bytes = Base64Url.DecodeFromChars(text);
        if (bytes.Length == 0 || Base64Url.EncodeToString(bytes) != text) throw new InvalidDataException();
        return bytes;
    }

    internal static byte[] PublicSpki()
    {
        using var resource = typeof(LanRelease).Assembly.GetManifestResourceStream("Zhuguang.UpdateKey")!;
        return Decode((JsonSerializer.Deserialize<PublicKey>(resource, Json) ?? throw new InvalidDataException()).Spki);
    }

    internal static bool ValidVersion(string value) => value.Length is >= 5 and <= 17 &&
        System.Version.TryParse(value, out var v) && v.Build >= 0 && v.Revision < 0 &&
        v.Major < 65535 && v.Minor < 65535 && v.Build < 65535 && v.ToString(3) == value;

    internal static LanRelease Verify(byte[] json, byte[] spki, long now)
    {
        if (json.Length is < 1 or > MaxManifest) throw new InvalidDataException();
        var envelope = JsonSerializer.Deserialize<Envelope>(json, Json) ?? throw new InvalidDataException();
        var signed = Decode(envelope.Payload);
        var signature = Decode(envelope.Signature);
        using var verifier = ECDsa.Create();
        verifier.ImportSubjectPublicKeyInfo(spki, out int used);
        if (used != spki.Length || signature.Length != 64 ||
            verifier.ExportParameters(false).Curve.Oid.Value != ECCurve.NamedCurves.nistP256.Oid.Value ||
            !verifier.VerifyData(signed, signature, HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
            throw new InvalidDataException();

        var payload = JsonSerializer.Deserialize<Payload>(signed, Json) ?? throw new InvalidDataException();
        bool Valid(Asset file, string label) => file.Name == $"Zhuguang-{label}-{payload.Version}-win-x64.zip"
            && ProfileFiles.Digest(file.Sha256) && file.Sha256.ToLowerInvariant() == file.Sha256
            && file.Size is > 0 and <= MaxZip;
        if (payload.Schema != 1 || payload.Kind != "zhuguang-stable-win-x64" || !ValidVersion(payload.Version) ||
            payload.PublishedAt <= 0 || payload.PublishedAt > now + 300 ||
            !Valid(payload.Assets.Host, "Host") || !Valid(payload.Assets.Lan, "LAN") || !Valid(payload.Assets.Site, "Site"))
            throw new InvalidDataException();
        return new(payload.Version, payload.Assets.Lan.Sha256, payload.Assets.Lan.Size);
    }
}

internal sealed class LanFeed(Func<HttpMessageHandler>? transport = null)
{
    private const string Repo = "/mikutea/zhuguang-dsp/releases/";
    private const string Download = Repo + "download/v";
    private const string Site = "https://github.com";

    // GitHub resolves "latest" to the tagged release, then redirects the file to its asset CDN.
    // Never forward an arbitrary Location, cookie, credential, path or room value.
    private static bool RedirectAllowed(Uri from, Uri next, bool latest)
    {
        if (from.Host != "github.com" || next.Scheme != "https" || !next.IsDefaultPort ||
            next.UserInfo != "" || next.Fragment != "") return false;
        if (next.Host is "release-assets.githubusercontent.com" or "objects.githubusercontent.com")
            return Regex.IsMatch(next.AbsolutePath, @"\A/github-production-release-asset(?:-[a-z0-9]{6,12})?/");
        var path = next.AbsolutePath;
        var suffix = "/" + LanRelease.Manifest;
        return latest && next.Host == "github.com" && next.Query == "" &&
            path.StartsWith(Download, StringComparison.Ordinal) && path.EndsWith(suffix, StringComparison.Ordinal)
            && LanRelease.ValidVersion(path[Download.Length..^suffix.Length]);
    }

    internal async Task<byte[]> Manifest(CancellationToken token)
    {
        using var bytes = new MemoryStream();
        await Fetch(new(Site + Repo + "latest/download/" + LanRelease.Manifest), bytes, null, null, token);
        return bytes.ToArray();
    }

    internal Task DownloadZip(LanRelease release, Stream output, IProgress<int>? progress, CancellationToken token)
    {
        if (!LanRelease.ValidVersion(release.Version)) throw new InvalidDataException();
        return Fetch(new(Site + Download + release.Version + "/" + release.Name), output, release.Size, progress, token);
    }

    private async Task Fetch(Uri url, Stream output, long? size, IProgress<int>? progress, CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(size == null ? 10 : 600));
        using var client = new HttpClient(transport?.Invoke() ?? new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = DecompressionMethods.None,
            ConnectTimeout = TimeSpan.FromSeconds(5), MaxResponseHeadersLength = 32, ActivityHeadersPropagator = null
        }) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Zhuguang-LAN");
        client.DefaultRequestHeaders.AcceptEncoding.ParseAdd("identity");
        long limit = size ?? LanRelease.MaxManifest;
        for (var hops = 0; ; hops++)
        {
            using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token)
                .ConfigureAwait(false);
            if ((int)response.StatusCode is 301 or 302 or 303 or 307 or 308)
            {
                if (hops >= 2 || response.Headers.Location is not { } location ||
                    !Uri.TryCreate(url, location, out var next) || !RedirectAllowed(url, next, size == null && hops == 0))
                    throw new InvalidDataException();
                url = next;
                continue;
            }
            var headers = response.Content.Headers;
            if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException();
            if (headers.ContentEncoding.Any(value => !string.Equals(value, "identity", StringComparison.OrdinalIgnoreCase)) ||
                headers.ContentRange != null ||
                headers.ContentLength is long n && (n < 1 || n > limit || size.HasValue && n != size))
                throw new InvalidDataException();
            await using var input = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
            await Copy(input, output, limit, size.HasValue, progress, timeout.Token).ConfigureAwait(false);
            return;
        }
    }

    internal static async Task Copy(Stream input, Stream output, long limit, bool exact, IProgress<int>? progress,
        CancellationToken token)
    {
        byte[] buffer = new byte[81920];
        long count = 0;
        int previous = -1;
        int read;
        while ((read = await input.ReadAsync(buffer, token).ConfigureAwait(false)) != 0)
        {
            if ((count += read) > limit) throw new InvalidDataException();
            await output.WriteAsync(buffer.AsMemory(0, read), token).ConfigureAwait(false);
            int percent = (int)(100 * count / limit);
            if (percent != previous) progress?.Report(previous = percent);
        }
        if (count == 0 || exact && count != limit) throw new InvalidDataException();
    }
}
