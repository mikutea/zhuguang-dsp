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
using WebSocketSharp.Server;
using IPAddress = System.Net.IPAddress;
using IPEndPoint = System.Net.IPEndPoint;

// The same unmodified DLLs that are shipped, on loopback. Only the game world,
// its certificate and the two per-user data locations are replaced with fixtures.
public sealed class EntryPeer : WebSocketBehavior
{
    internal static Type Guard;
    internal static readonly BlockingCollection<NebulaConnection> Queue = new BlockingCollection<NebulaConnection>();
    internal static object Call(Type type, string method, params object[] args)
    {
        return type.GetMethod(method,BindingFlags.NonPublic | BindingFlags.Static).Invoke(null,args);
    }

    protected override void OnOpen()
    {
        if ((bool)Call(Guard,"Bind",Context)) Queue.Add(new NebulaConnection(Context.WebSocket,Context.UserEndPoint,null));
    }
    private static readonly byte[] Player = Enumerable.Range(1,128).Select(i=>(byte)i).ToArray();
    private static int exposed;
    private static void Watch(LogData d, string ignored)
    {
        if (d.Message.Contains("Authorization:") || d.Message.Contains("zg2.")) Interlocked.Exchange(ref exposed,1);
    }
    private static WebSocket Connect(string url,string name,string proof)
    {
        var socket=new WebSocket(url);
        socket.Log.Level=LogLevel.Warn;
        socket.Log.Output=Watch;
        socket.SetCredentials(name,proof,true);
        socket.Connect();
        return socket;
    }

    private static void Require(bool value, string message)
    {
        if(!value) throw new Exception(message);
    }

    // Drive the real client pair and WebSocket constructors without dialing
    // the fixture's synthetic address. The admission exchange below is loopback.
    private static void CheckRoutes(Assembly client, Uri site, Type scope)
    {
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic;
        var binding=client.GetType("GateSite",true);
        var id=binding.GetField("RouteId",flags);
        if(id==null || string.IsNullOrEmpty((string)id.GetRawConstantValue())) return;
        var file=Path.Combine(Path.GetDirectoryName(client.Location),"ZhuguangDirect.dll");
        var direct=Assembly.LoadFrom(file).GetType("ZhuguangDirect",true);
        var pending=direct.GetField("pending",flags);
        var address=IPAddress.Parse((string)binding.GetField("RoomAddress",flags).GetRawConstantValue());
        var target=new IPEndPoint(address,(int)binding.GetField("RoomPort",flags).GetRawConstantValue());
        int probes=0;
        Func<IPEndPoint> found=delegate { ++probes; return target; };
        Func<IPEndPoint> missing=delegate { ++probes; return null; };
        Action enter=delegate { Call(scope,"Enter",site.Host,8469,false,"discard"); };
        Require((bool)Call(direct,"Handles",site.Host,8469,false) &&
            !(bool)Call(direct,"Handles",address.ToString(),8469,true) &&
            !(bool)Call(direct,"Handles","other.example.invalid",8469,false) &&
            !(bool)Call(direct,"Handles",site.Host,8468,false),"site join boundary");
        Require(Call(direct,"LocalTarget","",found)==null && probes==0,"unarmed Direct");
        enter();
        Require(Call(direct,"LocalTarget","password",found)==null && probes==0,"password denied");
        Call(scope,"Clear");
        enter();
        Require(Call(direct,"LocalTarget","",missing)==null && probes==1,"absent route");
        var secure="wss://"+site.Authority+"/socket";
        pending.SetValue(null,"wss://203.0.113.10:"+site.Port+"/socket");
        object[] external={pending.GetValue(null),false};
        Call(direct,"UseServerName",external);
        Require((bool)external[1] && (string)external[0]==secure,"public TLS name restored");
        using(var wss=new WebSocket(secure))
        {
            Call(direct,"ConfigureTls",wss,true);
            Require(!wss.EnableRedirection && wss.SslConfiguration.TargetHost==site.DnsSafeHost &&
                wss.SslConfiguration.ServerCertificateValidationCallback!=null &&
                (bool)Call(scope,"Matches",wss.Url),"public route");
        }
        Call(scope,"Clear");
        enter();
        Require(target.Equals(Call(direct,"LocalTarget","",found)) &&
            Call(direct,"LocalTarget","",found)==null && probes==2,"single LAN choice");
        var url="ws://"+target+"/socket";
        Require(!(bool)Call(scope,"Matches",new Uri(url)),"unselected URL");
        pending.SetValue(null,url);
        object[] local={url,false};
        Call(direct,"UseServerName",local);
        Require((bool)local[1] && (string)local[0]==url,"no LAN rewrite");
        using(var ws=new WebSocket(url))
        using(var other=new WebSocket(url))
        {
            Call(direct,"ConfigureTls",ws,true);
            Require(!ws.EnableRedirection && (bool)Call(scope,"Matches",ws.Url) &&
                !(bool)Call(scope,"Matches",other.Url),"only the selected LAN socket");
            Call(scope,"Clear");
            Require(!(bool)Call(scope,"Matches",ws.Url),"LAN scope cleared");
        }
        Console.WriteLine("PASS site-only LAN selection, no password, single socket and WSS fallback");
    }
    private static void Verify(string[] args)
    {
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic;
        var host=Assembly.LoadFrom(args[1]);
        var client=Assembly.LoadFrom(args[2]);
        Guard=host.GetType("ServerAccess",true);
        var broker=host.GetType("AccessBroker",true);
        // Never use the production location even if this machine also runs a server.
        var folder=broker.GetField("Folder",flags);
        var dir=Path.GetFullPath(args[3]);
        Require(Path.GetFileName(dir)=="game-entry" && File.Exists(Path.Combine(dir,"broker.key")),"fixture");
        folder.SetValue(null,dir);
        Require((string)folder.GetValue(null)==dir,"test storage");
        var native=client.GetType("ClientProof",true);
        var scope=client.GetType("ZhuguangEntry",true);
        var site=new Uri((string)client.GetType("GateSite",true).GetField("Origin",flags).GetRawConstantValue());
        Require(site.GetLeftPart(UriPartial.Authority)=="https://example.invalid","fixture origin");
        var referenceHome=(string)Call(scope,"DeviceFolder",args[4]);
        Require(File.Exists(Path.Combine(referenceHome,"entry.ref")) &&
            !File.Exists(Path.Combine(args[4],"ZhuguangLauncher","entry.ref")),"site-specific device reference");
        object[] target={site.Host,8469,false,"example-password"};
        Call(scope,"Enter",target);
        Require((string)target[3]=="" && (bool)Call(scope,"Matches",new Uri("wss://"+site.Authority+"/socket")) &&
            !(bool)Call(scope,"Matches",new Uri("ws://"+IPAddress.Loopback+":8469/socket")) &&
            !(bool)Call(scope,"Matches",new Uri("wss://other.example.invalid/socket")) &&
            !(bool)Call(scope,"Matches",new Uri("ws://203.0.113.1:8469/socket")),"route pin");
        Call(scope,"Clear");
        Require(!(bool)Call(scope,"Matches",new Uri("wss://"+site.Authority+"/socket")),"scope cleared");
        target=new object[]{"elsewhere.invalid",8469,false,"example-password"};
        Call(scope,"Enter",target);
        Require((string)target[3]=="example-password","unrelated rooms are untouched");
        CheckRoutes(client,site,scope);
        var first=new Harmony("example.test.full.access");
        Call(Guard,"Install",first);
        var local=new TcpListener(IPAddress.Loopback,0);
        local.Start();
        int port=((IPEndPoint)local.LocalEndpoint).Port;
        local.Stop();
        var server=new WebSocketServer(IPAddress.Loopback,port);
        server.Log.Output=Watch;
        server.Log.Level=LogLevel.Debug;
        server.AddWebSocketService<WebSocketService>("/socket");
        server.AddWebSocketService<EntryPeer>("/fixture");
        var url="ws://127.0.0.1:"+port+"/fixture";
        try
        {
            server.Start();
            using(var old=Connect(url,"nebula-player","fixture"))
                Require(old.ReadyState!=WebSocketState.Open && Queue.Count==0,"old credential");
            var revoked=args[5]=="revoked";
            for(int pass=0;pass<2;pass++)
            {
                object[] input={referenceHome,site.GetLeftPart(UriPartial.Authority),Player,null,null};
                Call(native,"Create",input);
                var name=(string)input[3]; var proof=(string)input[4];
                using(var one=Connect(url,name,proof))
                {
                    if(revoked)
                    {
                        Require(one.ReadyState!=WebSocketState.Open && Queue.Count==0,"revocation");
                        break;
                    }
                    NebulaConnection peer;
                    Require(one.ReadyState==WebSocketState.Open, "credential rejected");
                    Require(Queue.TryTake(out peer,3500),"handshake binding");
                    Require((bool)Call(Guard,"Lobby",new LobbyRequest{ClientCert=Player},peer),"player mismatch");
                    Require((bool)Call(Guard,"Sync",new SyncComplete(Player),peer),"sync mismatch");
                    using(var two=Connect(url,name,proof))
                        Require(two.ReadyState!=WebSocketState.Open && Queue.Count==0,"replay");
                }
            }
            Require(exposed==0,"logging");
            Console.WriteLine(revoked?"PASS revoked device denied by real websocket":"PASS signed socket, game identity, sync, reconnect, replay and room password denial");
        }
        finally { server.Stop(); Call(Guard,"Shutdown"); }
    }
    private static int Main(string[] args)
    {
        AppDomain.CurrentDomain.AssemblyResolve+=delegate(object sender,ResolveEventArgs e)
        {
            var n=new AssemblyName(e.Name).Name;
            if(n!="Assembly-CSharp" && !n.StartsWith("UnityEngine",StringComparison.Ordinal))return null;
            return Assembly.LoadFrom(Path.Combine(args[0],n+".dll"));
        };
        try {Verify(args);return 0;}
        catch(Exception e)
        {
            var x=e.GetBaseException();
            Console.Error.WriteLine(x.GetType().Name+(x.GetType()==typeof(Exception)?": "+x.Message:""));
            return 1;
        }
    }
}
