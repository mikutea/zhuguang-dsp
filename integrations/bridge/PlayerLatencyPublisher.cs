using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using NebulaModel.Networking;
using WebSocketSharp;

namespace DysonControl.Bridge
{
    // All Unity and Nebula roster access stays on the game thread. Ping() can wait
    // for Nebula's full socket timeout, so it must never occupy a game or pool thread.
    internal sealed class PlayerLatencyPublisher : IDisposable
    {
        internal const int MaximumWorkers = 4;
        private const int IntervalMs = 4000;
        private readonly object gate = new object();
        private readonly BridgeFileStore store;
        private readonly int processId;
        private readonly HashSet<WebSocket> inFlight = new HashSet<WebSocket>();
        private Dictionary<string, Peer> peers = new Dictionary<string, Peer>(StringComparer.Ordinal);
        private string sessionId;
        private long rosterAt;
        private long rosterTicks;
        private int workers;
        private bool writing;
        private bool disposed;
        private Frame pending;

        internal PlayerLatencyPublisher(BridgeFileStore store, int processId)
        {
            this.store = store;
            this.processId = processId;
        }

        internal void Publish(string session, long nowUnixMs, IReadOnlyDictionary<string, NebulaConnection> connected)
        {
            lock (gate)
            {
                if (disposed) return;
                var next = new Dictionary<string, Peer>(StringComparer.Ordinal);
                var samples = new List<BridgeLatencySample>();
                foreach (var pair in connected)
                {
                    var socket = pair.Value.peerSocket;
                    if (socket == null || socket.ReadyState != WebSocketState.Open) continue;
                    if (session != sessionId || !peers.TryGetValue(pair.Key, out var peer) || !ReferenceEquals(peer.Socket, socket))
                        peer = new Peer { Id = pair.Key, Socket = socket };
                    next.Add(pair.Key, peer);
                    var sample = peer.Sample;
                    if (sample == null) continue;
                    var age = nowUnixMs - sample.MeasuredAtUnixMs;
                    if (age >= BridgeProtocol.LatencyExpiryMs) peer.Sample = null;
                    else if (age >= 0) samples.Add(sample);
                }

                // Removed or replaced peers lose their sample, even if an old Ping
                // returns after the same player number is used in another session.
                peers = next;
                sessionId = session;
                rosterAt = nowUnixMs;
                rosterTicks = Stopwatch.GetTimestamp();
                pending = new Frame { Session = session, WrittenAt = nowUnixMs, Samples = samples };
                if (!writing)
                {
                    Start(WriteFrames);
                    writing = true;
                }
                while (workers < Math.Min(MaximumWorkers, peers.Count))
                {
                    Start(Probe);
                    workers++;
                }
                Monitor.PulseAll(gate);
            }
        }

        private static void Start(ThreadStart run) => new Thread(run) { IsBackground = true }.Start();

        // The roster itself is the only work list. Prefer the longest overdue peer.
        // Never start more work on a stale roster if Unity stops publishing.
        private Peer TakeDue()
        {
            if (Stopwatch.GetTimestamp() - rosterTicks > Stopwatch.Frequency * 3) return null;
            Peer selected = null;
            foreach (var peer in peers.Values)
                if (peer.NextAt <= rosterAt && !inFlight.Contains(peer.Socket) &&
                    (selected == null || peer.NextAt < selected.NextAt))
                    selected = peer;
            if (selected != null)
            {
                inFlight.Add(selected.Socket);
                selected.NextAt = rosterAt + IntervalMs;
            }
            return selected;
        }

        private void Probe()
        {
            while (true)
            {
                Peer peer = null;
                lock (gate)
                {
                    while (!disposed && (peer = TakeDue()) == null) Monitor.Wait(gate);
                    if (disposed) return;
                }
                BridgeLatencySample result = null;
                try
                {
                    // Use only the connection's existing WebSocket control frame.
                    // Do not change WaitTime, send game packets, or close a slow peer.
                    var timer = Stopwatch.StartNew();
                    var success = peer.Socket.Ping();
                    timer.Stop();
                    if (success && timer.ElapsedMilliseconds <= BridgeProtocol.MaximumLatencyMs &&
                        peer.Socket.ReadyState == WebSocketState.Open)
                        result = new BridgeLatencySample
                        {
                            SessionPlayerId = peer.Id,
                            LatencyMs = (int)timer.ElapsedMilliseconds,
                            MeasuredAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                        };
                }
                catch { /* A disconnect or a failed probe yields no measurement. */ }
                lock (gate)
                {
                    inFlight.Remove(peer.Socket);
                    peer.Sample = result;
                    if (result == null) peer.NextAt = rosterAt + IntervalMs;
                }
            }
        }

        private void WriteFrames()
        {
            while (true)
            {
                Frame frame;
                lock (gate)
                {
                    while (!disposed && pending == null) Monitor.Wait(gate);
                    if (disposed) return;
                    frame = pending;
                    pending = null;
                }
                try
                {
                    store.WritePlayerLatency(BridgeProtocol.SerializePlayerLatency(frame.Session, processId,
                        frame.WrittenAt, frame.Samples, store.Secret));
                }
                catch { /* Replace only the latest frame on the next tick. Old samples expire. */ }
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                disposed = true;
                peers.Clear();
                pending = null;
                Monitor.PulseAll(gate);
            }
        }

        private sealed class Peer
        {
            internal string Id;
            internal WebSocket Socket;
            internal long NextAt;
            internal BridgeLatencySample Sample;
        }

        private sealed class Frame
        {
            internal string Session;
            internal long WrittenAt;
            internal List<BridgeLatencySample> Samples;
        }
    }
}
