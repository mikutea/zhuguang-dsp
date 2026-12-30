export type HostOptions =
  | { mode: 'demo'; saveDirectory: string }
  | {
      mode: 'windows'
      root: string
      saveDirectory: string
      logFile: string
      bridgeDirectory: string
      bridgeSecretFile: string
      startTaskName: string
    }

export interface HostPlayer {
  id: string
  name: string
  connectedAt: string
  planet: string | null
}

/** Successful measurements only. Age is relative to the server clock at read time. */
export interface PlayerLatency {
  samples: { id: HostPlayer['id']; latencyMs: number; ageMs: number }[]
}

export interface HostPlayerEvent {
  sessionId: string
  sequence: number
  type: 'join' | 'leave' | 'firstObserved'
  playerId: string
  name: string
  occurredAt: string
}

export interface HostMetrics {
  cpuPercent: number | null
  memoryBytes: number | null
  totalMemoryBytes: number | null
  diskFreeBytes: number | null
  networkReceiveBytesPerSecond: number | null
  networkSendBytesPerSecond: number | null
  ups: number | null
  tps: number | null
}

export interface HostSample {
  source: HostOptions['mode']
  sampledAt: string
  state: 'running' | 'stopped' | 'unknown'
  pid: number | null
  bridgeReady: boolean
  uptimeSeconds: number | null
  currentSave: string | null
  lastSavedAt: string | null
  playerCount: number | null
  /** null means no trusted roster. An empty array is a verified absence of players. */
  players: HostPlayer[] | null
  /** A bounded signed event tail. Deduplicate on (sessionId, sequence). */
  events: HostPlayerEvent[] | null
  versions: { game: string | null; nebula: string | null; bepinex: string | null; bridge: string | null }
  metrics: HostMetrics
  capabilities: { start: boolean; save: boolean; stop: boolean; playerActions: boolean }
}

export interface HostLog {
  time: string | null
  level: 'info' | 'warning' | 'error'
  message: string
}

export interface HostSave {
  saveName: string
  savedAt: string
  members: string[]
}

/** Internal evidence only. No log content or player identifiers are sent to the browser. */
export interface PauseEvidence {
  pid: number
  fingerprint: string
  rosterAt: number
  metricsAt: number
}

export interface Host {
  /** Read-only corroboration of an empty, automatically paused world, if supported. */
  pauseEvidence?(since: number, after: number | null, signal?: AbortSignal): Promise<PauseEvidence | null>
  sample(signal?: AbortSignal): Promise<HostSample>
  logs(): Promise<HostLog[]>
  /** Read-only preflight before stopping an instance that must come back. */
  assertRestartable?(signal?: AbortSignal): Promise<void>
  start(signal?: AbortSignal): Promise<void>
  save(signal?: AbortSignal): Promise<HostSave>
  /** The caller must save and protect the save set before requesting a graceful exit. */
  stop(signal?: AbortSignal): Promise<void>
  kick(playerId: string, signal?: AbortSignal): Promise<void>
}
