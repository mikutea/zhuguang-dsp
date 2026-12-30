using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using HarmonyLib;
using NebulaWorld;
using NebulaWorld.GameStates;

// Real game and Nebula methods under the game's Mono runtime, with rendering and
// the native scene replaced by a fixture. Stop before Unity can start any coroutine.
internal static class AutoJoinChecks
{
    private const string Id = "net.zhuguang.entry";
    private static readonly Harmony Fixture = new Harmony("example.test.join");
    private static UIMainMenu menu;
    private static MethodInfo update, close;
    private static bool visible, fail, prompt;
    private static MethodInfo matches;
    private static bool admitted;
    private static string observedPassword;
    private static string actions = "";
    private static object[] parsed;

    private static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    private static T Empty<T>() { return (T)FormatterServices.GetUninitializedObject(typeof(T)); }
    private static bool Skip() { return false; }
    private static bool Visible(ref bool __result) { __result = visible; return false; }
    private static bool OpenMultiplayer()
    {
        actions += "multiplayer ";
        Multiplayer.IsInMultiplayerMenu = true;
        update.Invoke(menu, null); // A nested update must never dispatch another join.
        return false;
    }
    private static bool OpenRoom()
    {
        actions += "room ";
        Multiplayer.ShouldReturnToJoinMenu = true;
        close.Invoke(menu, null);
        if (fail) throw new InvalidOperationException();
        if (prompt) UIMessageBox.messageStack.Add(null);
        return false;
    }

    private sealed class EndOfFixture : Exception { }
    private static void Capture(string __0, string __1, int __2, bool __3, string __4)
    {
        actions += "join ";
        parsed = new object[] { __0, __1, __2, __3, __4 };
        throw new EndOfFixture();
    }

    // A stand-in for the Direct prefix. Observe the real Entry prefix/finalizer
    // without creating a client, opening a socket or looking up player identity.
    private static bool InspectRoute(string __4)
    {
        admitted = (bool)matches.Invoke(null, new object[] { new Uri("wss://example.invalid:9443/socket") });
        observedPassword = __4;
        return false;
    }

    private static void Prefix(MethodInfo method, string hook)
    {
        Fixture.Patch(method, prefix:new HarmonyMethod(typeof(AutoJoinChecks), hook));
    }
    private static bool Installed(MethodInfo method)
    {
        var info = Harmony.GetPatchInfo(method);
        return info != null && info.Owners.Contains(Id);
    }

    private static void Verify(string scenario)
    {
        var assembly = Assembly.LoadFrom("Generic.dll");
        var entry = assembly.GetType("ZhuguangEntry", true);
        var plugin = (BepInEx.BepInPlugin)Attribute.GetCustomAttribute(entry, typeof(BepInEx.BepInPlugin));
        Require(plugin.Version.ToString() == "1.2.3", "plugin version");
        var nebula = Assembly.LoadFrom("NebulaPatcher.dll").GetType("NebulaPatcher.Patches.Dynamic.UIMainMenu_Patch", true);
        var join = AccessTools.DeclaredMethod(nebula, "JoinGame");
        update = AccessTools.DeclaredMethod(typeof(UIMainMenu), "_OnUpdate");
        close = AccessTools.DeclaredMethod(typeof(UIMainMenu), "_OnClose");
        AccessTools.DeclaredMethod(entry, "Install").Invoke(null, new object[] { new Harmony(Id) });
        var connect = AccessTools.DeclaredMethod(nebula, "ConnectToServer");
        Require(Installed(connect) &&
            Installed(AccessTools.DeclaredMethod(typeof(WebSocketSharp.WebSocket), "Connect", Type.EmptyTypes)), "proof hooks");
        matches = AccessTools.DeclaredMethod(entry, "Matches");
        Prefix(connect, "InspectRoute");
        connect.Invoke(null, new object[] { "example.invalid", "ws", 8469, false, "fixture" });
        Require(admitted && observedPassword == "", "device proof scope");
        Require(!(bool)matches.Invoke(null, new object[] { new Uri("wss://example.invalid:9443/socket") }), "scope cleared");
        connect.Invoke(null, new object[] { "unrelated.invalid", "ws", 8469, false, "fixture" });
        Require(!admitted && observedPassword == "fixture", "unrelated room changed");
        if (scenario == "off" || scenario == "malformed")
        {
            Require(!Installed(update) && !Installed(close) && !Installed(join), "unexpected startup hooks");
            return;
        }
        Require(Installed(update) && Installed(close) && Installed(join), "startup hooks");
        Prefix(update, "Skip");
        Prefix(close, "Skip");
        Prefix(AccessTools.DeclaredMethod(entry.GetNestedType("StartupJoin", BindingFlags.NonPublic), "SceneReady"), "Visible");
        Prefix(AccessTools.DeclaredMethod(nebula, "OnMultiplayerButtonClick"), "OpenMultiplayer");
        Prefix(AccessTools.DeclaredMethod(nebula, "OnMultiplayerJoinGameButtonClick"), "OpenRoom");
        Prefix(AccessTools.DeclaredMethod(nebula, "TryConnectToServer"), "Capture");

        var root = Empty<UIRoot>();
        AccessTools.DeclaredField(typeof(UIRoot), "_instance").SetValue(null, root);
        menu = root.uiMainMenu = Empty<UIMainMenu>();
        root.creditsScreen = Empty<UICredits>();
        root.updateHistoryWindow = Empty<UIUpdateLogPanel>();
        AccessTools.DeclaredProperty(typeof(ManualBehaviour), "active").SetValue(menu, true, null);
        UIMessageBox.messageStack = new List<UIMessageBox>();
        var locked = AccessTools.DeclaredField(typeof(UIMainMenu), "locked");
        locked.SetValue(menu, true);
        update.Invoke(menu, null);
        VFPreload.done = true;
        update.Invoke(menu, null);
        locked.SetValue(menu, false);
        visible = true;
        UIMessageBox.messageStack.Add(null);
        update.Invoke(menu, null);
        Require(actions == "" && UIMessageBox.activeCount == 1, "splash or prompt");
        UIMessageBox.messageStack.Clear();

        switch (scenario)
        {
            case "manual":
                try { join.Invoke(null, new object[] { "manual.invalid:1234", "fixture" }); }
                catch (TargetInvocationException e) { if (!(e.InnerException is EndOfFixture)) throw; }
                Require(actions == "join " && (string)parsed[0] == "manual.invalid" && (string)parsed[4] == "fixture", "manual join");
                actions = "";
                break;
            case "closed": close.Invoke(menu, null); break;
            case "leaving": Multiplayer.IsLeavingGame = true; break;
            case "reconnect": GameStatesManager.DuringReconnect = true; break;
            case "active": Multiplayer.Session = Empty<MultiplayerSession>(); break;
            case "dedicated": Multiplayer.IsDedicated = true; break;
            case "submenu": Multiplayer.IsInMultiplayerMenu = true; break;
            case "return": root.backToMainMenu = true; break;
            case "locked": locked.SetValue(menu, true); break;
            case "prompt": prompt = true; break;
            case "update-log": AccessTools.DeclaredProperty(typeof(ManualBehaviour), "active").SetValue(root.updateHistoryWindow, true, null); break;
            case "failure": fail = true; break;
        }
        update.Invoke(menu, null);
        Multiplayer.Session = null;
        Multiplayer.IsLeavingGame = Multiplayer.IsDedicated = Multiplayer.IsInMultiplayerMenu = false;
        Multiplayer.ShouldReturnToJoinMenu = false;
        root.backToMainMenu = GameStatesManager.DuringReconnect = fail = false;
        if (prompt) Require(UIMessageBox.activeCount == 1, "prompt lost");
        UIMessageBox.messageStack.Clear();
        AccessTools.DeclaredProperty(typeof(ManualBehaviour), "active").SetValue(root.updateHistoryWindow, false, null);
        locked.SetValue(menu, false);
        update.Invoke(menu, null);
        close.Invoke(menu, null);
        update.Invoke(menu, null);
        if (scenario == "join")
        {
            Require(actions == "multiplayer room join ", "menu order or duplicate join");
            Require((string)parsed[0] == "example.invalid" && (string)parsed[1] == "ws" &&
                (int)parsed[2] == 8469 && !(bool)parsed[3] && (string)parsed[4] == "", "Nebula parsing");
        }
        else Require(actions == (scenario == "failure" || prompt ? "multiplayer room " : ""), "unexpected join or retry");
    }

    private static int Main(string[] args)
    {
        try { Verify(args[1]); Console.WriteLine("PASS " + args[1]); return 0; }
        catch (Exception e)
        {
            var error = e.GetBaseException();
            Console.Error.WriteLine(error.GetType().Name + (error.GetType() == typeof(Exception) ? " " + error.Message : ""));
            return 1;
        }
    }
}
