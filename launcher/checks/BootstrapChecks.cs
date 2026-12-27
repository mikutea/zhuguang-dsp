namespace Zhuguang;

internal static class BootstrapChecks
{
    private const string Note = "keep this player file";
    private const string GameStub = "inert Steam game fixture";
    private const string CustomConfig = "[UnityDoorstop]\nenabled=true\n; player settings\n";
    private const string CustomLoader = "player file placeholder";

    private static void Check(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException("Bootstrap: " + step);
    }

    private static void Refused(Action operation, string step)
    {
        try { operation(); }
        catch (LauncherError) { return; }
        throw new InvalidOperationException("Bootstrap unexpectedly allowed " + step);
    }

    private sealed class Sample
    {
        internal readonly string Game;
        internal readonly ModSetup Owner;
        internal bool Running;
        internal string Loader => Path.Join(Game, "winhttp.dll");
        internal string Config => Path.Join(Game, "doorstop_config.ini");
        private readonly string folder;

        internal Sample(string root, string name)
        {
            folder = Path.Join(root, name);
            var apps = Path.Join(folder, "Steam", "steamapps");
            Game = Directory.CreateDirectory(Path.Join(apps, "common", "Dyson Sphere Program")).FullName;
            File.WriteAllText(Path.Join(apps, "appmanifest_1366540.acf"), "inert Steam manifest");
            File.WriteAllText(Path.Join(Game, "DSPGAME.exe"), GameStub);
            File.WriteAllText(Path.Join(Game, "personal.txt"), Note);
            Owner = Account("owner");
        }

        internal ModSetup Account(string name) =>
            new(Directory.CreateDirectory(Path.Join(folder, name)).FullName, () => Running);

        internal void Preserved()
        {
            Check(File.ReadAllText(Path.Join(Game, "DSPGAME.exe")) == GameStub
                && File.ReadAllText(Path.Join(Game, "personal.txt")) == Note, "unrelated files");
        }

        internal void NoBootstrap()
        {
            Check(!Path.Exists(Loader) && !Path.Exists(Config), "unexpected bootstrap files");
            Preserved();
        }

        internal void RefuseChanges()
        {
            Refused(() => Owner.Install(Game), "install over player files");
            Refused(() => Owner.Remove(Game), "removal of player files");
            Preserved();
        }
    }

    internal static void Run(string folder)
    {
        var root = Path.GetFullPath(folder);
        Check(!Path.Exists(root), "needs a fresh local test folder");
        var clean = new Sample(root, "clean");
        Check(clean.Owner.Inspect(clean.Game) is { Kind: "missing", Managed: false }, "fresh Steam directory");
        clean.Running = true;
        Refused(() => clean.Owner.Install(clean.Game), "install while running");
        clean.NoBootstrap();
        clean.Running = false;
        clean.Owner.Install(clean.Game);
        Check(File.Exists(clean.Loader) && File.Exists(clean.Config), "missing bootstrap pair");
        var enabled = File.ReadLines(clean.Config).Select(line => line.Split('=', 2, StringSplitOptions.TrimEntries))
            .Where(parts => parts.Length == 2 && parts[0].Equals("enabled", StringComparison.OrdinalIgnoreCase))
            .Select(parts => parts[1]).ToArray();
        Check(enabled.Length == 1 && enabled[0].Equals("false", StringComparison.OrdinalIgnoreCase),
            "ordinary Steam launches must keep Doorstop disabled");

        var owner = clean.Account("owner");
        Check(owner.Inspect(clean.Game) is { Kind: "ready", Managed: true }, "ownership after restart");
        Refused(() => owner.Install(clean.Game), "duplicate install");
        var other = clean.Account("another-player");
        Check(!other.Inspect(clean.Game).Managed, "ownership leaked across player folders");
        Refused(() => other.Remove(clean.Game), "removal by another player");
        clean.Running = true;
        Refused(() => owner.Remove(clean.Game), "remove while running");
        clean.Running = false;
        Check(owner.Inspect(clean.Game) is { Kind: "ready", Managed: true }, "refusal damaged installation");
        owner.Remove(clean.Game);
        clean.NoBootstrap();
        Check(owner.Inspect(clean.Game) is { Kind: "missing", Managed: false }, "ownership after removal");
        Check(Directory.EnumerateFileSystemEntries(clean.Game).Count() == 2, "unexpected game directory changes");

        foreach (var installed in new[] { false, true })
        {
            var ini = new Sample(root, installed ? "modified-config" : "existing-config");
            var dll = new Sample(root, installed ? "modified-loader" : "existing-loader");
            if (installed)
            {
                ini.Owner.Install(ini.Game);
                dll.Owner.Install(dll.Game);
            }
            File.WriteAllText(ini.Config, CustomConfig);
            File.WriteAllText(dll.Loader, CustomLoader);
            if (!installed)
                Check(ini.Owner.Inspect(ini.Game).Kind == "conflict" && dll.Owner.Inspect(dll.Game).Kind == "conflict",
                    "foreign files not recognized");
            ini.RefuseChanges();
            dll.RefuseChanges();
            Check(File.ReadAllText(ini.Config) == CustomConfig && File.Exists(ini.Loader) == installed,
                "changed or existing config was overwritten or its companion removed");
            Check(new FileInfo(dll.Loader).Length == CustomLoader.Length && File.Exists(dll.Config) == installed,
                "changed or existing component was overwritten or its companion removed");
        }

        var modded = new Sample(root, "existing-bepinex");
        var bepin = Directory.CreateDirectory(Path.Join(modded.Game, "BepInEx")).FullName;
        var personal = Path.Join(bepin, "personal.txt");
        File.WriteAllText(personal, Note);
        Check(modded.Owner.Inspect(modded.Game).Kind == "conflict", "existing BepInEx directory");
        modded.RefuseChanges();
        modded.NoBootstrap();
        Check(File.ReadAllText(personal) == Note, "existing BepInEx content");
        Console.WriteLine("PASS isolated Steam bootstrap install, disabled default, ownership, conflicts, running guard and removal");
    }
}
