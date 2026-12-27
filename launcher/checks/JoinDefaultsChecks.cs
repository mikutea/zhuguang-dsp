namespace Zhuguang;

internal static class JoinDefaultsChecks
{
    private static readonly Uri Site = new("https://room.example:9443");

    private static void Check(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException("Join settings: " + step);
    }

    private static void Refused(string profile, Uri origin)
    {
        try { JoinDefaults.Seed(profile, origin); }
        catch (LauncherError e)
        {
            Check(!e.Message.Contains(".example") && !e.Message.Contains(profile) && e.InnerException == null, "redaction");
            return;
        }
        throw new InvalidOperationException("Unsafe join settings accepted");
    }

    private static void RefusedRead(string profile)
    {
        try { _ = JoinDefaults.Matches(profile, Site.DnsSafeHost); }
        catch (InvalidDataException) { return; }
        throw new InvalidOperationException("Unsafe join settings read");
    }

    internal static void Run(string folder)
    {
        var root = Path.GetFullPath(folder);
        Check(!Path.Exists(root), "needs a fresh test folder");
        var path = Invite.SiteFolder(root, Site.GetLeftPart(UriPartial.Authority));
        Check(Path.GetFileName(path) == Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
                "https://room.example:9443"u8))[..24]
            && Path.GetDirectoryName(path) == Path.Join(root, "ZhuguangLauncher", "sites")
            && path != Invite.SiteFolder(root, "https://room.example")
            && path != Invite.SiteFolder(root, "https://other.example:9443")
            && !Path.Exists(root), "per-origin storage includes the port and is read-only");
        string Profile(string name)
        {
            var profile = Path.Join(root, name);
            Directory.CreateDirectory(Path.Join(profile, "BepInEx"));
            File.WriteAllText(Path.Join(profile, ".zhuguang.json"), "{}");
            return profile;
        }
        static string Settings(string profile) => Path.Join(profile, "BepInEx", "config", "nebula.cfg");
        string[] expected = ["[Nebula - Settings]", "RememberLastIP = true", "LastIP = room.example",
            "HostPort = 8469", "RememberLastClientPassword = false"];

        var clean = Profile("fresh");
        Check(JoinDefaults.Matches(clean, Site.DnsSafeHost) == null && !Directory.Exists(Path.Join(clean, "BepInEx", "config")),
            "read-only check created a config folder");
        Check(JoinDefaults.Seed(clean, Site), "seed");
        var cfg = Settings(clean);
        Check(File.ReadAllLines(cfg).SequenceEqual(expected), "minimal Nebula 0.9.27 config, DNS host only");
        Check(JoinDefaults.Matches(clean, "ROOM.EXAMPLE") == true && JoinDefaults.Matches(clean, "other.example") == false,
            "compare preset host only");
        File.WriteAllBytes(cfg, new byte[256 * 1024 + 1]);
        RefusedRead(clean);
        byte[] personal = [0, 0xff, 0x31, 0x20, 0x0a];
        File.WriteAllBytes(cfg, personal);
        using (File.Open(cfg, FileMode.Open, FileAccess.Read, FileShare.None))
            Check(!JoinDefaults.Seed(clean, new Uri("https://other.example")), "preserve without reading");
        Check(File.ReadAllBytes(cfg).SequenceEqual(personal), "personal settings changed");

        var old = Profile("existing");
        var backup = Directory.CreateDirectory(Path.Join(old, "BepInEx", "previous")).FullName;
        File.WriteAllBytes(Path.Join(backup, "NEBULA.CFG"), []);
        Check(!JoinDefaults.Seed(old, Site) && !File.Exists(Settings(old)), "existing case variant");
        var unsafeProfile = Profile("invalid");
        foreach (var url in new[] { "http://room.example", "https://user@room.example", "https://room.example/path",
                     "https://room.example/?query", "https://room.example/#part", "https://room.example:0",
                     "https://localhost", "https://room.invalid.", "https://room_label.example", "https://-room.example" })
            Refused(unsafeProfile, new Uri(url));
        var foreign = Directory.CreateDirectory(Path.Join(root, "foreign")).FullName;
        Directory.CreateDirectory(Path.Join(foreign, "BepInEx"));
        Refused(foreign, Site);
        Check(!File.Exists(Settings(unsafeProfile)) && !File.Exists(Settings(foreign)), "unexpected config");

        var race = Profile("race");
        int winners = 0;
        Parallel.For(0, 6, _ => { if (JoinDefaults.Seed(race, Site)) Interlocked.Increment(ref winners); });
        Check(winners == 1 && File.ReadAllLines(Settings(race)).SequenceEqual(expected)
            && Directory.EnumerateFileSystemEntries(Path.GetDirectoryName(Settings(race))!).Count() == 1, "atomic creation");
        Console.WriteLine("PASS Nebula join defaults, no secrets, preservation, redaction, concurrent writers");

        var linked = Profile("linked");
        var link = Path.GetDirectoryName(Settings(linked))!;
        try { Directory.CreateSymbolicLink(link, foreign); }
        catch (Exception e) when (e is UnauthorizedAccessException or PlatformNotSupportedException
            || e is IOException && (e.HResult & 0xffff) == 1314)
        {
            Console.WriteLine("SKIP join settings symlinks: link creation unavailable");
            return;
        }
        try { Refused(linked, Site); RefusedRead(linked); }
        finally { Directory.Delete(link); }
        Check(!File.Exists(Path.Join(foreign, "nebula.cfg")), "followed directory link");
        Directory.CreateDirectory(link);
        File.CreateSymbolicLink(Settings(linked), cfg);
        try { Refused(linked, Site); RefusedRead(linked); }
        finally { File.Delete(Settings(linked)); }
        Check(File.ReadAllBytes(cfg).SequenceEqual(personal), "followed file link");
        Console.WriteLine("PASS join settings directory and file links refused");
    }
}
