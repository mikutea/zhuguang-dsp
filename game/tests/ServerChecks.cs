using System;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Reflection;
using System.Threading;
using HarmonyLib;
using NebulaModel.Networking;
using NebulaModel.Packets.Session;
using NebulaNetwork.Messaging;
using WebSocketSharp;
using WebSocketSharp.Net;
using WebSocketSharp.Server;
using IPAddress = System.Net.IPAddress;
using IPEndPoint = System.Net.IPEndPoint;

// The real Nebula service stays registered on /socket. This sibling endpoint
// uses the same HTTP upgrade and binding callback without invoking a game session.
public sealed class FixturePeer : WebSocketBehavior
{
    internal static readonly BlockingCollection<NebulaConnection> Joined = new BlockingCollection<NebulaConnection>();
    protected override void OnOpen()
    {
        if (ServerAccess.Bind(Context)) Joined.Add(new NebulaConnection(Context.WebSocket, Context.UserEndPoint, null));
    }
}

internal static class ServerChecks
{
    private static int leaks;
    private static string endpoint;
    private static int nextName;
    private static readonly byte[] A = Enumerable.Repeat((byte)42, 128).ToArray();
    private static readonly byte[] B = Enumerable.Repeat((byte)81, 128).ToArray();

    private static void Check(bool ok, string label)
    {
        if (!ok) throw new InvalidOperationException(label);
        Console.WriteLine("PASS " + label);
    }

    private static void Watch(LogData entry, string unused)
    {
        if (entry.Message.IndexOf("Authorization:", StringComparison.OrdinalIgnoreCase) >= 0 ||
            entry.Message.Contains(AccessBroker.Proof)) Interlocked.Exchange(ref leaks, 1);
    }

    private static WebSocketServer NewServer()
    {
        var local = new TcpListener(IPAddress.Loopback, 0);
        local.Start();
        int port = ((IPEndPoint)local.LocalEndpoint).Port;
        local.Stop();
        var socket = new WebSocketServer(IPAddress.Loopback, port);
        socket.Log.Output = Watch;
        socket.Log.Level = LogLevel.Debug;
        return socket;
    }

    private static string Grant(string fingerprint)
    {
        string name = "zg2." + new string('A', 43) + "." + (++nextName).ToString("D22");
        lock (AccessBroker.Pending) AccessBroker.Pending.Add(name, fingerprint);
        return name;
    }

    private static WebSocket Connect(string name, string proof)
    {
        var socket = new WebSocket(endpoint);
        socket.Log.Output = Watch;
        socket.Log.Level = LogLevel.Warn;
        if (name != null) socket.SetCredentials(name, proof, true);
        socket.Connect();
        return socket;
    }

    private static void Reject(string name, string proof, string label)
    {
        using (var socket = Connect(name, proof))
            Check(socket.ReadyState != WebSocketState.Open && FixturePeer.Joined.Count == 0, label);
    }

    private static NebulaConnection Accepted(WebSocket socket)
    {
        NebulaConnection peer;
        if (socket.ReadyState != WebSocketState.Open || !FixturePeer.Joined.TryTake(out peer, 3000))
            throw new InvalidOperationException("approved handshake did not reach the isolated service");
        return peer;
    }

    private static bool Lobby(NebulaConnection peer, byte[] cert)
    {
        return ServerAccess.Lobby(new LobbyRequest { ClientCert = cert }, peer);
    }

    private static bool Sync(NebulaConnection peer, byte[] cert)
    {
        return ServerAccess.Sync(new SyncComplete(cert), peer);
    }

    private static void Traffic()
    {
        int before = AccessBroker.Attempts;
        Reject(null, null, "anonymous rejected");
        Reject("nebula-player", "room-fixture", "old room password rejected");
        string first = Grant(AccessBroker.Fingerprint(A));
        Reject(first, "malformed", "invalid personal proof rejected");
        Check(AccessBroker.Attempts == before, "invalid formats do not reach the broker");
        string proof = AccessBroker.Proof;
        Reject(first, proof.Substring(0, proof.Length - 1) + "E", "broker denied valid-shaped but incorrect proof");
        AccessBroker.Offline = true;
        Reject(first, proof, "broker unavailable");
        AccessBroker.Offline = false;
        Reject(Grant("invalid"), proof, "broker response must contain a fingerprint");
        using (var a = Connect(first, proof))
        using (var b = Connect(Grant(AccessBroker.Fingerprint(B)), proof))
        {
            var alice = Accepted(a);
            var bob = Accepted(b);
            Check(Lobby(alice, A) && Lobby(bob, B) && Sync(bob, B) && Sync(alice, A),
                  "two connections from the same address use separate identities");
            Reject(first, proof, "consumed proof cannot reopen");
        }
        using (var a = Connect(Grant(AccessBroker.Fingerprint(A)), proof))
        {
            var peer = Accepted(a);
            Check(!Lobby(peer, B) && !Lobby(peer, A), "mismatched lobby certificate retires the connection");
        }
        using (var a = Connect(Grant(AccessBroker.Fingerprint(A)), proof))
        {
            var peer = Accepted(a);
            Check(Lobby(peer, A) && !Sync(peer, B), "different synchronization certificate rejected");
        }
        using (var a = Connect(Grant(AccessBroker.Fingerprint(A)), proof))
            Check(!Sync(Accepted(a), A), "synchronization requires prior lobby verification");
        using (var a = Connect(Grant(AccessBroker.Fingerprint(A)), proof))
            Check(!Lobby(Accepted(a), null), "missing certificate rejected");
        Check(leaks == 0, "no authentication headers in socket logs");
    }

    private static void Run()
    {
        var harmony = new Harmony("example.test.server.access");
        ServerAccess.Install(harmony);
        var hooks = harmony.GetPatchedMethods().ToArray();
        Check(hooks.Length == 7 && !hooks.Any(x => x.DeclaringType.FullName == "NebulaNetwork.Server"),
              "real Harmony hooks installed without patching Nebula server startup");
        var unrelated = NewServer();
        unrelated.AddWebSocketService<FixturePeer>("/socket");
        try
        {
            unrelated.Start();
            Check(unrelated.AuthenticationSchemes == AuthenticationSchemes.Anonymous && AccessBroker.Beats == 0,
                  "unrelated websocket listener unaffected");
        }
        finally { unrelated.Stop(); }

        var server = NewServer();
        server.AddWebSocketService<WebSocketService>("/socket");
        server.AddWebSocketService<FixturePeer>("/fixture");
        server.AuthenticationSchemes = AuthenticationSchemes.Basic;
        server.UserCredentialsFinder = id => new NetworkCredential(id.Name, "room-fixture");
        endpoint = "ws://" + IPAddress.Loopback + ":" + server.Port + "/fixture";
        try
        {
            server.Start();
            Check(server.IsListening && server.AuthenticationSchemes == AuthenticationSchemes.Basic &&
                  server.Log.Level >= LogLevel.Warn, "listener secured before first handshake");
            Check(SpinWait.SpinUntil(() => AccessBroker.Beats == 1, 3000) &&
                  AccessBroker.BeatThread != Thread.CurrentThread.ManagedThreadId,
                  "initial heartbeat occurs off the startup thread");
            Traffic();
            Check(SpinWait.SpinUntil(() => AccessBroker.Beats == 2, 17000), "periodic heartbeat");
        }
        finally { server.Stop(); }
        int stopped = AccessBroker.Beats;
        Thread.Sleep(15500);
        Check(AccessBroker.Beats == stopped, "no ready signal after stop");
        ServerAccess.Shutdown();
        bool denied = false;
        try { server.Start(); }
        catch (InvalidOperationException) { denied = true; }
        try { Check(denied && !server.IsListening, "no listener can reopen after plugin shutdown"); }
        finally { if (server.IsListening) server.Stop(); }
    }

    // Separate process. The production assembly is patched and inspected before any listener
    // exists, so its broker is never called and no user configuration or credentials are needed.
    private static void LoadProduction(string path)
    {
        var assembly = Assembly.LoadFrom(path);
        var access = assembly.GetType("ServerAccess", true);
        var broker = assembly.GetType("AccessBroker", true);
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic;
        Check(assembly.GetName().Name == "ZhuguangAccess" &&
              assembly.GetType("ZhuguangAccess", true).BaseType.FullName == "BepInEx.BaseUnityPlugin" &&
              broker.GetMethod("Exchange", flags) != null && broker.GetField("Pending", flags) == null,
              "real server-only DLL loads with production broker");
        var harmony = new Harmony("example.test.server.load");
        access.GetMethod("Install", flags).Invoke(null, new object[] { harmony });
        var hooks = harmony.GetPatchedMethods().ToArray();
        Check(hooks.Length == 7 && hooks.All(method =>
                  Harmony.GetPatchInfo(method).Prefixes.Any(patch => patch.owner == harmony.Id &&
                      patch.PatchMethod.DeclaringType.Assembly == assembly)),
              "all seven loaded guards belong to the production assembly");
        access.GetMethod("Shutdown", flags).Invoke(null, null);
    }

    private static int Main(string[] args)
    {
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs ev)
        {
            var name = new AssemblyName(ev.Name).Name;
            if (name != "Assembly-CSharp" && !name.StartsWith("UnityEngine", StringComparison.Ordinal)) return null;
            return Assembly.LoadFrom(Path.Combine(args[0], name + ".dll"));
        };
        try
        {
            if (args.Length == 2) LoadProduction(args[1]);
            else Run();
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("FAIL " + e.GetType().Name + " " + e.Message);
            return 1;
        }
    }
}
