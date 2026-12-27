// The same straight-alpha image serves as the WebGL emitter and the 2D fallback.
// One texture spans four stellar radii. The station never modifies it.
let cached: HTMLCanvasElement | undefined

export function photosphere() {
  if (cached) return cached
  const disc = document.createElement('canvas')
  const radius = 192
  disc.width = disc.height = radius * 4
  const ctx = disc.getContext('2d')!
  let state = 279300
  function random() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
  const field = new Float32Array(256 * 256)
  for (let i = 0; i < field.length; i++) field[i] = random() - 0.5
  function noise(x: number, y: number) {
    const a = Math.floor(x),
      b = Math.floor(y)
    let u = x - a,
      v = y - b
    u *= u * (3 - 2 * u)
    v *= v * (3 - 2 * v)
    const i = a & 255,
      j = (a + 1) & 255,
      k = (b & 255) << 8,
      l = ((b + 1) & 255) << 8
    return (
      ((1 - u) * field[k + i] + u * field[k + j]) * (1 - v) + ((1 - u) * field[l + i] + u * field[l + j]) * v
    )
  }

  // Project convection cells onto the hemisphere. Two active regions shear
  // the contours into ribbons. Cell widths shrink at the limb.
  const side = radius * 2
  const image = ctx.createImageData(side, side)
  const pixels = image.data
  for (let j = 0; j < side; j++) {
    const y = (j + 0.5) / radius - 1
    for (let i = 0; i < side; i++) {
      const x = (i + 0.5) / radius - 1
      const r2 = x * x + y * y
      if (r2 > 1) continue
      const z = Math.sqrt(1 - r2)
      const ax = x + 0.38,
        ay = y + 0.33,
        bx = x - 0.26,
        by = y - 0.56
      const a = 0.051 / (0.051 + ax * ax + ay * ay)
      const b = 0.024 / (0.024 + bx * bx + by * by)
      const u = (x - 1.7 * a * ay + 1.5 * b * by) / (1 + 0.7 * z)
      const v = (y + 1.7 * a * ax - 1.5 * b * bx) / (1 + 0.7 * z)
      const north = noise(5 * u, 5 * v)
      const east = noise(5 * v + 34, 5 * u - 7)
      const p = 12 * u + east * 1.5 + noise(15 * u + 3, 15 * v) * 0.51
      const q = 12 * v - north * 1.5 + noise(15 * v + 12, 15 * u) * 0.51
      const flare = noise(p, q)
      const curl = noise(2.6 * p + 4.5 * flare, 2.6 * q + north)
      const cells = noise(7 * p + 3 * curl, 7 * q + 4 * flare)
      const grain = noise(219 * u + 6 * curl, 219 * v + 6 * cells)
      const line = flare + 0.21 * curl + 0.07 * cells
      const filaments = 0.36 / (1 + 1100 * line * line) + 0.28 / (1 + 760 * curl * curl)
      const active = a + b * 0.83
      const limb = 0.48 / (1 + 5 * z * z) + 0.49 / (1 + 42 * z * z)
      const convection = 0.33 * north + 0.22 * east + 0.5 * flare + 0.31 * curl + 0.38 * cells
      const granules = 0.4 * grain + Math.max(0, grain - 0.18) * 0.54
      const quiet = 0.15 / (1 + 7 * r2)
      const heat =
        0.15 +
        convection +
        granules +
        filaments * (1.16 + active) +
        active * (0.73 + cells * 0.75) +
        limb -
        quiet
      const index = 4 * (j * side + i)
      pixels[index] = 162 + 272 * heat
      pixels[index + 1] = 77 + 185 * heat
      pixels[index + 2] = 23 + 55 * heat + Math.max(0, heat - 0.51) * 232
      pixels[index + 3] = 255
    }
  }
  ctx.putImageData(image, radius, radius)

  ctx.translate(2 * radius, 2 * radius)
  ctx.scale(radius, radius)
  ctx.globalCompositeOperation = 'destination-over'
  const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 2)
  glow.addColorStop(0, '#fff5c3')
  glow.addColorStop(0.015, '#ffda76f2')
  glow.addColorStop(0.06, '#ffae43a8')
  glow.addColorStop(0.14, '#ff962d63')
  glow.addColorStop(0.3, '#fa832532')
  glow.addColorStop(0.6, '#ff862112')
  glow.addColorStop(1, '#ff961000')
  ctx.fillStyle = glow
  ctx.fillRect(-2, -2, 4, 4)

  // Each prominence is a bundle of neighbouring magnetic loops sharing
  // a pair of footpoints, with a low-density sheath around the hot threads.
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  function loops(angle: number, height: number, span: number, slant: number, count: number) {
    const nx = Math.cos(angle),
      ny = Math.sin(angle)
    if (height > 0.2) {
      const cx = 1.03 * nx,
        cy = 1.03 * ny
      const haze = ctx.createRadialGradient(cx, cy, 0, cx, cy, height * 1.25)
      haze.addColorStop(0, '#ffa04c60')
      haze.addColorStop(0.44, '#ff9b4a22')
      haze.addColorStop(1, '#ff9c3600')
      ctx.fillStyle = haze
      ctx.fillRect(cx - 0.5, cy - 0.5, 1, 1)
    }
    const phase = random() * 220
    for (let k = 0; k < count; k++) {
      const layer = random()
      const lift = height * (0.43 + layer * 0.57)
      const width = span * (0.4 + layer * 0.7) * (0.81 + 0.35 * random())
      const tilt = slant + 0.64 * (random() - 0.5)
      const length = Math.min(1, 0.4 + random() * 0.8)
      const drift = span * (random() - 0.5) * 0.65
      ctx.beginPath()
      for (let j = 0; j <= 32 * length; j++) {
        const t = (Math.PI * j) / 32
        const s = Math.sin(t),
          c = Math.cos(t)
        const wave = noise(t * 2.5, phase + 1.3 * layer) + 0.35 * noise(t * 9, phase + 3 * layer)
        const h = lift * s * (1 + 0.21 * c + 0.22 * wave)
        const bend = tilt * (0.26 + 0.95 * s * s) + 0.11 * wave
        const w = width * c * (0.56 + s * 0.57) + drift + h * bend + 0.07 * lift * wave
        const r = 0.98 + h - 0.5 * w * w
        ctx.lineTo(nx * r - ny * w, ny * r + nx * w)
      }
      ctx.strokeStyle = '#ffa23a06'
      ctx.lineWidth = 0.022
      ctx.stroke()
      ctx.strokeStyle = k % 5 === 0 ? '#ffed995f' : '#ffbd562a'
      ctx.lineWidth = 0.002 + 0.005 * random()
      ctx.stroke()
    }
  }
  for (let i = 0; i < 85; i++) {
    loops(random() * Math.PI * 2, 0.07 + random() * 0.11, 0.01 + 0.052 * random(), random() - 0.5, 5)
  }
  loops(-2.57, 0.37, 0.132, -0.55, 33)
  loops(-1.59, 0.28, 0.047, 0.39, 18)
  loops(-0.2, 0.32, 0.115, -0.9, 23)
  loops(0.74, 0.24, 0.095, 0.58, 15)
  loops(1.99, 0.26, 0.097, 0.48, 23)
  cached = disc
  return disc
}
