using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using HarmonyLib;
using NebulaWorld;

// Only the client that joined through this site's connection remembers a tip.
// Never restore feature keys into shared history, save data, or another lobby.
internal static class AdvisorMemory
{
    // DSP uses a different, adjacent range for "used" (requested but not
    // necessarily completed) tips. Those do not count as completed.
    private const int Finished = 2000000;
    private static WeakReference owner;
    private static WeakReference history;
    private static AdvisorStore store;
    private static string directory, site;
    private static bool installed;

    internal static bool Install(Harmony hooks, string localFolder, string siteSlot)
    {
        installed = false;
        Reset();
        try
        {
            directory = localFolder;
            site = siteSlot;
            var request = AccessTools.DeclaredMethod(typeof(UIAdvisorTip), "RequestAdvisorTip", new[] { typeof(int) });
            var update = AccessTools.DeclaredMethod(typeof(UIAdvisorTip), "_OnUpdate", Type.EmptyTypes);
            var finish = AccessTools.DeclaredMethod(typeof(AdvisorLogic), "SetAdvisorTipFinished", new[] { typeof(int) });
            if (request == null || update == null || finish == null) return false;
            hooks.Patch(request, prefix: new HarmonyMethod(typeof(AdvisorMemory), "BeforeRequest"));
            hooks.Patch(update, prefix: new HarmonyMethod(typeof(AdvisorMemory), "BeforeUpdate"),
                postfix: new HarmonyMethod(typeof(AdvisorMemory), "AfterUpdate"));
            hooks.Patch(finish, postfix: new HarmonyMethod(typeof(AdvisorMemory), "AfterFinished"));
            installed = true;
            return true;
        }
        catch { return false; } // An incompatible reminder API cannot break joining.
    }

    internal static void Bind(object client)
    {
        Reset();
        if (!installed || client == null) return;
        try
        {
            var session = Multiplayer.Session;
            if (session != null && ReferenceEquals(session.Client, client)) owner = new WeakReference(session);
        }
        catch { } // The connection has succeeded even if local reminders are unavailable.
    }

    internal static void Reset()
    {
        owner = null;
        history = null;
        store = null;
    }

    private static AdvisorStore Current(int id)
    {
        if (id <= 0 || id >= 1000 || !installed || owner == null || !Multiplayer.IsActive || Multiplayer.IsLeavingGame ||
            Multiplayer.IsDedicated || !ReferenceEquals(owner.Target, Multiplayer.Session) ||
            Multiplayer.Session == null || !Multiplayer.Session.IsClient || Multiplayer.Session.IsInLobby ||
            DSPGame.IsMenuDemo || GameMain.data == null || GameMain.history == null ||
            GameMain.data.gameDesc == null || LDB.advisorTips.Select(id) == null) return null;
        if (history != null && ReferenceEquals(history.Target, GameMain.history) && store != null) return store;
        if (!SteamManager.Initialized) return null;
        ulong player = Steamworks.SteamUser.GetSteamID().m_SteamID;
        var game = GameMain.data.gameDesc;
        if (player == 0 || game.starCount <= 0) return null;
        var scope = string.Format(CultureInfo.InvariantCulture, "{0}|{1}|{2}|{3}|{4}|{5}",
            game.galaxyAlgo, game.galaxySeed, game.starCount, game.seedKey64, game.isPeaceMode, game.isSandboxMode);
        store = new AdvisorStore(directory, site, player, scope);
        history = new WeakReference(GameMain.history);
        return store;
    }

    private static bool BeforeRequest(int __0)
    {
        try
        {
            var current = Current(__0);
            return current == null || !current.Seen(__0);
        }
        catch { return true; }
    }

    private static void BeforeUpdate(UIAdvisorTip __instance, out int __state)
    {
        __state = 0;
        if (!installed || owner == null) return;
        try
        {
            var tip = __instance.playingTip;
            if (tip != null) __state = tip.ID;
        }
        catch { }
    }

    // The game sets its own completion flag during the update. Capture the tip
    // before a transition so that the next one in the queue is never credited.
    private static void AfterUpdate(int __state)
    {
        if (__state > 0) RememberCompleted(__state);
    }

    private static void AfterFinished(int __0) { RememberCompleted(__0); }

    private static void RememberCompleted(int id)
    {
        try
        {
            if (id <= 0 || id >= 1000 || owner == null || GameMain.history == null ||
                !GameMain.history.HasFeatureKey(Finished + id)) return;
            var current = Current(id);
            if (current != null) current.Remember(id);
        }
        catch { } // A read-only or unavailable local profile leaves stock behavior intact.
    }
}

// Zero-byte markers are create-only. No user input is used as a path component.
// The player's account number, world parameters and site are never written to disk.
internal sealed class AdvisorStore
{
    private readonly string folder, parent, local;
    private readonly HashSet<int> known = new HashSet<int>();
    // A corrupt or unwritable marker must not invalidate the rest of the folder.
    private readonly HashSet<int> skippedWrites = new HashSet<int>();

    internal AdvisorStore(string root, string slot, ulong player, string world)
    {
        if (string.IsNullOrEmpty(root) || !Path.IsPathRooted(root) || root.StartsWith(@"\\") ||
            player == 0 || string.IsNullOrEmpty(slot) || string.IsNullOrEmpty(world))
            throw new ArgumentException("Missing local scope.");
        string name;
        using (var sha = SHA256.Create())
        {
            byte[] key = Encoding.UTF8.GetBytes("advisor-v1\n" + slot + "\n" +
                player.ToString(CultureInfo.InvariantCulture) + "\n" + world);
            name = BitConverter.ToString(sha.ComputeHash(key)).Replace("-", "").ToLowerInvariant();
        }
        local = Path.GetFullPath(root);
        parent = Path.Combine(local, "ZhuguangAdvisor");
        folder = Path.Combine(parent, name);
    }

    private static bool IsDirectory(string path)
    {
        return (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint))
            == FileAttributes.Directory;
    }

    private string Marker(int id) { return Path.Combine(folder, id.ToString(CultureInfo.InvariantCulture) + ".seen"); }

    internal bool Seen(int id)
    {
        if (id <= 0 || id >= 1000) return false;
        if (known.Contains(id)) return true;
        try
        {
            if (!IsDirectory(local) || !Directory.Exists(parent) || !IsDirectory(parent) ||
                !Directory.Exists(folder) || !IsDirectory(folder)) return false;
            var file = new FileInfo(Marker(id));
            if (!file.Exists || (file.Attributes & FileAttributes.ReparsePoint) != 0 || file.Length != 0) return false;
            known.Add(id);
            return true;
        }
        catch { return false; }
    }

    internal void Remember(int id)
    {
        if (id <= 0 || id >= 1000 || skippedWrites.Contains(id) || Seen(id)) return;
        try
        {
            if (!IsDirectory(local)) throw new IOException();
            Directory.CreateDirectory(parent);
            if (!IsDirectory(parent)) throw new IOException();
            Directory.CreateDirectory(folder);
            if (!IsDirectory(folder)) throw new IOException();
            using (new FileStream(Marker(id), FileMode.CreateNew, FileAccess.Write, FileShare.Read)) { }
            known.Add(id);
        }
        catch { skippedWrites.Add(id); }
    }
}
