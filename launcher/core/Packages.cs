using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using static Zhuguang.ProfileFiles;

namespace Zhuguang;

internal static class Packages
{
    internal static SyncPackage[] Validate(SyncPackage[] packages)
    {
        if (packages is not { Length: > 0 and <= 512 })
            throw new InvalidOperationException("模组清单为空或包含过多模组。");
        var ids = new HashSet<string>(Names);
        var names = new HashSet<string>(Names);
        var paths = new HashSet<string>(Names);
        var dirs = new HashSet<string>(Names);
        long total = 0;
        foreach (var package in packages)
        {
            if (package is null || !Regex.IsMatch(package.Id ?? "", @"\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}\z")
                || package.Id!.Contains("Bridge", StringComparison.OrdinalIgnoreCase) || Same(package.Id, "dyson-control")
                || !ids.Add(package.Id) || string.IsNullOrWhiteSpace(package.Version) || package.Version.Length > 80
                || package.Size is <= 0 or > MaxFile || !Digest(package.Sha256)
                || package.Files is not { Length: > 0 and <= 8192 })
                throw new InvalidOperationException("客户端模组包标识、大小或摘要无效。");
            foreach (var file in package.Files)
            {
                if (file is null || !Digest(file.Sha256) || file.Size is < 0 or > MaxFile
                    || file.Previous is null || !file.Previous.All(Digest) || file.Alternatives?.All(Digest) == false
                    || (total += file.Size) > 2L << 30 || paths.Count >= 30_000)
                    throw new InvalidOperationException("模组文件的大小或摘要无效。");
                ManagedPath(file.Path);
                if (!paths.Add(file.Path) || dirs.Contains(file.Path))
                    throw new InvalidOperationException($"清单内文件路径重复「{file.Path}」。");
                for (var slash = file.Path.LastIndexOf('/'); slash > 0; slash = file.Path.LastIndexOf('/', slash - 1))
                {
                    var parent = file.Path[..slash];
                    if (paths.Contains(parent)) throw new InvalidOperationException("清单内文件和目录重名。");
                    dirs.Add(parent);
                }
                if (file.Path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)
                    && (file.Size == 0 || !names.Add(Path.GetFileName(file.Path))))
                    throw new InvalidOperationException($"清单中 DLL 重复或为空「{Path.GetFileName(file.Path)}」。");
            }
        }
        if (!paths.Contains(Preloader))
            throw new InvalidOperationException("模组清单缺少 BepInEx 预加载器。");
        return packages;
    }

    // A changed package is downloaded once. Verify even unchanged members, but only write the missing files.
    internal static void Extract(SyncPackage package, byte[] bytes, string target,
        HashSet<string> needed, CancellationToken token)
    {
        if (bytes is null || bytes.LongLength != package.Size || !Same(Hash(bytes), package.Sha256))
            throw new InvalidOperationException($"「{package.Id}」下载不完整或摘要不符，已取消更新。");
        using var stream = new MemoryStream(bytes, false);
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read);
        var missing = package.Files.ToDictionary(f => f.Path, StringComparer.Ordinal);
        var buffer = new byte[81920];
        if (zip.Entries.Count != missing.Count) throw BadPackage();
        foreach (var entry in zip.Entries)
        {
            token.ThrowIfCancellationRequested();
            var unixType = (entry.ExternalAttributes >> 16) & 0xf000;
            if (unixType is not (0 or 0x8000)
                || (entry.ExternalAttributes & (int)(FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0
                || !missing.Remove(entry.FullName, out var file) || entry.Length != file.Size)
                throw BadPackage();
            using var input = entry.Open();
            using var output = needed.Contains(file.Path) ? NewFile(target, file.Path) : null;
            using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long length = 0;
            int n;
            while ((n = input.Read(buffer)) > 0)
            {
                token.ThrowIfCancellationRequested();
                if ((length += n) > file.Size) throw BadPackage();
                sha.AppendData(buffer, 0, n);
                output?.Write(buffer, 0, n);
            }
            if (length != file.Size || !Same(Convert.ToHexStringLower(sha.GetHashAndReset()), file.Sha256))
                throw BadPackage();
            output?.Flush(true);
        }

        InvalidOperationException BadPackage() => new($"「{package.Id}」的压缩包成员、文件大小或摘要不符，已取消更新。");
    }
}
