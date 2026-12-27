import { extent, Finish, radius, stride, sun, transform, type Assembly } from './shell.js'

// Retain true rotation, self-occlusion and a working switch on browsers without
// WebGL 2. Project the reduced mesh, then draw its faces from far to near.
export function software(canvas: HTMLCanvasElement, star: HTMLCanvasElement, groups: Assembly[]) {
  const g = canvas.getContext('2d')!
  const faces = groups.flatMap(({ vertices: v }, index) =>
    Array.from({ length: v.length / (stride * 4) }, (_, i) => ({
      index,
      v,
      p: i * stride * 4,
      points: new Float32Array(8),
      depth: 0
    }))
  )
  const shade = (r: number, g: number, b: number, f: number) =>
    'rgb(' + Math.round(r * f) + ',' + Math.round(g * f) + ',' + Math.round(b * f) + ')'
  const palette = [
    [32, 42, 56],
    [114, 128, 155],
    [13, 33, 68],
    [239, 224, 203],
    [255, 182, 78],
    [101, 224, 255],
    [10, 87, 121],
    [31, 39, 56],
    [119, 54, 24]
  ].map(rgb => Array.from({ length: 96 }, (_, i) => shade(rgb[0], rgb[1], rgb[2], (i + 1) / 40)))
  // Attach the conductor strips and lit service decks to each projected quad.
  // Interpolation keeps the far and near edges aligned without texture copies.
  function deck(p: Float32Array, mat: Finish, seed: number, scale: number, hot: boolean) {
    const u0 = p[2] - p[0],
      u1 = p[3] - p[1],
      v0 = p[6] - p[0],
      v1 = p[7] - p[1]
    const area = Math.abs(u0 * v1 - u1 * v0) * scale * scale
    if (area < 16) return
    const du = p[4] - p[6] - u0,
      dv = p[5] - p[7] - u1
    const line = (u: number, v: number, width: number) => {
      const x = p[0] + v * v0,
        y = p[1] + v * v1
      const dx = u0 + v * du,
        dy = u1 + v * dv
      g.moveTo(x + u * dx, y + u * dy)
      g.lineTo(x + (u + width) * dx, y + (u + width) * dy)
    }
    if (mat === Finish.Prism) {
      g.beginPath()
      line(0, 0.5, 1)
      g.strokeStyle = '#00bbff80'
      g.lineWidth = 0.046
      g.stroke()
      g.strokeStyle = '#49deff'
      g.lineWidth = 0.018
      g.stroke()
      g.strokeStyle = '#d8ffff'
      g.lineWidth = 0.004
      g.stroke()
    }
    const copper = hot || mat === Finish.Graphite
    g.beginPath()
    line(0.04, 0.06, 0.92)
    line(0.04, 0.95, 0.92)
    if (copper) {
      line(0.08, 0.28, 0.58)
      line(0.64, 0.32, 0.28)
      line(0.36, 0.78, 0.48)
    }
    g.strokeStyle = copper ? '#ffae638c' : '#e4efff91'
    g.lineWidth = 0.0025
    g.stroke()
    if (mat === Finish.Solar) return
    g.beginPath()
    const dots = Math.min(copper ? 48 : 12, Math.ceil(area / 9))
    for (let j = 0; j < dots; j++) {
      const u = ((seed * 43.9 + j * (0.618 + 0.099 * seed)) % 1) * 0.88 + 0.04
      const v = ((seed * 19.7 + j * (0.213 + 0.037 * j)) % 1) * 0.92 + 0.04
      line(u, v, j % 5 === 0 ? 0.065 : 0.021)
    }
    line(0.1, 0.07, seed * 0.46)
    line(0.71, 0.95, 0.16)
    g.strokeStyle = seed > 0.82 && !copper ? '#8eeaff' : hot ? '#ffb459' : '#fcd298ce'
    g.lineWidth = Math.max(0.0027, 0.75 / scale)
    g.stroke()
  }
  return {
    draw(_time: number, rotations: number[][]) {
      const scale = canvas.width / (2 * extent)
      g.setTransform(scale, 0, 0, -scale, canvas.width * 0.5, canvas.height * 0.5)
      g.clearRect(-extent, -extent, extent * 2, extent * 2)
      for (const face of faces) {
        const { points, v, p, index } = face
        const m = rotations[index]
        face.depth = 0
        for (let j = 0; j < 4; j++) {
          const k = p + stride * j
          const [x, y, z] = transform(m, v[k], v[k + 1], v[k + 2])
          const f = 1 / (1 - 0.13 * z)
          points[j * 2] = x * f
          points[j * 2 + 1] = y * f
          face.depth += z
        }
      }
      faces.sort((a, b) => a.depth - b.depth)
      let sunDrawn = false
      g.lineJoin = 'round'
      for (const { points: pt, v, p, index, depth } of faces) {
        if (!sunDrawn && depth > 0) {
          g.drawImage(star, sun[0] - 2 * radius, sun[1] - 2 * radius, radius * 4, radius * 4)
          sunDrawn = true
        }
        const [nx, ny, nz] = transform(rotations[index], v[p + 3], v[p + 4], v[p + 5])
        const s = nz < 0 ? -1 : 1
        const side = s * (nx * 0.78 + ny * 0.65)
        const sunward = s * ((sun[0] - pt[0]) * nx + (sun[1] - pt[1]) * ny - depth * 0.25 * nz)
        const mat = v[p + 8]
        const k =
          mat === Finish.Window || mat === Finish.Signal
            ? 43
            : 22 +
              v[p + 9] * 17 +
              20 * Math.max(0, side) +
              9 * (1 - Math.abs(nz)) +
              19 * Math.max(0, sunward) +
              (mat === Finish.Alloy ? 38 : 12) *
                Math.pow(Math.max(0, s * (nx * 0.47 + ny * 0.39 + nz * 0.79)), 18) +
              18 * Math.max(0, -side - 0.5)
        const hot = sunward > 0.28 && index >= 2 && (mat === Finish.Alloy || mat === Finish.Graphite)
        g.fillStyle = palette[hot ? 8 : mat][Math.min(95, Math.round(hot ? k * (0.42 + v[p + 9] * 0.39) : k))]
        g.beginPath()
        g.moveTo(pt[0], pt[1])
        for (let j = 2; j < 8; j += 2) g.lineTo(pt[j], pt[j + 1])
        g.closePath()
        g.fill()
        if (
          mat === Finish.Frame &&
          Math.abs((pt[2] - pt[0]) * (pt[7] - pt[1]) - (pt[3] - pt[1]) * (pt[6] - pt[0])) > 0.0004
        ) {
          const f = v[p + 9]
          g.strokeStyle = '#f7d4a763'
          g.lineWidth = 0.0017
          g.stroke()
          g.strokeStyle = f > 0.91 ? '#74e0ff' : '#ffc06c'
          g.lineWidth = 0.0048
          g.beginPath()
          for (let i = 0; i < 3; i++) {
            const t = ((f * 31 + i * 0.71) % 1) * 0.82
            const u = (f * 79 + i * 0.33) % 1
            const x = pt[0] + t * (pt[2] - pt[0]) + u * (pt[6] - pt[0])
            const y = pt[1] + t * (pt[3] - pt[1]) + u * (pt[7] - pt[1])
            g.moveTo(x, y)
            g.lineTo(x + 0.089 * (pt[2] - pt[0]), y + 0.089 * (pt[3] - pt[1]))
          }
          g.stroke()
        }
        const cells = mat === Finish.Solar || mat === Finish.Prism
        if (cells || mat === Finish.Alloy || mat === Finish.Graphite) {
          g.strokeStyle = cells ? '#86d3ec77' : '#142032c0'
          g.lineWidth = 0.002
          g.stroke()
          const n = cells ? 8 : 2
          g.beginPath()
          for (let j = 1; j < n; j++) {
            const a = j / n,
              b = 1 - a
            g.moveTo(pt[0] * a + pt[6] * b, pt[1] * a + pt[7] * b)
            g.lineTo(pt[2] * a + pt[4] * b, pt[3] * a + pt[5] * b)
            if (n > 3) {
              g.moveTo(pt[0] * a + pt[2] * b, pt[1] * a + pt[3] * b)
              g.lineTo(pt[6] * a + pt[4] * b, pt[7] * a + pt[5] * b)
            }
          }
          g.lineWidth = 0.00135
          g.stroke()
          deck(pt, mat, v[p + 9], scale, hot)
        }
      }
    },
    dispose() {
      faces.length = 0
    }
  }
}
