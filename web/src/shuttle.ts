import { fade, light } from './starlight.js'

type Paint = CanvasRenderingContext2D
const camera = 4650
const x0 = 1180,
  y0 = 420
const tau = Math.PI * 2

// Each orbit is circular in its own plane. Positive Z is towards the viewer.
function orbit(radius: number, roll: number, flat: number) {
  const angle = (roll * Math.PI) / 180
  const cos = Math.cos(angle),
    sin = Math.sin(angle)
  const depth = Math.sqrt(1 - flat * flat)
  return (phase: number) => {
    const x = Math.cos(phase) * radius,
      y = Math.sin(phase) * radius
    const z = y * depth,
      zoom = camera / (camera - z)
    return { x: x0 + (x * cos - y * flat * sin) * zoom, y: y0 + (x * sin + y * flat * cos) * zoom, z, zoom }
  }
}

const routes = [
  { project: orbit(637, -20, 0.124), period: -77, start: 2.34, sizes: [1, 0.44, 0.78] },
  { project: orbit(625, 20, 0.33), period: 74, start: 0.8, sizes: [0.34, 0.39] },
  { project: orbit(720, 13, 0.17), period: 94, start: -2.45, sizes: [0.3, 0.36, 0.28] }
] as const

type Point = ReturnType<ReturnType<typeof orbit>>

// Project a small hauler in its moving tangent frame. The three axes are
// along the fuselage, out over a wing, and up through the bridge.
function hull(g: Paint, facing: number, blue: CanvasGradient, gold: CanvasGradient, time: number) {
  const forward = Math.sqrt(1 - facing * facing)
  const bank = 0.38,
    level = Math.sqrt(1 - bank * bank)
  const vertex = (x: number, y: number, h: number) => {
    const side = y * level + h * bank
    const factor = camera / (camera - (x * facing + side * forward))
    g.lineTo((x * forward - side * facing) * factor, (y * bank - h * level) * factor)
  }
  const block = (x: number, y: number, z: number, length: number, w: number, h: number, top: string) => {
    const a = x + length,
      b = y + w
    const edge = facing > 0 ? a : x
    g.beginPath()
    vertex(x, b, z)
    vertex(a, b, z)
    vertex(a, b, z + h)
    vertex(x, b, z + h)
    g.fillStyle = '#253749'
    g.fill()
    g.beginPath()
    vertex(edge, y, z)
    vertex(edge, b, z)
    vertex(edge, b, z + h)
    vertex(edge, y, z + h)
    g.fillStyle = facing > 0 ? '#bf8960' : '#0a1b2b'
    g.fill()
    g.beginPath()
    vertex(x, y, z + h)
    vertex(a, y, z + h)
    vertex(a, b, z + h)
    vertex(x, b, z + h)
    g.fillStyle = top
    g.fill()
  }
  // Exhaust is in the same local frame as the engine bells.
  const nozzle = -22 * forward
  const power = 0.89 + 0.09 * Math.sin(time * 9) + 0.02 * Math.cos(time * 16)
  const reach = 116 * power * forward
  const trail = g.createLinearGradient(nozzle, 0, nozzle - reach, 0)
  trail.addColorStop(0, '#f0ffff')
  trail.addColorStop(0.11, '#78d6ff')
  trail.addColorStop(0.29, '#368ffa99')
  trail.addColorStop(1, '#1270de00')
  g.save()
  g.globalCompositeOperation = 'lighter'
  g.fillStyle = trail
  for (const k of [-1, 1]) {
    for (const w of [1, 3.6, 10]) {
      g.beginPath()
      g.moveTo(nozzle, k * 1.6 - w)
      g.lineTo(nozzle - reach, k * 5 - w * 0.15)
      g.lineTo(nozzle - reach, k * 5 + w * 0.15)
      g.lineTo(nozzle, k * 1.6 + w)
      g.save()
      g.globalAlpha *= 0.92 / w
      g.fill()
      g.restore()
    }
  }
  g.restore()
  block(-19, -9, -1, 25, 18, 2, '#626d7b')
  block(-26, -10, 0, 30, 4, 2, '#f3d4aa')
  block(-20, -5, -4, 40, 10, 7, '#fcdbac')
  block(-23, -5, -3, 9, 10, 5, '#5d7991')
  block(-16, -4, 3, 23, 8, 2.6, '#a6b7ca')
  block(1, -3, 5, 6, 6, 2.8, '#ffe5bd')
  block(8, -4, 2, 14, 8, 2.4, '#f4c795')
  block(20, -3, -2, 7, 6, 4, '#ffe6c4')
  block(-13, 5, -2, 25, 5, 4, '#b0b7c3')
  block(-19, 8, -1, 15, 3, 3, '#fff2ca')
  for (let j = -13; j < 6; j += 5) {
    block(j, -4, 5.5, 1.2, 7, 0.6, '#4f6275')
    block(j, 5, 2, 1.4, 5, 0.8, '#415068')
  }
  light(g, blue, nozzle, 0, 17, power, 1.5)
  light(g, blue, nozzle - 1, 0, 7, 1)
  light(g, gold, 24 * forward, -2, 5, 0.87)
  light(g, gold, 4 * forward, -8, 4, 0.4 + 0.6 * Math.pow(Math.sin(time * 2.1), 14))
}

function ship(
  g: Paint,
  p: Point,
  next: Point,
  scale: number,
  blue: CanvasGradient,
  gold: CanvasGradient,
  time: number
) {
  const dx = next.x - p.x,
    dy = next.y - p.y,
    dz = next.z - p.z
  const facing = dz / Math.hypot(dx, dy, dz)
  const size = scale * p.zoom * (0.76 + 0.24 * fade(-350, 350, p.z))
  g.save()
  g.translate(p.x, p.y)
  g.rotate(Math.atan2(dy, dx))
  g.scale(size, size)
  if (dx < 0) g.scale(1, -1)
  hull(g, facing, blue, gold, time)
  g.restore()
}

export function fleet(g: Paint, blue: CanvasGradient, gold: CanvasGradient) {
  const outside = new Path2D()
  outside.rect(-500, -700, 4000, 3000)
  outside.moveTo(x0 + 430, y0)
  outside.ellipse(x0, y0, 430, 394, 0, 0, tau)
  return (time: number, portrait: boolean) => {
    for (const { project, start, period, sizes } of routes) {
      sizes.forEach((size, index) => {
        const a = start + tau * (time / period + index / sizes.length)
        const p = project(a)
        // Dim traffic outside the illustration. Keep the password area clear.
        const visibility = fade(portrait ? 537 : 611, portrait ? 670 : 700, p.x)
        if (!visibility || p.y > 830) return
        g.save()
        if (p.z < 0) g.clip(outside, 'evenodd')
        g.globalAlpha = visibility * (p.z < 0 ? 0.74 : 1)
        ship(g, p, project(a + Math.sign(period) * 0.002), size, blue, gold, time)
        g.restore()
      })
    }
  }
}
