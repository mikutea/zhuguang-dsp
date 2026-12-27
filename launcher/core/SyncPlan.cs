using static Zhuguang.ProfileFiles;

namespace Zhuguang;

internal sealed record Managed(Stamp File, bool Localized, string[] Alternatives);
internal sealed record Receipt(string[] Versions, Managed[] Managed);

internal sealed class SyncPlan
{
    internal Dictionary<string, Stamp> CopyFrom { get; } = new(Names);
    internal Dictionary<string, Stamp> Output { get; } = new(Names);
    internal HashSet<string> Needed { get; } = new(Names);
    internal List<Managed> Managed { get; } = [];
    internal int Changed { get; }
    internal int Preserved { get; }

    internal SyncPlan(Tree source, Receipt? current, SyncFile[] desired, bool importing,
        HashSet<string>? restoreLocalized = null)
    {
        var owned = current?.Managed.ToDictionary(m => m.File.Path, Names) ?? new(Names);
        var remaining = new Dictionary<string, Stamp>(source.Files, Names);
        var dlls = IndexLibraries(source, desired);
        foreach (var request in desired)
        {
            var path = request.Path;
            if (source.Directories.Contains(path))
                throw new InvalidOperationException($"目录与目标文件重名「{path}」。");
            var file = source.Files.GetValueOrDefault(path);
            var dllName = Path.GetFileName(path);
            if (file is null && dlls.TryGetValue(dllName, out var other))
            {
                // Normalize a single verified import in the NEW profile only. Never sweep a directory by mod name.
                if (other.Path.Split('/')[1] != path.Split('/')[1]
                    || !(importing && Accepts(request, other)
                        || owned.TryGetValue(other.Path, out var prior) && prior.File == other))
                    throw Conflict(other.Path);
                file = other;
            }

            var localized = restoreLocalized?.Contains(path) == true;
            var actual = new Stamp(path, request.Sha256.ToLowerInvariant(), request.Size);
            if (file is not null)
            {
                remaining.Remove(file.Path);
                owned.TryGetValue(file.Path, out var previous);
                var known = previous?.File == file;
                // The player may have installed a previously approved translation since our last sync.
                var protectedTranslation = known && previous!.Localized
                    || previous?.Alternatives.Contains(file.Sha256, Names) == true;
                if (Accepts(request, file))
                {
                    actual = file with { Path = path };
                    localized |= !Same(file.Sha256, request.Sha256) || protectedTranslation;
                    CopyFrom.Add(path, file);
                    if (path != file.Path) Changed++;
                }
                else if (protectedTranslation) throw Translation(file.Path);
                else if (!known && !request.Previous.Contains(file.Sha256, Names)) throw Conflict(file.Path);
            }
            if (!CopyFrom.ContainsKey(path))
            {
                Needed.Add(path);
                Changed++;
            }
            Output.Add(path, actual);
            Managed.Add(new(actual, localized, request.Alternatives ?? []));
        }

        // Only remove a path recorded in our last receipt whose contents still match that exact receipt.
        foreach (var old in owned.Values)
        {
            if (!remaining.Remove(old.File.Path, out var file)) continue;
            if (old.Localized) throw Translation(file.Path);
            if (file != old.File) throw Conflict(file.Path);
            Changed++;
        }
        Preserved = remaining.Count;
        foreach (var file in remaining.Values)
        {
            CopyFrom.Add(file.Path, file);
            Output.Add(file.Path, file);
        }
    }

    private static bool Accepts(SyncFile request, Stamp existing) =>
        Same(request.Sha256, existing.Sha256) && request.Size == existing.Size
        || existing.Size > 0 && request.Alternatives?.Contains(existing.Sha256, Names) == true;

    private static Dictionary<string, Stamp> IndexLibraries(Tree source, SyncFile[] desired)
    {
        var targets = desired.Where(f => f.Path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
            .Select(f => Path.GetFileName(f.Path)).ToHashSet(Names);
        var dlls = new Dictionary<string, Stamp>(Names);
        foreach (var file in source.Files.Values)
        {
            var name = Path.GetFileName(file.Path);
            while (Disabled(name)) name = Path.GetFileNameWithoutExtension(name);
            if (!targets.Contains(name)) continue;
            if (file.Path.Split('/').Any(Disabled))
                throw new InvalidOperationException($"「{name}」旁存在已禁用的同名文件。请先确认要启用的版本。");
            if (!dlls.TryAdd(name, file))
                throw new InvalidOperationException($"发现多个「{name}」，请在档案中只保留一个已启用版本。");
        }
        return dlls;
    }

    private static InvalidOperationException Conflict(string path) =>
        new($"「{path}」与清单冲突，可能是个人修改或汉化，已保留原文件。请先核对独立运行档。");
    private static InvalidOperationException Translation(string path) =>
        new($"新清单未认可已有汉化「{path}」，已停止替换或移除。请核对汉化版本。");
}
