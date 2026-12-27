import { useCallback, useEffect, useRef, useState } from 'react'
import {
  expectedGame,
  type Action,
  type Job,
  type Reply,
  type SecurityChange,
  type SecuritySetup,
  type Session,
  type Snapshot
} from '../../shared/contracts.js'

let csrf = ''
let rotating = ''
function expire(ticket: string, code: string) {
  // Polls and uploads sent before a session rotation can finish after it.
  if (!ticket || ticket !== csrf || ticket === rotating || (code !== 'LOGIN' && code !== 'CSRF')) return
  csrf = ''
  window.dispatchEvent(new Event('expired'))
}
export class ApiIssue extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const ticket = csrf
  const res = await fetch('/api/' + path, {
    ...options,
    credentials: 'same-origin',
    headers: { 'x-dyson': 'console', 'x-csrf': ticket, ...options.headers }
  })
  let envelope: Reply<T>
  try {
    envelope = await res.json()
  } catch {
    throw new ApiIssue('FORMAT', '未收到面板响应，请检查服务是否在线。')
  }
  if ('error' in envelope) {
    expire(ticket, envelope.error.code)
    throw new ApiIssue(envelope.error.code, envelope.error.message)
  }
  return envelope.data
}
const post = <T>(path: string, value: unknown, options?: RequestInit) =>
  request<T>(path, {
    ...options,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value)
  })
export function issue(e: unknown) {
  return e instanceof ApiIssue ? e.message : '无法连接到面板，请检查网络后刷新。'
}
function adopt(result: Session) {
  csrf = result.csrf ?? ''
  return result
}
export async function session() {
  const state = adopt(await request('session'))
  if (!state.authenticated && state.mode === 'demo' && !sessionStorage.getItem('dyson.signedOut'))
    return login({ password: '' })
  return state
}
type Credentials =
  | { username: string; password: string }
  | { challenge: string; code: string }
  | { password: '' }
export async function login(credentials: Credentials) {
  const result = adopt(await post('session', credentials))
  if (result.authenticated) sessionStorage.removeItem('dyson.signedOut')
  return result
}
export async function logout() {
  const result = adopt(await request('session', { method: 'DELETE' }))
  sessionStorage.setItem('dyson.signedOut', '1')
  return result
}
export const beginSetup = (password: string) => post<SecuritySetup>('security/setup', { password })
export const cancelSetup = (id: string) =>
  post<{ cancelled: true }>('security/cancel', { id }, { keepalive: true })
export async function changeSecurity(
  ...args:
    | ['confirm', { id: string; code: string }]
    | ['disable' | 'recovery', { password: string; code: string }]
) {
  const [action, proof] = args
  const ticket = csrf
  rotating = ticket
  try {
    const result = await post<SecurityChange>('security/' + action, proof)
    if (ticket === csrf) adopt(result.session)
    return result
  } catch (error) {
    if (rotating === ticket) rotating = ''
    if (error instanceof ApiIssue) expire(ticket, error.code)
    throw error
  } finally {
    if (rotating === ticket) rotating = ''
  }
}
export async function exportLanPack(base: number, revision: number, signal: AbortSignal) {
  const ticket = csrf
  const res = await fetch('/api/clients/lan',{
    credentials:'same-origin',cache:'no-store',redirect:'error',method:'POST',signal,
    headers:{'x-dyson':'console','x-csrf':ticket,'Content-Type':'application/json'},
    body: JSON.stringify({confirmed:true,base,revision})
  })
  if (!res.ok) {
    const { error } = await res.json().catch(()=>({}))
    if (error?.code) expire(ticket,error.code)
    throw new ApiIssue('LAN',error?.message ?? '局域网包生成失败，请检查服务器状态。')
  }
  const hash = res.headers.get('X-Content-SHA256')
  const count = Number(res.headers.get('X-Mod-Count'))
  const length = Number(res.headers.get('Content-Length'))
  if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(count) || count < 1 ||
      !Number.isSafeInteger(length) || length < 1 || length > 192 * 1024 ** 2)
    throw new ApiIssue('LAN','局域网包信息不完整，请重试。')
  const bytes = await res.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256',bytes)
  const actual = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  signal.throwIfAborted()
  if (ticket !== csrf || bytes.byteLength !== length || actual !== hash)
    throw new ApiIssue('LAN','会话已变化或文件校验失败，请刷新后重试。')
  const href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
  const a = document.createElement('a')
  a.href = href
  a.download = 'world.zglan'
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(()=>URL.revokeObjectURL(href),30000)
  return {hash,count}
}
export async function submit(action: Action, id: string, host: Snapshot['host']) {
  return post<Job>('actions', { id, action, confirmed: true, expected: expectedGame(action, host) })
}
export function importBackup(file: File, id: string, onProgress: (percent: number) => void) {
  return new Promise<Job>((resolve, reject) => {
    const ticket = csrf
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/import')
    for (const [k, v] of Object.entries({
      'x-request-id': id,
      'x-dyson': 'console',
      'x-csrf': ticket,
      'Content-Type': 'application/zip'
    }))
      xhr.setRequestHeader(k, v)
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress(Math.round((100 * e.loaded) / e.total))
    }
    xhr.onerror = () => reject(new ApiIssue('UPLOAD', '上传中断，请在活动记录中核对结果。'))
    xhr.onload = () => {
      try {
        const result = JSON.parse(xhr.responseText) as Reply<Job>
        if ('data' in result) resolve(result.data)
        else {
          expire(ticket, result.error.code)
          reject(new ApiIssue(result.error.code, result.error.message))
        }
      } catch {
        reject(new ApiIssue('UPLOAD', '上传未返回有效结果，请检查代理上传限制。'))
      }
    }
    xhr.send(file)
  })
}
export function useData<T>(url: string | null, revision = 0, tick = 0) {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string; loading: boolean }>({
    url: null,
    loading: true
  })
  const [retry, setRetry] = useState(0)
  const refetch = useCallback(() => setRetry(n => n + 1), [])
  const refresh = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!url) return
    // A URL change, explicit retry or completed job invalidates the old read.
    // A periodic tick only schedules one follow-up, even on slow connections.
    let active: AbortController | undefined
    let disposed = false,
      queued = false
    const read = async () => {
      if (active) {
        queued = true
        return
      }
      active = new AbortController()
      const controller = active
      const timer = setTimeout(() => controller.abort(), 45_000)
      const trailing = queued
      setState(prev =>
        prev.url === url
          ? { url, data: prev.data, error: trailing ? prev.error : undefined, loading: true }
          : { url, loading: true }
      )
      queued = false
      try {
        const data = await request<T>(url, { signal: controller.signal })
        if (!disposed) setState({ url, data, loading: false })
      } catch (e) {
        if (!disposed)
          setState({
            url,
            error: controller.signal.aborted ? '读取超时，请重试。' : issue(e),
            loading: false
          })
      } finally {
        clearTimeout(timer)
        active = undefined
        if (queued && !disposed) void read()
      }
    }
    refresh.current = read
    return () => {
      disposed = true
      refresh.current = null
      active?.abort()
    }
  }, [url, retry, revision])
  useEffect(() => {
    refresh.current?.()
  }, [url, retry, revision, tick])
  return {
    data: state.url === url ? state.data : undefined,
    error: state.url === url ? state.error : undefined,
    loading: !!url && (state.url !== url || state.loading),
    refetch
  }
}
export function randomId() {
  return crypto.randomUUID()
}
