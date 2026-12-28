using System.Diagnostics;

namespace Zhuguang;

internal static class Program
{
    private const string EntryVariable = "ZHUGUANG_LAN_ENTRY";

    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Guid ticket = default;
        bool child = args.Length == 3 && args[0] == "--lan-session" && Guid.TryParseExact(args[1], "N", out ticket)
            && args[2] is "updated" or "installed" or "fallback";
        using var transfer = new LanTransfer();
        if (!transfer.Enter(child))
        {
            if (!child) MessageBox.Show("请先关闭已打开的逐光启动器。", "逐光 · 局域网");
            return;
        }

        try
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData,
                Environment.SpecialFolderOption.DoNotVerify);
            var storage = Path.Join(local, "ZhuguangLauncher", "lan");
            var game = new SteamGame(storage);
            var entry = child ? Environment.GetEnvironmentVariable(EntryVariable) : Application.ExecutablePath;
            Environment.SetEnvironmentVariable(EntryVariable, null);
            if (string.IsNullOrEmpty(entry)) return;
            var session = new LanSession(storage, game, entry);
            var updates = new LanUpdates(Path.Join(local, "ZhuguangLauncher", "lan-updates"), game.Running);
            bool fallback = child && args[2] == "fallback";
            bool updated = child && args[2] == "updated";

            bool Switch(bool trial)
            {
                var moved = updates.Switch(trial, (exe, approve) => transfer.Start(id =>
                {
                    var info = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)! };
                    info.ArgumentList.Add("--lan-session");
                    info.ArgumentList.Add(id.ToString("N"));
                    info.ArgumentList.Add(trial ? "updated" : fallback ? "fallback" : "installed");
                    info.Environment[EntryVariable] = entry;
                    return Process.Start(info) ?? throw new InvalidOperationException();
                }, approve), out bool failed);
                fallback |= failed;
                return moved;
            }

            if (!child)
            {
                if (Switch(true) || Switch(false)) return;
                if (fallback && Switch(false)) return;
            }

            while (true)
            {
                using var form = new LanWindow(session, updates, Path.GetDirectoryName(entry)!,
                    child ? () => transfer.Ready(ticket) : null, fallback, updated);
                Application.Run(form);
                if (!form.Restart || Switch(true)) return;
                child = updated = false;
                fallback = true;
            }
        }
        catch (Exception ex)
        {
            if (!child) MessageBox.Show(ex is LauncherError or InvalidOperationException ? ex.Message :
                "无法使用本机运行档。请将启动器放在本机独立目录，检查磁盘和目录权限。", "逐光 · 局域网");
        }
    }
}
