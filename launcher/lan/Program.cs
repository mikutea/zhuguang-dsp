namespace Zhuguang;

internal static class Program
{
    // Serialize bootstrap changes with the existing launcher as both use the same Steam game.
    private const string Instance = @"Local\ZhuguangLauncher-63C17573-B588-4BD4-A2F2-175FBE6B9457";

    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var mutex = new Mutex(false, Instance);
        try
        {
            if (!mutex.WaitOne(0))
            {
                MessageBox.Show("请先关闭已打开的逐光启动器。", "逐光 · 局域网");
                return;
            }
        }
        catch (AbandonedMutexException) { }

        try
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData,
                Environment.SpecialFolderOption.DoNotVerify);
            var storage = Path.Join(local, "ZhuguangLauncher", "lan");
            var session = new LanSession(storage, new SteamGame(storage), Application.ExecutablePath);
            Application.Run(new LanWindow(session));
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex is LauncherError or InvalidOperationException ? ex.Message :
                "无法使用本机运行档。请将启动器放在本机独立目录，检查磁盘和目录权限。", "逐光 · 局域网");
        }
        finally { mutex.ReleaseMutex(); }
    }
}
