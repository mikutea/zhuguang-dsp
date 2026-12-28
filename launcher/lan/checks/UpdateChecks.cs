using System.Buffers.Text;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Zhuguang;

internal static class UpdateChecks
{
    private const string Releases = "https://github.com/mikutea/zhuguang-dsp/releases/";
    private const string Latest = Releases + "latest/download/" + LanRelease.Manifest;
    private const string Cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/123/";
    private static string Instance(Guid seed) => @"Local\Zhuguang-LAN-test-" + seed.ToString("N");

    internal static void Child(Guid seed, Guid id, bool ready)
    {
        using var transfer = new LanTransfer(Instance(seed));
        if (transfer.Enter(true) && ready) transfer.Ready(id);
    }

    private static bool Handoff(bool ready, Action approve)
    {
        var seed = Guid.NewGuid();
        using var transfer = new LanTransfer(Instance(seed));
        Assert(transfer.Enter(false), "parent acquired test lock");
        bool duplicate = false;
        var thread = new Thread(() =>
        {
            using var competing = new LanTransfer(Instance(seed));
            duplicate = competing.Enter(false);
        });
        thread.Start();
        thread.Join();
        Assert(!duplicate, "second launcher blocked");
        return transfer.Start(id =>
        {
            // Only the test assembly is executed, never the newly built player or Steam.
            var info = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true };
            if (Path.GetFileNameWithoutExtension(info.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
                info.ArgumentList.Add(typeof(UpdateChecks).Assembly.Location);
            info.ArgumentList.Add("--handoff");
            info.ArgumentList.Add(seed.ToString("N"));
            info.ArgumentList.Add(id.ToString("N"));
            info.ArgumentList.Add(ready ? "ready" : "exit");
            return Process.Start(info)!;
        }, approve);
    }

    private sealed class Stub(Func<Uri, HttpResponseMessage> reply) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Assert(request.Method == HttpMethod.Get && request.Content == null &&
                request.Headers.Authorization == null && !request.Headers.Contains("Cookie"), "anonymous GET only");
            token.ThrowIfCancellationRequested();
            return Task.FromResult(reply(request.RequestUri!));
        }
    }

    private static HttpResponseMessage Redirect(string url) => new(HttpStatusCode.Redirect) { Headers = { Location = new Uri(url) } };
    private static HttpResponseMessage Body(byte[] bytes) => new(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
    private static void Assert(bool ok, string step)
    {
        if (!ok) throw new Exception("FAIL " + step);
    }

    private static async Task Refuse(Func<Task> operation, string step)
    {
        try { await operation(); }
        catch (Exception e) when (e is InvalidDataException or LauncherError or FormatException or JsonException or
            CryptographicException or HttpRequestException or BadImageFormatException or OperationCanceledException) { return; }
        throw new Exception("Unexpected acceptance of " + step);
    }

    private static byte[] Zip(IEnumerable<(string Name, byte[] Data)> files)
    {
        using var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
            foreach (var (name, data) in files)
            {
                using var entry = zip.CreateEntry(name, CompressionLevel.NoCompression).Open();
                entry.Write(data);
            }
        return stream.ToArray();
    }

    internal static async Task VerifyRelease(string directory, string manifest)
    {
        if (Path.Exists(directory)) throw new Exception("Use a fresh test directory");
        var cache = WorldBundle.LocalPath(directory);
        var feed = new LanFeed(() => throw new Exception("Offline verification requested a network connection"));
        var player = new LanUpdates(cache, () => false, feed, version: new Version(0, 0, 0));
        var offer = await player.Check(false, WorldBundle.LocalPath(manifest), default) ?? throw new InvalidDataException();
        var package = await player.Prepare(offer, null, default);
        player.Queue(package);
        Assert(player.Switch(true, (_, approve) => { approve(); return true; }, out bool failed) && !failed,
            "release handoff verification");
        Assert(player.Switch(false, (_, _) => true, out failed) && !failed, "offline release verification");
        Console.WriteLine($"PASS signed stable manifest and LAN {package.Release.Version}, archive and cached Windows image");
    }

    internal static async Task Run(string directory, string source)
    {
        if (Path.Exists(directory)) throw new Exception("Use a fresh test directory");
        var top = Directory.CreateDirectory(WorldBundle.LocalPath(directory)).FullName;
        var cache = Path.Join(top, "cache");
        var room = Path.Join(top, "world.zglan");
        var profile = Path.Join(top, "personal.dll");
        File.WriteAllText(room, "original room");
        File.WriteAllText(profile, "original personal plugin");
        source = WorldBundle.LocalPath(source);
        var image = Path.Join(source, LanUpdates.Exe);
        string version = FileVersionInfo.GetVersionInfo(image).ProductVersion!;
        var current = Version.Parse(version);
        var older = new Version(0, 0, 0);
        var archive = Zip(Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories)
            .Select(p => (Path.GetRelativePath(source, p).Replace('\\', '/'), File.ReadAllBytes(WorldBundle.LocalPath(p)))));
        var digest = ProfileFiles.Hash(archive);
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        byte[] spki = key.ExportSubjectPublicKeyInfo();
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        string Json(string v, long size, string hash, long? timestamp = null)
        {
            object Asset(string kind) => new { name = $"Zhuguang-{kind}-{v}-win-x64.zip", sha256 = hash, size };
            return JsonSerializer.Serialize(new
            {
                schema = 1, kind = "zhuguang-stable-win-x64", version = v, publishedAt = timestamp ?? now,
                assets = new { host = Asset("Host"), lan = Asset("LAN"), site = Asset("Site") }
            });
        }
        byte[] Sign(string text)
        {
            var data = Encoding.UTF8.GetBytes(text);
            var sig = key.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
            return JsonSerializer.SerializeToUtf8Bytes(new
            {
                payload = Base64Url.EncodeToString(data), signature = Base64Url.EncodeToString(sig)
            });
        }
        var good = Json(version, archive.Length, digest);
        var proof = Sign(good);
        using var embedded = ECDsa.Create();
        var actualKey = LanRelease.PublicSpki();
        embedded.ImportSubjectPublicKeyInfo(actualKey, out var consumed);
        Assert(consumed == actualKey.Length && embedded.ExportParameters(false).Curve.Oid.Value ==
            ECCurve.NamedCurves.nistP256.Oid.Value, "embedded signing key format");
        var verified = LanRelease.Verify(proof, spki, now);
        Assert(verified.Version == version && verified.Sha256 == digest && verified.Size == archive.Length, "signed manifest");
        await Refuse(() => Task.FromResult(LanRelease.Verify(proof, LanRelease.PublicSpki(), now)), "untrusted test signer");
        var changed = proof.ToArray();
        changed[20] = changed[20] == 'A' ? (byte)'B' : (byte)'A';
        await Refuse(() => Task.FromResult(LanRelease.Verify(changed, spki, now)), "tampered signature");
        var padded = Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(proof).Replace("\"}", "=\"}"));
        await Refuse(() => Task.FromResult(LanRelease.Verify(padded, spki, now)), "non-canonical base64url");
        foreach (var text in new[] { good.Replace("Host-", "Bad-"), good.Replace("LAN-", "../"), good.Replace("Site-", "BAD-"),
            good.Replace("win-x64", "win-arm64"), good.Replace("schema", "other"), "{\"schema\":1," + good[1..],
            Json(version, 0, digest), Json(version, LanRelease.MaxZip + 1, digest), Json(version, 1, digest.ToUpperInvariant()),
            Json(version, 1, digest, now + 301), Json("1.0.65535", 1, digest), Json("1.0.01", 1, digest),
            Json("1.0.2-rc", 1, digest), Json("1.2.3.4", 1, digest), Json("1.2.3\n", 1, digest) })
            await Refuse(() => Task.FromResult(LanRelease.Verify(Sign(text), spki, now)), "manifest validation");
        await Refuse(() => Task.FromResult(LanRelease.Verify(new byte[LanRelease.MaxManifest + 1], spki, now)), "manifest cap");
        Console.WriteLine("PASS embedded key, test P-256 signature, strict stable assets/version, timestamp, size, tampering");

        int requests = 0;
        var tagged = Releases + "download/v" + version + "/";
        var alternate = new LanFeed(() => new Stub(url =>
        {
            if (url.AbsoluteUri == Latest)
                return Redirect("https://objects.githubusercontent.com/github-production-release-asset-2e65be/123/proof");
            var result = Body(proof);
            result.Content.Headers.ContentEncoding.Add("identity");
            return result;
        }));
        Assert((await alternate.Manifest(default)).SequenceEqual(proof), "GitHub object storage");
        var feed = new LanFeed(() => new Stub(url =>
        {
            requests++;
            string value = url.AbsoluteUri;
            if (value == Latest) return Redirect(tagged + LanRelease.Manifest);
            if (value == tagged + LanRelease.Manifest) return Redirect(Cdn + "metadata?temporary=1");
            if (value == Cdn + "metadata?temporary=1") return Body(proof);
            if (value == tagged + verified.Name) return Redirect(Cdn + "binary");
            if (value == Cdn + "binary") return Body(archive);
            throw new Exception("Unexpected network request");
        }));
        foreach (var destination in new[] { "https://example.invalid/launcher", "http://github.com/", "https://github.com/other",
            "https://release-assets.githubusercontent.com.invalid/github-production-release-asset/123/",
            "https://release-assets.githubusercontent.com:8443/github-production-release-asset/123/",
            "https://release-assets.githubusercontent.com/private", tagged + "other.json", Latest })
        {
            int attempts = 0;
            var invalid = new LanFeed(() => new Stub(_ => { attempts++; return Redirect(destination); }));
            await Refuse(() => invalid.Manifest(default), "redirect escape");
            Assert(attempts == 1, "rejected destination not contacted");
        }
        await Refuse(() => new LanFeed(() => new Stub(_ => Body(new byte[LanRelease.MaxManifest + 1])))
            .Manifest(default), "overlong feed");
        await Refuse(() => LanFeed.Copy(new MemoryStream([1, 2, 3]), Stream.Null, 2, true, null, default), "unbounded reader");
        await Refuse(() => LanFeed.Copy(new MemoryStream([1]), Stream.Null, 2, true, null, default), "short body");
        bool busy = false;
        LanUpdates Client(Version? running = null) => new(cache, () => busy, feed, spki, running ?? older);
        var client = Client();
        Assert(!client.Automatic && await client.Check(true, null, default) == null && requests == 0 &&
            !Directory.Exists(cache), "default no network or writes");
        busy = true;
        await Refuse(() => client.Check(false, null, default), "game running");
        Assert(requests == 0, "no checks while playing");
        busy = false;
        var manual = await client.Check(false, null, default) ?? throw new Exception("missing manual offer");
        Assert(requests == 3 && !client.Automatic && !Directory.Exists(cache), "manual check without opt-in");
        Assert(await Client(current).Check(false, null, default) == null &&
            await Client(new Version(65534, 65534, 65534)).Check(false, null, default) == null, "no same version or downgrade");
        client.SetAutomatic(true);
        Assert(Client().Automatic, "persistent opt-in");
        var outage = new LanUpdates(cache, () => false, new LanFeed(() => new Stub(_ => throw new HttpRequestException())), spki, older);
        await Refuse(() => outage.Check(true, null, default), "network failure");
        await Refuse(() => client.Check(true, null, new CancellationToken(true)), "cancel before download");
        var auto = await Client().Check(true, null, default) ?? throw new Exception("missing automatic offer");
        Assert(auto.Release == manual.Release, "same release for automatic and manual");
        var package = await client.Prepare(auto, null, default);
        busy = true;
        await Refuse(() => Task.Run(() => client.Queue(package)), "game started during update");
        busy = false;
        client.Queue(package);
        busy = true;
        Assert(!client.Switch(true, (_, _) => throw new Exception("started during game"), out var failed) && !failed,
            "game prevents activation");
        busy = false;
        Assert(!client.Switch(true, (_, acknowledge) => Handoff(false, acknowledge), out failed) && failed,
            "early exit must restore portable player");
        await Refuse(() => client.Check(true, null, default), "failed trial not retried automatically");
        Assert(await client.Check(false, null, default) != null, "manual retry");
        client.SetAutomatic(false);
        int stopped = requests;
        Assert(!Client().Automatic && await client.Check(true, null, default) == null && requests == stopped, "opt-out");
        Console.WriteLine("PASS GitHub redirect allowlist, bounded reader, default offline, manual and automatic flows, game guard, failed restart");

        var path = Path.Join(top, LanRelease.Manifest);
        var zip = Path.Join(top, verified.Name);
        var inert = "invalid program"u8.ToArray();
        foreach (var malicious in new[] { Zip([(LanUpdates.Exe, inert)]), Zip([("../" + LanUpdates.Exe, inert)]),
            Zip([(LanUpdates.Exe, inert), (LanUpdates.Exe.ToUpperInvariant(), inert)]),
            Zip([(LanUpdates.Exe, inert), ("world.zglan", inert)]), Zip([("program.exe", inert)]) })
        {
            File.WriteAllBytes(zip, malicious);
            File.WriteAllBytes(path, Sign(Json(version, malicious.Length, ProfileFiles.Hash(malicious))));
            var invalid = await client.Check(false, path, default);
            await Refuse(() => client.Prepare(invalid!, null, default), "invalid signed ZIP or executable");
        }
        File.WriteAllBytes(path, proof);
        File.WriteAllBytes(zip, inert);
        var imported = await client.Check(false, path, default) ?? throw new Exception("offline offer");
        await Refuse(() => client.Prepare(imported, null, default), "size mismatch");
        File.WriteAllBytes(zip, archive);
        File.WriteAllBytes(path, Sign(Json(version, archive.Length, new string('0', 64))));
        var damaged = await client.Check(false, path, default);
        await Refuse(() => client.Prepare(damaged!, null, default), "wrong archive digest");
        var wrong = new LanUpdates.Offer(new("65534.0.0", digest, archive.Length),
            Sign(Json("65534.0.0", archive.Length, digest)), zip);
        await Refuse(() => client.Prepare(wrong, null, default), "wrong product version");
        File.WriteAllBytes(path, proof);
        var queued = await client.Prepare(imported, null, default);
        client.Queue(queued);
        bool ready = false;
        Assert(client.Switch(true, (_, approve) => Handoff(true, () => { approve(); ready = true; }), out failed) &&
            !failed && ready, "acknowledged trial");
        string? cached = null;
        Assert(Client().Switch(false, (exe, _) => { cached = exe; return true; }, out failed) && !failed &&
            cached != null && requests == stopped, "offline cached boot");
        File.WriteAllText(cached!, "tampered");
        bool opened = false;
        Assert(!client.Switch(false, (_, _) => opened = true, out failed) && failed && !opened,
            "cache tamper rejected before launch");
        Assert(!client.Switch(false, (_, _) => opened = true, out failed) && !failed && !opened,
            "portable fallback available");
        File.WriteAllBytes(path, Sign(Json("0.0.1", archive.Length, digest)));
        Assert(await client.Check(false, path, default) == null, "high-water version survives rollback");
        Assert(File.ReadAllText(room) == "original room" && File.ReadAllText(profile) == "original personal plugin" &&
            File.Exists(image) && ProfileFiles.Hash(File.ReadAllBytes(zip)) == digest &&
            requests == stopped, "no change to world, profile, local ZIP, or original EXE");
        Console.WriteLine("PASS signed offline import, malformed ZIP and EXE rejection, single instance, acknowledged handoff, cache tamper and recovery");
    }
}
