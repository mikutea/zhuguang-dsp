// Test driver for the reviewed, standalone reference protocol classes.
// It has no game, BepInEx, Unity, Windows task or process dependencies.
using System;
using System.IO;
using System.Globalization;
using System.Threading;
using DysonControl.Bridge;

internal static class Peer
{
    private const int Pid = 61429;
    private const string Session = "7c9cdd9f-8bb7-412c-933b-01ee113a89f2";
    private const string Target = "player-000007";
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    private static void Check(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }

    public static void Main(string[] args)
    {
        // Only work in a new directory created by verify.ts for this invocation.
        var root = new DirectoryInfo(Environment.CurrentDirectory);
        string marker = Environment.GetEnvironmentVariable("DYSON_PEER_MARKER");
        Check(root.Name.StartsWith("dyson-protocol-", StringComparison.Ordinal) &&
            root.Parent.FullName == new DirectoryInfo(Path.GetTempPath()).FullName.TrimEnd(Path.DirectorySeparatorChar) &&
            !string.IsNullOrEmpty(marker) && File.ReadAllText(".fixture") == marker, "Not the fixture directory");

        var store = new BridgeFileStore(Path.GetFullPath("bridge"), Path.GetFullPath("fixture.key"));
        string mode = args[0];
        if (mode.StartsWith("publish-"))
        {
            Publish(store, mode, long.Parse(args[1], CultureInfo.InvariantCulture));
            return;
        }
        bool kick = mode.StartsWith("kick");
        BridgeClaim claim = null;
        for (int i = 0; i < 300 && claim == null; i++)
        {
            claim = kick ? store.TryClaimNextPlayerAction() : store.TryClaimNext();
            if (claim == null) Thread.Sleep(15);
        }
        Check(claim != null && claim.Recovered == (mode == "recover-stop"), "Unexpected claim state");
        if (kick)
        {
            Check(store.TryReadPlayerActionRequest(claim, out var request, out string reason), reason);
            Check(request.Action == "kick-player" && request.SessionId == Session && request.SessionPlayerId == Target &&
                request.ExpiresAtUnixMs - request.CreatedAtUnixMs == 45000 &&
                !store.PlayerActionAlreadyHandled(request.RequestId), "Invalid player request");
            bool ok = mode == "kick";
            store.WritePlayerActionReceipt(request.RequestId, BridgeProtocol.SerializePlayerActionReceipt(new BridgePlayerActionReceipt {
                RequestId = request.RequestId, Action = request.Action, SessionId = request.SessionId,
                SessionPlayerId = request.SessionPlayerId, StartedAtUnixMs = Now, FinishedAtUnixMs = Now,
                State = ok ? "succeeded" : "failed", ErrorCode = ok ? "NONE" : "KICK_TIMEOUT"
            }, store.Secret));
        }
        else
        {
            Check(store.TryReadRequest(claim, out var request, out string reason), reason);
            bool save = mode.StartsWith("save");
            Check(request.Action == (save ? "save" : "stop") && !store.AlreadyHandled(request.RequestId) &&
                request.ExpiresAtUnixMs - request.CreatedAtUnixMs == (save ? 45000 : 15000), "Invalid action request");
            if (mode == "omit-stop") return; // Deliberately leave one claim in processing.
            if (save) Save(store, request, mode);
            else
            {
                bool ok = !claim.Recovered;
                store.WriteReceipt(request.RequestId, BridgeProtocol.SerializeActionReceipt(new BridgeActionReceipt {
                    RequestId = request.RequestId, Action = request.Action, StartedAtUnixMs = Now, FinishedAtUnixMs = Now,
                    State = ok ? "succeeded" : "failed", ErrorCode = ok ? "NONE" : "INTERRUPTED_UNCERTAIN"
                }, store.Secret));
            }
        }
        store.Complete(claim);
    }

    private static void Publish(BridgeFileStore store, string mode, long started)
    {
        var now = Now;
        string secret = store.Secret;
        store.WriteHeartbeat(BridgeProtocol.SerializeHeartbeat("fixture", Pid, started,
            mode == "publish-stale" ? now - 15000 : now, "ready", secret));
        var player = new BridgePlayer {
            SessionPlayerId = Target, DisplayName = "星海 \"A\" \\ 星", JoinedAtUnixMs = now - 1000, Location = "planet:204"
        };
        store.WritePlayers(BridgeProtocol.SerializePlayers(new BridgePlayerSnapshot {
            SessionId = Session, Sequence = 32, State = "active", WrittenAtUnixMs = now,
            Truncated = mode == "publish-truncated",
            Players = new[] {
                new BridgePlayer { SessionPlayerId = "player-000012", DisplayName = "Nova", JoinedAtUnixMs = now, Location = "deep-space" },
                player
            }
        }, secret));
        store.WritePlayerEvents(BridgeProtocol.SerializePlayerEvents(new BridgePlayerEventSnapshot {
            SessionId = Session, ProcessId = Pid, WrittenAtUnixMs = now,
            Events = new[] { new BridgePlayerEvent {
                Sequence = 87, Type = "firstObserved", DisplayName = player.DisplayName,
                SessionPlayerId = Target, ObservedAtUnixMs = player.JoinedAtUnixMs
            } }
        }, secret));
        store.WritePlayerActions(BridgeProtocol.SerializePlayerActions(new BridgePlayerActions {
            SessionId = Session, ProcessId = Pid, WrittenAtUnixMs = now, State = "available"
        }, secret));
        store.WriteMetrics(BridgeProtocol.SerializeMetrics(new BridgeMetrics {
            SessionId = Guid.NewGuid().ToString("D"), ProcessId = Pid, WrittenAtUnixMs = now, State = "active",
            Ups = 59.931, Tps = 59.66, GameTick = 36000000
        }, secret));
        store.WriteVersions(BridgeProtocol.SerializeVersions(new BridgeVersions {
            ProcessId = Pid, WrittenAtUnixMs = now, Game = "fixture-1", Nebula = "fixture-2",
            BepInEx = "fixture-3", Bridge = "fixture"
        }, secret));
    }

    private static string Member(string ext) => Path.Combine("world", "_lastexit_." + ext);

    private static BridgeFileEvidence ReadMember(string ext, BridgeFileEvidence prior)
    {
        var file = new FileInfo(Member(ext));
        var value = new BridgeFileEvidence();
        if (file.Exists) { value.Bytes = file.Length; value.Ticks = file.LastWriteTimeUtc.Ticks; }
        value.Changed = prior != null && (prior.Bytes != value.Bytes || prior.Ticks != value.Ticks);
        return value;
    }

    private static BridgeSaveObservation Observe(long counter, BridgeSaveObservation before = null) =>
        new BridgeSaveObservation {
            SaveTime = counter, Dsv = ReadMember("dsv", before?.Dsv), Server = ReadMember("server", before?.Server),
            Moddsv = ReadMember("moddsv", before?.Moddsv)
        };

    private static void Save(BridgeFileStore store, BridgeRequest request, string mode)
    {
        var before = Observe(DateTime.UtcNow.Ticks);
        var tracker = new SaveStabilityTracker(before);
        File.AppendAllText(Member("dsv"), request.RequestId);
        File.AppendAllText(Member("server"), "fixture-" + request.RequestId);
        if (mode == "save-triple") File.AppendAllText(Member("moddsv"), "optional-" + request.RequestId);
        // The clock is simulated. File lengths and 100 ns UTC ticks come from the file system.
        var after = Observe(before.SaveTime + 1, before);
        Check(!tracker.Observe(after, 0, 750, out _), "Premature stability");
        Check(!tracker.Observe(Observe(after.SaveTime, before), 375, 750, out _), "Premature stability");
        bool ok = tracker.Observe(Observe(after.SaveTime, before), 750, 750, out var stable);
        Check(ok == (mode != "save-partial"), "Unexpected save stability result");
        var evidence = ok ? stable : after;
        store.WriteReceipt(request.RequestId, BridgeProtocol.SerializeSaveReceipt(new BridgeSaveReceipt {
            RequestId = request.RequestId, State = ok ? "succeeded" : "failed",
            StartedAtUnixMs = request.CreatedAtUnixMs - 20, FinishedAtUnixMs = Now, SaveName = "_lastexit_",
            SaveTimeBefore = before.SaveTime, SaveTimeAfter = after.SaveTime,
            Dsv = evidence.Dsv, Server = evidence.Server, Moddsv = evidence.Moddsv,
            ErrorCode = ok ? "NONE" : tracker.ExplainFailure(after)
        }, store.Secret));
    }
}
