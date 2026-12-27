import { useEffect, useRef, type ReactNode } from 'react'
import { factoryLine } from './factoryLine.js'
import type { travelers } from './travelers.js'
import { sky } from './Flight.js'
import { station } from './station.js'
import './voyage.css'

// A single clock drives the shell, reflected lights, ships and orbital occlusion.
// Keep the illustration even if this machine has no canvas context.
function orbitalScene(layer: HTMLDivElement, launcher: boolean, industrial: boolean) {
  const front = layer.querySelector<HTMLCanvasElement>('.voyage-near')!
  const back = layer.querySelector<HTMLCanvasElement>('.voyage-far')!
  const g = front.getContext('2d')
  const rear = back.getContext('2d')
  if (!g || !rear) return
  const globe = station(layer.querySelector<HTMLDivElement>('.voyage-sphere')!, industrial)
  const compose = sky(g, rear, globe, false, industrial)
  let paint: ((time: number) => void) | undefined
  return {
    fit(w: number, h: number, framing: string) {
      // CSS selects the same camera for the title, the crew and the shell.
      // The native launcher keeps its own window constraints and fallback.
      const narrow = framing ? framing !== 'wide' : w / h <= 1.1
      const deck = layer.querySelector<HTMLDivElement>('.crew-plane')
      let x: number, y: number, diameter: number
      if (industrial && framing === 'tablet') {
        x = w * .708
        y = h * .305
        diameter = Math.min(w * .312, h * .321)
      } else if (industrial && framing === 'handset') {
        // Keep the luminous rings clear of both the fixed header and the brush title.
        x = w * .575
        y = h * (h <= 555 ? .207 : .216)
        diameter = Math.min(w * .475, h * .223, Math.max(82, h * .30 - 73))
      } else if (industrial && framing === 'handset-view') {
        x = w * .565
        y = h * .25
        diameter = Math.min(w * .518, h * .261)
      } else if (industrial && framing === 'wide' && h <= 590) {
        const compact = w <= 645 && h <= 410
        x = w * (compact ? .714 : w < 660 ? .666 : .635)
        y = h * (compact ? .364 : .385)
        diameter = Math.min(w * .284, h * (compact ? .331 : .374))
      } else if (industrial && narrow) {
        x = w * .582
        y = h * .21
        diameter = Math.min(w * .54, h * .201)
      } else if (industrial) {
        const horizon = deck ? deck.offsetLeft - .123 * deck.offsetWidth : 0
        x = Math.min(.65 * w, Math.max(.603 * w, horizon))
        y = h * (framing === 'wide' ? .338 : .287)
        diameter = framing === 'wide'
          ? Math.min(w * .313, h * .416)
          : Math.min(w * .259, h * (h < 530 ? .303 : .34))
      } else {
        const small = launcher && h <= 455
        const phone = w / h < .66
        x = w * (narrow ? .204 : small ? .219 : launcher ? .277 : .257)
        y = h * (narrow ? phone ? .18 : .166 : launcher ? .34 : .286)
        diameter = narrow ? Math.min(w * .295, h * (phone ? .148 : .141))
          : launcher ? Math.min(w * .238, h * (small ? .295 : .356)) : Math.min(w * .245, h * .302)
      }
      const scale = diameter / 832
      // The shell and orbital arcs should not inherit the old 2.4 MP limit
      // on large desktops. Bound the full-screen traffic surface separately.
      const target = Math.min(devicePixelRatio || 1, industrial ? 3 : 2)
      const budget = industrial && globe.accelerated ? 8294400 : 2400000
      // The transparent star/traffic canvas is the largest moving surface on a
      // high-density phone. Keep the shell and planet on their own sharp buffers.
      const mobile = framing.startsWith('handset') || (framing === 'wide' && h <= 590)
      const trafficDensity = mobile ? Math.min(target, 2) : target
      const dpr = Math.min(trafficDensity, Math.sqrt(budget / (w * h)))
      front.width = Math.round(w * dpr)
      front.height = Math.round(h * dpr)
      back.width = Math.ceil(1900 * scale * dpr)
      back.height = Math.round(back.width * .48)
      Object.assign(back.style, {
        width: 1900 * scale + 'px', height: 912 * scale + 'px',
        left: x + 'px', top: y + 'px'
      })
      globe.fit(x, y, scale, industrial && globe.accelerated ? target : dpr)
      paint = compose(x * dpr, y * dpr, scale * dpr, narrow)
    },
    draw(t: number, bearing: number) {
      globe.render(t, bearing + t * .042)
      paint?.(t)
    },
    dispose: globe.dispose
  }
}

type SceneProps = {
  animated: boolean
  backdrop: ReactNode
  pilots?: typeof travelers
  children?: ReactNode
}

// Keep the launcher's character sheets out of the website bundle.
export function OrbitalScene({ animated, backdrop, pilots, children }: SceneProps) {
  const launcher = !!pilots
  const industrial = !launcher
  const root = useRef<HTMLDivElement>(null)
  const play = useRef<(value: boolean) => void>(undefined)
  useEffect(() => {
    const layer = root.current!
    let scene: ReturnType<typeof orbitalScene>
    try { scene = orbitalScene(layer, launcher, industrial) } catch { /* Leave the sky and the crew in view. */ }
    let machinery: ReturnType<typeof factoryLine>
    const crew = pilots?.(layer)
    let running = false, visible = true, enabled = false
    let frame = 0, previous = 0, time = 0
    let x = 0, y = 0, targetX = 0, targetY = 0

    function point(event: PointerEvent) {
      if (!running || event.pointerType !== 'mouse') return
      targetX = 2 * event.clientX / innerWidth - 1
      targetY = 2 * event.clientY / innerHeight - 1
    }
    function center() { targetX = targetY = 0 }

    function paint() {
      // Independent camera planes. All subjects keep their original proportions.
      const pan = Math.sin(time * .31), rise = Math.sin(time * .57)
      layer.style.setProperty('--sky-x', (x * 4 + pan * 5).toFixed(2) + 'px')
      layer.style.setProperty('--sky-y', (y * 3 + rise * 2).toFixed(2) + 'px')
      layer.style.setProperty('--crew-x', (-x * 12 - pan * 6).toFixed(2) + 'px')
      layer.style.setProperty('--crew-y', (-y * 7 - rise * 4).toFixed(2) + 'px')
      scene?.draw(time, .12 * x)
      crew?.draw(time,x)
      machinery?.(time)
    }
    function tick(now: number) {
      const elapsed = now - previous
      if (elapsed >= 32) {
        previous = now
        const dt = Math.min(.1, elapsed / 1000)
        time += dt
        const ease = 1 - Math.exp(-dt * 5)
        x += ease * (targetX - x)
        y += ease * (targetY - y)
        paint()
      }
      frame = requestAnimationFrame(tick)
    }
    function sync() {
      running = enabled && visible && !document.hidden
      layer.dataset.still = String(!running)
      cancelAnimationFrame(frame)
      if (running) {
        previous = performance.now()
        frame = requestAnimationFrame(tick)
      }
    }
    const lights = layer.querySelector<HTMLCanvasElement>('.plant-line')
    let size = '', deckSize = ''
    function fit() {
      const w = layer.clientWidth, h = layer.clientHeight
      if (!w || !h) return
      const framing = getComputedStyle(layer).getPropertyValue('--framing').trim()
      const key = [w,h,devicePixelRatio,framing].join('/')
      // Poster view can enlarge the foreground without changing the sky.
      const deckKey = [lights?.clientWidth,devicePixelRatio].join('/')
      if (key === size && deckKey === deckSize) return
      if (key !== size) {
        scene?.fit(w, h, framing)
        crew?.fit()
        size = key
      }
      if (industrial && deckKey !== deckSize) machinery = factoryLine(layer)
      deckSize = deckKey
      paint()
    }
    play.current = value => { enabled = value; sync() }
    const observer = new ResizeObserver(fit)
    observer.observe(layer)
    if (lights) observer.observe(lights)
    const onscreen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    onscreen.observe(layer)
    window.addEventListener('resize', fit)
    window.addEventListener('pointermove', point, { passive: true })
    document.documentElement.addEventListener('pointerleave', center)
    document.addEventListener('visibilitychange', sync)
    fit()
    return () => {
      play.current = undefined
      cancelAnimationFrame(frame)
      observer.disconnect()
      onscreen.disconnect()
      window.removeEventListener('resize', fit)
      window.removeEventListener('pointermove', point)
      document.documentElement.removeEventListener('pointerleave', center)
      document.removeEventListener('visibilitychange', sync)
      scene?.dispose()
    }
  }, [launcher, industrial, pilots])
  useEffect(() => play.current?.(animated), [animated, launcher, industrial])

  return (
    <div className="voyage" data-plant={industrial} ref={root} aria-hidden="true">
      {backdrop}
      <div className="voyage-stars">
        <canvas className="voyage-far" />
        <div className="voyage-sphere" />
        <canvas className="voyage-near" />
        {[.16, .51, .95, .78].map((x, i) => (
          <i className="voyage-meteor" key={i} style={{left:x*100+'%',animationDelay:-(i*3.45+.4)+'s'}} />
        ))}
      </div>
      {children}
    </div>
  )
}
