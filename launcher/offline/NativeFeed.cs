using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Zhuguang;

// Only the offline project contains this reader. It consumes the temporary
// Node fixture, not an external server, real invite or Windows credential.
internal sealed class NativeFeed(string source, string token, bool device) : HttpMessageHandler
{
    private int requests;
    private static string Encode(byte[] data) =>
        Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
    {
        var uri = request.RequestUri!;
        if (request.Method != HttpMethod.Get || uri.GetLeftPart(UriPartial.Authority) != Invite.TrustedOrigin ||
            request.Headers.Authorization?.Parameter != token || request.Headers.Contains("Cookie"))
            throw new InvalidDataException("unexpected request");
        requests++;
        var file = uri.PathAndQuery switch
        {
            "/api/player/manifest" => "manifest.json",
            "/api/player/launcher" => "offer.json",
            var url when Regex.IsMatch(url, @"\A/api/player/launcher/[a-f0-9]{64}\z") => "launcher-release/launcher.zip",
            var url when Regex.IsMatch(url, @"\A/api/player/packages/[a-f0-9]{64}\z")
                && request.Headers.Contains("X-Zhuguang-Session") == device => url[^64..] + ".zip",
            _ => throw new InvalidDataException("unexpected API path")
        };
        return new(HttpStatusCode.OK) { Content = new ByteArrayContent(await File.ReadAllBytesAsync(Path.Join(source, file), stop)) };
    }

    internal static async Task Check(string source, string root)
    {
        if (AppUpdates.PinnedKey.Length != 64) throw new InvalidDataException("missing test pin");
        var token = Encode(RandomNumberGenerator.GetBytes(32));
        var spki = await File.ReadAllBytesAsync(Path.Join(source, "spki.der"));
        string Code(string site, byte[] key) => "ZG1." + Encode(Encoding.UTF8.GetBytes(site)) + "." + Encode(key) + "." + token;
        var invitation = Code(Invite.TrustedOrigin, spki);
        var invite = Invite.Parse(invitation);
        var manifest = Feed.Verify(await File.ReadAllBytesAsync(Path.Join(source, "manifest.json")),
            invite, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var requiresDevice = manifest.Packages.Any(p => p.Id == "Zhuguang-Entry");
        var server = new NativeFeed(source, token, requiresDevice);
        using var http = new HttpClient(server);
        var game = new TestGame();
        var app = new Coordinator(root, null, http, game, _ => { });
        await app.Handle(new("ready"));
        using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var wrongPort = new UriBuilder(invite.Origin) { Port = invite.Origin.IsDefaultPort ? 9443 : 443 };
        foreach (var invalid in new[] { Code(Invite.TrustedOrigin, other.ExportSubjectPublicKeyInfo()),
                                      Code(wrongPort.Uri.GetLeftPart(UriPartial.Authority), spki) })
        {
            await app.Handle(new("setup", invalid, false));
            if (server.requests != 0 || app.State.Bound || app.ActiveFolder() != null)
                throw new InvalidOperationException("incorrect key or port reached the server");
        }
        await app.Handle(new("setup", invitation, false));
        if (app.State.Phase != "ready" || app.State.DeviceBound != requiresDevice || app.State.Mods.Length < 3 ||
            app.State.Mods.Length != manifest.Packages.Length - (requiresDevice ? 2 : 1) ||
            !File.Exists(Path.Join(app.ActiveFolder()!, "BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll")) ||
            File.Exists(Path.Join(app.ActiveFolder()!, "BepInEx/plugins/Zhuguang-Entry/ZhuguangEntry.dll")) != requiresDevice)
            throw new InvalidOperationException("native sync failed " + app.State.Message);
        var updates = app.Updates = new AppUpdates(root, AppUpdates.PinnedKey, game.Running);
        await app.Handle(new("checkUpdate"));
        if (updates.Pending is not { } pending || !updates.Manual || updates.Installed() != null ||
            game.Starts != 0 || game.Installs != 0) throw new InvalidOperationException("update staging failed " + app.State.Message);
        updates.Abandon(pending);
        Console.WriteLine("PASS native invitation pin and port, signed Node feed, sync and Windows executable pre-activation");
    }
}
