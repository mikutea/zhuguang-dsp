import { useCallback, useEffect, useRef, useState } from 'react'

export type Phase =
  | 'setup'
  | 'updating'
  | 'checking'
  | 'syncing'
  | 'consent'
  | 'nickname'
  | 'updateChoice'
  | 'ready'
  | 'countdown'
  | 'launching'
  | 'running'
  | 'error'
  | 'rollingBack'
  | 'rolledBack'

export type LauncherState = {
  type: 'state'
  site: string
  phase: Phase
  deviceBound?: boolean
  needsInvite?: boolean
  retry?: 'sync' | 'launch' | null
  inspecting?: boolean
  preflight?: {
    server: string
    rows: { title: string; status: string; hint: string; level: 'ok' | 'notice' | 'error' }[]
    summary: string
  } | null
  bound: boolean
  installation?: { kind: 'ready' | 'missing' | 'busy' | 'conflict' | 'unavailable'; summary: string; managed: boolean }
  profile: string
  nickname?: string
  launchAfterNickname?: boolean
  nicknameError?: string
  availableVersion?: string
  updateChannel?: 'follow' | 'stable' | 'beta'
  hostChannel?: 'stable' | 'beta' | ''
  autoLaunch: boolean
  autoUpdate: boolean
  hasProfile: boolean
  canRollback: boolean
  seconds: number
  message: string
  completed: number
  total: number
  changed: number
  game: string
  mods: { id: string; version: string; changed: boolean }[]
  version: string
}

export type Command =
  | { action: 'editNickname' }
  | { action: 'acceptUpdate' | 'skipUpdate' }
  | { action: 'saveNickname'; nickname: string }
  | { action: 'preflight' | 'closePreflight' }
  | { action: 'ready' | 'rescan' | 'browse' | 'sync' | 'launch' | 'installLaunch' | 'cancel' | 'removeBootstrap' | 'rollback' | 'openFolder' | 'checkUpdate' | 'forget' | 'pause' | 'resume' }
  | { action: 'setup'; invite: string; autoLaunch: boolean; importProfile: boolean }
  | { action: 'updatePreference'; autoUpdate: boolean }
  | { action: 'updateChannel'; updateChannel: 'follow' | 'stable' | 'beta' }
  | { action: 'settings'; autoLaunch: boolean }

export type Send = (message: Command) => boolean

type WebView = EventTarget & { postMessage: (message: Command) => void }

function webview() {
  return (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview
}

// Only the native host starts work, owns the countdown and reports progress.
// A slow startup can be retried without replaying a previous user command.
export function useLauncher() {
  const [state, setState] = useState<LauncherState>()
  const [disconnected, setDisconnected] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = useRef(false)

  const send: Send = useCallback(message => {
    try {
      const host = webview()
      if (!host) throw new Error()
      const exclusive = ['setup', 'sync', 'launch', 'installLaunch', 'editNickname', 'saveNickname', 'acceptUpdate', 'skipUpdate', 'removeBootstrap', 'rollback', 'forget', 'cancel', 'checkUpdate', 'preflight', 'closePreflight'].includes(message.action)
      if (exclusive && pending.current) return false
      if (exclusive) pending.current = true
      host.postMessage(message)
      return true
    } catch {
      pending.current = false
      setDisconnected(true)
      return false
    }
  }, [])

  useEffect(() => {
    const host = webview()
    const timeout = window.setTimeout(() => setDisconnected(true), 10000)
    const receive = (event: Event) => {
      const next = (event as MessageEvent<LauncherState>).data
      if (next?.type !== 'state' || !Array.isArray(next.mods)) return
      window.clearTimeout(timeout)
      pending.current = false
      setDisconnected(false)
      setState(next)
    }
    host?.addEventListener('message', receive)
    send({ action: 'ready' })
    return () => {
      window.clearTimeout(timeout)
      host?.removeEventListener('message', receive)
    }
  }, [attempt, send])

  return {
    state,
    send,
    disconnected,
    reconnect() {
      setDisconnected(false)
      setState(undefined)
      setAttempt(current => current + 1)
    }
  }
}
