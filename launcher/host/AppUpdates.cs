using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;

namespace Zhuguang;

// The portable EXE remains a stable entry point. Application releases live outside
// the mod profiles, WebView data and Steam install. No installer or elevation.
internal sealed class AppUpdates(string root, string pin, Func<bool> running)
{
    private static string Metadata(string key) => typeof(AppUpdates).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
        .FirstOrDefault(a => a.Key == key)?.Value ?? typeof(AppUpdates).Assembly.GetName().Version!.ToString(3);
    internal static readonly string VersionText = Metadata("DisplayVersion");
    internal static readonly string LegacyVersion = Metadata("LegacyUpdateVersion");

    // A final release follows all betas of the same triplet.
    internal static Version Order(string text)
    {
        var parts = text.Split("-beta.", StringSplitOptions.None);
        if (parts.Length > 2 || !Version.TryParse(parts[0], out var v) || v.Build < 0 || v.Revision != -1 ||
            v.ToString(3) != parts[0] || v.Major > 65534 || v.Minor > 65534 || v.Build > 65534)
            throw new InvalidDataException();
        var suffix = 65535;
        if (parts.Length == 2 && (!int.TryParse(parts[1], out suffix) || suffix is < 1 or > 65534 ||
            parts[1] != suffix.ToString(System.Globalization.CultureInfo.InvariantCulture))) throw new InvalidDataException();
        return new Version(v.Major, v.Minor, v.Build, suffix);
    }
    internal static string PinnedKey => SiteBinding.Current.Pin;
    internal sealed record Package(Guid Id, LauncherRelease Release);
    private sealed record Selection(Guid? Current = null, Guid? Previous = null, string? Rejected = null);
    private readonly string folder = Path.Join(root, "updates");
    private string PathFor(Guid id) => Path.Join(folder, "build-" + id.ToString("N"));
    private string Index => Path.Join(folder, "active.json");
    internal Package? Pending { get; private set; }
    internal bool Manual { get; private set; }
    internal bool Trial { get; set; }
    internal string StartupNotice { get; set; } = "";
    private static readonly string[] Members = ["release.json", "launcher.zip", "Zhuguang.exe"];
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeSeconds();

    private static void Plain(string path, bool directory)
    {
        var flags = File.GetAttributes(path);
        if (flags.HasFlag(FileAttributes.ReparsePoint) || flags.HasFlag(FileAttributes.Directory) != directory)
            throw new InvalidDataException();
    }
    private void CheckFolder()
    {
        Plain(root, true);
        Plain(folder, true);
    }
    private static T Read<T>(string file)
    {
        Plain(file, false);
        using var input = File.OpenRead(file);
        if (input.Length is < 1 or > 32768) throw new InvalidDataException();
        return JsonSerializer.Deserialize<T>(input) ?? throw new InvalidDataException();
    }
    private static void Write<T>(string path, T data)
    {
        using var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        JsonSerializer.Serialize(file, data);
        file.Flush(true);
    }
    private Selection Current()
    {
        if (!Directory.Exists(folder)) return new();
        CheckFolder();
        return File.Exists(Index) ? Read<Selection>(Index) : new();
    }
    private void Save(Selection selection)
    {
        CheckFolder();
        if (File.Exists(Index)) Plain(Index, false);
        string temp = Path.Join(folder, $"selection-{Guid.NewGuid():N}.tmp");
        Write(temp, selection);
        try { File.Move(temp, Index, true); }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    private void CheckIdle()
    {
        if (running()) throw new LauncherError("游戏正在运行，请退出游戏后再更新启动器。");
    }

    // A notification must meet the same publisher, version and rollback checks as a download.
    private async Task<(ReleaseProof Proof, LauncherRelease? Release)> InspectOffer(Feed client, bool manual, CancellationToken stop)
    {
        CheckIdle();
        var proof = await client.Offer(stop).ConfigureAwait(false);
        var release = Feed.VerifyRelease(proof, pin, Now);
        // A bare number from an old panel is ambiguous once the two formats have diverged.
        // Old cached proofs can still recover their real version from the authenticated executable.
        if (proof.Channel == null && VersionText != LegacyVersion) return (proof, null);
        if (Order(release.Version) <= Order(VersionText)) return (proof, null);
        var selection = Current();
        if (!manual && release.Sha256 == selection.Rejected)
            throw new LauncherError("此版本上次未正常启动，已保留原版。可在设置中重试。");
        if (selection.Current is Guid current &&
            Order(Describe(current).Release.Version) >= Order(release.Version))
            throw new LauncherError("已有相同或更高版本，请重新打开启动器。");
        return (proof, release);
    }

    internal async Task<LauncherRelease?> Available(Feed client, CancellationToken stop)
        => (await InspectOffer(client, false, stop).ConfigureAwait(false)).Release;

    internal async Task<string> Check(Feed client, bool manual, IProgress<int> progress, CancellationToken stop, LauncherRelease? expected = null)
    {
        var (proof, release) = await InspectOffer(client, manual, stop).ConfigureAwait(false);
        if (release == null) return "启动器已是最新版本。";
        if (expected != null && (release.Version != expected.Version || release.Sha256 != expected.Sha256 ||
            release.Wire.Version != expected.Wire.Version))
            throw new LauncherError("房主发布的版本已变化，请重新检查更新。");
        CheckIdle();
        stop.ThrowIfCancellationRequested();
        Plain(root, true);
        Directory.CreateDirectory(folder);
        CheckFolder();
        if (new DriveInfo(Path.GetPathRoot(folder)!).AvailableFreeSpace < release.Size + (256L << 20))
            throw new LauncherError("磁盘空间不足，未更新启动器。");
        var package = new Package(Guid.NewGuid(), release);
        string dir = PathFor(package.Id);
        if (Directory.Exists(dir)) throw new InvalidDataException();
        Directory.CreateDirectory(dir);
        Plain(dir, true);
        try
        {
            Write(Path.Join(dir, "release.json"), proof);
            var zip = Path.Join(dir, "launcher.zip");
            progress.Report(0);
            using (var file = new FileStream(zip, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                await client.GetLauncher(release, file, progress, stop).ConfigureAwait(false);
                file.Flush(true);
            }
            stop.ThrowIfCancellationRequested();
            CheckIdle();
            await Task.Run(() => PrepareExecutable(dir, release, pin, true, release.Version), stop).ConfigureAwait(false);
            Feed.VerifyRelease(proof, pin, Now);
            CheckIdle();
            stop.ThrowIfCancellationRequested();
            Manual = manual;
            Pending = package;
            return "已验证启动器 " + release.Version + "，正在重新打开…";
        }
        catch { Discard(package.Id); throw; }
    }

    // Only ever materialize the one expected binary. ZIP paths and server
    // metadata never become a file name, a command line or a working directory.
    private static string PrepareExecutable(string dir, LauncherRelease release, string expectedPin, bool extract, string? expectedVersion)
    {
        var zip = Path.Join(dir, "launcher.zip");
        var exe = Path.Join(dir, "Zhuguang.exe");
        Plain(dir, true);
        Plain(zip, false);
        using var stream = File.OpenRead(zip);
        if (stream.Length != release.Size || Convert.ToHexStringLower(SHA256.HashData(stream)) != release.Sha256)
            throw new LauncherError("安装包校验失败，已保留当前版本。");
        stream.Position = 0;
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        if (archive.Entries.Count is < 1 or > 100) throw new InvalidDataException();
        var binding = archive.Entries.SingleOrDefault(e => e.FullName.Equals(SiteBinding.FileName, StringComparison.OrdinalIgnoreCase));
        if (binding != null)
        {
            if (binding.FullName != SiteBinding.FileName) throw new InvalidDataException();
            using var input = binding.Open();
            if (SiteBinding.Read(input, binding.Length, release.Wire.Version) != new SiteBinding(release.Wire.Origin, expectedPin))
                throw new LauncherError("安装包中的房主站点或公钥已变化，已保留当前版本。");
        }
        else if (SiteBinding.Generic)
            throw new LauncherError("安装包缺少本站绑定，已保留当前版本。");
        var entry = archive.Entries.Single(e => e.FullName.Equals("Zhuguang.exe", StringComparison.OrdinalIgnoreCase));
        if (entry.FullName != "Zhuguang.exe" || entry.Length is < 1 or > 256L * 1024 * 1024)
            throw new InvalidDataException();
        using var data = entry.Open();
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[81920];
        long size = 0;
        using (var output = extract ? new FileStream(exe, FileMode.CreateNew, FileAccess.Write, FileShare.None) : null)
        {
            int n;
            while ((n = data.Read(buffer)) != 0)
            {
                if ((size += n) > entry.Length) throw new InvalidDataException();
                sha.AppendData(buffer, 0, n);
                output?.Write(buffer, 0, n);
            }
            output?.Flush(true);
        }
        Plain(exe, false);
        using var image = File.OpenRead(exe);
        if (size != entry.Length || image.Length != size ||
            !CryptographicOperations.FixedTimeEquals(sha.GetHashAndReset(), SHA256.HashData(image)))
            throw new InvalidDataException();
        var info = FileVersionInfo.GetVersionInfo(exe);
        // The hash above binds the PE resources to the signed ZIP. Older parents only persisted
        // the numeric proof, so recover their public version here, never from an unsigned cache label.
        var product = info.ProductVersion?.Split('+', 2) ?? throw new InvalidDataException();
        var version = product.Length == 2 ? product[1] : product[0];
        _ = Order(version);
        if (info.ProductName != "逐光启动器" || info.OriginalFilename != "Zhuguang.dll" ||
            product[0] != release.Wire.Version || (expectedVersion != null && version != expectedVersion))
            throw new LauncherError("安装包内的启动器版本不一致。");
        return version;
    }

    // The 1.6.2 parent extracts only the EXE. Its release proof and the signed
    // ZIP must still authenticate this very image, site and version offline.
    internal static void VerifyChild(string dir, SiteBinding trusted)
    {
        CheckMembers(dir);
        var proof = Read<ReleaseProof>(Path.Join(dir, "release.json"));
        var release = Feed.VerifyRelease(proof, trusted.Pin, null, trusted.Origin);
        if (release.Wire.Version != LegacyVersion || (proof.Channel != null && release.Version != VersionText))
            throw new InvalidDataException();
        PrepareExecutable(dir, release, trusted.Pin, false, VersionText);
    }

    private static void CheckMembers(string dir)
    {
        Plain(dir, true);
        var paths = Directory.GetFileSystemEntries(dir);
        if (paths.Length != Members.Length || paths.Any(p => !Members.Contains(Path.GetFileName(p))))
            throw new InvalidDataException();
    }

    private Package Describe(Guid id)
    {
        CheckFolder();
        var dir = PathFor(id);
        Plain(dir, true);
        var proof = Read<ReleaseProof>(Path.Join(dir, "release.json"));
        var release = Feed.VerifyRelease(proof, pin, null);
        if (proof.Channel == null)
        {
            CheckMembers(dir);
            release = release with { Version = PrepareExecutable(dir, release, pin, false, null) };
        }
        return new(id, release);
    }
    internal Package? Installed()
    {
        var state = Current();
        if (state.Current is not Guid id) return null;
        var installed = Describe(id);
        return Order(installed.Release.Version) > Order(VersionText) ? installed : null;
    }

    // Called only from the single-instance owner. Recheck both the signed archive
    // and the exact bytes Windows is about to open, including on offline starts.
    internal Process Start(Package target, Guid ticket, bool trial, bool quiet)
    {
        var dir = PathFor(target.Id);
        if (Describe(target.Id) != target ||
            Order(target.Release.Version) <= Order(VersionText)) throw new InvalidDataException();
        CheckMembers(dir);
        var exe = Path.Join(dir, "Zhuguang.exe");
        Plain(exe, false);
        using var image = File.OpenRead(exe);
        PrepareExecutable(dir, target.Release, pin, false, target.Release.Version);
        if (trial) CheckIdle();
        var info = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = dir };
        info.ArgumentList.Add("--launcher-session");
        info.ArgumentList.Add(ticket.ToString("N"));
        info.ArgumentList.Add(trial ? (quiet ? "manual" : "updated") : "installed");
        return Process.Start(info) ?? throw new InvalidOperationException();
    }

    internal void Approve(Package target)
    {
        if (Describe(target.Id) != target) throw new InvalidDataException();
        var before = Current();
        Save(new(target.Id, before.Current));
        if (before.Previous is Guid retire && retire != before.Current && retire != target.Id) Discard(retire);
    }
    internal void Reject(Package? failed)
    {
        if (!Directory.Exists(folder)) return;
        var before = Current();
        if (failed == null || before.Current == failed.Id)
        {
            Save(new(before.Previous, null, failed?.Release.Sha256));
        }
        else Save(before with { Rejected = failed.Release.Sha256 });
        if (failed != null) Discard(failed.Id);
    }
    internal void Abandon(Package target)
    {
        Pending = null;
        Discard(target.Id);
    }
    private void Discard(Guid id)
    {
        // Clean only our own, fixed release files. Never recursively delete a tree.
        try
        {
            CheckFolder();
            var dir = PathFor(id);
            Plain(dir, true);
            if (Environment.ProcessPath is string self &&
                string.Equals(Path.GetDirectoryName(self), dir, StringComparison.OrdinalIgnoreCase)) return;
            var files = Directory.GetFileSystemEntries(dir);
            if (files.Any(p => !Members.Contains(Path.GetFileName(p)))) return;
            foreach (var p in files) Plain(p, false);
            foreach (var p in files) File.Delete(p);
            Directory.Delete(dir, false);
        }
        catch { /* A locked or unexpected directory is best left intact. */ }
    }
}
