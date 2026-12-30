using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

namespace Zhuguang;

// Only built by the separate Checks project. No test switches in the release app.
internal static class Tests
{
    static string Encode(byte[] b) => Convert.ToBase64String(b).Replace('+', '-').Replace('/', '_').TrimEnd('=');
    static void Check(bool ok, string step) { if (!ok) throw new Exception(step); }
    sealed class MockGame : IGame
    {
        internal int Starts;
        internal bool Live;
        public bool Running() => Live;
        public GameStatus Inspect() => new("ready", "已检测到 Steam 游戏与联机引导");
        public Task Start(string p)
        {
            Check(File.Exists(Path.Join(p, "BepInEx/core/BepInEx.Preloader.dll")), "missing loader");
            Starts++;
            return Task.CompletedTask;
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool IsIconic(nint hwnd);

    sealed class NewGame : IManagedGame
    {
        private readonly ModSetup manager;
        internal readonly string Folder;
        internal int Starts;
        internal NewGame(string root)
        {
            var apps = Path.Join(root, "模拟 Steam", "steamapps");
            Folder = Directory.CreateDirectory(Path.Join(apps, "common", "Dyson Sphere Program")).FullName;
            File.WriteAllText(Path.Join(apps, "appmanifest_1366540.acf"), "example");
            File.WriteAllText(Path.Join(Folder, "DSPGAME.exe"), "inert fixture");
            manager = new ModSetup(Directory.CreateDirectory(Path.Join(root, "player")).FullName, Running);
        }
        internal bool KeepRunning;
        public bool Running() => KeepRunning && Starts > 0;
        public GameStatus Inspect() => manager.Inspect(Folder);
        public void Install(GameStatus approved) => manager.Install(Folder);
        public void Remove(GameStatus approved) => manager.Remove(Folder);
        public Task Start(string profile)
        {
            Check(Inspect().Managed, "game started without consent");
            var steam = Directory.GetParent(Folder)!.Parent!.Parent!.FullName;
            var args = SteamGame.Build(steam, profile).ArgumentList;
            Check(args.SequenceEqual(new[] { "-applaunch", "1366540", "--doorstop-enable", "true",
                "--doorstop-target", Path.Join(profile, "BepInEx", "core", "BepInEx.Preloader.dll") }), "arguments");
            Starts++;
            return Task.CompletedTask;
        }
    }
    sealed class TestServer(string source, Invite who, ECDsa signing) : HttpMessageHandler
    {
        internal string Selection = "manifest.json";
        internal int Downloads;
        internal bool Revoked, Corrupt;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Check(request.Headers.Authorization?.Parameter == who.Token && request.Headers.Authorization.Scheme == "Bearer"
                && !request.Headers.Contains("Cookie") && request.Method == HttpMethod.Get &&
                request.RequestUri?.GetLeftPart(UriPartial.Authority) == Invite.TrustedOrigin, "unexpected HTTP");
            var path = request.RequestUri!.AbsolutePath;
            if (Revoked) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Unauthorized));
            byte[] raw;
            if (path == "/api/player/manifest")
            {
                // Verify the actual Node-generated P-256 signature, then reissue a fresh test timestamp.
                var original = File.ReadAllBytes(Path.Join(source, Selection));
                var env = JsonSerializer.Deserialize<Envelope>(original, JsonSerializerOptions.Web)!;
                var time = JsonDocument.Parse(Invite.Decode(env.Payload)).RootElement.GetProperty("issuedAt").GetInt64();
                var verified = Feed.Verify(original, who, time);
                try { Feed.Verify(original, who, time + 301); throw new Exception("accepted expired signature"); } catch (LauncherError) { }
                var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                var payload = JsonSerializer.SerializeToUtf8Bytes(verified with { IssuedAt = now, ExpiresAt = now + 300 }, JsonSerializerOptions.Web);
                var sig = signing.SignData(payload, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
                if (Corrupt) sig[1] ^= 1;
                raw = JsonSerializer.SerializeToUtf8Bytes(new Envelope(Encode(payload), Encode(sig)), JsonSerializerOptions.Web);
            }
            else
            {
                Check(path.StartsWith("/api/player/packages/", StringComparison.Ordinal), "unexpected endpoint");
                Downloads++;
                raw = File.ReadAllBytes(Path.Join(source, "qa-packets", path.Split('/').Last() + ".zip"));
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(raw) });
        }
    }
    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            if (args is ["--entry", var url, var home]) return EntryChecks.Run(url, home).GetAwaiter().GetResult();
            if (args is ["--updates", var probe, var folder]) return UpdateChecks.Run(probe, folder);
            if (args is ["--site-updates", var siteProbe, var local]) return UpdateChecks.Run(siteProbe, local, true);
            if (args.Length is 2 or 3 && args[0] == "--site")
                return SiteChecks.Run(args[1], args.ElementAtOrDefault(2));
            if (args is ["--bootstrap", var sandbox])
            {
                BootstrapChecks.Run(sandbox);
                return 0;
            }
            ApplicationConfiguration.Initialize();
            string feed = Path.GetFullPath(args[0]), sample = Path.GetFullPath(args[1]), test = Path.GetFullPath(args[2]);
            Check(!Directory.Exists(test), "fresh output only");
            Directory.CreateDirectory(test);
            using var signer = ECDsa.Create();
            signer.ImportPkcs8PrivateKey(File.ReadAllBytes(Path.Join(feed, "launcher-release/signing.key")), out _);
            var invitation = "ZG1." + Encode(Encoding.UTF8.GetBytes(Invite.TrustedOrigin)) + "." + File.ReadAllText(Path.Join(feed, "public.txt")) + "." + Encode(RandomNumberGenerator.GetBytes(32));
            var who = Invite.Parse(invitation);
            SyncPackage[] Packages(string file)
            {
                var raw = File.ReadAllBytes(Path.Join(feed, file));
                var signed = JsonSerializer.Deserialize<Envelope>(raw, JsonSerializerOptions.Web)!;
                var issued = JsonDocument.Parse(Invite.Decode(signed.Payload)).RootElement.GetProperty("issuedAt").GetInt64();
                var list = Feed.Verify(raw, who, issued).Packages;
                Check(!list.Any(p => p.Id == "Zhuguang-Entry"), "use --entry for device-bound packages");
                return list;
            }
            var full = Packages("manifest.json");
            var prior = Packages("ten.json"); // Legacy fixture name, no fixed package counts.
            var delta = full.Count(p => !prior.Any(old => old.Sha256 == p.Sha256));
            Check(delta > 0 && full.Length - delta == prior.Length, "prior inventory must be a strict subset");
            int packets = full.Length, mods = packets - 1, previousMods = prior.Length - 1;
            var handler = new TestServer(feed, who, signer);
            using var http = new HttpClient(handler);
            BootstrapChecks.Run(Path.Join(test, "boot-fixtures"));
            JoinDefaultsChecks.Run(Path.Join(test, "join-defaults"));
            PlayerNicknameChecks.Run();
            var cleanGame = new NewGame(Path.Join(test, "从零安装"));
            var source = new TestServer(feed, who, signer);
            using var cleanClient = new HttpClient(source);
            var clean = new Coordinator(Path.Join(test, "first"), null, cleanClient, cleanGame, _ => { });
            void Submit(Command c) => clean.Handle(c).GetAwaiter().GetResult();
            Submit(new("ready"));
            Submit(new("installLaunch"));
            Check(clean.State.Phase == "setup" && cleanGame.Inspect().Kind == "missing", "no unsolicited setup");
            Submit(new("setup", invitation));
            Check(clean.State.Phase == "ready" && cleanGame.Starts == 0 && cleanGame.Inspect().Kind == "missing", "setup only syncs");
            Submit(new("launch"));
            Check(clean.State is { Phase: "nickname", LaunchAfterNickname: true } && cleanGame.Starts == 0,
                "ID before install: " + clean.State.Phase + " " + clean.State.Message);
            Submit(new("saveNickname", Nickname: "新玩家"));
            Check(clean.State.Phase == "consent" && cleanGame.Starts == 0 && cleanGame.Inspect().Kind == "missing", "opt in required");
            Submit(new("cancel"));
            Check(clean.State.Phase == "ready" && cleanGame.Inspect().Kind == "missing" && clean.State.HasProfile, "decline");
            Submit(new("installLaunch"));
            Check(cleanGame.Inspect().Kind == "missing", "declined ticket not replayable");
            Submit(new("launch"));
            source.Revoked = true;
            Submit(new("installLaunch"));
            Check(clean.State.Phase == "error" && cleanGame.Inspect().Kind == "missing", "revoked after prompt");
            source.Revoked = false;
            Submit(new("launch"));
            Submit(new("installLaunch"));
            Check(clean.State.Phase == "running" && cleanGame.Starts == 1 && cleanGame.Inspect().Managed && source.Downloads == packets,
                "confirmed isolated install: " + clean.State.Message);
            clean.Tick().GetAwaiter().GetResult();
            Submit(new("removeBootstrap"));
            Check(clean.State.Phase == "ready" && cleanGame.Inspect().Kind == "missing" && clean.State.HasProfile, "removed, profile kept");
            Submit(new("launch"));
            Submit(new("installLaunch"));
            clean.Tick().GetAwaiter().GetResult();
            Submit(new("forget"));
            Check(!clean.State.Bound && clean.State.Installation?.Managed == true, "owned after unlink");
            Submit(new("removeBootstrap"));
            Check(clean.State.Phase == "setup" && cleanGame.Inspect().Kind == "missing", "can uninstall after unlink");
            Console.WriteLine("PASS consent lifecycle, decline, revoke, retry, exact launch arguments and undo");
            var fresh = new MockGame();
            var cleanFeed = new TestServer(feed, who, signer);
            using var cleanHttp = new HttpClient(cleanFeed);
            var first = new Coordinator(Path.Join(test, "fresh"), null, cleanHttp, fresh, _ => { });
            void Clean(Command action) => first.Handle(action).GetAwaiter().GetResult();
            Clean(new("ready"));
            Check(first.State.Phase == "setup" && !first.State.HasProfile && first.State.Installation?.Kind == "ready", "clean setup");
            Clean(new("rescan"));
            Check(!first.State.Bound && cleanFeed.Downloads == 0, "rescan offline");
            Clean(new("setup", "invalid"));
            Check(first.State.Phase == "error" && !first.State.Bound && fresh.Starts == 0 && cleanFeed.Downloads == 0, "bad invitation rejected");
            Clean(new("setup", invitation));
            Check(first.State.Phase == "ready" && fresh.Starts == 0, "first sync only");
            Clean(new("launch"));
            Check(first.State.Phase == "nickname" && fresh.Starts == 0, "ID before launch");
            Clean(new("saveNickname", Nickname: "远航"));
            Check(first.State.Phase == "running" && fresh.Starts == 1 && cleanFeed.Downloads == packets, "clean start " + first.State.Message);
            var config = Path.Join(first.ActiveFolder()!, "BepInEx/config/nebula.cfg");
            Check(File.ReadAllText(config).Contains(who.Origin.DnsSafeHost) && !File.ReadAllText(config).Contains(who.Token), "pre-filled server only");
            File.AppendAllText(config, "\r\n# previous player settings\r\n");
            var expected = File.ReadAllBytes(config);
            Clean(new("launch"));
            Check(fresh.Starts == 2 && cleanFeed.Downloads == packets && expected.SequenceEqual(File.ReadAllBytes(config)), "second launch leaves settings untouched");
            Console.WriteLine($"PASS new profile, {packets} packages, room host preset, two simulated launches, no existing files altered");
            var game = new MockGame();
            string root = Path.Join(test, "smoke");
            var bridge = new Coordinator(root, sample, http, game, _ => { });
            void Send(Command action) => bridge.Handle(action).GetAwaiter().GetResult();
            Send(new("ready"));
            Check(bridge.State.Phase == "setup", "setup");
            handler.Corrupt = true;
            Send(new("setup", invitation, ImportProfile: true));
            Check(!bridge.State.Bound && bridge.State.Phase == "error" && handler.Downloads == 0 && bridge.ActiveFolder() == null, "bad signature");
            handler.Corrupt = false;
            Send(new("setup", invitation, ImportProfile: true));
            Check(bridge.State.Phase == "ready", "setup sync: " + bridge.State.Message);
            Check(bridge.State.Mods.Length == mods && handler.Downloads == delta && game.Starts == 0, "unexpected delta count");
            var active = bridge.ActiveFolder()!;
            var before = Directory.GetFiles(sample, "*", SearchOption.AllDirectories);
            foreach (var f in before)
                Check(File.ReadAllBytes(f).SequenceEqual(File.ReadAllBytes(Path.Join(active, Path.GetRelativePath(sample, f)))), "lost custom file");
            Check(!Encoding.UTF8.GetString(File.ReadAllBytes(Path.Join(root, "player.dat"))).Contains(who.Token), "plaintext credential");
            Console.WriteLine($"PASS real Node signatures, tampering, expiry, DPAPI, {delta} delta packages, all {before.Length} imported files preserved");
            if (args.Contains("--check-steam"))
            {
                var plan = SteamGame.Build(SteamGame.InstallRoot(), active);
                Check(plan.ArgumentList.Contains("1366540") && plan.ArgumentList.Contains(Path.Join(active, "BepInEx/core/BepInEx.Preloader.dll").Replace('/', '\\')), "Steam args");
                Console.WriteLine("PASS detected local Steam game and verified bootstrap. Launch suppressed.");
            }
            bridge = new Coordinator(root, null, http, game, _ => { });
            Send(new("ready"));
            for (int tick = 0; tick < 8; tick++) bridge.Tick().GetAwaiter().GetResult();
            Check(bridge.State.Phase == "ready" && game.Starts == 0 && handler.Downloads == delta, "idle until explicit launch");
            Send(new("launch"));
            if (bridge.State.Phase == "nickname") Send(new("saveNickname", Nickname: "Voyager"));
            Check(game.Starts == 1 && handler.Downloads == delta && bridge.ActiveFolder() == active, "no delta");
            game.Live = true;
            Send(new("sync")); Check(bridge.ActiveFolder() == active && handler.Downloads == 3, "busy");
            game.Live = false;
            handler.Revoked = true;
            Send(new("launch")); Check(game.Starts == 1 && bridge.State.Phase == "error", "denied");
            handler.Revoked = false;
            handler.Selection = "ten.json"; Send(new("sync"));
            Check(bridge.State.CanRollback && bridge.State.Mods.Length == previousMods && handler.Downloads == delta, "downgrade " + bridge.State.Message);
            Send(new("rollback"));
            Check(bridge.State.Phase == "rolledBack", "rollback " + bridge.State.Message);
            Send(new("forget"));
            Check(!bridge.State.Bound && bridge.State.HasProfile && !File.Exists(Path.Join(root, "player.dat")), "forget");
            handler.Selection = "manifest.json";
            Send(new("setup", invitation));
            Check(handler.Downloads == delta && bridge.State.Bound && bridge.State.Phase == "ready" && game.Starts == 1, "rebind");
            Console.WriteLine("PASS idle restart, zero downloads, simulated launch, refusal while running, revoke, downgrade, rollback, rebind");
            if (args.Contains("--window"))
            {
                var onboarding = args.Contains("--fresh-window");
                var firstUse = new NewGame(Path.Join(test, "window-game"));
                using var form = new Window(Path.Join(test, "view"), onboarding ? null : sample, http, onboarding ? firstUse : game);
                form.StartPosition = FormStartPosition.Manual;
                form.Location = new System.Drawing.Point(-2400, 40);
                form.ShowInTaskbar = false;
                Exception? error = null;
                form.Shown += async (_, _) =>
                {
                    try
                    {
                        var browser = (WebView2)form.Controls[0];
                        for (var i = 0; i < 140; i++)
                        {
                            await Task.Delay(125);
                            if (browser.CoreWebView2?.Source != "https://launcher.local/") continue;
                            if (await browser.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('#invite')") == "true") break;
                        }
                        var site = browser.CoreWebView2;
                        Check(site != null && await site.ExecuteScriptAsync("!!document.querySelector('#invite')") == "true", "WebView2 setup");
                        await Task.Delay(1150);
                        async Task Shot(string name)
                        {
                            await using var capture = File.Create(Path.Join(test, name + ".png"));
                            await site!.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, capture).WaitAsync(TimeSpan.FromSeconds(15));
                        }
                        await Shot("setup");
                        if (onboarding)
                        {
                            async Task Wait(string condition, string name)
                            {
                                for (var i = 0; i < 160; i++)
                                {
                                    if (await site!.ExecuteScriptAsync("Boolean(" + condition + ")") == "true") return;
                                    await Task.Delay(100);
                                }
                                throw new Exception("missing view: " + name);
                            }
                            async Task Tap(string label)
                            {
                                var button = "[...document.querySelectorAll('button')].find(b=>!b.disabled&&(b.innerText.trim()==='" + label + "'||b.getAttribute('aria-label')==='" + label + "'))";
                                await Wait(button, label);
                                await site!.ExecuteScriptAsync(button + ".click()");
                            }
                            Check(await site!.ExecuteScriptAsync("""
                                (() => {
                                  const options = document.querySelectorAll('.launch-slot input[type=checkbox]');
                                  return options.length === 1 && options[0].checked &&
                                    options[0].closest('label')?.innerText.trim() === '游戏启动后自动入服' &&
                                    document.querySelector('.launch-slot button[type=submit]')?.innerText.trim() === '仅同步模组';
                                })()
                                """) == "true", "first use offers only auto-join and sync");
                            await site.ExecuteScriptAsync("document.querySelector('#invite').value=" + JsonSerializer.Serialize(invitation));
                            await Tap("仅同步模组");
                            await Wait("document.body.innerText.includes('准备启动')", "sync only");
                            Check(firstUse.Starts == 0 && firstUse.Inspect().Kind == "missing", "no automatic launch or install");
                            await Tap("开始游戏");
                            await Wait("document.querySelector('dialog.nickname[open] #nickname')", "set player ID");
                            Check(firstUse.Starts == 0 && !firstUse.Inspect().Managed, "name before install");
                            await site.ExecuteScriptAsync("(()=>{const el=document.querySelector('#nickname');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'星河');el.dispatchEvent(new Event('input',{bubbles:true}))})()");
                            await Shot("nickname");
                            await Tap("保存并继续");
                            await Wait("document.querySelector('dialog.bootstrap-consent[open]')", "consent");
                            Check(firstUse.Inspect().Kind == "missing", "installed before acceptance");
                            await Task.Delay(270);
                            await Shot("consent");
                            await Tap("暂不安装");
                            await Wait("!document.querySelector('dialog[open]')", "decline");
                            Check(firstUse.Starts == 0 && !firstUse.Inspect().Managed, "declined");
                            Check(form.WindowState == FormWindowState.Normal, "cancelled launch minimized the launcher");
                            await Tap("开始游戏");
                            firstUse.KeepRunning = true;
                            await Tap("同意安装并启动");
                            // A hidden test window may transition without raising Resize.
                            for (var i = 0; i < 160 && !IsIconic(form.Handle); i++)
                                await Task.Delay(100);
                            // Hold the simulated process through a poll before ending it.
                            await Task.Delay(1200);
                            Check(IsIconic(form.Handle) && form.WindowState == FormWindowState.Minimized && firstUse.Running(), "minimize while game runs");
                            firstUse.KeepRunning = false;
                            Check(firstUse.Starts == 1 && firstUse.Inspect().Managed, "fresh launch");
                            await Wait("document.body.innerText.includes('游戏已退出')", "ended");
                            await Wait("document.visibilityState === 'visible'", "visible after game exit");
                            Check(!IsIconic(form.Handle) && form.WindowState == FormWindowState.Normal && browser.Visible, "restore after game exit");
                            Console.WriteLine("PASS WinForms minimized after start and restored on game exit");
                            await Tap("启动器设置");
                            await Tap("撤销引导");
                            await Wait("document.body.innerText.includes('确认撤销')", "undo");
                            await Task.Delay(240);
                            await Shot("undo");
                            await Tap("确认撤销");
                            await Wait("document.body.innerText.includes('已撤销逐光安装的引导')", "removed");
                            Check(firstUse.Starts == 1 && firstUse.Inspect().Kind == "missing", "restore clean state");
                            Console.WriteLine("PASS native WebView2 first-run, decline, accept, simulated startup, settings and confirmed removal");
                            return;
                        }
                        await site!.ExecuteScriptAsync("window.chrome.webview.postMessage({action:'setup', invite:" + JsonSerializer.Serialize(invitation) + ",importProfile:true})");
                        for (var i = 0; i < 120; i++)
                        {
                            await Task.Delay(125);
                            if (await site.ExecuteScriptAsync($"document.body.innerText.includes('{mods} 个联机模组') && document.body.innerText.includes('准备启动')") == "true") break;
                        }
                        Check(await site.ExecuteScriptAsync("document.body.innerText.includes('准备启动')") == "true", "native setup completion");
                        await Shot("ready");
                        Check(game.Starts == 1, "unexpected launch");
                        Console.WriteLine("PASS native WebView2 isolated enrollment, manifest, sync, renders, no real launch");
                    }
                    catch (Exception e) { error = e; }
                    finally { form.Close(); }
                };
                Application.Run(form);
                if (error != null) throw error;
            }
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e.GetType().Name + ": " + e.Message); return 1; }
    }
}
