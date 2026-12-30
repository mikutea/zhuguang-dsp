using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Zhuguang;

internal static class Program
{
    private const string Instance = @"Local\ZhuguangLauncher-63C17573-B588-4BD4-A2F2-175FBE6B9457";
    internal static string Ticket(Guid id) => Instance + "-ready-" + id.ToString("N");
    private static bool Own(Mutex mutex, int ms)
    {
        try { return mutex.WaitOne(ms); }
        catch (AbandonedMutexException) { return true; }
    }

    // The old process keeps the single-instance lock until the verified image
    // is started. A successful WebView ready event commits the new selection.
    internal static bool Transfer(AppUpdates updates, AppUpdates.Package package, Mutex mutex, ref bool owner, bool trial)
    {
        var id = Guid.NewGuid();
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, Ticket(id));
        using var process = updates.Start(package, id, trial, updates.Manual);
        mutex.ReleaseMutex();
        owner = false;
        var timer = Stopwatch.StartNew();
        while (timer.Elapsed < TimeSpan.FromSeconds(35))
        {
            if (ready.WaitOne(100))
            {
                if (trial)
                {
                    try { updates.Approve(package); }
                    catch { /* Do not interfere with an already healthy window. The old selection remains usable. */ }
                }
                return true;
            }
            if (process.HasExited) break;
        }
        // Never kill a slow window or open a second one. No acknowledgement
        // means the new build cannot replace the last healthy selection.
        if (!process.HasExited) return true;
        owner = Own(mutex, 1000);
        return !owner;
    }

    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Guid ticket = default;
        var child = args.Length == 3 && args[0] == "--launcher-session" &&
            Guid.TryParseExact(args[1], "N", out ticket) && args[2] is "manual" or "updated" or "installed";
        using var mutex = new Mutex(false, Instance);
        bool owner = Own(mutex, child ? 7000 : 0);
        if (!owner) { if (!child) MessageBox.Show("逐光启动器已经打开。", "逐光启动器"); return; }
        try
        {
            using var ready = child ? EventWaitHandle.OpenExisting(Ticket(ticket)) : null;
            // Multiple sites share one Steam installation and the launcher mutex,
            // but never credentials, active profiles, WebView data or updates.
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var (root, mayOpenCache) = SiteBinding.Initialize(local, Environment.ProcessPath!, child);
            var game = new SteamGame(root);
            var pin = AppUpdates.PinnedKey;
            var updates = new AppUpdates(root, pin, game.Running);
            var fallback = false;
            if (!child && mayOpenCache && pin.Length == 64)
            {
                // Check the locally cached update and then its immediate predecessor.
                for (int i = 0; i < 2; ++i)
                {
                    AppUpdates.Package? package = null;
                    try
                    {
                        package = updates.Installed();
                        if (package == null) break;
                        if (Transfer(updates, package, mutex, ref owner, false)) return;
                    }
                    catch { if (!owner) return; }
                    fallback = true;
                    try { updates.Reject(package); } catch { break; }
                }
            }
            using var http = Feed.Connect();
            while (owner)
            {
                updates.Trial = fallback || (child && args[2] != "installed");
                updates.StartupNotice = fallback ? "新版未能正常打开，已返回可用版本。" :
                    updates.Trial ? "启动器已更新至 " + AppUpdates.VersionText + "。" : "";
                using (var form = new Window(root, null, http, game))
                {
                    form.ConfigureUpdates(updates, ready);
                    Application.Run(form);
                }
                if (updates.Pending is not { } next) return;
                try { if (Transfer(updates, next, mutex, ref owner, true)) return; }
                catch { if (!owner) return; }
                try { updates.Reject(next); } catch { /* Previous active version remains selected. */ }
                fallback = true;
                updates = new AppUpdates(root, pin, game.Running);
            }
        }
        catch (LauncherError error)
        {
            if (!child) MessageBox.Show(error.Message, "逐光启动器");
        }
        catch
        {
            if (!child)
                MessageBox.Show("启动器未能初始化，请确认本机用户目录可写，且已安装 Microsoft Edge WebView2 运行时。", "逐光启动器");
        }
        finally { if (owner) mutex.ReleaseMutex(); }
    }
}

internal sealed partial class Window : Form
{
    private const string Origin = "https://launcher.local/";
    private readonly WebView2 browser = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(3, 11, 20), AllowExternalDrop = false };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 1000 };
    private readonly Coordinator controller;
    private readonly string storage;
    private bool quitting;
    private FormWindowState restoreState = FormWindowState.Normal;

    private void FollowGame(bool running)
    {
        if (quitting || Disposing || IsDisposed || !Visible) return;
        if (running)
        {
            if (WindowState != FormWindowState.Minimized)
            {
                restoreState = WindowState;
                WindowState = FormWindowState.Minimized;
            }
            return;
        }

        if (WindowState == FormWindowState.Minimized) WindowState = restoreState;
        BringToFront();
        Activate();
    }
    private EventWaitHandle? acknowledged;
    private readonly Stopwatch activation = new();
    internal void ConfigureUpdates(AppUpdates updates, EventWaitHandle? ready)
    {
        controller.Updates = updates;
        acknowledged = ready;
        if (ready != null) activation.Start();
    }
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        MaxDepth = 6,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    internal Window(string root, string? source, HttpClient http, IGame game)
    {
        Text = "逐光启动器 · " + new Uri(Invite.TrustedOrigin).Authority;
        BackColor = Color.FromArgb(3, 11, 20);
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        ClientSize = new Size(1120, 730);
        MinimumSize = SizeFromClientSize(new Size(840, 560));
        Controls.Add(browser);
        storage = Path.Join(root, "WebView");
        controller = new Coordinator(root, source, http, game, Send);
        controller.LaunchedGameChanged += FollowGame;
        timer.Tick += async (_, _) =>
        {
            // A newly installed WebView that never sends ready must not leave
            // a blank window selected instead of the last working release.
            if (acknowledged != null && activation.Elapsed > TimeSpan.FromSeconds(25)) { Close(); return; }
            if (quitting) { if (!controller.Busy) Close(); return; }
            if (WindowState != FormWindowState.Minimized || controller.State.Phase == "running") await controller.Tick();
        };
        Resize += (_, _) => UpdateFrame();
        FormClosing += (_, e) =>
        {
            if (controller.Busy && e.CloseReason == CloseReason.UserClosing)
            {
                quitting = true;
                controller.Cancel();
                Hide();
                e.Cancel = true;
            }
        };
        FormClosed += (_, _) => timer.Dispose();
        Shown += async (_, _) => { timer.Start(); await Open(); };
    }

    private async Task Open()
    {
        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, storage);
            await browser.EnsureCoreWebView2Async(env);
            var site = browser.CoreWebView2;
            var settings = site.Settings;
            settings.AreHostObjectsAllowed = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            settings.IsZoomControlEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsNonClientRegionSupportEnabled = true;
            site.NavigationStarting += (_, args) => args.Cancel = args.Uri != Origin;
            site.FrameNavigationStarting += (_, args) => args.Cancel = true;
            site.NewWindowRequested += (_, args) => args.Handled = true;
            site.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            site.DownloadStarting += (_, args) => args.Cancel = true;
            site.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            var assembly = typeof(Window).Assembly;
            var resources = assembly.GetManifestResourceNames().Where(n => n.StartsWith("ui/", StringComparison.Ordinal))
                .ToDictionary(n => n.Replace('\\', '/')[3..]);
            if (!resources.ContainsKey("index.html")) throw new InvalidDataException();
            site.WebResourceRequested += (_, args) =>
            {
                var request = args.Request;
                var path = request.Uri == Origin ? "index.html" : request.Uri.StartsWith(Origin, StringComparison.Ordinal) ? request.Uri[Origin.Length..] : "";
                if (request.Method != "GET" || !resources.TryGetValue(path, out var name))
                {
                    args.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "Content-Type: text/plain");
                    return;
                }
                var mime = Path.GetExtension(path) switch
                {
                    ".html" => "text/html; charset=utf-8",
                    ".js" => "text/javascript; charset=utf-8",
                    ".css" => "text/css; charset=utf-8",
                    ".svg" => "image/svg+xml",
                    ".webp" => "image/webp",
                    ".png" => "image/png",
                    _ => "application/octet-stream"
                };
                using var source = assembly.GetManifestResourceStream(name)!;
                var stream = new MemoryStream();
                source.CopyTo(stream);
                stream.Position = 0;
                args.Response = env.CreateWebResourceResponse(stream, 200, "OK", "Content-Type: " + mime + "\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store");
            };
            site.WebMessageReceived += async (_, evt) =>
            {
                if (quitting || evt.Source != Origin || site.Source != Origin) return;
                try
                {
                    var json = evt.WebMessageAsJson;
                    if (json.Length > 8192) return;
                    var command = JsonSerializer.Deserialize<Command>(json, Json);
                    if (command == null) return;
                    if (HandleFrame(command.Action)) return;
                    if (command.Action == "ready" && acknowledged != null)
                    {
                        acknowledged.Set();
                        acknowledged = null;
                    }
                    if (command.Action == "openFolder" && !controller.Busy)
                    {
                        var path = controller.ActiveFolder();
                        if (path != null) Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
                        return;
                    }
                    string? selected = null;
                    if (command.Action == "browse" && !controller.State.Bound && !controller.Busy)
                    {
                        using var picker = new FolderBrowserDialog
                        {
                            Description = "选择 r2modman 的玩家档案根目录（内含 BepInEx）",
                            UseDescriptionForTitle = true,
                            ShowNewFolderButton = false,
                            AddToRecent = false
                        };
                        if (picker.ShowDialog(this) == DialogResult.OK) selected = picker.SelectedPath;
                    }
                    await controller.Handle(command, selected);
                    if (controller.Updates?.Pending is { } next && !controller.Busy)
                    {
                        if (quitting) controller.Updates.Abandon(next);
                        else BeginInvoke(Close);
                    }
                }
                catch (JsonException) { }
                catch { if (!quitting) Send(controller.State with { Phase = "error", Message = "未能打开独立档案，请检查本机目录。" }); }
            };
            site.Navigate(Origin);
        }
        catch
        {
            if (IsDisposed) return;
            if (acknowledged == null) MessageBox.Show(this, "界面无法加载。请确认已安装 Microsoft Edge WebView2 运行时，且用户目录可写。", "逐光启动器");
            Close();
        }
    }
    private void Send(View state)
    {
        if (!quitting && !browser.IsDisposed && browser.CoreWebView2?.Source == Origin)
            browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(state, Json));
    }
}
