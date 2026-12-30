using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;
using DysonControl.Bridge;
using NebulaAPI;
using NebulaAPI.GameState;
using NebulaModel.Networking;
using WebSocketSharp;

internal static partial class Program
{
    private const string LatencySession = "33333333-4444-4555-8666-777777777777";
    private const string LatencyId = "player-000001";

    private static void PlayerLatency()
    {
        const long stamp = 1792040002000;
        BridgeLatencySample Row(string id, int ms, long when = stamp) =>
            new BridgeLatencySample { SessionPlayerId = id, LatencyMs = ms, MeasuredAtUnixMs = when };
        string Encode(params BridgeLatencySample[] rows) =>
            BridgeProtocol.SerializePlayerLatency(LatencySession, 1234, stamp, rows, Secret);
        var payload = Encode(Row("player-000002", 20000), Row(LatencyId, 0, stamp - 14999));
        OrderedAndSigned(payload, new[] { "protocol", "sessionId", "processId", "writtenAtUnixMs", "samplesJsonB64", "hmac" });
        Check(Value(payload, "protocol") == "DYSON_CONTROL_PLAYER_LATENCY_V1" &&
              Decode(Value(payload, "samplesJsonB64")) ==
              "[{\"sessionPlayerId\":\"player-000001\",\"latencyMs\":0,\"measuredAtUnixMs\":1792039987001}," +
              "{\"sessionPlayerId\":\"player-000002\",\"latencyMs\":20000,\"measuredAtUnixMs\":1792040002000}]",
            "latency rows have only the canonical sorted fields, including genuine zero");
        Check(Decode(Value(Encode(), "samplesJsonB64")) == "[]", "empty latency frame has no sentinel values");
        var full = Enumerable.Range(1, 64).Select(i => Row("player-" + i.ToString("D12"), 20000)).ToArray();
        Check(Encoding.UTF8.GetByteCount(Encode(full)) <= 16384, "maximum latency snapshot fits the sidecar");
        void Rejected(params BridgeLatencySample[] rows)
        {
            var failed = false;
            try { Encode(rows); } catch (InvalidOperationException) { failed = true; }
            Check(failed, "invalid latency rows must never be signed");
        }
        Rejected(Row(LatencyId, -1));
        Rejected(Row(LatencyId, 20001));
        Rejected(Row(LatencyId, 1, stamp + 1));
        Rejected(Row(LatencyId, 1, stamp - 15000));
        Rejected(Row(LatencyId, 1), Row(LatencyId, 2));
        Rejected(Row(LatencyId + "\n", 1));
        Rejected(full.Append(Row(LatencyId, 5)).ToArray());
        WithLatencyStore(ProbeLifecycle);
        WithLatencyStore(ProbeCapacity);
        WithLatencyStore(RosterIsolation);
    }

    private static void WithLatencyStore(Action<BridgeFileStore, string> test)
    {
        var fixture = Directory.CreateTempSubdirectory("dyson-latency-");
        var secret = Path.Combine(fixture.FullName, "secret");
        var root = Path.Combine(fixture.FullName, "control");
        try
        {
            File.WriteAllText(secret, Secret, new UTF8Encoding(false));
            test(new BridgeFileStore(root, secret), root);
        }
        finally
        {
            if (fixture.Parent.FullName != Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath())))
                throw new InvalidOperationException("Unsafe latency fixture path.");
            fixture.Delete(true);
        }
    }

    private static string WaitForFrame(string root, long at)
    {
        var timer = Stopwatch.StartNew();
        while (timer.ElapsedMilliseconds < 4000)
        {
            try
            {
                using var stream = new FileStream(Path.Combine(root, "player-latency"), FileMode.Open, FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete);
                using var reader = new StreamReader(stream, Encoding.UTF8);
                var text = reader.ReadToEnd();
                if (Value(text, "writtenAtUnixMs") == at.ToString()) return text;
            }
            catch (IOException) { }
            Thread.Sleep(5);
        }
        throw new InvalidOperationException("Timed out waiting for an atomic latency frame.");
    }

    private static NebulaConnection Connection(Func<bool> ping) =>
        new NebulaConnection { peerSocket = new WebSocket { OnPing = ping } };

    private static void ProbeLifecycle(BridgeFileStore store, string root)
    {
        using var latency = new PlayerLatencyPublisher(store, 1234);
        var calls = 0;
        var entered = new ManualResetEventSlim();
        var allow = new ManualResetEventSlim();
        var oldReturned = new ManualResetEventSlim();
        var gameThread = Environment.CurrentManagedThreadId;
        var independent = false;
        var original = Connection(() =>
        {
            var attempt = Interlocked.Increment(ref calls);
            independent = Environment.CurrentManagedThreadId != gameThread && !Thread.CurrentThread.IsThreadPoolThread;
            entered.Set();
            if (!allow.Wait(5000)) return false;
            if (attempt == 2) throw new IOException("synthetic transport failure");
            if (attempt == 4) oldReturned.Set();
            return true;
        });
        var connected = new Dictionary<string, NebulaConnection> { [LatencyId] = original };
        var start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string Read(long at, string session = LatencySession)
        {
            latency.Publish(session, at, connected);
            var frame = WaitForFrame(root, at);
            return Decode(Value(frame, "samplesJsonB64"));
        }
        // Poll the real workers with a controlled roster timestamp, without sleeping
        // for a real socket timeout or creating additional in-flight probes.
        string Until(long at, bool populated)
        {
            string json = null;
            Check(SpinWait.SpinUntil(() => ((json = Read(at++)) != "[]") == populated, 3000),
                "latency sample reaches the expected state");
            return json;
        }
        try
        {
            Check(Read(start) == "[]" && entered.Wait(3000) && independent,
                "a blocked ping neither blocks the game thread nor borrows a thread-pool worker");
            Thread.Sleep(20);
            allow.Set();
            var json = Until(start + 1000, true);
            using var sample = JsonDocument.Parse(json);
            var row = sample.RootElement[0];
            Check(row.GetProperty("latencyMs").GetInt32() >= 15 &&
                  row.GetProperty("measuredAtUnixMs").GetInt64() >= start, "round trip is timed through the reply");
            Check(Read(start + 3999) != "[]" && calls == 1, "regular roster writes reuse a fresh sample");
            entered.Reset();
            Read(start + 4000);
            Check(entered.Wait(3000), "the next ping starts at the sampling interval");
            Until(start + 4100, false);
            Check(calls == 2, "transport exception clears the old sample without an immediate retry loop");
            Until(start + 9000, true);
            entered.Reset();
            allow.Reset();
            Read(start + 14000);
            Check(entered.Wait(3000) && calls == 4, "next measurement can remain in flight");
            Check(Read(start + 18000) == "[]" && calls == 4,
                "a stalled connection expires at 15s without overlapping pings");
            var replacement = Connection(() => false);
            connected[LatencyId] = replacement;
            Check(Read(start + 18100) == "[]", "reusing an id with a different socket drops previous results");
            allow.Set();
            Check(oldReturned.Wait(3000), "late probe can finish after a reconnect");
            Check(Read(start + 18200) == "[]", "late pong cannot populate the replacement connection");
            connected[LatencyId] = Connection(() => true);
            Until(start + 10000, true);
            Check(Read(start + 10100, "11111111-2222-4333-8444-555555555555") == "[]",
                "a new session never inherits a previous measurement");
            connected[LatencyId].peerSocket.ReadyState = WebSocketState.Closed;
            Check(Read(start + 10200) == "[]", "closed sockets are excluded from the roster");
        }
        finally { allow.Set(); }
    }

    private static void ProbeCapacity(BridgeFileStore store, string root)
    {
        var release = new ManualResetEventSlim();
        using var latency = new PlayerLatencyPublisher(store, 1234);
        var counts = new int[12];
        var peers = Enumerable.Range(0, counts.Length).ToDictionary(i => "player-" + (i + 1).ToString("D6"),
            i => Connection(() => { Interlocked.Increment(ref counts[i]); return release.Wait(5000); }));
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        try
        {
            latency.Publish(LatencySession, now, peers);
            Check(SpinWait.SpinUntil(() => counts.Sum() == PlayerLatencyPublisher.MaximumWorkers, 3000),
                "worker limit is enforced on blocked connections");
            for (var i = 1; i <= 12; i++) latency.Publish(LatencySession, now + i * 2000, peers);
            var frame = WaitForFrame(root, now + 24000);
            Check(counts.Sum() == PlayerLatencyPublisher.MaximumWorkers && counts.Max() == 1 &&
                Decode(Value(frame, "samplesJsonB64")) == "[]", "no unbounded task backlog or overlapping pings");
            var timer = Stopwatch.StartNew();
            latency.Dispose();
            Check(timer.ElapsedMilliseconds < 1000, "disposing does not wait for a slow socket");
        }
        finally { release.Set(); }
    }

    private static void RosterIsolation(BridgeFileStore store, string root)
    {
        NebulaModAPI.MultiplayerSession = new FixtureSession();
        var server = (IServer)NebulaModAPI.MultiplayerSession.Network;
        var player = new FixturePlayer();
        var attempts = 0;
        var peer = Connection(() => { Interlocked.Increment(ref attempts); return true; });
        server.Players.Connected.Add(peer, player);
        using var publisher = new PlayerRosterPublisher(store, 1234, () => true);
        try
        {
            var path = Path.Combine(root, "player-latency");
            Directory.CreateDirectory(path); // A directory cannot be replaced by the sidecar file.
            NebulaModAPI.OnMultiplayerGameStarted();
            NebulaModAPI.OnPlayerJoinedGame(player.Data);
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            publisher.Tick(now);
            Check(SpinWait.SpinUntil(() => attempts == 1, 3000), "real roster hands off an eligible connection");
            publisher.Tick(now + 2000);
            string Field(string name, string key) => Value(File.ReadAllText(Path.Combine(root, name)), key);
            Check(Field("players", "playerCount") == "1" && Field("player-actions", "state") == "available" &&
                  Field("player-events", "eventCount") == "1" &&
                  publisher.TryResolveKickTarget(publisher.SessionId, LatencyId, out var target, out _) &&
                  ReferenceEquals(target.Connection, peer), "failed telemetry write leaves roster, events and actions intact");
            Directory.Delete(path, false);
            publisher.Tick(now + 4000);
            var frame = WaitForFrame(root, now + 4000);
            Check(Value(frame, "sessionId") == publisher.SessionId && Value(frame, "processId") == "1234" &&
                  Decode(Value(frame, "samplesJsonB64")).Contains(LatencyId), "next sidecar write recovers with the correct session");
            NebulaModAPI.OnPlayerLeftGame(player.Data);
            server.Players.Connected.Clear();
            publisher.Tick(now + 4010);
            Check(Decode(Value(WaitForFrame(root, now + 4010), "samplesJsonB64")) == "[]" &&
                  Field("players", "playerCount") == "0", "leaving removes the sample on the next roster publication");
            NebulaModAPI.OnMultiplayerGameEnded();
        }
        finally { NebulaModAPI.MultiplayerSession = null; }
    }
}
