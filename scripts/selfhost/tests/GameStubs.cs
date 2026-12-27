// Compile-only shapes for testing the build pipeline. No game behavior or assets.
// All types are placed in one inert test reference; never distribute the output.
using System;
using System.Collections.Generic;

public static class GameMain {
    public static bool isPaused, isRunning;
    public static long gameTick;
    public static object data;
}
public static class FPSController { public static double currentUPS; }
public static class GameSave {
    public static string LastExit, saveExt;
    public static bool SaveCurrentGame(string name) { throw new NotSupportedException(); }
}
public static class GameConfig {
    public static string gameSaveFolder;
    public static GameVersion gameVersion;
    public class GameVersion { public string ToFullString() { return "fixture"; } }
}
namespace UnityEngine { public static class Application { public static void Quit() { throw new NotSupportedException(); } } }
namespace BepInEx {
    public class BaseUnityPlugin {
        public Configuration.ConfigFile Config;
        public Log Logger;
    }
    public class BepInPlugin : Attribute {
        public BepInPlugin(string id, string title, string version) {}
        public Version Version;
    }
    public class BepInDependency : Attribute {
        public enum DependencyFlags { HardDependency }
        public BepInDependency(string id, DependencyFlags flags) {}
    }
    public class Log {
        public void LogError(string s) {}
        public void LogInfo(string s) {}
        public void LogWarning(string s) {}
    }
    namespace Configuration {
        public class ConfigFile {
            public ConfigEntry<T> Bind<T>(string group, string key, T value, string message) { throw new NotSupportedException(); }
        }
        public class ConfigEntry<T> { public T Value; }
    }
    namespace Bootstrap {
        public class PluginInfo { public BepInPlugin Metadata; }
        public static class Chainloader { public static Dictionary<string, PluginInfo> PluginInfos; }
    }
}
namespace NebulaAPI {
    public static class NebulaModAPI {
        public static bool IsMultiplayerActive;
        public static Session MultiplayerSession;
        public static Action OnMultiplayerGameStarted, OnMultiplayerGameEnded;
        public static Action<GameState.IPlayerData> OnPlayerJoinedGame, OnPlayerLeftGame;
    }
    public class Session {
        public bool IsDedicated, IsServer, IsGameLoaded, CanPause;
        public object Network;
    }
    namespace GameState {
        public interface IPlayerData {
            int LocalPlanetId { get; }
            int LocalStarId { get; }
            int PlayerId { get; }
            string Username { get; }
        }
        public interface IServer { Players Players { get; } }
        public class Players { public Dictionary<object, Player> Connected; }
        public class Player { public IPlayerData Data; }
    }
}
namespace WebSocketSharp {
    public enum WebSocketState { Open }
    public class WebSocket {
        public WebSocketState ReadyState;
        public void CloseAsync(ushort code, string reason) { throw new NotSupportedException(); }
    }
}
namespace NebulaModel.Networking { public class NebulaConnection { public WebSocketSharp.WebSocket peerSocket; } }
namespace NebulaWorld {
    public static class Multiplayer { public static NebulaAPI.Session Session; }
    namespace GameStates { public static class GameStatesManager { public static long LastSaveTime; } }
}
