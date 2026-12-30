import { useEffect, useRef, useState } from 'react'
import { publicLauncherPath, type PublicLauncher } from '../../shared/portal.js'

async function readLauncher(): Promise<PublicLauncher> {
  const response = await fetch(publicLauncherPath, {
    cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(12000)
  })
  if (!response.ok) throw new Error('unavailable')
  const {data} = await response.json()
  if (!data || typeof data.version !== 'string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-beta\.[1-9]\d{0,4})?$/.test(data.version)
    || !Number.isSafeInteger(data.size) || data.size <= 0 || data.size > 192 * 1024 ** 2
    || typeof data.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.sha256)) throw new Error('invalid')
  return data
}

export function useRelease() {
  const [release, set] = useState<PublicLauncher | null>()
  const [busy, working] = useState(false)
  const checking = useRef<Promise<PublicLauncher | null> | null>(null)
  function refresh() {
    if (checking.current) return checking.current
    const request = readLauncher().then(data => { set(data); return data })
      .catch(() => { set(null); return null })
      .finally(() => { checking.current = null })
    checking.current = request
    return request
  }
  useEffect(() => {
    void refresh()
    const check = () => { if (!document.hidden) void refresh() }
    window.addEventListener('pageshow',check)
    document.addEventListener('visibilitychange',check)
    return () => {
      window.removeEventListener('pageshow',check)
      document.removeEventListener('visibilitychange',check)
    }
  },[])
  const [progress, showProgress] = useState<number>()
  const [message, notify] = useState('')
  const pending = useRef<AbortController | null>(null)
  async function download() {
    if (pending.current) {
      pending.current.abort()
      return
    }
    const controller = new AbortController()
    pending.current = controller
    working(true)
    notify('')
    const timeout = window.setTimeout(() => controller.abort('timeout'), 300000)
    try {
      const current = await refresh()
      if (controller.signal.aborted) throw new Error('canceled')
      if (!current) return
      const response = await fetch(publicLauncherPath + '/' + current.sha256, {
        cache:'no-store', credentials:'omit', redirect:'error', signal:controller.signal
      })
      if (response.status === 409) {
        await refresh()
        notify('版本已更新，请重新下载。')
        return
      }
      if (!response.ok || !response.body) throw new Error('failed')
      const reader = response.body.getReader()
      const bytes = new Uint8Array(current.size)
      let used = 0, last = -1
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        if (used + part.value.byteLength > bytes.length) {
          await reader.cancel()
          throw new Error('size')
        }
        bytes.set(part.value, used)
        used += part.value.byteLength
        const percent = Math.floor(100 * used / bytes.length)
        if (last !== percent) showProgress(last = percent)
      }
      const sha = await crypto.subtle.digest('SHA-256', bytes)
      const digest = Array.from(new Uint8Array(sha), b => b.toString(16).padStart(2,'0')).join('')
      if (used !== current.size || digest !== current.sha256) {
        notify('文件校验未通过，请稍后重试。')
        return
      }
      if (controller.signal.aborted) throw new Error('canceled')
      const url = URL.createObjectURL(new Blob([bytes], {type:'application/zip'}))
      const link = document.createElement('a')
      link.href = url
      link.download = 'Zhuguang-Launcher-' + current.version + '-Windows-x64.zip'
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      notify('文件校验通过，请查看浏览器下载记录。')
    } catch {
      notify(controller.signal.aborted ? '下载已停止，可重新下载。' : '下载未完成，请稍后再试。')
    } finally {
      window.clearTimeout(timeout)
      working(false)
      showProgress(undefined)
      pending.current = null
    }
  }
  const progressText = progress === undefined ? '正在连接…' :
    progress === 100 ? '校验中…' : progress + '% · 取消'
  return {release, busy, progressText, message, refresh, download}
}
