using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Zhuguang;

internal static class SiteChecks
{
    private static void Assert(bool ok, string step)
    {
        if (!ok) throw new InvalidOperationException(step);
    }

    private static void Refused(Action action, string step)
    {
        try { action(); }
        catch (Exception e) when (e is IOException or InvalidDataException or LauncherError or JsonException
            or CryptographicException or FormatException or ArgumentException) { return; }
        throw new InvalidOperationException("Unexpected acceptance: " + step);
    }

    internal static int Run(string folder, string? nodeBinding)
    {
        const string origin = "https://room.example.invalid:9443";
        const string alternate = "https://room.example.invalid";
        var local = Path.GetFullPath(folder);
        Assert(!Path.Exists(local), "fresh site fixture required");
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var changed = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var wrongCurve = ECDsa.Create(ECCurve.NamedCurves.nistP384);
        var pub = signer.ExportSubjectPublicKeyInfo();
        var other = changed.ExportSubjectPublicKeyInfo();
        var expected = new SiteBinding(origin, SiteBinding.Fingerprint(pub));
        var version = AppUpdates.VersionText;
        string Binding(string host, byte[] key) =>
            JsonSerializer.Serialize(new { schema = 1, version, origin = host, publicKey = Device.Encode(key) });
        string Code(string host, byte[] key) => "ZG1." + Device.Encode(Encoding.UTF8.GetBytes(host)) + "."
            + Device.Encode(key) + "." + Device.Encode(RandomNumberGenerator.GetBytes(32));
        var portable = Directory.CreateDirectory(Path.Join(local, "portable")).FullName;
        var path = Path.Join(portable, SiteBinding.FileName);
        var exe = Path.Join(portable, "Zhuguang.exe");
        (SiteBinding Site, string Root, bool MayOpenCache) Open() => SiteBinding.Resolve(local, exe, false, null);
        Refused(() => Open(), "missing sidecar");
        if (SiteBinding.Generic) Refused(() => SiteBinding.Initialize(local, exe, false), "unbound generic");
        Assert(!Directory.Exists(Path.Join(local, "ZhuguangLauncher")), "unbound must not initialize state");
        var text = Binding(origin, pub);
        foreach (var invalid in new[] {
            "{}", new string(' ', 2048) + text, text.Replace("\"schema\":1", "\"schema\":1,\"schema\":1"),
            text.Replace("\"schema\":1", "\"schema\":2"), text.Replace("\"schema\":1", "\"schema\":1,\"token\":\"x\""),
            text.Replace(version, "0.0.0"), Binding(origin, wrongCurve.ExportSubjectPublicKeyInfo()),
            Binding(origin, [..pub, 0]), text.Replace(Device.Encode(pub), Device.Encode(pub) + "="),
            Binding("http://room.example.invalid", pub), Binding(origin + "/", pub), Binding(origin + "/path", pub),
            Binding("https://room.example.invalid:443", pub), Binding("https://user@room.example.invalid", pub),
            Binding("https://127.0.0.1", pub), Binding("https://room_.example.invalid", pub)
        })
        {
            File.WriteAllText(path, invalid);
            Refused(() => Open(), "invalid site identity");
        }
        if (nodeBinding != null)
        {
            using var input = File.OpenRead(nodeBinding);
            Assert(SiteBinding.Read(input, input.Length, version).Origin == origin, "Node site archive interoperability");
        }
        Console.WriteLine("PASS missing / bounded strict site JSON / HTTPS origin / canonical P-256 SPKI");
        File.WriteAllText(path, text);
        var first = Open();
        Assert(first.Site == expected && !first.MayOpenCache, "portable file alone must never enable cached updates");
        Refused(() => SiteBinding.Resolve(local, exe, true, null), "loose sidecar as update source");
        var store = new SettingsStore(first.Root);
        var credential = new Preferences(Code(origin, pub), false);
        store.Save(credential);
        File.WriteAllText(path, Binding(origin, other));
        var second = Directory.CreateDirectory(Path.Join(local, "copy")).FullName;
        File.Copy(path, Path.Join(second, SiteBinding.FileName));
        Refused(() => SiteBinding.Resolve(local, Path.Join(second, "Zhuguang.exe"), false, null),
            "new folder cannot change old DPAPI publisher");
        Assert(!Path.Exists(Path.Join(first.Root, "publisher.dat")), "failed migration wrote publisher");
        Assert(SiteBinding.Resolve(local, exe, false, expected).Site == expected, "compiled pin wins");
        File.WriteAllText(path, text);
        Assert(Open().MayOpenCache && store.Read() == credential, "migration without re-enrollment");
        var otherRoot = Invite.SiteFolder(local, alternate);
        var otherStore = new SettingsStore(otherRoot);
        var otherCredential = new Preferences(Code(alternate, other), false);
        otherStore.Save(otherCredential);
        File.WriteAllText(path, Binding(alternate, other));
        Refused(() => Open(), "existing shortcut switched to another enrolled site");
        Assert(store.Read() == credential && otherStore.Read() == otherCredential, "separate prior credentials");
        File.Copy(path, Path.Join(second, SiteBinding.FileName), true);
        var separate = SiteBinding.Resolve(local, Path.Join(second, "Zhuguang.exe"), false, null);
        Assert(first.Root != separate.Root && separate.Root == otherRoot && separate.Site.Origin == alternate,
            "independent rooms and ports");
        Console.WriteLine("PASS compiled precedence / existing DPAPI invitation / changed pin / shortcut switch / independent ports");
        File.WriteAllText(path, text);
        if (SiteBinding.Generic)
        {
            SiteBinding.Initialize(local, exe, false);
            Assert(Invite.Parse(credential.Invitation).PublicKey.AsSpan().SequenceEqual(pub), "same publisher");
            Refused(() => Invite.Parse(Code(origin, other)), "alternate invitation signer");
            Refused(() => Invite.Parse(otherCredential.Invitation), "other site token");
        }
        store.Save(null);
        Assert(Open().MayOpenCache, "local pin retained without token");
        File.WriteAllText(path, Binding(origin, other));
        Refused(() => Open(), "pin continuity after unbinding");
        File.WriteAllText(path, text);
        File.WriteAllBytes(Path.Join(first.Root, "publisher.dat"), [1, 2, 3]);
        Refused(() => Open(), "damaged publisher record");
        Console.WriteLine("PASS credentials isolated / unbinding preserves publisher / damaged local pin rejected");
        return 0;
    }
}
