namespace Zhuguang;

internal sealed class LanWindow : Form
{
    private static readonly Color Ink = Color.FromArgb(19, 43, 62);
    private static readonly Color Muted = Color.FromArgb(79, 99, 115);
    private static readonly Color Sea = Color.FromArgb(3, 112, 112);
    private static readonly Color Mist = Color.FromArgb(230, 241, 242);
    private static readonly Color Warning = Color.FromArgb(165, 64, 35);

    private readonly LanSession session;
    private readonly Button choose, copy, import, remove, start;
    private readonly Label room, address, file, match, state, profile;
    private readonly CheckBox trust;
    private readonly TextBox expected;
    private readonly ProgressBar progress;
    private Selection? selected;
    private string? source;
    private CancellationTokenSource? work;

    internal LanWindow(LanSession session)
    {
        this.session = session;
        SuspendLayout();
        Text = "逐光 · 局域网联机";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Microsoft YaHei UI", 10);
        ForeColor = Ink;
        BackColor = Color.FromArgb(242, 246, 248);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScroll = true;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(754, 546);

        var banner = Place(this, new Panel { BackColor = Ink }, 0, 0, 754, 88);
        if (Icon != null) Place(banner, new PictureBox { Image = new Icon(Icon, 48, 48).ToBitmap(),
            SizeMode = PictureBoxSizeMode.Zoom }, 24, 19, 50, 50);
        Caption(banner, "逐光   局域网联机", 90, 10, 375, 38, Color.White, 16, true);
        Caption(banner, "从本机文件同步模组，进入游戏后手动加入房间。", 92, 46, 468, 27,
            Color.FromArgb(194, 218, 229), 9.5f);
        choose = ActionButton(banner, "选择房间包", 578, 23, 152, 42, Color.White, Ink);

        var info = Place(this, new Panel { BackColor = Color.White }, 24, 106, 706, 104);
        room = Caption(info, "等待选择房间包", 18, 10, 662, 34, Ink, 13, true);
        file = Caption(info, "将 world.zglan 和启动器放在一起，或手动选择文件。", 20, 53, 646, 33, Muted, 9);
        address = Caption(info, "", 20, 50, 265, 36, Sea, 13, true);
        address.Font = new Font("Consolas", 14, FontStyle.Bold);
        copy = ActionButton(info, "复制地址", 286, 50, 101, 35, Mist, Sea);
        address.Visible = copy.Visible = false;

        var panel = Place(this, new Panel { BackColor = Color.White }, 24, 222, 706, 176);
        Caption(panel, "核对房主发来的 SHA-256", 18, 8, 320, 34, Ink, 11, true);
        match = Caption(panel, "", 340, 9, 346, 31, Muted, 9);
        match.TextAlign = ContentAlignment.MiddleRight;
        expected = Place(panel, new TextBox {
            Font = new Font("Consolas", 11), BorderStyle = BorderStyle.FixedSingle,
            PlaceholderText = "请向房主另行索取完整的 64 位校验值", AccessibleName = "房主提供的 SHA-256",
            MaxLength = 128
        }, 20, 49, 666, 32);
        trust = Place(panel, new CheckBox {
            Text = "我已核实房主身份，信任房间包中将随游戏运行的模组代码。"
        }, 18, 78, 666, 33);
        import = ActionButton(panel, "首次导入个人档案", 19, 122, 164, 34, Mist, Sea);
        profile = Caption(panel, "可选。只复制独立档案的 BepInEx，保留原文件。", 197, 120, 489, 38, Muted, 9);

        state = Caption(this, "请只使用可信房主发来的文件。", 24, 406, 706, 46, Muted, 9.5f);
        progress = Place(this, new ProgressBar { Visible = false, Style = ProgressBarStyle.Continuous }, 24, 454, 706, 5);
        remove = ActionButton(this, "撤销游戏引导", 24, 476, 154, 46, Color.White, Muted);
        start = ActionButton(this, "同步并启动", 501, 476, 229, 46, Sea, Color.White);
        start.Font = new Font(Font.FontFamily, 12, FontStyle.Bold);
        choose.Click += async (_, _) => await Choose();
        copy.Click += (_, _) =>
        {
            if (selected == null) return;
            try { Clipboard.SetText(selected.Manifest.Address); Say("地址已复制。进入游戏后，在 Nebula 联机界面粘贴地址。"); }
            catch { Say("无法访问剪贴板。请在游戏中手动输入上面的地址。", true); }
        };
        import.Click += (_, _) => PickSource();
        expected.TextChanged += (_, _) => { trust.Checked = false; RefreshActions(); };
        trust.CheckedChanged += (_, _) => RefreshActions();
        remove.Click += (_, _) => RemoveBootstrap();
        start.Click += async (_, _) => await Launch();
        FormClosing += (_, e) =>
        {
            if (work == null) return;
            e.Cancel = true;
            work.Cancel();
            Say("正在等待当前操作安全结束，请稍候。");
        };
        Shown += async (_, _) =>
        {
            var path = Path.Join(AppContext.BaseDirectory, "world.zglan");
            try { if (File.Exists(WorldBundle.LocalPath(path))) await Preview(path); }
            catch (Exception e) { Error(e); }
        };
        RefreshActions();
        ResumeLayout();
    }

    private static T Place<T>(Control parent, T item, int x, int y, int width, int height) where T : Control
    {
        item.SetBounds(x, y, width, height);
        parent.Controls.Add(item);
        return item;
    }

    private static Label Caption(Control parent, string text, int x, int y, int width, int height, Color color,
        float size, bool bold = false) => Place(parent, new Label {
        Text = text, UseMnemonic = false, AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft,
        ForeColor = color, Font = new Font(parent.Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular)
    }, x, y, width, height);

    private static Button ActionButton(Control parent, string text, int x, int y, int width, int height, Color bg, Color fg)
    {
        var button = new Button { Text = text, BackColor = bg, ForeColor = fg, FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand };
        button.FlatAppearance.BorderSize = 0;
        return Place(parent, button, x, y, width, height);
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

    private void RefreshActions()
    {
        var ready = work == null;
        var matches = selected?.Matches(expected.Text) == true;
        choose.Enabled = remove.Enabled = ready;
        copy.Enabled = expected.Enabled = import.Enabled = ready && selected != null;
        trust.Enabled = ready && matches;
        start.Enabled = trust.Enabled && trust.Checked;
        start.Text = ready ? "同步并启动" : "正在处理";
        progress.Visible = !ready;
        match.Text = selected == null ? "" : matches ? "校验值一致" : expected.Text.Trim().Length != 0 ?
            "校验值不匹配，请联系房主" : $"本机值   {selected.Sha256[..8]}…{selected.Sha256[^8..]}";
        match.ForeColor = matches ? Sea : expected.Text.Length == 0 ? Muted : Warning;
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
            InitialDirectory = AppContext.BaseDirectory, AddToRecent = false, RestoreDirectory = true,
            DereferenceLinks = false, CheckFileExists = true
        };
        if (dialog.ShowDialog(this) == DialogResult.OK) await Preview(dialog.FileName);
    }

    private void ResetImport()
    {
        source = null;
        import.Text = "首次导入个人档案";
        profile.Text = "可选。只复制独立档案的 BepInEx，保留原文件。";
    }

    private Task Preview(string path) => Busy(async token =>
    {
        selected = null;
        expected.Clear();
        trust.Checked = false;
        ResetImport();
        address.Visible = copy.Visible = false;
        room.Text = "等待选择房间包";
        file.Text = "";
        Say("正在读取本机房间包…");
        selected = await Task.Run(() => WorldBundle.Preview(path, token), token);
        var world = selected.Manifest;
        room.Text = world.Name;
        address.Text = world.Address;
        address.Visible = copy.Visible = true;
        file.Left = copy.Right + LogicalToDeviceUnits(16);
        file.Width = file.Parent!.Width - file.Left - LogicalToDeviceUnits(12);
        file.Text = $"{world.Packages.Length} 个模组包   ·   {Path.GetFileName(path)}";
        Say("房间信息来自所选文件。核对校验值后再运行模组。");
    });

    private void PickSource()
    {
        if (source != null) { ResetImport(); return; }
        using var dialog = new FolderBrowserDialog {
            Description = "选择独立玩家档案，所选目录内应有 BepInEx 文件夹。", UseDescriptionForTitle = true,
            ShowNewFolderButton = false, InitialDirectory = AppContext.BaseDirectory, AddToRecent = false
        };
        if (dialog.ShowDialog(this) != DialogResult.OK) return;
        try
        {
            source = WorldBundle.LocalPath(dialog.SelectedPath);
            import.Text = "取消导入";
            profile.Text = source;
        }
        catch (Exception ex) { Error(ex); }
    }

    private bool Confirm(GameStatus game, bool installing)
    {
        string title = installing ? "安装游戏引导" : "撤销游戏引导";
        string detail = installing
            ? "首次联机需要在游戏目录新增以下两个文件，默认关闭引导。不会覆盖原文件。"
            : "仅移除由本机局域网版安装且未修改的两个文件。其他共用此引导的启动器也会受到影响。";
        return MessageBox.Show(this, $"{detail}\n\n{game.GamePath}\n\nwinhttp.dll\ndoorstop_config.ini\n\n确认{title}？",
            title, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    }

    private void RemoveBootstrap()
    {
        try { Say(session.Remove(game => Confirm(game, false)) ? "已撤销引导，所有独立档案均已保留。" : "已取消撤销。"); }
        catch (Exception ex) { Error(ex); }
    }

    private bool ConfirmPersonal(Stamp[] files)
    {
        using var prompt = new Form {
            Text = "核对本机个人模组", Icon = Icon, Font = Font, ClientSize = new Size(656, 330),
            StartPosition = FormStartPosition.CenterParent, MaximizeBox = false, MinimizeBox = false,
            FormBorderStyle = FormBorderStyle.FixedDialog, AutoScaleDimensions = new SizeF(96, 96), AutoScaleMode = AutoScaleMode.Dpi
        };
        Caption(prompt, $"档案中有 {files.Length} 个本机 DLL 与房间包不同。仅在确认来源后允许游戏加载。", 18, 8, 620, 48, Ink, 10);
        Place(prompt, new TextBox {
            ReadOnly = true, Multiline = true, WordWrap = false, ScrollBars = ScrollBars.Both,
            Text = string.Join("\r\n\r\n", files.Select(f => f.Path + "\r\n" + f.Sha256))
        }, 18, 61, 620, 195);
        var cancel = ActionButton(prompt, "不启动", 333, 272, 130, 40, Mist, Ink);
        cancel.DialogResult = DialogResult.Cancel;
        prompt.CancelButton = cancel;
        ActionButton(prompt, "信任并继续", 477, 272, 161, 40, Sea, Color.White).DialogResult = DialogResult.OK;
        return prompt.ShowDialog(this) == DialogResult.OK;
    }

    private Task Launch() => Busy(async token =>
    {
        Say("正在复核本机房间包…");
        var updates = new Progress<SyncProgress>(p =>
        {
            if (work?.Token != token) return;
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
}
