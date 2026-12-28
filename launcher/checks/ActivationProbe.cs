using Microsoft.Web.WebView2.WinForms;

namespace Zhuguang;

// Only the checks project compiles this alternate executable. It opens the
// same native UI with only synthetic settings, no network and no game adapter.
internal static class ActivationProbe
{
    private sealed class Offline : HttpMessageHandler
    {
        internal int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
        {
            Requests++;
            throw new InvalidOperationException("Unexpected test request");
        }
    }
    private sealed class Stub : IGame
    {
        public GameStatus Inspect() => new("ready", "测试环境");
        public bool Running() => false;
        public Task Start(string profile) => throw new InvalidOperationException("No game in this test");
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 3 || args[0] != "--launcher-session" ||
            !Guid.TryParseExact(args[1], "N", out var id)) return 12;
        if (Environment.GetEnvironmentVariable("ZHUGUANG_TEST_EXIT") == "1") return 21;
        string? output = Environment.GetEnvironmentVariable("ZHUGUANG_TEST_WINDOW");
        if (string.IsNullOrEmpty(output) || !Directory.Exists(output)) return 13;
        var root = output;
        if (SiteBinding.Generic)
        {
            try
            {
                var local = Environment.GetEnvironmentVariable("ZHUGUANG_TEST_LOCAL")!;
                (root, _) = SiteBinding.Initialize(local, Environment.ProcessPath!, true);
                if (Invite.TrustedOrigin != "https://example.invalid" || AppUpdates.PinnedKey.Length != 64) return 14;
            }
            catch (LauncherError) { return 15; }
        }
        ApplicationConfiguration.Initialize();
        using var ready = EventWaitHandle.OpenExisting(Program.Ticket(id));
        var offline = new Offline();
        using var http = new HttpClient(offline);
        var game = new Stub();
        using var form = new Window(root, null, http, game);
        form.ConfigureUpdates(new AppUpdates(root, AppUpdates.PinnedKey, game.Running)
        {
            Trial = args[2] != "installed", SuppressStart = args[2] == "manual"
        }, ready);
        form.StartPosition = FormStartPosition.Manual;
        form.Location = new System.Drawing.Point(-2600, 40);
        form.ShowInTaskbar = false;
        form.Shown += async (_, _) =>
        {
            var browser = (WebView2)form.Controls[0];
            for (int n = 0; n < 80; n++)
            {
                await Task.Delay(150);
                if (browser.CoreWebView2?.Source != "https://launcher.local/") continue;
                var query = SiteBinding.Generic ? "document.querySelector('.dashboard')?.innerText.includes('本机已保存邀请')"
                    : "!!document.querySelector('#invite')";
                if (await browser.CoreWebView2.ExecuteScriptAsync(query) == "true" && offline.Requests == 0)
                {
                    File.WriteAllText(Path.Join(output, "ui-ok"), AppUpdates.VersionText + " " + args[2]);
                    break;
                }
            }
            form.Close();
        };
        Application.Run(form);
        return 0;
    }
}
