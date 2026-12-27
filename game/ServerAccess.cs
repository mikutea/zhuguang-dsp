using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using BepInEx;
using HarmonyLib;
using NebulaModel.Networking;
using NebulaModel.Packets.Session;
using NebulaNetwork.Messaging;
using NebulaNetwork.PacketProcessors.Session;
using WebSocketSharp;
using WebSocketSharp.Net;
using WebSocketSharp.Net.WebSockets;
using WebSocketSharp.Server;

[BepInPlugin(Id, "Zhuguang Access", "1.0.0")]
[BepInDependency("dsp.nebula-multiplayer", BepInDependency.DependencyFlags.HardDependency)]
public sealed class ZhuguangAccess : BaseUnityPlugin
{
    private const string Id = "net.zhuguang.access";

    private void Awake()
    {
        try { ServerAccess.Install(new Harmony(Id)); }
        catch
        {
            Logger.LogError("Zhuguang Access could not install the admission checks. Stop the server.");
            throw;
        }
    }

    // Keep the fail-closed hooks in place until process exit, even during plugin teardown.
    private void OnDestroy() { ServerAccess.Shutdown(); }
}

internal sealed class ServerAccess
{
    private sealed class Grant
    {
        internal WeakReference Identity;
        internal long Deadline;
        internal string Certificate;
        internal bool EnteredLobby;
    }

    private static readonly Regex NamePattern = new Regex(@"\Azg2\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}\z");
    private static readonly Regex ProofPattern = new Regex(@"\A[0-9]{10}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{86}\z");
    private static readonly Regex FingerprintPattern = new Regex(@"\A[A-Za-z0-9_-]{43}\z");
    private static readonly object Lifecycle = new object();
    private static volatile ServerAccess active;
    private static volatile bool installed;
    private static int reporting;

    private readonly WebSocketServer server;
    private readonly Func<IIdentity, NetworkCredential> find;
    private readonly Dictionary<string, Grant> pending = new Dictionary<string, Grant>(StringComparer.Ordinal);
    private readonly ConditionalWeakTable<WebSocket, Grant> peers = new ConditionalWeakTable<WebSocket, Grant>();
    private Timer heartbeat;

    private ServerAccess(WebSocketServer socket)
    {
        server = socket;
        find = Authorize;
    }

    internal static void Install(Harmony harmony)
    {
        // Never patch NebulaNetwork.Server.Start. It discovers packet handlers by calling assembly.
        Hook(harmony, typeof(WebSocketServer), "Start", "BeforeStart", "AfterStart");
        Hook(harmony, typeof(WebSocketServer), "Stop", "BeforeStop", null);
        Hook(harmony, typeof(WebSocketService), "OnOpen", "Open", null);
        Hook(harmony, typeof(WebSocketService), "OnClose", "Forget", null, typeof(CloseEventArgs));
        Hook(harmony, typeof(WebSocketService), "OnError", "Forget", null, typeof(ErrorEventArgs));
        Hook(harmony, typeof(LobbyRequestProcessor), "ProcessPacket", "Lobby", null,
             typeof(LobbyRequest), typeof(NebulaConnection));
        Hook(harmony, typeof(SyncCompleteProcessor), "ProcessPacket", "Sync", null,
             typeof(SyncComplete), typeof(NebulaConnection));
        installed = true;
    }

    private static void Hook(Harmony harmony, Type owner, string name, string before, string after, params Type[] args)
    {
        var method = AccessTools.DeclaredMethod(owner, name, args);
        if (method == null) throw new MissingMethodException(owner.FullName, name);
        harmony.Patch(method, prefix: new HarmonyMethod(typeof(ServerAccess), before),
                      postfix: after == null ? null : new HarmonyMethod(typeof(ServerAccess), after));
    }

    private bool Configured
    {
        get
        {
            return server.AuthenticationSchemes == AuthenticationSchemes.Basic &&
                   server.UserCredentialsFinder == find && server.Log.Level >= LogLevel.Warn;
        }
    }

    private bool Ready
    {
        get { return installed && active == this && server.IsListening && Configured; }
    }

    internal static void BeforeStart(WebSocketServer __instance, out ServerAccess __state)
    {
        __state = null;
        WebSocketServiceHost host;
        if (!__instance.WebSocketServices.TryGetServiceHost("/socket", out host) ||
            host.BehaviorType != typeof(WebSocketService)) return;

        lock (Lifecycle)
        {
            var previous = active;
            if (!installed || previous != null && previous.server.IsListening)
                throw new InvalidOperationException("Zhuguang Access is unavailable or already running.");
            Retire();
            var guard = new ServerAccess(__instance);
            // Debug logging includes the entire HTTP upgrade, including the Authorization header.
            __instance.Log.Level = LogLevel.Warn;
            __instance.AuthenticationSchemes = AuthenticationSchemes.Basic;
            __instance.UserCredentialsFinder = guard.find;
            if (!guard.Configured) throw new InvalidOperationException("Unable to require personal admission.");
            __state = guard;
        }
    }

    internal static void AfterStart(ServerAccess __state)
    {
        if (__state == null) return;
        lock (Lifecycle)
        {
            if (!installed || active != null || !__state.server.IsListening || !__state.Configured)
                throw new InvalidOperationException("Unable to confirm personal admission.");
            active = __state;
            __state.heartbeat = new Timer(__state.Report, null, 0, 15000);
        }
    }

    internal static void BeforeStop(WebSocketServer __instance)
    {
        lock (Lifecycle)
            if (active != null && active.server == __instance) Retire();
    }

    internal static void Shutdown()
    {
        lock (Lifecycle)
        {
            installed = false;
            Retire();
        }
    }

    private static void Retire()
    {
        var previous = active;
        active = null;
        if (previous != null && previous.heartbeat != null) previous.heartbeat.Dispose();
    }

    private void Report(object unused)
    {
        if (Interlocked.CompareExchange(ref reporting, 1, 0) != 0) return;
        try
        {
            lock (pending) Prune();
            if (Ready) AccessBroker.Heartbeat();
        }
        catch { /* A missed heartbeat expires at the panel. Never log transport details. */ }
        finally { Interlocked.Exchange(ref reporting, 0); }
    }

    private void Prune()
    {
        var now = Stopwatch.GetTimestamp();
        List<string> expired = null;
        foreach (var pair in pending)
        {
            if (pair.Value.Deadline > now && pair.Value.Identity.IsAlive) continue;
            if (expired == null) expired = new List<string>();
            expired.Add(pair.Key);
        }
        if (expired != null) foreach (string name in expired) pending.Remove(name);
    }

    private NetworkCredential Authorize(IIdentity identity)
    {
        try
        {
            var basic = identity as HttpBasicIdentity;
            if (!Ready || basic == null || basic.Name == null || basic.Password == null ||
                !NamePattern.IsMatch(basic.Name) || !ProofPattern.IsMatch(basic.Password)) return null;
            string certificate;
            if (!AccessBroker.Authorize(basic.Name, basic.Password, out certificate) || certificate == null ||
                !FingerprintPattern.IsMatch(certificate)) return null;
            lock (pending)
            {
                Prune();
                if (!Ready || pending.Count >= 128 || pending.ContainsKey(basic.Name)) return null;
                // websocket-sharp preserves this same identity in the authenticated principal.
                pending.Add(basic.Name, new Grant {
                    Identity = new WeakReference(identity), Certificate = certificate,
                    Deadline = Stopwatch.GetTimestamp() + 10 * Stopwatch.Frequency
                });
            }
            return new NetworkCredential(basic.Name, basic.Password);
        }
        catch { return null; }
    }

    private static bool Open(WebSocketService __instance) { return Bind(__instance.Context); }

    internal static bool Bind(WebSocketContext context)
    {
        var guard = active;
        var socket = context.WebSocket;
        try
        {
            if (guard != null && guard.Ready && context.IsAuthenticated && context.User != null)
            {
                var identity = context.User.Identity;
                lock (guard.pending)
                {
                    Grant grant;
                    if (identity != null && identity.IsAuthenticated && guard.pending.TryGetValue(identity.Name, out grant)
                        && ReferenceEquals(grant.Identity.Target, identity) && grant.Deadline > Stopwatch.GetTimestamp())
                    {
                        guard.pending.Remove(identity.Name);
                        grant.Identity = null;
                        guard.peers.Add(socket, grant);
                        if (guard.Ready) return true;
                    }
                }
            }
        }
        catch { }
        return Deny(socket);
    }

    private static void Forget(WebSocketService __instance)
    {
        var guard = active;
        if (guard != null && __instance.Context != null) guard.peers.Remove(__instance.Context.WebSocket);
    }

    internal static bool Lobby(LobbyRequest __0, NebulaConnection __1)
    {
        return Match(__1, __0 == null ? null : __0.ClientCert, false);
    }

    internal static bool Sync(SyncComplete __0, NebulaConnection __1)
    {
        return Match(__1, __0 == null ? null : __0.ClientCert, true);
    }

    private static bool Match(NebulaConnection connection, byte[] certificate, bool syncing)
    {
        var guard = active;
        var socket = ReferenceEquals(connection, null) ? null : connection.peerSocket;
        try
        {
            Grant grant;
            if (guard != null && guard.Ready && socket != null && socket.ReadyState == WebSocketState.Open &&
                guard.peers.TryGetValue(socket, out grant) && (!syncing || grant.EnteredLobby) &&
                certificate != null && certificate.Length > 0 &&
                String.Equals(grant.Certificate, AccessBroker.Fingerprint(certificate), StringComparison.Ordinal))
            {
                grant.EnteredLobby = true;
                return true;
            }
        }
        catch { }
        return Deny(socket);
    }

    private static bool Deny(WebSocket socket)
    {
        if (socket != null)
        {
            var guard = active;
            if (guard != null) guard.peers.Remove(socket);
            try { socket.CloseAsync(CloseStatusCode.PolicyViolation, "Personal admission required."); }
            catch { }
        }
        return false;
    }
}
