using System.Net;
using System.Security.Cryptography;

namespace Zhuguang;

// The test runner only accepts a private, newly issued test invitation through stdin.
// Connections stay on loopback and all Steam launches are simulated.
internal static class EntryChecks
{
    private sealed class Local(Uri target) : DelegatingHandler(new HttpClientHandler
        { AllowAutoRedirect = false, UseCookies = false, UseProxy = false })
    {
        internal int Packages, DeviceCalls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            var uri = request.RequestUri!;
            if (uri.GetLeftPart(UriPartial.Authority) != "https://example.invalid" ||
                !uri.AbsolutePath.StartsWith("/api/player/", StringComparison.Ordinal)) throw new InvalidDataException();
            if (uri.AbsolutePath == "/api/player/device") DeviceCalls++;
            if (uri.AbsolutePath.StartsWith("/api/player/packages/",StringComparison.Ordinal))
            {
                if (!request.Headers.Contains("X-Zhuguang-Session")) throw new InvalidDataException();
                Packages++;
            }
            request.Headers.Host = uri.Host;
            request.RequestUri = new Uri(target, uri.PathAndQuery);
            return base.SendAsync(request,token);
        }
    }
    private sealed class Game : IGame
    {
        internal int Launched;
        public bool Running() => false;
        public GameStatus Inspect() => new("ready","fixture");
        public Task Start(string path) => Start(path, false);
        public Task Start(string path, bool autoJoin)
        {
            foreach (var file in new[]{"core/BepInEx.Preloader.dll","plugins/Zhuguang-Entry/ZhuguangEntry.dll",
                "plugins/ZhuguangDirect/ZhuguangDirect.dll"})
                if (!File.Exists(Path.Join(path,"BepInEx",file))) throw new InvalidDataException(file);
            Launched++;
            return Task.CompletedTask;
        }
    }
    internal static async Task<int> Run(string address, string home)
    {
        var local = new Uri(address);
        if (Invite.TrustedOrigin != "https://example.invalid" || local.Host != "127.0.0.1" ||
            local.Scheme != "http" || local.AbsolutePath != "/" || local.Port <= 1024 ||
            !string.IsNullOrEmpty(local.UserInfo) || Directory.Exists(home)) throw new InvalidDataException();
        // Pass an empty local-app-data root through the same resolution used by
        // the real launcher. The game must independently find this exact slot.
        string legacy = Path.Join(home, "ZhuguangLauncher", "entry.ref");
        var firstHome = Invite.SiteFolder(Path.Join(home, "first-install"), Invite.TrustedOrigin);
        home = Invite.SiteFolder(home, Invite.TrustedOrigin);
        var input = Console.ReadLine() ?? throw new InvalidDataException();
        var invite = Invite.Parse(input);
        var keyName = Device.Prefix + Device.KeySlot(invite);
        if (CngKey.Exists(keyName)) throw new InvalidDataException();
        var handler = new Local(local);
        using var http = new HttpClient(handler);
        var game = new Game();
        var coordinator = new Coordinator(home,null,http,game,_ => {});
        try
        {
            // Simulate a reinstall with the same Windows key and invitation.
            // Never move, delete or read the user's actual launcher directory.
            using var initialHttp = new HttpClient(new Local(local));
            var initial = new Coordinator(firstHome, null, initialHttp, new Game(), _ => {});
            await initial.Handle(new("ready"));
            await initial.Handle(new("setup", input));
            if (initial.State.Phase != "ready" || !initial.State.DeviceBound || !Device.Matches(firstHome, invite))
                throw new InvalidDataException("first install");
            var expected = File.ReadAllText(Path.Join(firstHome, "entry.ref"));
            Device.Detach(firstHome);
            if (!CngKey.Exists(keyName) || Directory.Exists(home)) throw new InvalidDataException("fresh profile");

            await coordinator.Handle(new("ready"));
            await coordinator.Handle(new("setup", input));
            if (coordinator.State.Phase != "ready" || game.Launched != 0) throw new InvalidDataException("sync only");
            await coordinator.Handle(new("launch"));
            if (coordinator.State.Phase != "nickname" || game.Launched != 0) throw new InvalidDataException("missing nickname guard");
            await coordinator.Handle(new("saveNickname", Nickname: "星河"));
            var packets = coordinator.State.Mods.Length + 2; // Direct and Entry are separate.
            if (coordinator.State.Phase != "running" || !coordinator.State.DeviceBound || !coordinator.State.CanAutoJoin ||
                coordinator.State.Mods.Length < 3 || game.Launched != 1 || handler.Packages != packets)
                throw new InvalidOperationException("entry: "+coordinator.State.Message+" / count "+handler.Packages);
            var reference = File.ReadAllText(Path.Join(home,"entry.ref"));
            if (reference != expected || reference.Contains(invite.Token) || reference.Length != 108 || File.Exists(legacy))
                throw new InvalidDataException("unexpected device reference");
            if (new SettingsStore(home).Read()?.Invitation != input) throw new InvalidDataException();
            using(var key = Device.Open(Device.KeySlot(invite)))
            {
                if (key.IsMachineKey || key.ExportPolicy != CngExportPolicies.None) throw new InvalidDataException();
            }
            await coordinator.Tick();
            Device.Detach(home);
            if (Device.Matches(home, invite)) throw new InvalidDataException("missing reference");
            await coordinator.Handle(new("sync"));
            if (handler.Packages != packets || coordinator.State.Phase != "ready"
                || File.Exists(legacy) || !Device.Matches(home, invite)
                || File.ReadAllText(Path.Join(home,"entry.ref")) != reference)
                throw new InvalidOperationException("entry repeat: "+coordinator.State.Message);
            var before = handler.DeviceCalls;
            await coordinator.Handle(new("preflight"));
            var report = coordinator.State.Preflight ?? throw new InvalidDataException("report");
            if (!report.DeviceMatches || report.Rejected || report.Rows.Length != 6 ||
                report.Rows.Single(r => r.Title == "联机模组").Level != "ok" ||
                report.Summary.Contains(invite.Token) || report.Summary.Contains(home) || report.Summary.Contains(reference) ||
                handler.DeviceCalls != before || handler.Packages != packets || game.Launched != 1 ||
                File.ReadAllText(Path.Join(home,"entry.ref")) != reference) throw new InvalidDataException("inspection");
            await coordinator.Handle(new("closePreflight"));
            Console.WriteLine($"PASS same-key reinstall, missing reference repaired, {packets} signed packages, read-only inspection, repeat without downloads");
            if (await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromMinutes(3)) != "finish")
                throw new InvalidDataException();
            await coordinator.Handle(new("preflight"));
            if (coordinator.State.Preflight?.Rejected != true || !coordinator.State.NeedsInvite ||
                coordinator.State.DeviceBound || handler.DeviceCalls != before || handler.Packages != packets)
                throw new InvalidDataException("revoked inspection");
            await coordinator.Handle(new("closePreflight"));
            await coordinator.Handle(new("launch"));
            if (coordinator.State.Phase != "error" || !coordinator.State.NeedsInvite || coordinator.State.DeviceBound || game.Launched != 1) throw new InvalidOperationException("revoked");
            await coordinator.Handle(new("forget"));
            if (File.Exists(Path.Join(home,"entry.ref")) || new SettingsStore(home).Read() != null)
                throw new InvalidOperationException("forget");
            Console.WriteLine("PASS revoked and detached");
            return 0;
        }
        finally
        {
            if (CngKey.Exists(keyName))
            {
                using var key=CngKey.Open(keyName);
                key.Delete();
            }
        }
    }
}
