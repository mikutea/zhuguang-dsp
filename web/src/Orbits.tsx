import { fade, light, glow } from './starlight.js'

const sunX = 1180,
  sunY = 420,
  camera = 7800
const rad = Math.PI / 180
type Paint = CanvasRenderingContext2D
type Plane = ReturnType<typeof plane>
type Point = ReturnType<typeof project>

function plane(radius: number, tilt: number, inclination: number) {
  return {
    radius,
    roll: tilt * rad,
    cos: Math.cos(tilt * rad),
    sin: Math.sin(tilt * rad),
    flat: Math.cos(inclination * rad),
    depth: Math.sin(inclination * rad),
    speed: 0.087 * Math.pow(638 / radius, 1.5)
  }
}

// Circular orbits in tilted planes. Positive depth is towards the observer.
function project(o: Plane, phase: number) {
  const u = o.radius * Math.cos(phase),
    v = o.radius * Math.sin(phase)
  const z = v * o.depth,
    zoom = camera / (camera - z)
  return {
    x: sunX + (u * o.cos - v * o.flat * o.sin) * zoom,
    y: sunY + (u * o.sin + v * o.flat * o.cos) * zoom,
    z,
    zoom
  }
}

function arc(o: Plane, a: number, b: number, n: number) {
  const path = new Path2D()
  for (let i = 0; i <= n; i++) {
    const p = project(o, a + ((b - a) * i) / n)
    if (i) path.lineTo(p.x, p.y)
    else path.moveTo(p.x, p.y)
  }
  return path
}

// Each sail has a spar and a pair of differently lit triangular membranes.
// Foreshortening at the two limbs naturally reduces these to points of light.
function sail(g: Paint, p: Point, angle: number, size: number, lightLevel: number) {
  g.save()
  g.translate(p.x, p.y)
  g.rotate(angle)
  g.scale(size, size)
  g.fillStyle = '#ffe9ac'
  g.beginPath()
  g.moveTo(0, -0.85)
  g.lineTo(0.06, 0.57)
  g.lineTo(-0.56, 0.38)
  g.closePath()
  g.fill()
  g.fillStyle = lightLevel > 0.86 ? '#ffda89' : '#eb862c'
  g.beginPath()
  g.moveTo(0, -0.85)
  g.lineTo(0.57, 0.32)
  g.lineTo(0.06, 0.57)
  g.closePath()
  g.fill()
  g.fillStyle = '#fff6cd'
  g.fillRect(-0.037, -0.9, 0.08, 1.56)
  g.fillRect(-0.62, 0.33, 1.24, 0.066)
  g.restore()
}

// Far-side sails are composited behind the actual mesh. A circular mask would
// incorrectly hide the swarm even where a sector is still under construction.
export function satellites(front: Paint, rear: Paint, overview: boolean) {
  const gold = glow(front, '255,167,56')
  let seed = 31859
  const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  function stream(r: number, tilt: number, inclination: number, secondary: boolean) {
    const o = plane(r, tilt, inclination)
    const n = secondary ? 740 : overview ? 1650 : 1480
    const foils = Array.from({ length: n }, (_, i) => {
      const large = !secondary && i % (overview ? 17 : 11) === 0
      const size = large
        ? (0.4 + 0.65 * noise() ** 2) * (overview ? 15 : 8.4)
        : (0.92 + 2.03 * noise() ** 2) * (overview ? 1.44 : 1)
      const band = noise() < 0.82 ? 0.032 : 0.078
      return {
        phase: ((i + noise() * 3.2) * Math.PI * 2) / n,
        offset: (noise() - 0.5) * band * (secondary ? 0.54 : 1),
        height: (noise() + noise() - 1) * r * band * 0.45,
        spin: noise() * Math.PI * 2,
        size,
        large
      }
    })
    return { o, secondary, foils, paths: [arc(o, Math.PI, Math.PI * 2, 180), arc(o, 0, Math.PI, 180)] }
  }
  const lanes = [
    stream(overview ? 861 : 562, overview ? -11.6 : 15, overview ? 81 : 74.6, false),
    stream(overview ? 656 : 522, overview ? 18 : -19.5, overview ? 74.1 : 65.2, true)
  ]
  return (time: number, weight: number) => {
    front.save()
    rear.save()
    rear.resetTransform()
    rear.clearRect(0, 0, rear.canvas.width, rear.canvas.height)
    const k = rear.canvas.width / 1900
    rear.setTransform(k, 0, 0, k, rear.canvas.width * 0.5 - sunX * k, rear.canvas.height * 0.5 - sunY * k)
    front.globalCompositeOperation = 'lighter'
    rear.globalCompositeOperation = 'lighter'
    for (const { o, secondary, foils, paths } of lanes) {
      const strength = secondary ? 0.54 : 1
      for (const [idx, g] of [rear, front].entries()) {
        g.strokeStyle = secondary ? '#38c8ff' : '#ffad54'
        for (const [w, a] of [
          [28, 0.024],
          [14, 0.046],
          [6, 0.084],
          [1.3, 0.44]
        ]) {
          g.lineWidth = w * weight
          g.globalAlpha = (idx ? 1 : 0.63) * strength * a
          g.stroke(paths[idx])
        }
        g.fillStyle = secondary ? '#8edbff' : '#ffcd80'
      }
      for (const { phase, spin, size, large, offset, height } of foils) {
        const a = phase + time * o.speed * (1 - 1.5 * offset)
        const p = project(o, a)
        const near = p.z >= 0
        const g = near ? front : rear
        p.x += (p.x - sunX) * offset - o.sin * height
        p.y += (p.y - sunY) * offset + o.cos * height
        const depth = Math.abs(p.z) / o.radius
        const reflection = 0.5 + 0.5 * Math.sin(spin + time * 1.5)
        const fadeLeft = overview ? 0.49 + 0.51 * fade(308, 460, p.x) : 1
        const d = size * p.zoom * (0.54 + 0.56 * depth)
        g.globalAlpha = (near ? 1 : 0.85) * (0.55 + 0.45 * reflection) * fadeLeft * strength
        if (large) {
          sail(g, p, o.roll + Math.cos(a) * 0.27 + 0.42 * Math.cos(spin + time * 0.77), d, reflection)
          if (reflection > 0.47) light(g, gold, p.x, p.y, 2 * d, 0.63 * reflection)
        } else {
          g.fillRect(p.x - d * 0.5, p.y - d * 0.5, d, d)
        }
      }
    }
    rear.restore()
    front.restore()
  }
}
