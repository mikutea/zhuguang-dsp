import { factoryLine } from './factoryLine.js'
import { createContext, memo, useContext, useLayoutEffect, useRef } from 'react'
import { MoveHorizontal } from 'lucide-react'
import { satellites } from './Orbits.js'
import { earth } from './earth.js'
import { station } from './station.js'
import { glow, light } from './starlight.js'
import { fleet } from './shuttle.js'

type Paint = CanvasRenderingContext2D
const tau = 2 * Math.PI

function navigation(g: Paint, blue: CanvasGradient, time: number, pen: number) {
  g.save()
  g.translate(1180, 420)
  g.scale(1, 0.984)
  const radius = 469
  const zero = time * 0.018
  g.strokeStyle = '#96eaff'
  g.lineWidth = pen
  g.setLineDash([1.4, 4.5])
  g.lineDashOffset = -zero * radius
  for (const [from, to, strength, delta] of [
    [-0.83, 0.67, 0.38, 0],
    [0.84, 2.21, 0.42, 0],
    [2.69, 4.52, 0.56, 0],
    [4.8, 5.26, 0.24, 0],
    [3.94, 4.48, 0.32, -25],
    [1.96, 2.44, 0.31, -22]
  ]) {
    g.globalAlpha = strength
    g.beginPath()
    g.arc(0, 0, radius + delta, from, to)
    g.stroke()
  }
  g.setLineDash([])
  g.lineWidth = pen * 1.25
  for (let i = 0; i < 120; i++) {
    const a = zero + (tau * i) / 120
    const c = Math.cos(a),
      s = Math.sin(a)
    const l = i % 10 === 0 ? 14 : i % 5 === 0 ? 6 : 2.2
    g.globalAlpha = l > 5 ? 0.95 : l > 2 ? 0.62 : 0.37
    g.beginPath()
    g.moveTo(c * (radius - l * 0.42), s * (radius - l * 0.42))
    g.lineTo(c * (radius + l * 0.58), s * (radius + l * 0.58))
    g.stroke()
  }
  g.strokeStyle = '#56e9ff'
  g.lineWidth = pen * 2
  g.globalAlpha = 0.93
  for (let i = 0; i < 4; ++i) {
    g.rotate(Math.PI / 2)
    g.beginPath()
    g.moveTo(radius - 9, 0)
    g.lineTo(radius + 10, 0)
    g.stroke()
  }
  for (const a of [0.8, 0.8 + Math.PI]) {
    const start = a - 0.26 * Math.cos(time * 0.135)
    g.beginPath()
    g.arc(0, 0, radius, start, start + 0.156)
    g.stroke()
    g.save()
    g.globalAlpha = 0.11
    g.lineWidth = pen * 9
    g.stroke()
    g.restore()
  }
  for (const [start, speed, r] of [
    [2.89, 0.158, radius],
    [0.71, 0.158, radius],
    [4.06, -0.197, radius - 22]
  ]) {
    const a = start + time * speed
    const x = Math.cos(a) * r,
      y = Math.sin(a) * r
    const b = a - speed * 1.4
    const tail = g.createLinearGradient(Math.cos(b) * r, Math.sin(b) * r, x, y)
    tail.addColorStop(0, '#86c7f900')
    tail.addColorStop(1, '#b8eeffeb')
    g.globalAlpha = 0.9
    g.strokeStyle = tail
    g.lineWidth = 1.35 * pen
    g.beginPath()
    g.arc(0, 0, r, b, a, speed < 0)
    g.stroke()
    light(g, blue, x, y, 16, 0.94, 1.8)
    g.fillStyle = '#e8fdff'
    g.beginPath()
    g.arc(x, y, 1.45 * pen, 0, tau)
    g.fill()
  }
  g.restore()
}

export function sky(g: Paint, rear: Paint, globe: ReturnType<typeof station>, consoleView: boolean, guides = true) {
  const blue = glow(g, '64,177,255'),
    amber = glow(g, '255,156,53')
  const orbit = satellites(g, rear, consoleView)
  const ships = fleet(g, blue, amber)
  let seed = 2793
  const roll = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const stars = Array.from({ length: 385 }, () => ({
    x: roll(),
    y: roll(),
    r: 0.42 + roll() ** 3 * 1.26,
    rate: 0.5 + roll() * 1.65,
    phase: tau * roll()
  }))
  const sun = g.createRadialGradient(0, 0, 0, 0, 0, 1)
  sun.addColorStop(0, '#ffffff')
  sun.addColorStop(0.15, '#fffef4c7')
  sun.addColorStop(0.48, '#fff5d344')
  sun.addColorStop(1, '#ffd19600')

  return (x: number, y: number, scale: number, portrait: boolean) => {
    const w = g.canvas.width,
      h = g.canvas.height
    const pen = Math.max(0.85, Math.min(1.65, 0.85 / scale))
    const points = stars.filter(p => {
      const dx = (p.x * w - x) / scale,
        dy = (p.y * h - y) / scale
      return (
        (dx / 437) ** 2 + (dy / 408) ** 2 > 1 &&
        (portrait ? p.y < 0.7 : p.y < (consoleView ? 0.72 : 0.69) + 0.27 * p.x)
      )
    })
    return (t: number) => {
      g.setTransform(1, 0, 0, 1, 0, 0)
      g.clearRect(0, 0, w, h)
      g.fillStyle = '#c4e8ff'
      for (const star of points) {
        const pulse = 0.5 + 0.5 * Math.sin(star.rate * t + star.phase)
        g.globalAlpha = 0.08 + pulse ** 2 * 0.87
        const size = Math.max(0.8, star.r * scale)
        g.fillRect(w * star.x, h * star.y, size, size)
        if (star.r > 1.38) light(g, blue, w * star.x, h * star.y, 9 * size, pulse * 0.54, 1.65)
      }
      g.globalAlpha = 1
      g.setTransform(scale, 0, 0, scale, x - 1180 * scale, y - 420 * scale)
      if (guides) navigation(g, blue, t, pen)
      orbit(t, pen)
      const pulse = 0.55 + 0.33 * Math.sin(0.88 * t) + 0.12 * Math.cos(1.78 * t)
      globe.lamps(g, blue, amber)
      // The two active regions move with the stellar surface. Occlude each
      // glare separately when a panel or a beam passes in front of the star.
      const energy = 0.37 + 0.63 * globe.visible(0, 0)
      light(g, amber, 1180, 420, 334, (0.13 + 0.047 * pulse) * energy)
      for (const [x, y, s] of [
        [1134, 381, 0.85],
        [1211, 485, 0.61]
      ]) {
        const gain = globe.visible((x - 1180) / 416, (420 - y) / 409) * s * (0.54 + 0.35 * pulse)
        light(g, sun, x, y, 18, 0.45 * gain, 6)
        light(g, amber, x, y, 86, 0.4 * gain)
      }
      ships(t, portrait)
    }
  }
}

// The page supplies the position, the persistent renderer owns the camera.
// Switching routes neither restarts the orbital clock nor recreates the scene.
type Target = HTMLElement | null
// The telemetry strip slides in on first paint. Its layout offset is stable
// during that transition, while getBoundingClientRect includes the slide.
function layoutY(element: HTMLElement) {
  let top = 0
  for (let n: HTMLElement | null = element; n; n = n.offsetParent as HTMLElement | null) top += n.offsetTop
  return top
}

export const LocateSphere = createContext<(node: Target) => void>(() => {})

export function SphereTarget({ compact = false }: { compact?: boolean }) {
  const ref = useContext(LocateSphere)
  if (compact) return <span aria-hidden="true" className="orbit-target" data-compact ref={ref} />
  return (
    <button
      ref={ref}
      type="button"
      className="orbit-target"
      aria-label="旋转戴森球"
      aria-keyshortcuts="ArrowLeft ArrowRight Home"
      title="拖动或用左右方向键旋转，Home 键复位"
    >
      <span className="orbit-hint" aria-hidden="true">
        <MoveHorizontal />
        拖动旋转
      </span>
    </button>
  )
}

function dial(target: HTMLElement, turn: (angle: number | null, direct: boolean) => void) {
  let drag: { pointer: number; x: number; first: number; factor: number; moved: boolean } | null = null
  let ignoreClick = false
  function start(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return
    target.setPointerCapture(e.pointerId)
    ignoreClick = false
    drag = {
      pointer: e.pointerId,
      x: e.clientX,
      first: e.clientX,
      factor: Math.PI / Math.max(100, target.clientWidth),
      moved: false
    }
  }
  function move(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return
    if (!drag.moved && Math.abs(e.clientX - drag.first) < 4) return
    drag.moved = true
    turn((e.clientX - drag.x) * drag.factor, true)
    drag.x = e.clientX
  }
  function end(e: PointerEvent) {
    if (drag?.pointer !== e.pointerId) return
    ignoreClick = drag.moved
    drag = null
  }
  function click(e: MouseEvent) {
    if (!ignoreClick || e.detail === 0) turn(Math.PI / 5, false)
    ignoreClick = false
  }
  function key(e: KeyboardEvent) {
    if (!['Home', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    turn(e.key === 'Home' ? null : e.key === 'ArrowLeft' ? -0.36 : 0.36, false)
  }
  const events = new AbortController()
  const options = { signal: events.signal }
  target.addEventListener('pointerdown', start, options)
  target.addEventListener('pointermove', move, options)
  target.addEventListener('lostpointercapture', end, options)
  target.addEventListener('click', click, options)
  target.addEventListener('keydown', key, options)
  return () => events.abort()
}

type Placement = { x: number; y: number; scale: number; mode: string }

export default memo(function Flight({
  animated,
  signedIn,
  anchor
}: {
  animated: boolean
  signedIn: boolean
  anchor: Target
}) {
  const image = useRef<HTMLImageElement>(null)
  const behind = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const mount = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const horizon = useRef<HTMLDivElement>(null)
  const planet = useRef<ReturnType<typeof earth> | null>(null)
  const repaint = useRef<(() => void) | undefined>(undefined)
  const model = useRef<ReturnType<typeof station> | null>(null)
  const clock = useRef(0)
  const angle = useRef(0)
  const place = useRef<Placement | null>(null)
  const compact = anchor?.hasAttribute('data-compact') ?? false
  const mode = signedIn ? (compact ? 'section' : 'overview') : 'login'

  useLayoutEffect(() => {
    if (!mount.current || !horizon.current) return
    const world = earth(horizon.current, () => repaint.current?.())
    planet.current = world
    const globe = station(mount.current)
    model.current = globe
    return () => {
      world.dispose()
      planet.current = null
      globe.dispose()
      model.current = null
    }
  }, [])

  useLayoutEffect(() => {
    const img = image.current,
      canvas = overlay.current,
      back = behind.current,
      host = stage.current
    const g = canvas?.getContext('2d')
    const rear = back?.getContext('2d')
    const globe = model.current
    const world = planet.current
    const ground = horizon.current
    const metrics = anchor?.closest('.overview')?.querySelector<HTMLElement>('.metrics')
    const layer = canvas?.parentElement
    if (
      !canvas ||
      !back ||
      !rear ||
      !g ||
      !globe ||
      !world ||
      !ground ||
      !host ||
      !layer ||
      (signedIn && !anchor)
    )
      return
    const compose = sky(g, rear, globe, signedIn)
    let frame = 0,
      previous = 0,
      visible = true
    let goal = angle.current
    let render: (() => void) | undefined
    let move: Animation | undefined
    const tick = (now: number) => {
      if (document.hidden || !visible || !animated) return
      if (now - previous >= 1000 / 30 - 0.7) {
        const dt = Math.min(100, now - previous) / 1000
        clock.current += dt
        angle.current += (goal - angle.current) * (1 - Math.exp(-11 * dt))
        previous = now
        render?.()
      }
      frame = requestAnimationFrame(tick)
    }
    const fit = () => {
      cancelAnimationFrame(frame)
      if (document.hidden || !visible) return
      const box = host.getBoundingClientRect()
      if (!box.width) return
      let portrait = false,
        x: number,
        y: number,
        scale: number
      const horizonY = metrics ? layoutY(metrics) - layoutY(host) : 0
      if (signedIn && anchor) {
        const focus = anchor.getBoundingClientRect()
        if (!focus.width || !focus.height) return
        x = focus.left - box.left + focus.width * 0.5
        y = focus.top - box.top + focus.height * 0.5
        scale = focus.width / 856
        const bottom = Math.ceil(Math.max(y + scale * 548, horizonY))
        if (host.style.height !== bottom + 'px') host.style.height = bottom + 'px'
      } else if (img) {
        const { width: w, height: h } = box
        portrait = w / h <= 7 / 8 || (w <= 660 && w / h <= 23 / 20)
        if (portrait) {
          x = w * 0.56
          y = h * (h <= 650 ? 0.215 : 0.224)
          scale = Math.min(w * 0.642, h * (h <= 650 ? 0.266 : 0.29)) / 832
        } else {
          x = w * Math.max(0.67, Math.min(0.737, 0.678 + (1.55 - w / h) * 0.102))
          y = h * (w / h > 1.95 ? 0.465 : 0.422)
          scale = Math.min(w * 0.459, h * 0.714) / 832
        }
      } else return
      const w = host.clientWidth,
        h = host.clientHeight
      if (!w || !h || !scale) return
      const dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(3100000 / (w * h)))
      const width = Math.round(w * dpr),
        height = Math.round(h * dpr)
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      const span = Math.min(1900, Math.ceil(1900 * scale * dpr))
      if (back.width !== span) {
        back.width = span
        back.height = Math.round(span * 0.48)
      }
      Object.assign(back.style, {
        width: 1900 * scale + 'px',
        height: 912 * scale + 'px',
        left: x + 'px',
        top: y + 'px'
      })
      const horizonHeight = metrics ? horizonY + 4 : h
      ground.style.height = horizonHeight + 'px'
      globe.fit(x, y, scale, globe.accelerated ? Math.min(3,devicePixelRatio || 1) : dpr)
      world.fit(w, horizonHeight, dpr, mode)
      repaint.current = () => {
        if (!document.hidden && visible) world.render(clock.current)
      }
      const machinery = factoryLine(host.closest('.theatre'))
      const draw = compose(x * dpr, y * dpr, scale * dpr, portrait)
      render = () => {
        world.render(clock.current)
        globe.render(clock.current, angle.current)
        draw(clock.current)
        machinery?.(clock.current)
      }
      render()
      const old = place.current
      place.current = { x, y, scale, mode }
      if (animated) {
        if (old && mode !== old.mode && layer.animate) {
          layer.style.transformOrigin = x + 'px ' + y + 'px'
          const shift =
            'translate(' + (old.x - x) + 'px,' + (old.y - y) + 'px) scale(' + old.scale / scale + ')'
          move = layer.animate([{ transform: shift }, { transform: 'none' }], {
            duration: mode === 'section' ? 600 : 780,
            easing: 'cubic-bezier(.22,.78,.19,1)'
          })
        }
        previous = performance.now()
        frame = requestAnimationFrame(tick)
      }
    }
    const detach =
      signedIn && anchor && !compact
        ? dial(anchor, (delta, direct) => {
            goal = delta === null ? 0 : goal + delta
            if (!animated || direct) {
              angle.current = goal
              if (!animated) render?.()
            }
          })
        : undefined
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null
    if (metrics) {
      observer?.observe(metrics)
      if (metrics.parentElement) observer?.observe(metrics.parentElement)
    }
    if (signedIn && anchor) {
      observer?.observe(anchor)
      if (anchor.parentElement) observer?.observe(anchor.parentElement)
    }
    observer?.observe(host)
    const onScreen =
      signedIn && anchor && typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            ([entry]) => {
              if (visible === entry.isIntersecting) return
              visible = entry.isIntersecting
              fit()
            },
            { rootMargin: '60px' }
          )
        : null
    if (anchor) onScreen?.observe(anchor)
    window.addEventListener('resize', fit)
    document.addEventListener('visibilitychange', fit)
    fit()
    return () => {
      cancelAnimationFrame(frame)
      // If navigation is interrupted, take the intermediate projected position
      // instead of starting the next flight at the abandoned destination.
      if (move?.playState === 'running') {
        const bounds = mount.current?.getBoundingClientRect()
        const box = host.getBoundingClientRect()
        if (bounds && place.current) {
          const factor = bounds.width / (mount.current!.offsetWidth || 1)
          place.current = {
            x: bounds.x - box.x + bounds.width / 2,
            y: bounds.y - box.y + bounds.height / 2,
            scale: place.current.scale * factor,
            mode: 'transit'
          }
        }
      }
      move?.cancel()
      detach?.()
      observer?.disconnect()
      onScreen?.disconnect()
      window.removeEventListener('resize', fit)
      document.removeEventListener('visibilitychange', fit)
      repaint.current = undefined
      if (signedIn) host.style.removeProperty('height')
    }
  }, [animated, signedIn, anchor, compact, mode])
  return (
    <div
      ref={stage}
      className={signedIn ? 'sky-plane hero-sky' : 'sky-plane gate-sky'}
      data-view={mode}
      aria-hidden="true"
    >
      {!signedIn && (
        <picture>
          <source
            media="(max-aspect-ratio: 7/8), (max-width: 660px) and (max-aspect-ratio: 23/20)"
            srcSet="/sunrise-portrait.webp"
          />
          <source media="(max-aspect-ratio: 8/5)" srcSet="/sunrise-square.webp" />
          <source media="(min-aspect-ratio: 193/100)" srcSet="/sunrise-wide.webp" />
          <img ref={image} fetchPriority="high" src="/sunrise.webp" alt="" />
        </picture>
      )}
      <div className="planet-layer" ref={horizon} />
      <div className="flight-layer">
        <canvas className="far-orbit" ref={behind} />
        <div className="station" ref={mount} />
        <canvas className="traffic" ref={overlay} />
      </div>
    </div>
  )
})
