import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { OrbitalScene } from './OrbitalScene.js'
import { ConstructionDeck } from './ConstructionDeck.js'

const Flight = lazy(() => import('./Flight.js'))

function Letters() {
  return (
    <svg className="zhuguang" viewBox="144 224 304 112" aria-hidden="true">
      <path
        fill="currentColor"
        d="M196 226h18l6 14-5 5h-14zM176 259l10-9h31l-20 46 9 6h93l-13 11h-88l-10-8-44 30 37-43 11-33zM231 227h59l-6 6-19 10 9 14 22-12 9 8-23 12 17 21-16 7-16-20-10 24h-26l12-8 3-7-29 13h-12l4-8 41-18 3-6-30 14h-10l4-8 35-15-3-4-20 8h-10l4-8 28-13h-25zM297 227h16l-5 10h-26zM335 229h20l4 26h-19zM426 228h21l-27 27h-20zM381 224h20l-14 36h55l-10 10h-26l-13 32h23l27-9-18 20h-56l16-43h-22l-42 43h-22l42-43h-28l6-10h48z"
      />
    </svg>
  )
}

export function Wordmark() {
  return (
    <span aria-hidden="true" className="sun-word">
        <svg className="orbit-logo" viewBox="0 0 216 101" aria-hidden>
          <path d="M16 79C-6 91 2 102 94 72C198 37 226 -12 156 15C221 -7 193 36 93 70C36 90 -9 96 16 79Z" fill="currentColor" />
          <path d="M190 0L193.6 12.4L207 16L193.6 19.6L190 33L186.4 19.6L173 16L186.4 12.4Z" fill="#ffe0a0" />
          <path d="M204 28L206 34L212 36L206 38L204 44L202 38L196 36L202 34Z" fill="#fff6e3" />
        </svg>
        <Letters />
    </span>
  )
}

export function Daybreak({ motion }: { motion: boolean }) {
  return <div className="daybreak" aria-hidden="true">
    <OrbitalScene animated={motion} backdrop={<ConstructionDeck/>}/>
  </div>
}

export function Observatory({ motion }: { motion: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [visible, show] = useState(false)
  useEffect(() => {
    if (!host.current || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(([entry]) => show(entry.isIntersecting), { rootMargin: '110px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="observatory" aria-hidden="true" ref={host}>
      {visible && <Suspense fallback={null}><Flight animated={motion} signedIn={false} anchor={null} /></Suspense>}
    </div>
  )
}
