using Microsoft.Web.WebView2.WinForms;

namespace Zhuguang;

// Only the checks project compiles this alternate executable. It opens the
// same native UI with no player identity, no network and no game adapter.
internal static class ActivationProbe
{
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
        string? root = Environment.GetEnvironmentVariable("ZHUGUANG_TEST_WINDOW");
        if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) return 13;
        ApplicationConfiguration.Initialize();
        using var ready = EventWaitHandle.OpenExisting(Program.Ticket(id));
        using var http = new HttpClient();
        var game = new Stub();
        using var form = new Window(root, null, http, game);
        form.ConfigureUpdates(new AppUpdates(root, "", game.Running), ready);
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
                if (await browser.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('#invite')") == "true")
                {
                    File.WriteAllText(Path.Join(root, "ui-ok"), AppUpdates.VersionText + " " + args[2]);
                    break;
                }
            }
            form.Close();
        };
        Application.Run(form);
        return 0;
    }
}
