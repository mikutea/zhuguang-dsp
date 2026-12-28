using System;
using System.IO;
using BepInEx;
using HarmonyLib;
using NebulaModel.Utils;
using WebSocketSharp;

[BepInPlugin(Id,"Zhuguang Entry",GateSite.EntryVersion)]
[BepInDependency("dsp.nebula-multiplayer", BepInDependency.DependencyFlags.HardDependency)]
[BepInDependency(Direct, BepInDependency.DependencyFlags.HardDependency)]
public sealed partial class ZhuguangEntry : BaseUnityPlugin
{
    private const string Id = "net.zhuguang.entry";
    private const string Direct = "org.zhuguang.dsp.direct";
    private static readonly Uri Site = new Uri(GateSite.Origin);
    [ThreadStatic] private static bool joining;

    // Only a paired, opt-in build links the local route. An ordinary site
    // has no dependency on additional Direct APIs.
    static partial void ScopeLocal(bool active);
    static partial void MatchLocal(Uri uri, ref bool allowed);

    private void Awake()
    {
        Install(new Harmony(Id));
        Logger.LogInfo("Zhuguang device verification ready");
    }

    internal static void Install(Harmony harmony)
    {
        var menu = AccessTools.TypeByName("NebulaPatcher.Patches.Dynamic.UIMainMenu_Patch");
        var connect = AccessTools.DeclaredMethod(menu,"ConnectToServer",
            new Type[] {typeof(string),typeof(string),typeof(int),typeof(bool),typeof(string)});
        if (connect == null) throw new MissingMethodException("Nebula ConnectToServer");
        var first = new HarmonyMethod(typeof(ZhuguangEntry),"Enter") {priority=Priority.First,before=new[]{Direct}};
        harmony.Patch(connect,prefix:first,finalizer:new HarmonyMethod(typeof(ZhuguangEntry),"Clear"));
        // Keep Client.Start intact. It discovers Nebula packets by calling assembly.
        harmony.Patch(AccessTools.DeclaredMethod(typeof(WebSocket),"Connect",Type.EmptyTypes),
            prefix:new HarmonyMethod(typeof(ZhuguangEntry),"Authenticate") { priority=Priority.Last });
    }

    internal static void Enter(string __0, int __2, bool __3, ref string __4)
    {
        joining = !__3 && (__2 == 8469 || __2 == Site.Port) &&
            string.Equals((__0 ?? "").Trim(),Site.DnsSafeHost,StringComparison.OrdinalIgnoreCase);
        if (joining) __4 = string.Empty;
        ScopeLocal(joining);
    }

    internal static void Clear()
    {
        joining = false;
        ScopeLocal(false);
    }

    internal static bool Matches(Uri uri)
    {
        if (!joining || uri == null || !uri.IsAbsoluteUri || uri.UserInfo != "" ||
            uri.PathAndQuery != "/socket" || uri.Fragment != "") return false;
        if (uri.Scheme == "wss")
            return uri.Port == Site.Port && uri.DnsSafeHost.Equals(Site.DnsSafeHost,StringComparison.OrdinalIgnoreCase);
        bool allowed = false;
        MatchLocal(uri, ref allowed);
        return allowed;
    }

    internal static string DeviceFolder(string local)
    {
        if (string.IsNullOrEmpty(local) || !Path.IsPathRooted(local)) throw new InvalidDataException();
        // Keep this layout in sync with Invite.SiteFolder. A legacy root reference
        // may belong to a different invitation and is never a fallback.
        string folder = Path.Combine(local, "ZhuguangLauncher", "sites", GateSite.Slot);
        for (var part = new DirectoryInfo(folder); part != null; part = part.Parent)
            if (part.Exists && (part.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException();
        return folder;
    }

    private static void Authenticate(WebSocket __instance)
    {
        if (!joining) return;
        if (!Matches(__instance.Url)) return;
        Clear();
        __instance.Log.Level = LogLevel.Warn;
        __instance.EnableRedirection = false;
        string name, proof;
        try
        {
            byte[] cert;
            using (var identity = CryptoUtils.GetOrCreateUserCert()) cert = CryptoUtils.GetPublicKey(identity);
            var folder = DeviceFolder(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            ClientProof.Create(folder,GateSite.Origin,cert,out name,out proof);
        }
        catch
        {
            // No reusable credentials, even on error. Nebula displays the normal
            // failed authentication dialog and can safely retry after a new sync.
            name = "unbound";
            proof = "denied";
        }
        __instance.SetCredentials(name,proof,true);
    }
}
