using System.Text;

namespace Zhuguang;

internal static class PlayerNicknameChecks
{
    private const string Section = "[Nebula - Settings]";

    private static void Check(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException("Player ID: " + step);
    }

    private static void Refused(Action action)
    {
        try { action(); }
        catch (InvalidOperationException error)
        {
            Check(error.InnerException == null && !error.Message.Contains("NicknameFixture")
                && !error.Message.Contains("private-fixture"), "redaction");
            return;
        }
        throw new InvalidOperationException("Unsafe player ID operation accepted");
    }

    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("NicknameFixture-");
        try
        {
            string Profile(string folder)
            {
                var profile = Path.Join(root.FullName, folder);
                Directory.CreateDirectory(Path.Join(profile, "BepInEx"));
                File.WriteAllText(Path.Join(profile, ".zhuguang.json"), "{}");
                return profile;
            }

            foreach (var input in new string?[] { null, " ", new('字', 33), "private-fixture\r\nNickname = fake",
                "a\n", "a\tb", "<b>星</b>", "a\u2028b", "a\u2029b", "a\u202eb", "\u200b", "\ufe0f",
                "a\0b", "\ud800", @"a\n" })
                Refused(() => PlayerNickname.Validate(input));
            Check(PlayerNickname.Validate("　星 云 #7　") == "星 云 #7"
                && PlayerNickname.Validate(new('字', 32)).Length == 32, "validation");

            var profile = Profile("fresh");
            var config = Path.Join(profile, "BepInEx", "config");
            var path = Path.Join(config, "nebula.cfg");
            Check(PlayerNickname.Read(profile) == "" && !Directory.Exists(config), "read created a folder");
            const string first = "星云 #7 = 'X' \"🪐\"";
            PlayerNickname.Write(profile, " " + first + " ");
            var initial = File.ReadAllBytes(path);
            Check(PlayerNickname.Read(profile) == first && initial.SequenceEqual(Encoding.UTF8.GetBytes(
                Section + Environment.NewLine + "Nickname = 星云 #7 = \\'X\\' \\\"🪐\\\"" + Environment.NewLine)), "first save");
            PlayerNickname.Write(profile, first);
            Refused(() => PlayerNickname.Write(profile, "private-fixture"));
            Refused(() => PlayerNickname.Write(profile, "改名", first.ToLowerInvariant()));
            Check(initial.SequenceEqual(File.ReadAllBytes(path)), "stale edit or redundant save changed bytes");

            const string prefix = "# Nickname = ignored\r\n[Other]\nNickname = other\n  " + Section +
                "  \nLastIP = room.example.invalid\r\n  Nickname\t =   ";
            const string suffix = "\t \r\nHostPort = 8469\n[Next]\rNickname = untouched";
            string oldName = new('星', 40);
            foreach (var encoding in new Encoding[] { new UTF8Encoding(true), new UTF8Encoding(false),
                         Encoding.Unicode, Encoding.BigEndianUnicode, Encoding.UTF32, new UTF32Encoding(true, true) })
            {
                File.WriteAllText(path, prefix + oldName + suffix, encoding);
                Check(PlayerNickname.Read(profile) == oldName, "legacy name");
                PlayerNickname.Write(profile, "新 名", oldName);
                byte[] exact = [.. encoding.Preamble, .. encoding.GetBytes(prefix + "新 名" + suffix)];
                Check(exact.SequenceEqual(File.ReadAllBytes(path)), "changed unrelated settings, encoding or whitespace");
            }

            void Seed(string before, string after)
            {
                File.WriteAllText(path, before);
                Check(PlayerNickname.Read(profile) == "", "unset value");
                PlayerNickname.Write(profile, "星");
                Check(File.ReadAllText(path) == after && PlayerNickname.Read(profile) == "星", "insert or correct ID");
            }
            Seed("[Other]\nNickname = other", "[Other]\nNickname = other\n" + Section + "\nNickname = 星");
            Seed(Section + "\r\nLastIP = room.example.invalid\r\n",
                Section + "\r\nNickname = 星\r\nLastIP = room.example.invalid\r\n");
            Seed(Section + "\rNickname =   \r", Section + "\rNickname =   星\r");
            Seed(Section + "\nNickname = <size=50>fake", Section + "\nNickname = 星");
            Seed(Section + "\nNickname = a\\nb", Section + "\nNickname = 星");
            File.WriteAllText(path, Section + "\nNickname = " + @"C:\test");
            Check(PlayerNickname.Read(profile) == @"C:\test", "legacy drive path");
            var full = Encoding.UTF8.GetBytes("#".PadRight(256 * 1024, ' '));
            File.WriteAllBytes(path, full);
            Refused(() => PlayerNickname.Write(profile, "星"));
            Check(File.ReadAllBytes(path).SequenceEqual(full), "edit would exceed file size limit");

            foreach (var content in new byte[][] { [0xff, 0x31], new byte[256 * 1024 + 1],
                Encoding.UTF8.GetBytes(Section + "\nNickname=private-fixture\nNickname=second"),
                Encoding.UTF8.GetBytes(Section + "\n" + Section) })
            {
                File.WriteAllBytes(path, content);
                Refused(() => PlayerNickname.Read(profile));
                Refused(() => PlayerNickname.Write(profile, "星"));
                Check(File.ReadAllBytes(path).SequenceEqual(content), "damaged or ambiguous config overwritten");
            }
            var foreign = Directory.CreateDirectory(Path.Join(root.FullName, "foreign")).FullName;
            Directory.CreateDirectory(Path.Join(foreign, "BepInEx"));
            Refused(() => PlayerNickname.Write(foreign, "星"));
            Refused(() => PlayerNickname.Write("relative", "星"));
            Check(!Directory.Exists(Path.Join(foreign, "BepInEx", "config")), "unmanaged directory changed");

            File.WriteAllBytes(path, initial);
            using (File.OpenRead(path)) Refused(() => PlayerNickname.Write(profile, "改名", first));
            Check(initial.SequenceEqual(File.ReadAllBytes(path)), "busy file changed");
            int winners = 0;
            Parallel.For(0, 6, i =>
            {
                try { PlayerNickname.Write(profile, "星" + i, first); }
                catch (InvalidOperationException) { return; }
                Interlocked.Increment(ref winners);
            });
            Check(winners == 1 && PlayerNickname.Read(profile) is ['星', >= '0' and <= '5']
                && Directory.EnumerateFileSystemEntries(config).Single() == path, "concurrent edit or temp leak");
            Console.WriteLine("PASS player ID validation, BepInEx strings, byte preservation, stale and concurrent edits");

            var linked = Profile("linked");
            var link = Path.Join(linked, "BepInEx", "config");
            try { Directory.CreateSymbolicLink(link, foreign); }
            catch (Exception e) when (e is UnauthorizedAccessException or PlatformNotSupportedException
                || e is IOException && (e.HResult & 0xffff) == 1314)
            {
                Console.WriteLine("SKIP player ID symlinks: link creation unavailable");
                return;
            }
            try { Refused(() => PlayerNickname.Read(linked)); Refused(() => PlayerNickname.Write(linked, "星")); }
            finally { Directory.Delete(link); }
            Check(!File.Exists(Path.Join(foreign, "nebula.cfg")), "directory link followed");
            Directory.CreateDirectory(link);
            var fileLink = Path.Join(link, "nebula.cfg");
            File.CreateSymbolicLink(fileLink, path);
            try { Refused(() => PlayerNickname.Read(linked)); Refused(() => PlayerNickname.Write(linked, "星")); }
            finally { File.Delete(fileLink); }
            Console.WriteLine("PASS player ID directory and file links refused");
        }
        finally { root.Delete(true); }
    }
}
