// Synthetic contracts only. No game assemblies, Steam process, player account
// or server configuration are needed to exercise the real reminder callbacks.
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using HarmonyLib;
using NebulaWorld;

namespace HarmonyLib
{
    internal sealed class HarmonyMethod
    {
        public readonly MethodInfo Method;
        public HarmonyMethod(Type type, string name)
        {
            Method = type.GetMethod(name, BindingFlags.NonPublic | BindingFlags.Static);
            if (Method == null) throw new MissingMethodException(name);
        }
    }
    internal static class AccessTools
    {
        public static MethodInfo DeclaredMethod(Type type, string name, Type[] args)
        { return type.GetMethod(name, args); }
    }
    internal sealed class Harmony
    {
        public readonly Dictionary<string, MethodInfo> Callbacks = new Dictionary<string, MethodInfo>();
        public void Patch(MethodInfo original, HarmonyMethod prefix = null, HarmonyMethod postfix = null)
        {
            if (prefix != null) Callbacks.Add(original.Name + ".before", prefix.Method);
            if (postfix != null) Callbacks.Add(original.Name + ".after", postfix.Method);
        }
    }
}

namespace NebulaWorld
{
    internal sealed class Room
    {
        public object Client = new object();
        public bool IsClient = true, IsInLobby = false;
    }
    internal static class Multiplayer
    {
        public static bool IsActive = true, IsDedicated = false, IsLeavingGame = false;
        public static Room Session;
    }
}
internal static class DSPGame { public static bool IsMenuDemo = false; }
internal static class SteamManager { public static bool Initialized = true; }
namespace Steamworks
{
    internal sealed class SteamUser
    {
        public static ulong Synthetic = 17;
        public ulong m_SteamID;
        public static SteamUser GetSteamID() { return new SteamUser { m_SteamID = Synthetic }; }
    }
}
internal sealed class Tip { public int ID; }
internal sealed class Tips { public Tip Select(int id) { return id < 100 ? new Tip { ID = id } : null; } }
internal static class LDB { public static Tips advisorTips = new Tips(); }
internal sealed class UIAdvisorTip
{
    public Tip playingTip;
    public void _OnUpdate() {}
    public void RequestAdvisorTip(int id) {}
}
internal sealed class AdvisorLogic { public void SetAdvisorTipFinished(int id) {} }
internal sealed class World
{
    public int galaxyAlgo = 1, galaxySeed = 11, starCount = 32;
    public long seedKey64 = 31;
    public bool isPeaceMode = true, isSandboxMode = false;
}
internal sealed class GameData { public World gameDesc = new World(); }
internal sealed class History
{
    public readonly HashSet<int> Keys = new HashSet<int>();
    public bool HasFeatureKey(int id) { return Keys.Contains(id); }
}
internal static class GameMain
{
    public static GameData data = new GameData();
    public static History history = new History();
}

internal static class AdvisorChecks
{
    private static int checks;
    private static Harmony hooks;
    private static string root;
    private static void Check(bool ok, string name)
    {
        if (!ok) throw new InvalidOperationException(name);
        checks++;
    }
    private static void Join(ulong account, int seed, string site)
    {
        hooks = new Harmony();
        Check(AdvisorMemory.Install(hooks, root, site) && hooks.Callbacks.Count == 4, "hooks");
        GameMain.history = new History();
        GameMain.data.gameDesc.galaxySeed = seed;
        Steamworks.SteamUser.Synthetic = account;
        Multiplayer.Session = new Room();
        AdvisorMemory.Bind(Multiplayer.Session.Client);
    }
    private static bool Ask(int id)
    {
        return (bool)hooks.Callbacks["RequestAdvisorTip.before"].Invoke(null, new object[] { id });
    }
    private static void Transition(int from, int to)
    {
        var ui = new UIAdvisorTip { playingTip = new Tip { ID = from } };
        object[] args = { ui, 0 };
        hooks.Callbacks["_OnUpdate.before"].Invoke(null, args);
        ui.playingTip = new Tip { ID = to };
        hooks.Callbacks["_OnUpdate.after"].Invoke(null, new object[] { args[1] });
    }
    private static void Finish(int id)
    {
        hooks.Callbacks["SetAdvisorTipFinished.after"].Invoke(null, new object[] { id });
    }
    public static void Main(string[] args)
    {
        root = args[0];
        Join(17, 11, "one");
        Check(Ask(1) && Ask(2), "stock requests");
        GameMain.history.Keys.Add(2001001);
        Transition(1, 2);
        Finish(1);
        Check(Ask(1) && Directory.GetFileSystemEntries(root).Length == 0, "used or interrupted is not completed");
        GameMain.history.Keys.Add(2000001);
        Transition(1, 2);
        Check(!Ask(1) && Ask(2), "capture previous, not next");
        GameMain.history.Keys.Add(2000003);
        Finish(3);
        Finish(3);
        Check(!Ask(3), "objective completion");
        var stores = Directory.GetDirectories(Path.Combine(root, "ZhuguangAdvisor"));
        Check(stores.Length == 1 && Path.GetFileName(stores[0]).Length == 64, "opaque local folder");
        Check(Directory.GetFiles(stores[0]).Length == 2 &&
            new FileInfo(Path.Combine(stores[0], "1.seen")).Length == 0, "empty markers only");

        Join(17, 11, "one");
        Check(!Ask(1) && Ask(2) && !Ask(3), "old followed by new after fresh connection");
        Check(GameMain.history.Keys.Count == 0, "no shared history mutation");
        Check(Ask(0) && Ask(-1) && Ask(1000) && Ask(111), "unknown keys stay with game");
        Multiplayer.Session.IsInLobby = true;
        Check(Ask(1), "lobby");
        Multiplayer.Session.IsInLobby = false;
        Multiplayer.IsLeavingGame = true;
        Check(Ask(1), "leaving");
        Multiplayer.IsLeavingGame = false;
        Multiplayer.IsDedicated = true;
        Check(Ask(1), "dedicated");
        Multiplayer.IsDedicated = false;
        Multiplayer.Session.IsClient = false;
        Check(Ask(1), "host");
        Multiplayer.Session.IsClient = true;
        DSPGame.IsMenuDemo = true;
        Check(Ask(1), "menu");
        DSPGame.IsMenuDemo = false;
        Multiplayer.IsActive = false;
        Check(Ask(1), "single player");
        Multiplayer.IsActive = true;
        Multiplayer.Session = new Room();
        Check(Ask(1), "different connection");
        AdvisorMemory.Bind(new object());
        Check(Ask(1), "stale client");
        AdvisorMemory.Bind(Multiplayer.Session.Client);
        Check(!Ask(1), "same client");
        AdvisorMemory.Reset();
        Check(Ask(1), "unloaded");
        Join(18, 11, "one");
        Check(Ask(1), "independent player");
        Join(17, 12, "one");
        Check(Ask(1), "independent world");
        Join(17, 11, "two");
        Check(Ask(1), "independent site");
        Join(0, 11, "one");
        Check(Ask(1), "missing player");
        Join(17, 11, "one");
        SteamManager.Initialized = false;
        Check(Ask(1), "unavailable identity");
        SteamManager.Initialized = true;
        string corrupt = Path.Combine(stores[0], "2.seen");
        File.WriteAllText(corrupt, "preserve");
        GameMain.history.Keys.Add(2000002);
        Finish(2);
        Check(Ask(2) && !Ask(1) && File.ReadAllText(corrupt) == "preserve", "corrupt marker isolated");
        GameMain.history.Keys.Add(2000004);
        Finish(4);
        Check(!Ask(4), "new records still work");
        GameMain.history = null;
        Check(Ask(1), "loading");
        root = Path.Combine(root, "not-a-folder");
        File.WriteAllText(root, "unchanged");
        Join(17, 11, "one");
        GameMain.history.Keys.Add(2000001);
        Finish(1);
        Check(Ask(1) && File.ReadAllText(root) == "unchanged", "unavailable store");
        Console.WriteLine("Advisor checks passed: " + checks);
    }
}
