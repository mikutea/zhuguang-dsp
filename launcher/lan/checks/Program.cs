using System.IO.Compression;
using System.Text;
using System.Text.Json;
using static Zhuguang.ProfileFiles;

namespace Zhuguang;

internal static class Program
{
    private const string Private10 = "10.";
    private const string Private192 = "192.168.";
    private const string Range172 = "172.";
    private const string Loader = "xiaoye97-BepInEx";
    private const string Mod = "nebula-NebulaMultiplayerMod";
    private const string World = "1234567890abcdef1234567890abcdef";
    private static readonly byte[] Localized = "personal translation"u8.ToArray();
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private sealed class FakeGame : IManagedGame
    {
        public bool Busy;
        public int Starts;
        public int Installs;
        public int Removes;
        public bool Running() => Busy;
        public GameStatus Inspect() => Installs == Removes ? new("missing", "no bootstrap") : new("ready", "ok", true);
        public void Install(GameStatus approved) => Installs++;
        public void Remove(GameStatus approved) => Removes++;
        public Task Start(string profile)
        {
            Check(!Busy && Inspect().Managed && File.Exists(Path.Join(profile, Preloader)), "unsafe start");
            Starts++;
            return Task.CompletedTask;
        }
    }

    private static void Check(bool ok, string step)
    {
        if (!ok) throw new Exception($"FAIL {step}");
    }

    private static async Task Reject(Func<Task> run, string step)
    {
        try { await run(); }
        catch (Exception e) when (e is LauncherError or InvalidDataException or InvalidOperationException or JsonException) { return; }
        throw new Exception($"Unexpected acceptance of {step}");
    }

    private static byte[] Zip(IEnumerable<(string Path, byte[] Bytes)> entries)
    {
        using var output = new MemoryStream();
        using (var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
            foreach (var (path, data) in entries)
            {
                using var stream = zip.CreateEntry(path).Open();
                stream.Write(data);
            }
        return output.ToArray();
    }

    private static string Write(string path, string world = World, string revision = "1.0.0",
        string address = Private10 + "1.2.3:8469", string? badPath = null, bool tamper = false, bool extra = false,
        bool duplicate = false, bool unknown = false, bool allowTranslation = true, bool repeated = false,
        bool config = false)
    {
        var entries = new List<(string, byte[])>();
        SyncPackage Packet(string id, string name)
        {
            var bytes = Encoding.UTF8.GetBytes("inert fixture " + id + revision);
            var file = new SyncFile(name, Hash(bytes), bytes.Length, [],
                id == Mod && allowTranslation ? [Hash(Localized)] : []);
            if (tamper && id == Mod) bytes[0] ^= 1;
            var entriesInPacket = new List<(string, byte[])> { (name, bytes) };
            var files = new List<SyncFile> { file };
            if (config && id == Mod)
            {
                var json = $"BepInEx/plugins/{id}/config.json";
                byte[] content = "{}"u8.ToArray();
                entriesInPacket.Add((json, content));
                files.Add(new(json, Hash(content), content.Length, []));
            }
            var packet = Zip(entriesInPacket);
            entries.Add(($"packages/{Hash(packet)}.zip", packet));
            return new(id, revision, Hash(packet), packet.Length, files.ToArray());
        }
        var manifest = new WorldManifest(1, "zhuguang-lan", world, "示例局域网", address,
            [Packet(Loader, Preloader), Packet(Mod, badPath ?? $"BepInEx/plugins/{Mod}/Mod.dll"),
                Packet(Mod + "Api", $"BepInEx/plugins/{Mod}Api/Api.dll")]);
        var text = JsonSerializer.Serialize(manifest, Json);
        if (unknown) text = "{\"other\":true," + text[1..];
        if (repeated) text = "{\"schema\":1," + text[1..];
        var json = Encoding.UTF8.GetBytes(text);
        entries.Add(("manifest.json", json));
        if (duplicate) entries.Add(("manifest.json", json));
        if (extra) entries.Add(("../bad.exe", "inert"u8.ToArray()));
        var flat = Zip(entries);
        File.WriteAllBytes(path, flat);
        return Hash(flat);
    }

    [STAThread]
    private static async Task Main(string[] args)
    {
        if (args.Length == 4 && args[0] == "--handoff")
        {
            UpdateChecks.Child(Guid.ParseExact(args[1], "N"), Guid.ParseExact(args[2], "N"), args[3] == "ready");
            return;
        }
        if (args.Length == 3 && args[0] == "--updates")
        {
            await UpdateChecks.Run(args[1], args[2]);
            return;
        }
        if (args.Length == 3 && args[0] == "--verify-release")
        {
            await UpdateChecks.VerifyRelease(args[1], args[2]);
            return;
        }
        if (args.Length == 2 && args[0] == "--preview")
        {
            if (Path.Exists(args[1])) throw new Exception("Use a new local test directory");
            var directory = Directory.CreateDirectory(WorldBundle.LocalPath(args[1])).FullName;
            var appDir = Directory.CreateDirectory(Path.Join(directory, "app")).FullName;
            var fake = new FakeGame();
            var preview = new LanSession(Path.Join(directory, "profiles"), fake, Path.Join(appDir, LanUpdates.Exe));
            ApplicationConfiguration.Initialize();
            using var form = new LanWindow(preview, new LanUpdates(Path.Join(directory, "updates"), fake.Running),
                appDir, null, false, false);
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            form.Show();
            var page = form.Controls[0];
            using var bitmap = new Bitmap(page.Width, page.Height);
            page.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
            bitmap.Save(Path.Join(directory, "window.png"));
            return;
        }
        if (args.Length is not (1 or 3) || Path.Exists(args[0])) throw new Exception("Use a fresh local test directory");
        var top = WorldBundle.LocalPath(args[0]);
        var app = Directory.CreateDirectory(Path.Join(top, "application")).FullName;
        var exe = Path.Join(app, "Zhuguang-LAN.exe");
        var path = Path.Join(app, "world.zglan");
        var root = Path.Join(top, "profiles");
        var game = new FakeGame();
        var session = new LanSession(root, game, exe);
        var good = Write(path);
        var selected = WorldBundle.Preview(path);
        Task<LaunchResult> Run(string? digest = null, bool trusted = true, bool approve = true,
            string? import = null, Func<Stamp[], bool>? personal = null, CancellationToken token = default) =>
            session.Run(selected, digest ?? selected.Sha256, trusted, import, personal ?? (_ => true), _ => approve,
                null, token);

        foreach (var sample in new[] { Private10 + "0.0.1:1", Range172 + "16.0.1:8469", Range172 + "31.0.0:65535", Private192 + "10.7:9000" })
            Check(WorldBundle.PrivateAddress(sample), "private address");
        foreach (var sample in new[] { "127.0.0.1:8469", Range172 + "15.1.2:1", Range172 + "32.1.2:1", Private10 + "2.3.256:80",
            Private192 + "01.2:1", Private192 + "1.2:0", Private10 + "0.0.1:65536", Private10 + "0.0.1:01", Private10 + "0.0.1:80\n", "host:8469",
            "[::1]:8469", "https://" + Private10 + "0.0.1:1", "169.254.1.2:3", "192.0.2.1:80", Private10 + "0.0.1:1/path" })
            Check(!WorldBundle.PrivateAddress(sample), "invalid address " + sample);

        await Reject(() => Task.FromResult(WorldBundle.Preview(@"\\example.invalid\test\world.zglan")), "share");
        await Reject(() => Run(trusted: false), "no trust");
        await Reject(() => Run(good[..63]), "partial digest");
        await Reject(() => Run(new string('0', 64)), "wrong digest");
        Write(path, revision: "2.0.0");
        await Reject(() => Run(), "changed after preview");
        foreach (var invalid in new Action[] {
            () => Write(path, world: "../other"),
            () => Write(path, address: "example.invalid:8469"),
            () => Write(path, unknown: true),
            () => Write(path, duplicate: true),
            () => Write(path, repeated: true),
            () => Write(path, config: true),
            () => Write(path, extra: true),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/../a.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/ZhuguangDirect.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/Zhuguang-Entry.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/Zhuguang_--Direct.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/a\u202Eb.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/winhttp.dll"),
            () => Write(path, badPath: "BepInEx/core/Other.dll"),
            () => Write(path, badPath: $"BepInEx/plugins/{Mod}/game.dsv") })
        {
            invalid();
            await Reject(() => Task.FromResult(WorldBundle.Preview(path)), "unsafe manifest");
        }
        using (var stream = new FileStream(path, FileMode.Create)) stream.SetLength(WorldBundle.MaxBytes + 1L);
        await Reject(() => Task.FromResult(WorldBundle.Preview(path)), "oversize ZIP");
        Write(path, tamper: true);
        selected = WorldBundle.Preview(path);
        await Reject(() => Run(), "bad internal digest");
        Write(path);
        selected = WorldBundle.Preview(path);
        game.Busy = true;
        await Reject(() => Run(), "game running");
        game.Busy = false;
        Check(!Directory.Exists(root) && game.Starts == 0 && game.Installs == 0, "refusals must be read-only");
        Console.WriteLine("PASS private IPv4, local path, schema, size, digest, trust, nested ZIP, game guard");

        var import = Path.Join(top, "source");
        var source = Directory.CreateDirectory(Path.Join(import, "BepInEx", "plugins", Mod)).FullName;
        var mod = Path.Join(source, "Mod.dll");
        var extra = Path.Join(source, "MyMod.dll");
        var forbidden = Path.Join(source, "ZhuguangAccess.dll");
        File.WriteAllBytes(mod, Localized);
        File.WriteAllText(extra, "personal mod");
        File.WriteAllText(forbidden, "not allowed");
        await Reject(() => Run(import: import), "reserved personal mod");
        File.Delete(forbidden);
        var first = await Run(approve: false, import: import);
        Check(!first.Started && game.Installs == 0 && game.Starts == 0, "cancel install");
        var location = first.Profile.ProfilePath;
        Check(Path.GetDirectoryName(location) == Path.Join(root, World), "profile isolation");
        Check(!(await Run(personal: _ => false)).Started && game.Installs == 0, "cancel personal code");
        await Reject(() => Run(import: import), "second import");
        var launch = await Run(selected.Sha256.ToUpperInvariant());
        Check(launch.Started && launch.Profile.Changed == 0 && game.Starts == 1 && game.Installs == 1, "launch");
        var personalFile = Path.Join(location, "BepInEx", "plugins", Mod, "MyMod.dll");
        await Reject(() => Run(personal: _ =>
        {
            File.WriteAllText(personalFile, "changed during confirmation");
            return true;
        }), "personal code changed after approval");
        Check(game.Starts == 1, "changed code launched");
        File.WriteAllText(personalFile, "personal mod");
        Write(path, tamper: true);
        selected = WorldBundle.Preview(path);
        await Reject(() => Run(), "corrupt unchanged packet");
        Write(path, revision: "2.0.0");
        selected = WorldBundle.Preview(path);
        var next = await Run();
        var copied = Path.Join(next.Profile.ProfilePath, "BepInEx", "plugins", Mod);
        Check(File.ReadAllBytes(Path.Join(copied, "Mod.dll")).SequenceEqual(Localized)
            && File.ReadAllText(Path.Join(copied, "MyMod.dll")) == "personal mod"
            && File.ReadAllBytes(mod).SequenceEqual(Localized) && File.ReadAllText(extra) == "personal mod",
            "preserve personal mods, translations and source");
        Write(path, revision: "3.0.0", allowTranslation: false);
        selected = WorldBundle.Preview(path);
        await Reject(() => Run(), "removed translation approval");
        Write(path, world: new string('a', 32));
        selected = WorldBundle.Preview(path);
        Check((await Run()).Profile.ProfilePath != next.Profile.ProfilePath && Directory.Exists(copied),
            "second world overwrote first");
        Check(!session.Remove(_ => false) && game.Removes == 0 && session.Remove(_ => true) && game.Removes == 1,
            "removal consent");
        Check(Directory.GetFileSystemEntries(app).Length == 1, "application directory changed");
        Console.WriteLine("PASS separate worlds, import, repeat sync, translation protection, install and launch consent");
        BootstrapChecks.Run(Path.Join(top, "bootstrap"));

        if (args.Length == 3)
        {
            var sample = WorldBundle.Preview(args[1]);
            var qa = new LanSession(Path.Join(top, "sample"), new FakeGame(), exe);
            Task<LaunchResult> Sample() => qa.Run(sample, args[2], true, null, _ => false, _ => true, null, default);
            var synced = await Sample();
            var repeated = await Sample();
            var packages = sample.Manifest.Packages;
            Check(synced.Started && repeated.Started && repeated.Profile.Changed == 0 &&
                synced.Profile.ProfilePath == repeated.Profile.ProfilePath, "server ZIP integration");
            Console.WriteLine($"PASS host ZIP ({packages.Length} packages, {packages.Sum(p => p.Files.Length)} files), repeat sync");
        }
    }
}
