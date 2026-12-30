using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Zhuguang;

// Only this test project includes these substitutes. No DPAPI, key store,
// network connection, Steam discovery or game process is used.
internal enum DataProtectionScope { CurrentUser }

internal static class ProtectedData
{
    private static readonly Dictionary<Guid, byte[]> Saved = [];
    public static byte[] Protect(byte[] clear, byte[] entropy, DataProtectionScope scope)
    {
        var id = Guid.NewGuid();
        Saved.Add(id, clear.ToArray());
        return id.ToByteArray();
    }
    public static byte[] Unprotect(byte[] data, byte[] entropy, DataProtectionScope scope) =>
        data.Length == 16 && Saved.TryGetValue(new Guid(data), out var clear) ? clear.ToArray() : throw new InvalidDataException();
}

internal sealed class Device
{
    internal static int Bindings, Activations;
    internal static bool Mismatch;
    public void Activate(string root) => Activations++;
    public static bool Matches(string root, Invite invite) => Activations > 0 && !Mismatch;
    public static void Detach(string root) => throw new InvalidOperationException("Unexpected detach");
}

internal sealed partial class Feed
{
    private string? deviceSession;
    internal Task<Device> BindDevice(CancellationToken stop)
    {
        stop.ThrowIfCancellationRequested();
        Device.Bindings++;
        deviceSession = "test-only";
        return Task.FromResult(new Device());
    }
}

internal sealed class TestGame : IManagedGame
{
    internal string Kind = "ready";
    internal int Starts, Installs;
    internal string[] Arguments = [];
    internal bool BlockStart;
    public bool Running() => Kind == "busy";
    public GameStatus Inspect() => new(Kind, Path.Join(Path.GetTempPath(), "fixture-only", "private-game"));
    public void Install(GameStatus status) => Installs++;
    public void Remove(GameStatus status) => throw new InvalidOperationException("Unexpected uninstall");
    public Task Start(string profile) => Start(profile, false);
    public Task Start(string profile, bool autoJoin)
    {
        if (BlockStart) throw new LauncherError("模拟启动失败。");
        var preloader = Path.Combine(profile, "BepInEx", "core", "BepInEx.Preloader.dll");
        Arguments = SteamGame.LaunchInfo("fixture", preloader, autoJoin).ArgumentList.ToArray();
        Starts++;
        return Task.CompletedTask;
    }
}

internal sealed class FixtureServer(ECDsa signer) : HttpMessageHandler
{
    internal const string TestMod = "BepInEx/plugins/Demo/main.dll";
    internal string? EntryVersion = "1.0.2";
    internal int Version = 1, Downloads, Manifests, Unexpected;
    internal bool Offline, Rejected, BadSignature, RejectDownload, Busy;
    internal TaskCompletionSource? WaitForCancel;
    internal enum OfferFault { None, Offline, Expired, BadReleaseSignature, BadChannelSignature }
    internal sealed record Offer(string Version, string? DisplayVersion = null, string DefaultChannel = "stable",
        string? Echo = null, bool Legacy = false, OfferFault Fault = OfferFault.None);
    internal Offer Launcher = new(AppUpdates.VersionText);
    internal readonly List<string> LauncherChecks = [], LauncherDownloads = [];
    internal TaskCompletionSource? HoldLauncher;
    private static readonly byte[] InvalidArchive = "offline fixture, never executable"u8.ToArray();
    private readonly Dictionary<string, byte[]> packets = new();
    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static string Encode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    internal string Invitation => "ZG1." + Encode(Encoding.UTF8.GetBytes(Invite.TrustedOrigin))
        + "." + Encode(signer.ExportSubjectPublicKeyInfo()) + "." + Encode(new byte[32]);

    private SyncPackage Package(string id, string path, int version = 1)
    {
        var body = Encoding.UTF8.GetBytes("test file " + id + " " + version);
        using var ms = new MemoryStream();
        using (var archive = new ZipArchive(ms, ZipArchiveMode.Create, true))
        using (var file = archive.CreateEntry(path).Open()) file.Write(body);
        var data = ms.ToArray();
        packets[Hash(data)] = data;
        return new(id, version.ToString(), Hash(data), data.Length, [new(path, Hash(body), body.Length, [])]);
    }

    private byte[] SignedManifest()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        List<SyncPackage> packages =
            [Package("xiaoye97-BepInEx", "BepInEx/core/BepInEx.Preloader.dll"),
             Package("nebula-NebulaMultiplayerMod", TestMod, Version),
             Package("nebula-NebulaMultiplayerModApi", "BepInEx/plugins/Demo/api.dll"),
             Package("Zhuguang-Direct", "BepInEx/plugins/Demo/direct.dll")];
        if (EntryVersion != null)
            packages.Add(Package("Zhuguang-Entry", SyncResult.EntryPath) with { Version = EntryVersion });
        var manifest = new Manifest(1, now, now + 240, "private-manifest-field", packages.ToArray());
        return JsonSerializer.SerializeToUtf8Bytes(Sign(manifest, BadSignature), JsonSerializerOptions.Web);
    }

    private Envelope Sign<T>(T value, bool corrupt)
    {
        var data = JsonSerializer.SerializeToUtf8Bytes(value, JsonSerializerOptions.Web);
        var sig = signer.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        if (corrupt) sig[0] ^= 1;
        return new(Encode(data), Encode(sig));
    }

    private static LegacyRelease Release(Offer source)
    {
        var issued = DateTimeOffset.UtcNow.ToUnixTimeSeconds() - (source.Fault == OfferFault.Expired ? 300 : 0);
        return new(1, "zhuguang-launcher-win-x64", Invite.TrustedOrigin, source.Version,
            Hash(InvalidArchive), InvalidArchive.Length, issued, issued + 240);
    }

    // Simulate the signed selection left by a newer build. No executable is created or run.
    internal void SeedSelection(string root, AppUpdates updates, Offer source)
    {
        var release = new LauncherRelease(source.DisplayVersion ?? source.Version, Release(source));
        var package = new AppUpdates.Package(Guid.NewGuid(), release);
        var offer = Sign(release.Wire, false);
        var route = Sign(new { schema = 1, kind = "zhuguang-channel-v1", channel = "beta",
            defaultChannel = source.DefaultChannel, displayVersion = release.Version, offer }, false);
        var proof = new ReleaseProof(Convert.ToBase64String(signer.ExportSubjectPublicKeyInfo()), offer, route);
        var dir = Directory.CreateDirectory(Path.Join(root, "updates", "build-" + package.Id.ToString("N")));
        File.WriteAllText(Path.Join(dir.FullName, "release.json"), JsonSerializer.Serialize(proof));
        updates.Approve(package);
    }

    private byte[] SignedLauncher(string channel)
    {
        if (Launcher.Fault == OfferFault.Offline) throw new HttpRequestException("private-error");
        var offer = Sign(Release(Launcher), Launcher.Fault == OfferFault.BadReleaseSignature);
        var signed = Launcher.Legacy ? offer : Sign(new
        {
            schema = 1, kind = "zhuguang-channel-v1", channel = Launcher.Echo ?? channel,
            defaultChannel = Launcher.DefaultChannel, displayVersion = Launcher.DisplayVersion ?? Launcher.Version, offer
        }, Launcher.Fault == OfferFault.BadChannelSignature);
        return JsonSerializer.SerializeToUtf8Bytes(signed, JsonSerializerOptions.Web);
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
    {
        if (request.Method != HttpMethod.Get || request.RequestUri?.GetLeftPart(UriPartial.Authority) != Invite.TrustedOrigin
            || request.Headers.Authorization?.Parameter != Invite.Parse(Invitation).Token || request.Headers.Contains("Cookie"))
            throw UnexpectedCall();
        byte[] bytes;
        var path = request.RequestUri.PathAndQuery;
        var channel = request.Headers.TryGetValues("X-Zhuguang-Channel", out var values) ? values.Single() : null;
        if (path.StartsWith("/api/player/launcher", StringComparison.Ordinal)
            ? channel is not ("follow" or "stable" or "beta") : channel != null) throw UnexpectedCall();
        if (path == "/api/player/manifest")
        {
            Manifests++;
            if (WaitForCancel != null)
            {
                WaitForCancel.TrySetResult();
                await Task.Delay(Timeout.InfiniteTimeSpan, stop);
            }
            if (Offline) throw new HttpRequestException("private-error");
            if (Busy) return new(HttpStatusCode.ServiceUnavailable);
            if (Rejected) return new(HttpStatusCode.Unauthorized);
            bytes = SignedManifest();
        }
        else if (path == "/api/player/launcher")
        {
            LauncherChecks.Add(channel!);
            if (Rejected) return new(HttpStatusCode.Unauthorized);
            bytes = SignedLauncher(channel!);
            if (HoldLauncher != null) await HoldLauncher.Task.WaitAsync(stop);
        }
        else if (path == "/api/player/launcher/" + Hash(InvalidArchive))
        {
            LauncherDownloads.Add(channel!);
            bytes = InvalidArchive;
        }
        else if (path.StartsWith("/api/player/packages/", StringComparison.Ordinal))
        {
            Downloads++;
            if (RejectDownload) return new(HttpStatusCode.Unauthorized);
            bytes = packets[path.Split('/').Last()];
        }
        else throw UnexpectedCall();
        return new(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
    }

    private Exception UnexpectedCall()
    {
        Unexpected++;
        return new InvalidOperationException("Unexpected HTTP request");
    }
}
