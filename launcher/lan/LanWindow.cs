using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace Zhuguang;

internal sealed class LanWindow : Form
{
    private static readonly Color Sky = Color.FromArgb(6, 20, 38);
    private static readonly Color Plate = Color.FromArgb(12, 32, 55);
    private static readonly Color Edge = Color.FromArgb(37, 75, 105);
    private static readonly Color Ink = Color.FromArgb(237, 246, 255);
    private static readonly Color Muted = Color.FromArgb(170, 193, 217);
    private static readonly Color Cyan = Color.FromArgb(105, 216, 251);
    private static readonly Color Gold = Color.FromArgb(255, 219, 147);
    private static readonly Color Mint = Color.FromArgb(119, 239, 202);
    private static readonly Color Warning = Color.FromArgb(255, 159, 144);
    private const string ImportHint = "只复制独立档案中的 BepInEx，保留原文件。";
    private const string FileHint = "选择本机的 .zglan 文件，或将 world.zglan 放在启动器同一目录。";

    private readonly LanSession session;
    private readonly LanUpdates updater;
    private readonly string entryFolder;
    private readonly Panorama banner;
    private readonly Command check, offline;
    private readonly CheckBox automatic;
    private CancellationTokenSource? checking;
    private bool queued, closing;
    internal bool Restart { get; private set; }
    private readonly Command choose, copy, import, remove, start, stop;
    private readonly Label room, address, file, match, state, profile;
    private readonly Panel hint;
    private readonly CheckBox trust;
    private readonly TextBox expected;
    private readonly ProgressBar progress;
    private Selection? selected;
    private string? source;
    private CancellationTokenSource? work;

    internal LanWindow(LanSession session, LanUpdates updater, string entryFolder, Action? ready,
        bool fallback, bool updated)
    {
        this.session = session;
        this.updater = updater;
        this.entryFolder = entryFolder;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        var page = Page(this, "逐光 · 局域网联机", 888, 662);
        banner = Place(page, new Panorama(), 0, 0, 888, 230);

        var info = Place(page, new Frame(), 26, 230, 836, 92);
        IconAt(info, Glyph.Package, 20, 17);
        room = Caption(info, "等待选择房间包", 53, 10, 563, 34, Ink, 13, true);
        file = Caption(info, FileHint, 53, 45, 563, 30, Muted);
        address = Caption(info, "", 53, 43, 215, 34, Cyan);
        address.Font = new Font("Consolas", 12.5f, FontStyle.Bold);
        choose = ActionButton(info, "选择房间包", Glyph.Folder, 636, 23, 180, 46);
        copy = ActionButton(info, "复制地址", Glyph.Copy, 270, 43, 110, 34);
        address.Visible = copy.Visible = false;

        var details = Place(page, new Frame(), 26, 334, 836, 224);
        IconAt(details, Glyph.Shield, 20, 17);
        Caption(details, "核对房主发来的 SHA-256", 53, 10, 330, 34, Ink, 12, true);
        match = Caption(details, "", 390, 11, 426, 32, Muted);
        match.TextAlign = ContentAlignment.MiddleRight;
        var field = Place(details, new Frame(true), 20, 52, 796, 42);
        IconAt(field, Glyph.Hash, 12, 10);
        expected = Place(field, new TextBox {
            Font = new Font("Consolas", 11.5f), BorderStyle = BorderStyle.None, BackColor = Sky,
            ForeColor = Ink, AccessibleName = "房主提供的 SHA-256", MaxLength = 128,
            AccessibleDescription = "请向房主另行索取房间包完整的 64 位 SHA-256 校验值。"
        }, 45, 11, 735, 23);
        hint = new Panel { Dock = DockStyle.Fill, Cursor = Cursors.IBeam };
        expected.Controls.Add(hint);
        hint.Paint += (_, e) => TextRenderer.DrawText(e.Graphics, "粘贴房主另行提供的完整 64 位校验值",
            Font, hint.ClientRectangle, Muted, TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter);
        hint.Click += (_, _) => expected.Focus();
        expected.GotFocus += (_, _) => { hint.Visible = false; field.Invalidate(); };
        expected.LostFocus += (_, _) => { hint.Visible = expected.Text.Length == 0; field.Invalidate(); };
        trust = Place(details, new TrustBox {
            Text = "我已核实房主身份，信任房间包中将随游戏运行的模组代码。"
        }, 18, 100, 798, 34);
        Place(details, new Panel { BackColor = Edge }, 20, 144, 796, 1);
        IconAt(details, Glyph.Person, 20, 163);
        Caption(details, "个人档案", 53, 157, 80, 28, Ink, 11, true);
        Caption(details, "可选", 135, 158, 64, 26, Muted, 9);
        profile = Caption(details, ImportHint, 53, 182, 563, 28, Muted);
        import = ActionButton(details, "首次导入个人档案", Glyph.Import, 636, 162, 180, 43);

        state = Caption(page, "请只使用可信房主发来的文件。", 53, 567, 555, 44, Muted);
        var status = Place(page, new Panel(), 26, 578, 22, 22);
        status.Paint += (_, e) => DrawGlyph(e.Graphics, state.ForeColor == Warning ? Glyph.Alert : Glyph.Info,
            state.ForeColor == Warning ? Warning : Cyan, status.ClientRectangle);
        state.ForeColorChanged += (_, _) => status.Invalidate();
        progress = Place(page, new SyncBar { Visible = false, AccessibleName = "同步进度" }, 26, 563, 836, 4);
        remove = ActionButton(page, "撤销游戏引导", Glyph.Undo, 24, 608, 143, 34);
        stop = ActionButton(page, "取消操作", Glyph.Cancel, 24, 608, 122, 34);
        check = ActionButton(page, "检查更新", Glyph.Update, 168, 608, 111, 34);
        check.AccessibleDescription = "从 GitHub 检查启动器更新，不发送房间和玩家信息。";
        offline = ActionButton(page, "离线更新", Glyph.Package, 288, 608, 111, 34);
        offline.AccessibleDescription = "选择本机签名清单，读取同目录的局域网启动器 ZIP。";
        automatic = Place(page, new TrustBox {
            Text = "启动时自动更新 · GitHub", Checked = updater.Automatic,
            AccessibleDescription = "开启后启动时从 GitHub 下载新版，下次打开时使用。取消勾选可关闭。"
        }, 410, 608, 208, 34);
        check.Click += async (_, _) =>
        {
            if (checking != null) checking.Cancel();
            else if (queued) RestartForUpdate();
            else await CheckUpdate(false);
        };
        offline.Click += async (_, _) => await OfflineUpdate();
        automatic.Click += (_, _) => ToggleUpdates();
        UpdateNotice(fallback ? "新版未能打开，已回到可用版本。" : updated ? "启动器已更新。" :
            automatic.Checked ? "启动时自动更新已开启" : "仅手动更新 · GitHub 或本机");
        start = ActionButton(page, "同步并启动", Glyph.Play, 620, 577, 242, 62);
        stop.Click += (_, _) => CancelWork();
        choose.Click += async (_, _) => await Choose();
        copy.Click += (_, _) =>
        {
            if (selected == null) return;
            try { Clipboard.SetText(selected.Manifest.Address); Say("地址已复制。进入游戏后，在 Nebula 联机界面粘贴地址。"); }
            catch { Say("无法访问剪贴板。请在游戏中手动输入上面的地址。", true); }
        };
        import.Click += (_, _) => PickSource();
        expected.TextChanged += (_, _) => { trust.Checked = false; UpdateConsent(); };
        trust.CheckedChanged += (_, _) => UpdateConsent();
        remove.Click += (_, _) => RemoveBootstrap();
        start.Click += async (_, _) => await Launch();
        FormClosing += (_, e) =>
        {
            if (work != null) { e.Cancel = true; CancelWork(); }
            if (checking == null) return;
            closing = work == null;
            e.Cancel = true;
            checking.Cancel();
        };
        Shown += async (_, _) =>
        {
            try { ready?.Invoke(); }
            catch { Close(); return; }
            if (!fallback && !updated && automatic.Checked) _ = CheckUpdate(true);
            var path = Path.Join(entryFolder, "world.zglan");
            try { if (File.Exists(WorldBundle.LocalPath(path))) await Preview(path); }
            catch (Exception e) { Error(e); }
        };
        RefreshActions();
        ResumeLayout();
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int id, ref int value, int size);

    // Keep the native caption, system menu and window controls. Older Windows
    // versions ignore unsupported DWM colours without losing the standard frame.
    private static Panel Page(Form window, string title, int width, int height)
    {
        window.SuspendLayout();
        window.Text = title;
        window.Font = new Font("Microsoft YaHei UI", 10);
        window.ForeColor = Ink;
        window.BackColor = Sky;
        window.FormBorderStyle = window is LanWindow ? FormBorderStyle.FixedSingle : FormBorderStyle.FixedDialog;
        window.MaximizeBox = false;
        window.AutoScaleDimensions = new SizeF(96, 96);
        window.AutoScaleMode = AutoScaleMode.Dpi;
        window.AutoScroll = true;
        window.StartPosition = window is LanWindow ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
        window.ClientSize = new Size(width, height);
        var page = Place(window, new Panel(), 0, 0, width, height);
        window.HandleCreated += (_, _) =>
        {
            int dark = 1, navy = ColorTranslator.ToWin32(Sky);
            DwmSetWindowAttribute(window.Handle, 20, ref dark, sizeof(int));
            DwmSetWindowAttribute(window.Handle, 35, ref navy, sizeof(int));
            DwmSetWindowAttribute(window.Handle, 34, ref navy, sizeof(int));
        };

        void Fit()
        {
            var area = Screen.FromControl(window).WorkingArea;
            var chrome = window.Size - window.ClientSize;
            int w = area.Width - chrome.Width, h = area.Height - chrome.Height;
            // Make room for the vertical scroll bar so a short screen doesn't
            // require horizontal scrolling to reach the action on the right.
            int full = page.Width + (page.Height > h ? SystemInformation.VerticalScrollBarWidth : 0);
            window.ClientSize = new Size(Math.Min(w, full), Math.Min(h, page.Height));
        }
        window.Load += (_, _) => Fit();
        window.DpiChanged += (_, _) => window.BeginInvoke(Fit);
        return page;
    }

    private static T Place<T>(Control parent, T item, int x, int y, int width, int height) where T : Control
    {
        item.SetBounds(x, y, width, height);
        parent.Controls.Add(item);
        return item;
    }

    private static Label Caption(Control parent, string text, int x, int y, int width, int height, Color color,
        float size = 10, bool bold = false) => Place(parent, new Label {
        Text = text, UseMnemonic = false, AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft,
        ForeColor = color, Font = new Font(parent.Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular)
    }, x, y, width, height);

    private static Command ActionButton(Control parent, string text, Glyph icon, int x, int y, int width, int height) =>
        Place(parent, new Command(icon) { Text = text, Cursor = Cursors.Hand,
            Font = new Font(parent.Font.FontFamily, icon == Glyph.Play ? 14 : 10,
                icon is Glyph.Play or Glyph.Folder ? FontStyle.Bold : FontStyle.Regular) }, x, y, width, height);

    private void CancelWork()
    {
        work?.Cancel();
        stop.Enabled = false;
        Say("正在等待当前操作安全结束，请稍候。");
    }

    private void UpdateNotice(string text)
    {
        banner.Notice = $"v{LanUpdates.VersionNow}   ·   {text}";
        banner.AccessibleDescription = banner.Notice;
        banner.Invalidate();
    }

    private void ToggleUpdates()
    {
        try
        {
            if (!automatic.Checked) checking?.Cancel();
            updater.SetAutomatic(automatic.Checked);
            if (!automatic.Checked) queued = false;
            UpdateNotice(automatic.Checked ? "下次启动时从 GitHub 自动更新。" : "已关闭自动更新。");
        }
        catch
        {
            automatic.Checked = updater.Automatic;
            UpdateNotice("未能保存设置，请检查本机目录权限。");
        }
        RefreshActions();
    }

    private async Task OfflineUpdate()
    {
        using var dialog = new OpenFileDialog
        {
            Title = "选择签名清单，请将对应的 LAN ZIP 放在同一目录", Filter = "逐光签名清单|zhuguang-stable.json",
            InitialDirectory = entryFolder, AddToRecent = false, RestoreDirectory = true,
            DereferenceLinks = false, CheckFileExists = true
        };
        if (dialog.ShowDialog(this) == DialogResult.OK) await CheckUpdate(false, dialog.FileName);
    }

    private async Task CheckUpdate(bool auto, string? manifest = null)
    {
        if (checking != null || work != null || queued || closing) return;
        using var cancel = new CancellationTokenSource();
        checking = cancel;
        var token = cancel.Token;
        RefreshActions();
        UpdateNotice(manifest == null ? "正在检查 GitHub 更新，可照常联机…" : "正在验证本机签名清单…");
        LanUpdates.Package? package = null;
        try
        {
            var offer = await Task.Run(() => updater.Check(auto, manifest, token), token);
            token.ThrowIfCancellationRequested();
            if (offer == null) { UpdateNotice("未发现可用新版。"); return; }
            if (!auto)
            {
                var release = offer.Release;
                using var prompt = Prompt($"更新启动器至 {release.Version}",
                    "签名已验证。更新保存在本机独立目录，下次打开时启用。房间包、游戏和个人档案保持原样。",
                    $"{release.Name}\r\n{release.Size / 1048576.0:F1} MiB\r\n\r\nSHA-256\r\n{release.Sha256}",
                    "取消", manifest == null ? "从 GitHub 下载" : "从本机导入", false, "更新包大小与 SHA-256");
                if (prompt.ShowDialog(this) != DialogResult.OK) { UpdateNotice("已取消更新。"); return; }
            }
            var status = new Progress<int>(n =>
            {
                if (checking != cancel || token.IsCancellationRequested) return;
                UpdateNotice(n == 100 ? "正在验证更新包和程序…" :
                    $"{(manifest == null ? "正在下载" : "正在导入")} {offer.Release.Version}   ·   {n}%");
            });
            package = await Task.Run(() => updater.Prepare(offer, status, token), token);
            token.ThrowIfCancellationRequested();
            updater.Queue(package);
            queued = true;
            UpdateNotice($"已准备 {offer.Release.Version}，下次打开时生效。");
        }
        catch (LauncherError ex) { UpdateNotice(ex.Message); }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { UpdateNotice("已取消更新，可照常联机。"); }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        { UpdateNotice("暂时无法连接 GitHub，可照常联机。"); }
        catch (FileNotFoundException) when (manifest != null) { UpdateNotice("未找到与清单对应的 LAN ZIP。"); }
        catch { UpdateNotice("更新验证或写入失败，已保留当前版本。"); }
        finally
        {
            if (package != null && !queued) updater.Discard(package.Id);
            checking = null;
            RefreshActions();
            if (closing) Close();
        }
    }

    private void RestartForUpdate()
    {
        try
        {
            updater.RequireIdle();
            if (MessageBox.Show(this, "现在重启逐光并启用新版？重新打开后需要再次核对房间包。也可下次启动时更新。",
                "逐光 · 启动器更新", MessageBoxButtons.OKCancel, MessageBoxIcon.Information,
                MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
            updater.RequireIdle();
            Restart = true;
            Close();
        }
        catch { UpdateNotice("暂时不能重启，请退出游戏后再试。"); }
    }

    private void Say(string text, bool error = false)
    {
        state.Text = text;
        state.ForeColor = error ? Warning : Muted;
    }

    private void Error(Exception e)
    {
        var message = e switch
        {
            LauncherError or InvalidOperationException => e.Message,
            OperationCanceledException => "已停止本次操作。请重新核对档案后再启动。",
            InvalidDataException or System.Text.Json.JsonException => "无法识别这个房间包。请房主重新导出原包。",
            _ => "无法完成操作。请确认文件完整、磁盘空间充足，且没有其他程序占用文件。"
        };
        Say(message, true);
    }

    private void UpdateConsent()
    {
        RefreshActions();
        if (work != null || selected == null) return;
        Say(trust.Checked ? "准备就绪。先复制房间地址，再同步并启动游戏。" : trust.Enabled
            ? "文件内容一致。请确认房主身份和模组来源后再勾选信任。"
            : "房间信息来自所选文件。请通过其他可信渠道向房主核对校验值。");
    }

    private void RefreshActions()
    {
        var ready = work == null;
        var matches = selected?.Matches(expected.Text) == true;
        choose.Enabled = remove.Enabled = ready;
        choose.Accent = selected == null;
        choose.Invalidate();
        remove.Visible = ready;
        check.Enabled = ready && !closing;
        check.Text = checking != null ? "取消更新" : queued ? "重启更新" : "检查更新";
        check.Accent = queued;
        check.Symbol = checking == null ? Glyph.Update : Glyph.Cancel;
        check.Invalidate();
        offline.Enabled = ready && checking == null && !queued && !closing;
        automatic.Enabled = ready && !closing;
        stop.Visible = !ready;
        stop.Enabled = work?.IsCancellationRequested == false;
        hint.Visible = !expected.Focused && expected.Text.Length == 0;
        copy.Enabled = expected.Enabled = import.Enabled = ready && selected != null;
        trust.Enabled = ready && matches;
        start.Enabled = trust.Enabled && trust.Checked;
        start.Text = ready ? "同步并启动" : "正在处理";
        progress.Visible = !ready;
        int count = expected.Text.Trim().Length;
        match.Text = selected == null ? "等待房间包" : matches ? "校验值一致"
            : count == 0 ? $"本机值   {selected.Sha256[..8]}…{selected.Sha256[^8..]}"
            : count < 64 ? $"已输入 {count} / 64 位，请粘贴完整校验值" : "校验值不匹配，请联系房主";
        match.ForeColor = matches ? Mint : count == 0 ? Muted : count < 64 ? Gold : Warning;
    }

    private async Task Busy(Func<CancellationToken, Task> action)
    {
        if (work != null) return;
        using var cancel = new CancellationTokenSource();
        work = cancel;
        progress.Style = ProgressBarStyle.Marquee;
        RefreshActions();
        try { await action(cancel.Token); }
        catch (Exception ex) { Error(ex); }
        finally { work = null; RefreshActions(); }
    }

    private async Task Choose()
    {
        using var dialog = new OpenFileDialog {
            Title = "选择已复制到本机的房间包", Filter = "逐光局域网房间包 (*.zglan)|*.zglan",
            InitialDirectory = entryFolder, AddToRecent = false, RestoreDirectory = true,
            DereferenceLinks = false, CheckFileExists = true
        };
        if (dialog.ShowDialog(this) == DialogResult.OK) await Preview(dialog.FileName);
    }

    private void ResetImport()
    {
        source = null;
        import.Symbol = Glyph.Import;
        import.Text = "首次导入个人档案";
        profile.Text = ImportHint;
    }

    private Task Preview(string path) => Busy(async token =>
    {
        selected = null;
        expected.Clear();
        trust.Checked = false;
        ResetImport();
        address.Visible = copy.Visible = false;
        room.Text = "等待选择房间包";
        file.Left = room.Left;
        file.Width = room.Width;
        file.Text = FileHint;
        Say("正在读取本机房间包…");
        selected = await Task.Run(() => WorldBundle.Preview(path, token), token);
        var world = selected.Manifest;
        room.Text = world.Name;
        address.Text = world.Address;
        address.Visible = copy.Visible = true;
        file.Left = copy.Right + LogicalToDeviceUnits(16);
        file.Width = room.Right - file.Left;
        file.Text = $"{world.Packages.Length} 个模组包   ·   {Path.GetFileName(path)}";
        Say("房间信息来自所选文件。核对校验值后再运行模组。");
    });

    private void PickSource()
    {
        if (source != null) { ResetImport(); return; }
        using var dialog = new FolderBrowserDialog {
            Description = "选择独立玩家档案，所选目录内应有 BepInEx 文件夹。", UseDescriptionForTitle = true,
            ShowNewFolderButton = false, InitialDirectory = entryFolder, AddToRecent = false
        };
        if (dialog.ShowDialog(this) != DialogResult.OK) return;
        try
        {
            source = WorldBundle.LocalPath(dialog.SelectedPath);
            import.Symbol = Glyph.Cancel;
            import.Text = "取消导入";
            profile.Text = source;
        }
        catch (Exception ex) { Error(ex); }
    }

    private Form Prompt(string title, string detail, string contents, string cancelText, string confirmText, bool personal,
        string? contentName = null)
    {
        var prompt = new Form { Icon = Icon, ShowInTaskbar = false, MinimizeBox = false };
        int height = personal ? 442 : 358;
        var page = Page(prompt, "逐光 · 局域网联机", 704, height);
        IconAt(page, Glyph.Shield, 24, 26);
        Caption(page, title, 56, 15, 620, 42, Ink, 15, true);
        Caption(page, detail, 23, 58, 658, 50, Muted);
        var list = Place(page, new Frame(), 24, 119, 656, height - 209);
        Place(list, new RichTextBox {
            AccessibleName = contentName ?? (personal ? "个人 DLL 路径与 SHA-256" : "游戏目录与引导文件"),
            BorderStyle = BorderStyle.None, BackColor = Plate, ForeColor = Ink, Font = new Font("Consolas", 10.5f),
            ReadOnly = true, DetectUrls = false, WordWrap = false, ScrollBars = RichTextBoxScrollBars.Both, Text = contents
        }, 15, 14, 626, list.Height - 28);
        var cancel = ActionButton(page, cancelText, Glyph.Cancel, 370, height - 66, 128, 44);
        cancel.DialogResult = DialogResult.Cancel;
        prompt.AcceptButton = prompt.CancelButton = cancel;
        var confirm = ActionButton(page, confirmText, Glyph.Check, 512, height - 66, 168, 44);
        confirm.Accent = true;
        confirm.DialogResult = DialogResult.OK;
        prompt.ActiveControl = cancel;
        prompt.ResumeLayout();
        return prompt;
    }

    private bool Confirm(GameStatus game, bool installing)
    {
        string title = installing ? "安装游戏引导" : "撤销游戏引导";
        string detail = installing
            ? "首次联机需要在游戏目录新增以下两个文件，默认关闭引导。不会覆盖原文件。取消后保留已同步的档案。"
            : "仅移除由本机局域网版安装且未修改的两个文件。其他共用此引导的启动器也会受到影响。所有独立档案均会保留。";
        using var prompt = Prompt(title, detail, $"{game.GamePath}\r\n\r\nwinhttp.dll\r\ndoorstop_config.ini",
            "取消", installing ? "确认安装" : "确认撤销", false);
        return prompt.ShowDialog(this) == DialogResult.OK;
    }

    private void RemoveBootstrap()
    {
        checking?.Cancel();
        try { Say(session.Remove(game => Confirm(game, false)) ? "已撤销引导，所有独立档案均已保留。" : "已取消撤销。"); }
        catch (Exception ex) { Error(ex); }
    }

    private bool ConfirmPersonal(Stamp[] files)
    {
        using var prompt = Prompt("核对本机个人模组",
            $"档案中有 {files.Length} 个本机 DLL 与房间包不同。请核对以下路径和 SHA-256，仅在确认来源后允许游戏加载。",
            string.Join("\r\n\r\n", files.Select(f => f.Path + "\r\n" + f.Sha256)), "不启动", "信任并继续", true);
        return prompt.ShowDialog(this) == DialogResult.OK;
    }

    private Task Launch() => Busy(async token =>
    {
        checking?.Cancel();
        Say("正在复核本机房间包…");
        var updates = new Progress<SyncProgress>(p =>
        {
            if (work?.Token != token || token.IsCancellationRequested) return;
            progress.Style = p.Total == 0 ? ProgressBarStyle.Marquee : ProgressBarStyle.Continuous;
            progress.Value = p.Total == 0 ? 0 : p.Completed * 100 / p.Total;
            Say(p.Message.Replace("正在下载", "正在读取", StringComparison.Ordinal));
        });
        try
        {
            var result = await session.Run(selected!, expected.Text, trust.Checked, source, ConfirmPersonal,
                game => Confirm(game, true), updates, token);
            Say(result.Started ? "游戏已启动。在 Nebula 联机界面粘贴上方地址，按房主提示加入房间。"
                : "档案已同步。你取消了本次启动。");
        }
        finally { ResetImport(); }
    });


    private sealed class Panorama : Control
    {
        private readonly Bitmap scene;
        internal string Notice = "";

        internal Panorama()
        {
            DoubleBuffered = true;
            TabStop = false;
            AccessibleName = "逐光 / ZHUGUANG · 局域网联机。同步本机模组，在 Nebula 中手动加入房间。";
            using var stream = typeof(LanWindow).Assembly.GetManifestResourceStream("Zhuguang.Starlight")!;
            using var source = Image.FromStream(stream);
            scene = new Bitmap(source);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) scene.Dispose();
            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.ScaleTransform(Width / 888f, Height / 230f);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.DrawImage(scene, new RectangleF(0, -15, 888, 296));
            using var fade = new LinearGradientBrush(new Point(0, 187), new Point(0, 230), Color.FromArgb(0, Sky), Sky);
            g.FillRectangle(fade, 0, 188, 888, 42);
            using var gold = new SolidBrush(Gold);
            using var white = new SolidBrush(Ink);
            using var pale = new SolidBrush(Color.FromArgb(198, 219, 241));
            using var mark = new Font(Font.FontFamily, 14, FontStyle.Bold, GraphicsUnit.Pixel);
            using var title = new Font(Font.FontFamily, 40, FontStyle.Bold, GraphicsUnit.Pixel);
            using var caption = new Font(Font.FontFamily, 15, FontStyle.Regular, GraphicsUnit.Pixel);
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            Star(g, gold, 45, 54, 10);
            Star(g, gold, 54, 47, 3);
            g.DrawString("逐光  /  ZHUGUANG", mark, gold, 60, 43);
            g.DrawString("局域网联机", title, white, 29, 72);
            g.DrawString("同步本机模组，在 Nebula 中手动加入房间。", caption, pale, 34, 143);
            using var version = new Font(Font.FontFamily, 13, FontStyle.Regular, GraphicsUnit.Pixel);
            using var cyan = new SolidBrush(Cyan);
            g.DrawString(Notice, version, cyan, 34, 177);
        }
    }

    private static void Star(Graphics g, Brush brush, float x, float y, float r)
    {
        float q = r * .24f;
        g.FillPolygon(brush, new PointF[] { new(x - r, y), new(x - q, y - q), new(x, y - r), new(x + q, y - q),
            new(x + r, y), new(x + q, y + q), new(x, y + r), new(x - q, y + q) });
    }

    private static PointF[] Shape(float w, float h, float cut, float i = .5f) =>
        [new(i, cut), new(cut, i), new(w - i, i), new(w - i, h - cut), new(w - cut, h - i), new(i, h - i)];

    private sealed class Frame : Panel
    {
        private readonly bool field;

        internal Frame(bool field = false)
        {
            this.field = field;
            BackColor = field ? Sky : Plate;
            DoubleBuffered = true;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Parent!.BackColor);
            float s = DeviceDpi / 96f;
            var points = Shape(Width, Height, (field ? 5 : 10) * s, (field && ContainsFocus ? 1 : .5f) * s);
            using var fill = new SolidBrush(BackColor);
            using var pen = new Pen(field && ContainsFocus ? Gold : field ? Color.FromArgb(60, 104, 138) : Edge,
                (field && ContainsFocus ? 2 : 1) * s);
            g.FillPolygon(fill, points);
            g.DrawPolygon(pen, points);
            if (!field)
            {
                using var accent = new Pen(Color.FromArgb(90, 184, 219), 1.5f * s);
                g.DrawLine(accent, points[0], points[1]);
                g.DrawLine(accent, points[1], new PointF(56 * s, points[1].Y));
            }
        }
    }

    private enum Glyph { Package, Folder, Copy, Shield, Hash, Person, Import, Undo, Cancel, Play, Info, Alert, Check, Update }

    private static void IconAt(Control parent, Glyph glyph, int x, int y)
    {
        var symbol = Place(parent, new Panel(), x, y, 22, 22);
        symbol.Paint += (_, e) => DrawGlyph(e.Graphics, glyph, glyph == Glyph.Hash ? Muted : Cyan, symbol.ClientRectangle);
    }

    private static void DrawGlyph(Graphics g, Glyph glyph, Color color, Rectangle bounds)
    {
        var state = g.Save();
        g.TranslateTransform(bounds.X, bounds.Y);
        g.ScaleTransform(bounds.Width / 24f, bounds.Height / 24f);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var pen = new Pen(color, 1.8f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        void Line(params Point[] points) => g.DrawLines(pen, points);
        switch (glyph)
        {
            case Glyph.Package:
                Line(new(3, 7), new(12, 2), new(21, 7), new(21, 17), new(12, 22), new(3, 17), new(3, 7), new(12, 12), new(21, 7));
                Line(new(12, 12), new(12, 22));
                Line(new(7, 5), new(16, 10));
                break;
            case Glyph.Folder:
                Line(new(2, 18), new(2, 5), new(9, 5), new(11, 7), new(20, 7), new(20, 10));
                Line(new(2, 19), new(5, 10), new(22, 10), new(19, 19), new(2, 19));
                break;
            case Glyph.Copy:
                g.DrawRectangle(pen, 9, 9, 12, 12);
                Line(new(5, 15), new(3, 15), new(3, 3), new(15, 3), new(15, 5));
                break;
            case Glyph.Shield:
                Line(new(12, 2), new(21, 6), new(20, 14), new(17, 19), new(12, 22), new(7, 19), new(4, 14), new(3, 6), new(12, 2));
                Line(new(8, 12), new(11, 15), new(16, 9));
                break;
            case Glyph.Hash:
                Line(new(10, 3), new(6, 21));
                Line(new(18, 3), new(14, 21));
                Line(new(4, 8), new(21, 8));
                Line(new(2, 16), new(19, 16));
                break;
            case Glyph.Person:
                g.DrawEllipse(pen, 8, 3, 8, 8);
                g.DrawArc(pen, 4, 14, 16, 14, 180, 180);
                break;
            case Glyph.Import:
                Line(new(12, 3), new(12, 15));
                Line(new(7, 10), new(12, 15), new(17, 10));
                Line(new(3, 14), new(3, 20), new(21, 20), new(21, 14));
                break;
            case Glyph.Undo:
                Line(new(8, 3), new(3, 8), new(8, 13));
                Line(new(3, 8), new(15, 8));
                g.DrawArc(pen, 10, 8, 11, 11, -90, 180);
                Line(new(16, 19), new(7, 19));
                break;
            case Glyph.Update:
                g.DrawArc(pen, 3, 3, 18, 18, 197, 144);
                g.DrawArc(pen, 3, 3, 18, 18, 17, 144);
                Line(new(15, 9), new(21, 9), new(21, 3));
                Line(new(9, 15), new(3, 15), new(3, 21));
                break;
            case Glyph.Cancel:
                Line(new(5, 5), new(19, 19));
                Line(new(5, 19), new(19, 5));
                break;
            case Glyph.Play:
                using (var brush = new SolidBrush(color))
                    g.FillPolygon(brush, new Point[] { new(5, 3), new(21, 12), new(5, 21) });
                break;
            case Glyph.Check:
                Line(new(4, 12), new(10, 18), new(20, 6));
                break;
            default:
                g.DrawEllipse(pen, 2, 2, 20, 20);
                int dir = glyph == Glyph.Info ? 1 : -1;
                g.DrawLine(pen, 12, 12 - dir, 12, 12 + 5 * dir);
                g.DrawLine(pen, 12, 12 - 5 * dir, 12, 12 - 4 * dir);
                break;
        }
        g.Restore(state);
    }

    private sealed class Command(Glyph icon) : Button
    {
        internal bool Accent;
        internal Glyph Symbol = icon;

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            float s = DeviceDpi / 96f;
            bool launch = Symbol == Glyph.Play, quiet = Symbol == Glyph.Undo;
            bool active = Enabled && (Accent || launch), hover = Enabled && ClientRectangle.Contains(PointToClient(MousePosition));
            bool down = hover && Capture, focus = Focused && ShowFocusCues;
            var text = !Enabled ? Muted : active ? Sky : quiet && !hover ? Muted : Ink;
            g.Clear(Parent!.BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            if (!quiet || focus || hover)
            {
                float w = Width, h = Height;
                PointF[] Outline(float i)
                {
                    if (!launch) return Shape(w, h, 6 * s, i);
                    float x = w * .08f, y = h * .1f;
                    return [new(i, h / 2), new(x, y + i), new(x, i), new(w - x, i), new(w - x, y + i),
                        new(w - i, h / 2), new(w - x, h - y - i), new(w - x, h - i), new(x, h - i), new(x, h - y - i)];
                }
                Color face = active ? down ? Color.FromArgb(240, 185, 104) : hover ? Color.FromArgb(255, 235, 182) : Gold
                    : !Enabled && !launch ? Plate : down ? Edge : hover ? Color.FromArgb(35, 76, 111) : Color.FromArgb(23, 53, 83);
                using var brush = new LinearGradientBrush(ClientRectangle, active ? ControlPaint.Light(face, .62f) : face,
                    active ? face : ControlPaint.Dark(face, .1f), 82f);
                using var pen = new Pen(active ? Gold : hover ? Cyan : !Enabled ? Edge : Color.FromArgb(68, 118, 159), s);
                var shape = Outline(.5f * s);
                g.FillPolygon(brush, shape);
                g.DrawPolygon(pen, shape);
                if (launch)
                {
                    using var detail = new SolidBrush(active ? Color.FromArgb(181, 121, 57) : Color.FromArgb(75, 117, 151));
                    using var trim = new Pen(detail, s);
                    g.DrawPolygon(trim, Outline(5 * s));
                    Star(g, detail, 17 * s, h / 2, 8 * s);
                    Star(g, detail, w - 17 * s, h / 2, 8 * s);
                }
                if (focus)
                {
                    using var ring = new Pen(active ? Sky : Gold, 2 * s);
                    g.DrawPolygon(ring, Outline(3 * s));
                }
            }
            const TextFormatFlags flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix |
                TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter;
            int size = LogicalToDeviceUnits(launch ? 21 : 18), gap = LogicalToDeviceUnits(8);
            int width = TextRenderer.MeasureText(g, Text, Font, Size.Empty, flags).Width;
            int left = quiet ? LogicalToDeviceUnits(3) : (Width - width - size - gap) / 2;
            int offset = down ? LogicalToDeviceUnits(1) : 0;
            DrawGlyph(g, Symbol, active || !Enabled || quiet ? text : Cyan,
                new Rectangle(left, (Height - size) / 2 + offset, size, size));
            TextRenderer.DrawText(g, Text, Font, new Rectangle(left + size + gap, offset, width + 1, Height), text, flags);
        }
    }

    private sealed class SyncBar : ProgressBar
    {
        private readonly System.Windows.Forms.Timer timer = new() { Interval = 40 };

        internal SyncBar()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            timer.Tick += (_, _) => Invalidate();
            VisibleChanged += (_, _) => timer.Enabled = Visible;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(Edge);
            bool pulse = Style == ProgressBarStyle.Marquee;
            int w = pulse ? Width / 4 : Width * Value / Maximum;
            int x = pulse ? (int)(Environment.TickCount64 % 1500 * (Width + w) / 1500) - w : 0;
            using var bar = new SolidBrush(Gold);
            e.Graphics.FillRectangle(bar, x, 0, w, Height);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) timer.Dispose();
            base.Dispose(disposing);
        }
    }

    private sealed class TrustBox : CheckBox
    {
        public TrustBox()
        {
            Cursor = Cursors.Hand;
            FlatStyle = FlatStyle.Flat;
            DoubleBuffered = true;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            int size = LogicalToDeviceUnits(18), gap = LogicalToDeviceUnits(10);
            var box = new Rectangle(LogicalToDeviceUnits(3), (Height - size) / 2, size, size);
            var color = !Enabled ? Muted : Checked ? Gold : ClientRectangle.Contains(PointToClient(MousePosition)) ? Cyan : Ink;
            using var pen = new Pen(color, 1.4f * DeviceDpi / 96f);
            using var fill = new SolidBrush(Checked ? Gold : Sky);
            g.FillRectangle(fill, box);
            g.DrawRectangle(pen, box);
            if (Checked) DrawGlyph(g, Glyph.Check, Sky, box);
            TextRenderer.DrawText(g, Text, Font, new Rectangle(box.Right + gap, 0, Width - box.Right - gap, Height),
                Enabled ? Ink : Muted, TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.VerticalCenter);
            if (Focused && ShowFocusCues)
                ControlPaint.DrawFocusRectangle(g, ClientRectangle, Gold, BackColor);
        }
    }
}
