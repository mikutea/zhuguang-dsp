type Paint = CanvasRenderingContext2D

export function glow(g: Paint, rgb: string) {
  const gradient = g.createRadialGradient(0, 0, 0, 0, 0, 1)
  gradient.addColorStop(0, '#ffffff')
  gradient.addColorStop(0.07, 'rgba(' + rgb + ',.92)')
  gradient.addColorStop(0.19, 'rgba(' + rgb + ',.45)')
  gradient.addColorStop(0.44, 'rgba(' + rgb + ',.14)')
  gradient.addColorStop(1, 'rgba(' + rgb + ',0)')
  return gradient
}

export function light(
  g: Paint,
  tint: CanvasGradient,
  x: number,
  y: number,
  size: number,
  power: number,
  streak = 0
) {
  g.save()
  g.globalAlpha *= power
  g.globalCompositeOperation = 'lighter'
  g.translate(x, y)
  g.scale(size, size)
  g.fillStyle = tint
  g.fillRect(-1, -1, 2, 2)
  if (streak) {
    g.scale(streak, 0.085)
    g.fillRect(-1, -1, 2, 2)
  }
  g.restore()
}

export function fade(from: number, to: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)))
  return t * t * (3 - t * 2)
}
