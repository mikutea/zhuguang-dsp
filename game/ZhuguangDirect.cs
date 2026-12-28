using System;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using NebulaNetwork;
using NebulaWorld;
using WebSocketSharp;

// The plug-in ID is a compatibility identifier, never a network address.
// A build handles one exact origin. Other rooms use Nebula's original logic.
[BepInPlugin(Id, "Zhuguang Direct", GateSite.DirectVersion)]
[BepInDependency("dsp.nebula-multiplayer", BepInDependency.DependencyFlags.HardDependency)]
public sealed class ZhuguangDirect : BaseUnityPlugin
{
    private const string Id = "org.zhuguang.dsp.direct";
    private static readonly Uri Site = new Uri(GateSite.Origin);
    [ThreadStatic] private static string pending;
    [ThreadStatic] private static bool localRequested;
    [ThreadStatic] private static WebSocket selected;
    private static ManualLogSource log;
    private static bool ready;
    private Harmony hooks;

    private void Awake()
    {
        log = Logger;
        hooks = new Harmony(Id);
        Install(hooks);
        if (!AdvisorMemory.Install(hooks, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), GateSite.Slot))
            log.LogWarning("Advisor history is unavailable. Using the game's default reminders.");
        log.LogInfo("Zhuguang WSS ready");
    }

    internal static void Install(Harmony harmony)
    {
        var menu = AccessTools.TypeByName("NebulaPatcher.Patches.Dynamic.UIMainMenu_Patch");
        var connect = AccessTools.DeclaredMethod(menu, "ConnectToServer",
            new[] {typeof(string), typeof(string), typeof(int), typeof(bool), typeof(string)});
        if (connect == null) throw new MissingMethodException("Nebula ConnectToServer");
        harmony.Patch(connect, prefix:new HarmonyMethod(typeof(ZhuguangDirect), "Connect"));
        // Nebula registers its packets by calling assembly. Leave Client.Start intact.
        harmony.Patch(AccessTools.Constructor(typeof(WebSocket), new[] {typeof(string),typeof(string[])}),
            prefix:new HarmonyMethod(typeof(ZhuguangDirect), "UseServerName"),
            postfix:new HarmonyMethod(typeof(ZhuguangDirect), "ConfigureTls"));
        ready = true;
    }

    private void OnDestroy()
    {
        ready = false;
        ScopeLocal(null);
        AdvisorMemory.Reset();
        if (hooks != null) hooks.UnpatchSelf();
    }

    internal static bool Handles(string host, int port, bool session)
    {
        return !session && (port == 8469 || port == Site.Port) &&
            string.Equals((host ?? "").Trim(), Site.DnsSafeHost, StringComparison.OrdinalIgnoreCase);
    }

    // Entry owns the scope, from the exact site join through its finalizer.
    // A standalone Direct plug-in never chooses an unencrypted transport.
    public static void ScopeLocal(string route)
    {
        localRequested = !string.IsNullOrEmpty(route) && route == GateSite.RouteId;
        selected = null;
    }

    public static bool SelectedLocal(Uri uri, string route)
    {
        return selected != null && object.ReferenceEquals(selected.Url, uri) &&
            route == GateSite.RouteId && uri.Scheme == "ws" &&
            uri.HostNameType == UriHostNameType.IPv4 && uri.Host == GateSite.RoomAddress &&
            uri.Port == GateSite.RoomPort && uri.PathAndQuery == "/socket" &&
            uri.UserInfo == "" && uri.Fragment == "";
    }

    internal static IPEndPoint LocalTarget(string password, Func<IPEndPoint> resolve)
    {
        bool requested = localRequested;
        localRequested = false;
        if (!requested || password != string.Empty) return null;
        var local = resolve();
        return local != null && local.Address.ToString() == GateSite.RoomAddress &&
            local.Port == GateSite.RoomPort && TrustedLan.IsPrivate(local.Address) ? local : null;
    }

    private static bool Connect(string __0, int __2, bool __3, string __4, ref bool __result)
    {
        if (!Handles(__0, __2, __3)) return true;
        AdvisorMemory.Reset();
        __result = false;
        try
        {
            if (!ready || pending != null) throw new InvalidOperationException();
            var local = LocalTarget(__4, () => TrustedLan.Select(
                GateSite.RoomAddress, GateSite.RoomPort, GateSite.AdapterHash));
            var target = local ?? new IPEndPoint(Dns.GetHostAddresses(Site.DnsSafeHost)
                .First(ip => ip.AddressFamily == AddressFamily.InterNetwork), Site.Port);
            var protocol = local == null ? "wss" : "ws";
            var client = new Client(target, protocol, __4);
            pending = protocol + "://" + target + "/socket";
            try
            {
                Multiplayer.JoinGame(client);
                AdvisorMemory.Bind(client);
                __result = true;
            }
            finally
            {
                pending = null;
                selected = null;
                var settings = NebulaModel.Config.Options;
                if (settings.RememberLastIP && settings.LastIP != Site.DnsSafeHost)
                {
                    settings.LastIP = Site.DnsSafeHost;
                    NebulaModel.Config.SaveOptions();
                }
            }
        }
        catch (Exception e)
        {
            log.LogError("Cannot open the selected game connection (" + e.GetType().Name + ")");
        }
        // Do not retry an attempted join on another transport.
        return false;
    }

    private static void UseServerName(ref string __0, out bool __state)
    {
        __state = pending != null && string.Equals(__0, pending, StringComparison.Ordinal);
        if (__state)
        {
            pending = null;
            if (__0.StartsWith("wss://", StringComparison.Ordinal))
                __0 = "wss://" + Site.Authority + "/socket";
        }
    }

    private static void ConfigureTls(WebSocket __instance, bool __state)
    {
        if (!__state) return;
        __instance.EnableRedirection = false;
        if (__instance.Url.Scheme == "ws")
        {
            selected = __instance;
            return;
        }
        var ssl = __instance.SslConfiguration;
        ssl.TargetHost = Site.DnsSafeHost;
        ssl.EnabledSslProtocols = SslProtocols.Tls12;
        ssl.ServerCertificateValidationCallback = (sender, cert, chain, errors) =>
            cert != null && errors == SslPolicyErrors.None;
    }
}
