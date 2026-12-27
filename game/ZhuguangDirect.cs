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
[BepInPlugin(Id, "Zhuguang Direct", "1.0.2")]
[BepInDependency("dsp.nebula-multiplayer", BepInDependency.DependencyFlags.HardDependency)]
public sealed class ZhuguangDirect : BaseUnityPlugin
{
    private const string Id = "org.zhuguang.dsp.direct";
    private static readonly Uri Site = new Uri(GateSite.Origin);
    [ThreadStatic] private static string pending;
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
        AdvisorMemory.Reset();
        if (hooks != null) hooks.UnpatchSelf();
    }

    internal static bool Handles(string host, int port, bool session)
    {
        return !session && (port == 8469 || port == Site.Port) &&
            string.Equals((host ?? "").Trim(), Site.DnsSafeHost, StringComparison.OrdinalIgnoreCase);
    }

    private static bool Connect(string __0, int __2, bool __3, string __4, ref bool __result)
    {
        if (!Handles(__0, __2, __3)) return true;
        AdvisorMemory.Reset();
        __result = false;
        try
        {
            if (!ready || pending != null) throw new InvalidOperationException();
            var address = Dns.GetHostAddresses(Site.DnsSafeHost)
                .First(ip => ip.AddressFamily == AddressFamily.InterNetwork);
            var target = new IPEndPoint(address, Site.Port);
            var client = new Client(target, "wss", __4);
            pending = "wss://" + target + "/socket";
            try
            {
                Multiplayer.JoinGame(client);
                AdvisorMemory.Bind(client);
                __result = true;
            }
            finally
            {
                pending = null;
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
            log.LogError("Cannot open verified WSS connection (" + e.GetType().Name + ")");
        }
        // Never fall back to the plain socket after a failure on the selected site.
        return false;
    }

    private static void UseServerName(ref string __0, out bool __state)
    {
        __state = pending != null && string.Equals(__0, pending, StringComparison.Ordinal);
        if (__state)
        {
            pending = null;
            __0 = "wss://" + Site.Authority + "/socket";
        }
    }

    private static void ConfigureTls(WebSocket __instance, bool __state)
    {
        if (!__state) return;
        __instance.EnableRedirection = false;
        var ssl = __instance.SslConfiguration;
        ssl.TargetHost = Site.DnsSafeHost;
        ssl.EnabledSslProtocols = SslProtocols.Tls12;
        ssl.ServerCertificateValidationCallback = (sender, cert, chain, errors) =>
            cert != null && errors == SslPolicyErrors.None;
    }
}
