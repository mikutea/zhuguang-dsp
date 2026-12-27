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
    private static byte[] saved = [];
    public static byte[] Protect(byte[] clear, byte[] entropy, DataProtectionScope scope)
    {
        saved = clear.ToArray();
        return "offline-fixture"u8.ToArray();
    }
    public static byte[] Unprotect(byte[] data, byte[] entropy, DataProtectionScope scope) =>
        data.SequenceEqual("offline-fixture"u8.ToArray()) ? saved.ToArray() : throw new InvalidDataException();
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
    internal bool BlockStart;
    public bool Running() => Kind == "busy";
    public GameStatus Inspect() => new(Kind, Path.Join(Path.GetTempPath(), "fixture-only", "private-game"));
    public void Install(GameStatus status) => Installs++;
    public void Remove(GameStatus status) => throw new InvalidOperationException("Unexpected uninstall");
    public Task Start(string profile)
    {
        if (BlockStart) throw new LauncherError("模拟启动失败。");
        Starts++;
        return Task.CompletedTask;
    }
}

internal sealed class FixtureServer(ECDsa signer) : HttpMessageHandler
{
    internal const string TestMod = "BepInEx/plugins/Demo/main.dll";
    internal int Version = 1, Downloads, Manifests, Unexpected;
    internal bool Offline, Rejected, BadSignature, RejectDownload, Busy;
    internal TaskCompletionSource? WaitForCancel;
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
        var manifest = new Manifest(1, now, now + 240, "private-manifest-field",
            [Package("xiaoye97-BepInEx", "BepInEx/core/BepInEx.Preloader.dll"),
             Package("nebula-NebulaMultiplayerMod", TestMod, Version),
             Package("nebula-NebulaMultiplayerModApi", "BepInEx/plugins/Demo/api.dll"),
             Package("Zhuguang-Direct", "BepInEx/plugins/Demo/direct.dll"),
             Package("Zhuguang-Entry", "BepInEx/plugins/Demo/entry.dll")]);
        var data = JsonSerializer.SerializeToUtf8Bytes(manifest, JsonSerializerOptions.Web);
        var sig = signer.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        if (BadSignature) sig[0] ^= 1;
        return JsonSerializer.SerializeToUtf8Bytes(new Envelope(Encode(data), Encode(sig)), JsonSerializerOptions.Web);
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
    {
        if (request.Method != HttpMethod.Get || request.RequestUri?.GetLeftPart(UriPartial.Authority) != Invite.TrustedOrigin
            || request.Headers.Authorization?.Parameter != Invite.Parse(Invitation).Token || request.Headers.Contains("Cookie"))
            throw UnexpectedCall();
        byte[] bytes;
        var path = request.RequestUri.PathAndQuery;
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
        else if (path == "/api/player/launcher" && Rejected) return new(HttpStatusCode.Unauthorized);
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
