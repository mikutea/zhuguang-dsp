// Each mounted industrial globe samples the clock of its own scene. Its GPU
// resources outlive a fit() or pause, but are released on deck unmount.
export const colonyClock = new WeakMap<Element, (seconds: number) => void>()
type Pen = CanvasRenderingContext2D
const unit = (x: number) => Math.max(0, Math.min(1, x))
function glow(g: Pen, x: number, y: number, radius: number, tint: string, amount: number) {
  if (amount <= 0) return
  g.save()
  g.globalAlpha *= unit(amount)
  g.globalCompositeOperation = 'lighter'
  const ramp = g.createRadialGradient(x, y, 0, x, y, radius)
  ramp.addColorStop(0, '#fffbd5')
  ramp.addColorStop(0.16, tint + 'bf')
  ramp.addColorStop(0.46, tint + '4a')
  ramp.addColorStop(1, tint + '00')
  g.fillStyle = ramp
  g.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  g.restore()
}

// Stations measured along the illuminated upper surface of the window ledge.
const sill = [[0, 796], [120, 756], [313, 695], [520, 636], [693, 590], [880, 550]] as const
const strips = [[429, 763], [784, 647], [1181, 575], [1502, 535]] as const
const phase = (t: number) => .5 + .5 * Math.sin(t)

export function factoryLine(root: Element | null) {
  const canvas = root?.querySelector<HTMLCanvasElement>('.plant-line')
  if (!canvas || !canvas.clientWidth) return
  const g = canvas.getContext('2d')
  if (!g) return
  const colony = root?.querySelector('.colony')
  const scale = Math.min(1.45, (canvas.clientWidth * (devicePixelRatio || 1)) / 1536)
  canvas.width = Math.max(1, Math.round(1536 * scale))
  canvas.height = Math.max(1, Math.round(1024 * scale))
  g.setTransform(canvas.width / 1536, 0, 0, canvas.height / 1024, 0, 0)
  return (time: number) => {
    g.clearRect(0, 0, 1536, 1024)
    if (colony) colonyClock.get(colony)?.(time)
    // The sweep stays below the open glass and stops at the pilot's sleeve.
    const travel = (time % 14) / 14
    const x = travel * 880
    for (let i = 1; i < sill.length; i++) {
      const [x1, y1] = sill[i]
      if (x > x1) continue
      const [x0, y0] = sill[i - 1]
      const y = y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)
      const strength = Math.sin(Math.PI * travel) ** 2
      glow(g, x, y, 128, '#ff9636', .42 * strength)
      glow(g, x, y, 24, '#ffd592', .7 * strength)
      break
    }
    for (let i = 0; i < strips.length; i++) {
      const [x, y] = strips[i]
      glow(g, x, y, 78, '#33e7ff', .08 + .23 * phase(time * 1.4 - i * 1.2))
    }
    // Warm edge light on the two figures, instrument pulse and floor bounce.
    const rim = .12 + .17 * phase(time * .89)
    glow(g, 942, 276, 104, '#ff9756', rim)
    glow(g, 1257, 165, 80, '#ffa865', rim)
    glow(g, 1019, 294, 25, '#ffd987', .7 * phase(time * 1.68) ** 11)
    glow(g, 1319, 302, 25, '#ffcd75', .8 * phase(time * 1.43 + 1.6) ** 8)
    const beacon = phase(time * 2.11)
    glow(g, 1323, 376, 46, '#14e4ff', .32 * beacon)
    glow(g, 1323, 342 + 78 * phase(time * 1.7), 12, '#36eaff', .33 + .46 * beacon)
    glow(g, 1175, 878, 89, '#59e8fb', .1 + .16 * beacon)
  }
}
