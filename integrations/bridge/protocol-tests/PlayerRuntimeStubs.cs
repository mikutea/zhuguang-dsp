// Only game inputs and the transport are simulated. The roster, latency workers,
// signed wire format and atomic store in these tests are the production code.
using System;
using System.Collections.Generic;
using NebulaAPI.GameState;

namespace WebSocketSharp
{
    internal enum WebSocketState { Open, Closed }
    internal sealed class WebSocket
    {
        internal WebSocketState ReadyState = WebSocketState.Open;
        internal Func<bool> OnPing;
        internal bool Ping() => OnPing();
    }
}

namespace NebulaModel.Networking
{
    internal sealed class NebulaConnection
    {
        internal WebSocketSharp.WebSocket peerSocket;
    }
}

namespace NebulaAPI.GameState
{
    internal sealed class IPlayerData
    {
        internal string Username = "Local fixture";
        internal int PlayerId => 1;
        internal int LocalPlanetId => 101;
        internal int LocalStarId => 1;
    }

    internal sealed class FixturePlayer
    {
        internal IPlayerData Data = new IPlayerData();
    }

    internal sealed class FixturePlayers
    {
        internal Dictionary<object, FixturePlayer> Connected = new Dictionary<object, FixturePlayer>();
    }

    internal sealed class IServer
    {
        internal FixturePlayers Players = new FixturePlayers();
    }
}

namespace NebulaAPI
{
    internal sealed class FixtureSession
    {
        internal bool IsDedicated => true;
        internal bool IsServer => true;
        internal bool IsGameLoaded => true;
        internal object Network = new IServer();
    }

    internal static class NebulaModAPI
    {
        internal static FixtureSession MultiplayerSession;
        internal static bool IsMultiplayerActive => MultiplayerSession != null;
        internal static Action OnMultiplayerGameStarted;
        internal static Action OnMultiplayerGameEnded;
        internal static Action<IPlayerData> OnPlayerJoinedGame;
        internal static Action<IPlayerData> OnPlayerLeftGame;
    }
}
