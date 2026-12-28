using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Compression;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Zhuguang;

// The player's original entry point, world.zglan, game and profiles are never update targets.
// Only isolated per-user builds and a small atomic selection file live here.
internal sealed class LanUpdates(string root, Func<bool> running, LanFeed? feed = null,
    byte[]? key = null, Version? version = null)
{
    internal static readonly Version VersionNow = Version.Parse(typeof(LanUpdates).Assembly.GetName().Version!.ToString(3));
    internal const string Exe = "Zhuguang-LAN.exe";
    private const string Archive = "launcher.zip";
    private static readonly string[] Members = [LanRelease.Manifest, Archive, Exe];
    private readonly Version current = version ?? VersionNow;
    private readonly LanFeed client = feed ?? new();
    internal sealed record Offer(LanRelease Release, byte[] Proof, string? LocalZip);
    internal sealed record Package(Guid Id, LanRelease Release);
    private sealed record State(bool Automatic = false, Guid? Pending = null, Guid? Active = null,
        Guid? Previous = null, string? Highest = null, string? Rejected = null);
    private string Index => WorldBundle.LocalPath(Path.Join(root, "selection.json"));
    private string Build(Guid id) => WorldBundle.LocalPath(Path.Join(root, "build-" + id.ToString("N")));
    private LanRelease Verify(byte[] proof) => LanRelease.Verify(proof, key ?? LanRelease.PublicSpki(),
        DateTimeOffset.UtcNow.ToUnixTimeSeconds());

    private static byte[] ReadSmall(string path)
    {
        using var file = File.OpenRead(WorldBundle.LocalPath(path));
        if (file.Length is < 1 or > LanRelease.MaxManifest) throw new InvalidDataException();
        var data = new byte[file.Length];
        file.ReadExactly(data);
        return data;
    }

    private State Read()
    {
        if (!File.Exists(Index)) return new();
        var state = JsonSerializer.Deserialize<State>(ReadSmall(Index), LanRelease.Json) ?? throw new InvalidDataException();
        if (state.Highest != null && !LanRelease.ValidVersion(state.Highest)) throw new InvalidDataException();
        return state;
    }

    private void Save(State state)
    {
        var name = WorldBundle.LocalPath(Path.Join(root, $"selection-{Guid.NewGuid():N}.tmp"));
        Directory.CreateDirectory(WorldBundle.LocalPath(root));
        using (var file = new FileStream(WorldBundle.LocalPath(name), FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(file, state, LanRelease.Json);
            file.Flush(true);
        }
        try { File.Move(name, Index, true); }
        finally { if (File.Exists(name)) File.Delete(name); }
    }

    internal bool Automatic
    {
        get { try { return Read().Automatic; } catch { return false; } }
    }

    internal void SetAutomatic(bool enabled)
    {
        var state = Read();
        Save(state with { Automatic = enabled, Pending = enabled ? state.Pending : null });
        if (!enabled && state.Pending is Guid pending && pending != state.Active && pending != state.Previous)
            Discard(pending);
    }

    internal void RequireIdle()
    {
        if (running()) throw new LauncherError("游戏正在运行，退出后再更新。");
    }

    private bool Newer(LanRelease release, State state)
    {
        var offered = Version.Parse(release.Version);
        return offered > current && (state.Highest == null || offered >= Version.Parse(state.Highest));
    }

    internal async Task<Offer?> Check(bool automatic, string? manifest, CancellationToken token)
    {
        var state = Read();
        if (automatic && !state.Automatic) return null;
        RequireIdle();
        token.ThrowIfCancellationRequested();
        if (manifest != null) manifest = WorldBundle.LocalPath(manifest);
        var proof = manifest == null ? await client.Manifest(token).ConfigureAwait(false) : ReadSmall(manifest);
        var release = Verify(proof);
        if (!Newer(release, state)) return null;
        if (automatic && release.Sha256 == state.Rejected)
            throw new LauncherError("新版上次启动失败，请手动检查后重试。");
        if (state.Pending.HasValue || state.Active is Guid id && !NewerThanCached(release, id))
            throw new LauncherError("已有可用更新，请重新打开启动器。");
        return new(release, proof, manifest == null ? null :
            WorldBundle.LocalPath(Path.Join(Path.GetDirectoryName(manifest)!, release.Name)));
    }

    private bool NewerThanCached(LanRelease release, Guid id) =>
        Version.Parse(release.Version) > Version.Parse(Describe(id).Version);

    private LanRelease Describe(Guid id) => Verify(ReadSmall(Path.Join(Build(id), LanRelease.Manifest)));

    internal async Task<Package> Prepare(Offer offer, IProgress<int>? progress, CancellationToken token)
    {
        RequireIdle();
        token.ThrowIfCancellationRequested();
        var release = Verify(offer.Proof);
        if (release != offer.Release || !Newer(release, Read())) throw new InvalidDataException();
        var package = new Package(Guid.NewGuid(), release);
        var dir = Build(package.Id);
        if (Path.Exists(dir)) throw new InvalidDataException();
        if (new DriveInfo(Path.GetPathRoot(dir)!).AvailableFreeSpace < release.Size + (256L << 20))
            throw new LauncherError("磁盘空间不足，已保留当前版本。");
        Directory.CreateDirectory(dir);
        try
        {
            using (var file = ProfileFiles.NewFile(dir, LanRelease.Manifest))
            {
                file.Write(offer.Proof);
                file.Flush(true);
            }
            using (var output = ProfileFiles.NewFile(dir, Archive))
            {
                if (offer.LocalZip == null)
                    await client.DownloadZip(release, output, progress, token).ConfigureAwait(false);
                else
                {
                    using var local = File.OpenRead(WorldBundle.LocalPath(offer.LocalZip));
                    if (local.Length != release.Size) throw new InvalidDataException();
                    await LanFeed.Copy(local, output, release.Size, true, progress, token).ConfigureAwait(false);
                }
                output.Flush(true);
            }
            token.ThrowIfCancellationRequested();
            RequireIdle();
            ValidateImage(dir, release, true, token);
            token.ThrowIfCancellationRequested();
            RequireIdle();
            return package;
        }
        catch { Discard(package.Id); throw; }
    }

    // Called on the UI thread, only after cancellation and consent have been rechecked.
    internal void Queue(Package package)
    {
        var state = Read();
        RequireIdle();
        if (state.Pending != null || !Newer(package.Release, state) || Describe(package.Id) != package.Release ||
            state.Active is Guid id && !NewerThanCached(package.Release, id)) throw new InvalidDataException();
        Save(state with { Pending = package.Id });
    }

    private static void ValidateImage(string dir, LanRelease release, bool extract, CancellationToken token)
    {
        using var stream = File.OpenRead(WorldBundle.LocalPath(Path.Join(dir, Archive)));
        if (stream.Length != release.Size || stream.Length < 22 ||
            Convert.ToHexStringLower(SHA256.HashData(stream)) != release.Sha256) throw new InvalidDataException();
        // Bound the central directory before asking ZipArchive to materialize any entries.
        Span<byte> end = stackalloc byte[22];
        stream.Position = stream.Length - end.Length;
        stream.ReadExactly(end);
        int count = BinaryPrimitives.ReadUInt16LittleEndian(end[10..]);
        long length = BinaryPrimitives.ReadUInt32LittleEndian(end[12..]);
        long offset = BinaryPrimitives.ReadUInt32LittleEndian(end[16..]);
        if (!end.StartsWith("PK\u0005\u0006"u8) || count is < 1 or > 16 || length > count * 1024 ||
            offset + length != stream.Length - end.Length || BinaryPrimitives.ReadUInt16LittleEndian(end[20..]) != 0)
            throw new InvalidDataException();
        stream.Position = 0;
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (archive.Entries.Count != count) throw new InvalidDataException();
        foreach (var member in archive.Entries)
        {
            var name = member.FullName;
            if (!names.Add(name) || member.IsEncrypted || member.Length < 1 ||
                ((member.ExternalAttributes >> 16) & 0xf000) is not (0 or 0x8000) ||
                (member.ExternalAttributes & (int)(FileAttributes.ReparsePoint | FileAttributes.Device | FileAttributes.Directory)) != 0 ||
                (name == Exe ? member.Length > 256L << 20 : member.Length > 4L << 20 ||
                    name is not ("LICENSE" or "SHA256SUMS.txt" or "lan-player.md" or "doorstop-credits.md" or "images/lan.webp") &&
                    !Regex.IsMatch(name, @"\Alicenses/Microsoft\.(?:NETCore|WindowsDesktop)\.App\.Runtime\.win-x64-[0-9.]{3,20}-(?:LICENSE|THIRD-PARTY-NOTICES)\.txt\z")))
                throw new InvalidDataException();
        }

        var entry = archive.GetEntry(Exe) ?? throw new InvalidDataException();
        using var data = entry.Open();
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] buffer = new byte[81920];
        long size = 0;
        using (var output = extract ? ProfileFiles.NewFile(dir, Exe) : null)
        {
            int n;
            while ((n = data.Read(buffer)) != 0)
            {
                token.ThrowIfCancellationRequested();
                if ((size += n) > entry.Length) throw new InvalidDataException();
                sha.AppendData(buffer, 0, n);
                output?.Write(buffer, 0, n);
            }
            output?.Flush(true);
        }
        var exe = WorldBundle.LocalPath(Path.Join(dir, Exe));
        using var image = File.OpenRead(exe);
        if (size != entry.Length || image.Length != size ||
            !CryptographicOperations.FixedTimeEquals(sha.GetHashAndReset(), SHA256.HashData(image)))
            throw new InvalidDataException();
        image.Position = 0;
        using var pe = new PEReader(image);
        var headers = pe.PEHeaders;
        var info = FileVersionInfo.GetVersionInfo(exe);
        if (headers.CoffHeader.Machine != Machine.Amd64 || headers.PEHeader?.Magic != PEMagic.PE32Plus ||
            headers.PEHeader.Subsystem != Subsystem.WindowsGui || headers.IsDll ||
            info.ProductName != "逐光局域网启动器" || info.OriginalFilename != "Zhuguang-LAN.dll" ||
            info.ProductVersion != release.Version || info.FileVersion != release.Version + ".0")
            throw new InvalidDataException();
    }

    // Recheck the signature, archive and exact image on every offline launch. Keep the image
    // locked through process creation. No cached executable is run on the strength of local state.
    internal bool Switch(bool trial, Func<string, Action, bool> launch, out bool failed)
    {
        failed = false;
        State before;
        try { before = Read(); }
        catch { failed = true; return false; }
        if ((trial ? before.Pending : before.Active) is not Guid id) return false;
        LanRelease? release = null;
        try
        {
            if (trial && running()) return false;
            release = Describe(id);
            if (!trial && Version.Parse(release.Version) <= current) return false;
            if (trial && (!Newer(release, before) ||
                before.Active is Guid active && !NewerThanCached(release, active))) throw new InvalidDataException();
            var dir = Build(id);
            var files = Directory.GetFileSystemEntries(dir);
            if (files.Length != Members.Length || files.Any(p => !Members.Contains(Path.GetFileName(p))))
                throw new InvalidDataException();
            var exe = WorldBundle.LocalPath(Path.Join(dir, Exe));
            using var locked = File.OpenRead(exe);
            ValidateImage(dir, release, false, default);
            if (trial)
            {
                if (running()) return false;
                // An interrupted start cannot boot-loop. Only a visible, ready window advances the selection.
                Save(before with { Pending = null, Rejected = release.Sha256 });
            }
            if (launch(exe, () =>
            {
                if (!trial) return;
                Save(before with { Pending = null, Active = id, Previous = before.Active,
                    Highest = release.Version, Rejected = null });
                if (before.Previous is Guid old && old != before.Active && old != id) Discard(old);
            })) return true;
        }
        catch { /* Fall back to the previous selection or the unchanged portable entry. */ }
        failed = true;
        try
        {
            var recovered = trial ? before with { Pending = null, Rejected = release?.Sha256 ?? before.Rejected }
                : before with { Active = before.Previous, Previous = null, Rejected = release?.Sha256 ?? before.Rejected };
            Save(recovered);
            if (id != recovered.Active && id != recovered.Previous && id != recovered.Pending) Discard(id);
        }
        catch { /* A read-only cache must never block the original launcher. */ }
        return false;
    }

    internal void Discard(Guid id)
    {
        // Never follow links or delete arbitrary contents, even on failed extraction.
        try
        {
            var dir = Build(id);
            if (ProfileFiles.Same(AppContext.BaseDirectory.TrimEnd('\\'), dir)) return;
            var files = Directory.GetFileSystemEntries(dir);
            if (files.Any(p => !Members.Contains(Path.GetFileName(p)) || Directory.Exists(p))) return;
            foreach (var file in files) _ = WorldBundle.LocalPath(file);
            foreach (var file in files) File.Delete(file);
            Directory.Delete(dir, false);
        }
        catch { /* Preserve any unexpected or locked directory. */ }
    }
}
