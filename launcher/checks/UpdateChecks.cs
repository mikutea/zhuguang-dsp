using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Zhuguang;

internal static class UpdateChecks
{
    private static void Assert(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException(step);
    }
    private static void Refused(Action action, string step)
    {
        try { action(); }
        catch (Exception e) when (e is LauncherError or InvalidDataException or OperationCanceledException) { return; }
        throw new InvalidOperationException("Unexpected acceptance: " + step);
    }
    private static string Encode(byte[] value) => Convert.ToBase64String(value).TrimEnd('=').Replace('+','-').Replace('/','_');
    private sealed class NoGame : IGame
    {
        public GameStatus Inspect() => new("ready", "测试环境");
        internal bool Live;
        public bool Running() => Live;
        public Task Start(string profile) => throw new InvalidOperationException("No real game in checks");
    }

    private sealed class Server(Invite invite, ECDsa key, byte[] zip, LegacyRelease current) : HttpMessageHandler
    {
        internal int Offers, Packages;
        internal bool BadSignature, Corrupt;
        internal LegacyRelease Release = current;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken stop)
        {
            Assert(req.Method == HttpMethod.Get && req.RequestUri?.GetLeftPart(UriPartial.Authority) == Invite.TrustedOrigin &&
                   req.Headers.Authorization?.Scheme == "Bearer" && req.Headers.Authorization.Parameter == invite.Token &&
                   !req.Headers.Contains("Cookie"), "request boundary");
            byte[] data;
            if (req.RequestUri!.PathAndQuery == "/api/player/launcher")
            {
                Offers++;
                var payload = JsonSerializer.SerializeToUtf8Bytes(Release, JsonSerializerOptions.Web);
                var signature = key.SignData(payload, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
                if (BadSignature) signature[0] ^= 1;
                data = JsonSerializer.SerializeToUtf8Bytes(new Envelope(Encode(payload), Encode(signature)), JsonSerializerOptions.Web);
            }
            else
            {
                Assert(req.RequestUri.PathAndQuery == "/api/player/launcher/" + Release.Sha256, "content path");
                Packages++;
                data = Corrupt ? [1, 2, 3] : zip;
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(data) });
        }
    }

    private sealed class Cancel(CancellationTokenSource source) : IProgress<int>
    {
        public void Report(int value) { if (value > 0) source.Cancel(); }
    }

    internal static int Run(string probe, string folder, bool site = false)
    {
        var local = Path.GetFullPath(folder);
        Assert(!Directory.Exists(local), "needs a fresh test root");
        var root = site ? Invite.SiteFolder(local, Invite.TrustedOrigin) : local;
        var child = Directory.CreateDirectory(Path.Join(local, "child")).FullName;
        Environment.SetEnvironmentVariable("ZHUGUANG_TEST_WINDOW", child);
        Environment.SetEnvironmentVariable("ZHUGUANG_TEST_LOCAL", site ? local : null);
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var pub = key.ExportSubjectPublicKeyInfo();
        var pin = Convert.ToHexStringLower(SHA256.HashData(pub));
        var invite = new Invite(new Uri(Invite.TrustedOrigin), pub, Encode(RandomNumberGenerator.GetBytes(32)));
        var invitation = "ZG1." + Encode(Encoding.UTF8.GetBytes(Invite.TrustedOrigin)) + "." + Encode(pub) + "." + invite.Token;
        var image = System.Diagnostics.FileVersionInfo.GetVersionInfo(probe);
        var target = new Version(image.FileMajorPart, image.FileMinorPart, image.FileBuildPart);
        Assert(target > Version.Parse(AppUpdates.VersionText), "probe must be newer than source");
        byte[] Archive(byte[] publicKey)
        {
            using var bytes = new MemoryStream();
            using (var zip = new ZipArchive(bytes, ZipArchiveMode.Create, true))
            {
                using (var entry = zip.CreateEntry("Zhuguang.exe", CompressionLevel.NoCompression).Open())
                using (var file = File.OpenRead(probe)) file.CopyTo(entry);
                if (site)
                {
                    using var binding = zip.CreateEntry("site.json").Open();
                    JsonSerializer.Serialize(binding, new { schema = 1, version = target.ToString(),
                        origin = Invite.TrustedOrigin, publicKey = Encode(publicKey) });
                }
            }
            return bytes.ToArray();
        }
        var raw = Archive(pub);
        long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var release = new LegacyRelease(1, "zhuguang-launcher-win-x64", Invite.TrustedOrigin, target.ToString(),
            Convert.ToHexStringLower(SHA256.HashData(raw)), raw.Length, now, now + 300);
        var server = new Server(invite, key, raw, release);
        using var http = new HttpClient(server);
        var feed = new Feed(invite, http);
        var game = new NoGame();
        var updates = new AppUpdates(root, pin, game.Running);
        string Check(bool manual = true) => updates.Check(feed, manual, new Progress<int>(), CancellationToken.None).GetAwaiter().GetResult();
        Assert(JsonSerializer.Deserialize<Preferences>("{\"Invitation\":\"test\",\"AutoLaunch\":false}")!.AutoUpdate, "old settings");
        var store = new SettingsStore(root);
        store.Save(new Preferences(invitation) { LegacyStart = true });
        Coordinator Open()
        {
            var view = new Coordinator(root, null, http, game, _ => { }) { Updates = updates };
            view.Handle(new("ready")).GetAwaiter().GetResult();
            return view;
        }
        server.Release = release with { Version = AppUpdates.VersionText };
        var ui = Open();
        Assert(server.Offers == 1 && ui.State.Phase == "ready" && ui.State.AutoUpdate && !store.Read()!.LegacyStart,
            "bound update check must retire the legacy start preference");
        ui.Handle(new("updatePreference", AutoUpdate: false)).GetAwaiter().GetResult();
        ui = Open();
        Assert(server.Offers == 1 && !ui.State.AutoUpdate, "opt out");
        ui.Handle(new("checkUpdate")).GetAwaiter().GetResult();
        Assert(server.Offers == 2 && !store.Read()!.AutoUpdate, "manual check");
        store.Save(new Preferences(invitation));
        game.Live = true;
        Assert(Open().State.Phase == "running" && server.Offers == 2, "running must skip everything");
        Refused(() => Check(), "game running");
        game.Live = false;
        store.Save(null);
        server.Release = release with { Version = "1.1.0" };
        Check();
        foreach (var bad in new [] { release with { Origin = "https://another.invalid" }, release with { Kind = "mods" },
                                     release with { IssuedAt = now - 500, ExpiresAt = now - 200 } })
        {
            server.Release = bad;
            Refused(() => Check(), "bad scope or expiration");
        }
        server.Release = release;
        server.BadSignature = true;
        Refused(() => Check(), "invalid signature");
        server.BadSignature = false;
        Refused(() => new AppUpdates(root, new string('0', 64), game.Running)
            .Check(feed, false, new Progress<int>(), default).GetAwaiter().GetResult(), "untrusted key");
        Assert(server.Packages == 0, "no downloads before validation");
        server.Corrupt = true;
        Refused(() => Check(), "truncated archive");
        server.Corrupt = false;
        using var stop = new CancellationTokenSource();
        Refused(() => updates.Check(feed, true, new Cancel(stop), stop.Token).GetAwaiter().GetResult(), "cancel");
        server.Release = release with { Version = new Version(target.Major, target.Minor, target.Build + 1).ToString() };
        Refused(() => Check(), "wrong executable version");
        Assert(updates.Installed() == null && updates.Pending == null &&
               !Directory.EnumerateDirectories(Path.Join(root, "updates")).Any(), "no partial activation");
        Console.WriteLine("PASS preferences / game busy / version / signature / origin / stale / cancel / corrupt / binary identity");
        server.Release = release;
        Check(false);
        var next = updates.Pending!;
        using var gate = new Mutex(true);
        bool owner = true;
        Environment.SetEnvironmentVariable("ZHUGUANG_TEST_EXIT", "1");
        Assert(!Program.Transfer(updates, next, gate, ref owner, true) && owner, "failed boot must return ownership");
        updates.Reject(next);
        Environment.SetEnvironmentVariable("ZHUGUANG_TEST_EXIT", null);
        updates = new(root, pin, game.Running);
        var count = server.Packages;
        Refused(() => Check(false), "automatic retry loop");
        Assert(server.Packages == count && updates.Installed() == null, "failed trial remains inactive");
        Console.WriteLine("PASS failed startup / ownership / bad build suppression");
        if (site)
        {
            // A 1.6.2 parent doesn't understand site.json. Even a correctly signed
            // offer must not let a mismatched binding switch the child or its feed.
            store.Save(new Preferences(invitation, AutoUpdate: false));
            using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var bad = Archive(other.ExportSubjectPublicKeyInfo());
            var wrong = release with { Size = bad.Length, Sha256 = Convert.ToHexStringLower(SHA256.HashData(bad)) };
            using var alternate = new HttpClient(new Server(invite, key, bad, wrong));
            var mismatch = new AppUpdates(root, pin, game.Running);
            try { mismatch.Check(new Feed(invite, alternate), true, new Progress<int>(), default).GetAwaiter().GetResult(); }
            catch (LauncherError) { }
            if (mismatch.Pending is { } invalid)
            {
                Assert(!Program.Transfer(mismatch, invalid, gate, ref owner, true) && owner, "reject signer switch");
                mismatch.Reject(invalid);
            }
            Assert(mismatch.Installed() == null && store.Read()!.Invitation == invitation, "preserve old binding");
            Console.WriteLine("PASS signed archive with wrong site key rejected before activation");
        }
        Check(true);
        next = updates.Pending!;
        Assert(Program.Transfer(updates, next, gate, ref owner, true) && !owner, "successful transfer");
        updates = new(root, pin, game.Running);
        Assert(updates.Installed() == next, "new selection persisted after ready");
        bool WindowReady(string mode) => SpinWait.SpinUntil(() =>
        {
            try { return File.ReadAllText(Path.Join(child, "ui-ok")) == release.Version + " " + mode; }
            catch (IOException) { return false; }
        }, 15000);
        Assert(WindowReady("manual"), "real WebView UI");
        if (site)
        {
            Assert(store.Read()!.Invitation == invitation && File.Exists(Path.Join(root, "publisher.dat")),
                "original credential and local pin");
            using var reopened = new Mutex(true);
            owner = true;
            Assert(Program.Transfer(updates, next, reopened, ref owner, false) && !owner &&
                WindowReady("installed"), "reopen cached site with old entry");
            Console.WriteLine("PASS prior DPAPI invitation / site identity / real bound window / subsequent offline reopen");
        }
        var package = Path.Join(root, "updates", "build-" + next.Id.ToString("N"), "launcher.zip");
        File.WriteAllBytes(package, [1]);
        Refused(() => updates.Start(next, Guid.NewGuid(), false, false), "offline tampering");
        updates.Reject(next);
        Assert(updates.Installed() == null, "tampered selection fallback");
        Console.WriteLine($"PASS {AppUpdates.VersionText} -> {release.Version} real window / acknowledgement / offline tamper fallback");
        return 0;
    }
}
