import { Component, useEffect, useState, type ReactNode } from 'react'
import { CircleHelp, ClipboardCheck, Orbit, Settings, Image as Photo } from 'lucide-react'
import { Daybreak, Wordmark } from '../../web/src/PortalSky.js'
import { Glyph } from '../../web/src/PortalArt.js'
import Flight from '../../web/src/Flight.js'

function initialMotion() {
  try {
    const saved = localStorage.getItem('dyson.motion')
    if (saved) return saved === 'on'
  } catch {
    // Keep this choice in memory if WebView storage is unavailable.
  }
  const { deviceMemory } = navigator as Navigator & { deviceMemory?: number }
  return navigator.hardwareConcurrency > 4 && (deviceMemory === undefined || deviceMemory > 4)
}

export function useMotion() {
  const [enabled, setEnabled] = useState(initialMotion)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return {
    animated: enabled && !reduced,
    reduced,
    toggle() {
      setEnabled(!enabled)
      try {
        localStorage.setItem('dyson.motion', enabled ? 'off' : 'on')
      } catch {
        // Non-persistent preferences still work for this session.
      }
    }
  }
}

// Rendering a scene must never prevent setup or launching on an older GPU.
class SkyBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

export function Sky({ animated, classic }: { animated: boolean; classic: boolean }) {
  return classic ?
    <SkyBoundary><Flight animated={animated} anchor={null} signedIn={false} /></SkyBoundary>
    : <div className="wallpaper" aria-hidden><SkyBoundary><Daybreak motion={animated} /></SkyBoundary></div>
}

type WindowAction = 'windowMinimize' | 'windowToggleMaximize' | 'windowClose'
type WindowHost = EventTarget & { postMessage: (message: { action: WindowAction }) => void }

function WindowButtons() {
  const host = (window as Window & { chrome?: { webview?: WindowHost } }).chrome?.webview
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as MessageEvent<unknown>).data
      if (data === 'windowMaximized' || data === 'windowRestored') setMaximized(data === 'windowMaximized')
    }
    host?.addEventListener('message', receive)
    return () => host?.removeEventListener('message', receive)
  }, [host])
  if (!host) return null
  const toggle = maximized ? '还原窗口' : '最大化'
  return (
    <div className="window-buttons" role="group" aria-label="窗口控制">
      <button aria-label="最小化" data-tip="最小化" onClick={() => host.postMessage({ action: 'windowMinimize' })}>
        <svg viewBox="0 0 16 16" aria-hidden><path d="M2 8h12" /></svg>
      </button>
      <button aria-label={toggle} data-tip={toggle} onClick={() => host.postMessage({ action: 'windowToggleMaximize' })}>
        <svg viewBox="0 0 16 16" aria-hidden>
          {maximized ? <path d="M5.5 5.5v-3h8v8h-3 M2.5 5.5h8v8h-8z" /> : <rect x="2.5" y="2.5" width="11" height="11" rx="1" />}
        </svg>
      </button>
      <button aria-label="关闭启动器" data-tip="关闭启动器" onClick={() => host.postMessage({ action: 'windowClose' })}>
        <svg viewBox="0 0 16 16" aria-hidden><path d="m3 3 10 10M13 3 3 13" /></svg>
      </button>
    </div>
  )
}

export function Header({
  motion, settings, help, inspect, classic, swap, site
}: {
  site?: string
  motion: ReturnType<typeof useMotion>
  settings?: () => void
  help?: () => void
  inspect?: () => void
  classic: boolean
  swap: () => void
}) {
  const hint = motion.reduced ? '跟随系统减少动态效果' : motion.animated ? '暂停动效' : '开启动效'
  const scene = classic ? '切换到共赴星海' : '切换到动态星图'
  return (
    <header className="mast">
      <h1 aria-label={site ? '逐光启动器 · ' + site : '逐光启动器 · 戴森球计划联机'}>
        <Wordmark />
        <span className="game-name">戴森球计划 · 联机</span>
        {site && <span className="site-name" title={'https://' + site}>{site}</span>}
      </h1>
      <nav aria-label="启动器工具">
        {inspect && <button className="entry-check" aria-label="入服检查" data-tip="入服检查" onClick={inspect}>
          <ClipboardCheck aria-hidden /><span>入服检查</span>
        </button>}
        <button aria-label={scene} data-tip={scene} onClick={swap}>{classic ? <Photo/> : <Orbit/>}</button>
        <button role="switch" aria-checked={motion.animated} aria-label="背景动效"
          data-tip={hint} disabled={motion.reduced} onClick={motion.toggle}>
          <Glyph name={motion.animated ? 'pause' : 'play'} />
        </button>
        {help && <button aria-label="使用说明" data-tip="使用说明" onClick={help}><CircleHelp /></button>}
        {settings && <button aria-label="启动器设置" data-tip="启动器设置" onClick={settings}><Settings /></button>}
        <WindowButtons />
      </nav>
    </header>
  )
}
