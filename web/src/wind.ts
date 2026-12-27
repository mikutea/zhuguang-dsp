// Ribbons are swept along a centre line in the plane of the drawing. Each
// section twists in depth and projects separately, from the pinned root out.
type G = CanvasRenderingContext2D
type Curve = [number, number, number, number, number, number, number, number]
type V = { x: number; y: number; z: number }
type Material = { core: string; light: string; shadow: string; edge: string; thread: string }
const rose = { core:'#ee8793', light:'#ffb7ae', shadow:'#ab506d', edge:'#984764', thread:'#ffdbb4' }
const ash = { core:'#c56a87', light:'#ee99a6', shadow:'#733e65', edge:'#904360', thread:'#ffb4ad' }
const ink = { core:'#323974', light:'#5265a6', shadow:'#181831', edge:'#141929', thread:'#8ad0fd' }
const teal = { core:'#156784', light:'#36a8b4', shadow:'#093456', edge:'#163456', thread:'#fbe6a1' }
const night = { core:'#184767', light:'#237b92', shadow:'#102442', edge:'#142444', thread:'#eeb870' }

function ribbon(g: G, t: number, path: Curve, width: number, kick: number, phase: number,
                colour: Material, fabric = false) {
  const [a,b,c,d,e,f,x,y] = path
  const count = fabric ? 52 : 28
  const axis: V[] = []
  const half: V[] = []
  const omega = t * 2.45 + phase
  const gust = .83 + .27 * Math.sin(t * 1.43 - .82)
  for (let i = 0; i <= count; i++) {
    const u = i / count, v = 1 - u
    const swing = omega - (fabric ? 4.6 : 3.75) * u
    const force = kick * u * Math.sqrt(u) * gust
    const lift = Math.sin(swing) + .39 * Math.cos(1.72 * swing + phase)
    axis.push({
      x: a*v*v*v + 3*c*v*v*u + 3*e*v*u*u + x*u*u*u + force * .38 * Math.cos(swing),
      y: b*v*v*v + 3*d*v*v*u + 3*f*v*u*u + y*u*u*u + force * lift,
      z: force * .77 * Math.cos(swing + .32)
    })
  }
  for (let i = 0; i <= count; i++) {
    const u = i / count
    const p = axis[Math.max(i-1,0)], q = axis[Math.min(i+1,count)]
    const dx = q.x-p.x, dy = q.y-p.y, dz = q.z-p.z
    const xy = Math.max(.1, Math.hypot(dx,dy))
    const len = Math.hypot(xy,dz)
    const twist = (fabric ? .96 : .54) * Math.sin(7*u - omega*.76)
    const r = width * (fabric ? (.46 + .52 * Math.sin(u * 2.62)) : Math.pow(Math.sin(Math.PI*u),.96)*(1-.62*u))
    const normal = r * Math.cos(twist) / xy
    const binormal = r * Math.sin(twist) / len
    half.push({ x: -dy * normal - dx * dz / xy * binormal,
      y: dx * normal - dy * dz / xy * binormal, z: xy * binormal })
  }
  function point(i:number, side:number) {
    const p = axis[i], n = half[i]
    const k = 2300 / (2300 - p.z - n.z * side)
    return [a + (p.x + n.x * side - a) * k, b + (p.y + n.y * side - b) * k] as const
  }
  function band(lo:number, hi:number, fill:string | CanvasGradient, stroke=false) {
    g.beginPath()
    g.moveTo(...point(0,lo))
    for (let i=1; i<=count; i++) g.lineTo(...point(i,lo))
    for (let i=count; i>=0; i--) g.lineTo(...point(i,hi))
    g.closePath()
    g.fillStyle=fill
    g.fill()
    if (stroke) {
      g.strokeStyle=colour.edge
      g.lineWidth=fabric ? 1.9 : .65
      g.stroke()
    }
  }
  const glaze = g.createLinearGradient(a,b,x,y)
  glaze.addColorStop(0,colour.shadow)
  glaze.addColorStop(.14,colour.core)
  glaze.addColorStop(.44 + .115 * Math.cos(omega*.7),colour.light)
  glaze.addColorStop(.78,colour.core)
  glaze.addColorStop(1,colour.shadow)
  band(-1,1,glaze,true)
  if (width<3) return
  g.save()
  g.globalAlpha=.44
  band(.32,1,colour.shadow)
  g.globalAlpha=.56
  band(-.91,-.66,colour.light)
  g.globalAlpha=.94
  band(-.94,-.94 + Math.min(.3,2.4/width),colour.thread)
  if (fabric) {
    g.globalAlpha=.31
    band(-.68,-.26,colour.core)
    g.globalAlpha=.34
    band(.18,.36,colour.shadow)
    g.globalAlpha=.86
    band(.73,.775,colour.thread)
    band(.83,.845,colour.thread)
    g.globalAlpha=.38
    band(-.49,-.44,colour.light)
    for (let j=9; j<count; j+=8) {
      g.beginPath()
      for (const [i,v] of [[j-2,.55],[j,.45],[j+2,.55],[j,.65]]) g.lineTo(...point(i,v))
      g.fillStyle=colour.thread
      g.fill()
    }
  }
  g.restore()
}

export function scarf(g:G,t:number) {
  // Both tails meet under the metal brooch at the base of the neck.
  ribbon(g,t,[595,492, 831,452, 969,792, 1550,520],83,138,1.04,night,true)
  ribbon(g,t,[597,480, 847,405, 888,124, 1538,255],111,157,.12,teal,true)
}

export function locks(g:G,t:number,pink:boolean) {
  if (pink) {
    // The long locks respond later than the temple strands.
    ribbon(g,t,[676,417, 889,540, 1064,271, 1173,545],14,97,.15,ash)
    ribbon(g,t,[712,321, 943,435, 1088,124, 1192,352],16,99,.8,rose)
    ribbon(g,t,[739,267, 917,424, 1180,52, 1133,267],4,77,1.16,rose)
    ribbon(g,t,[605,432, 763,536, 1020,679, 1073,521],8,82,.45,ash)
    ribbon(g,t,[634,544, 731,756, 871,701, 924,625],6,56,1.15,rose)
    ribbon(g,t,[693,215, 736,268, 894,292, 943,142],3,42,.29,rose)
    ribbon(g,t,[183,176, 80,312, 170,581, 290,542],6,36,.6,rose)
    ribbon(g,t,[258,87, 196,205, 309,345, 409,249],4,19,.74,rose)
    ribbon(g,t,[403,41, 516,14, 535,68, 612,45],3,22,-.3,rose)
  } else {
    ribbon(g,t,[434,87, 597,148, 706,81, 743,117],10,43,.5,ink)
    ribbon(g,t,[530,141, 581,133, 732,241, 768,129],5,37,1,ink)
    ribbon(g,t,[498,222, 607,261, 705,245, 716,317],8,47,.16,ink)
    ribbon(g,t,[492,295, 511,382, 646,392, 661,295],6,50,1.2,ink)
    ribbon(g,t,[327,62, 364,-18, 509,19, 546,27],3,29,.63,ink)
    ribbon(g,t,[325,67, 436,127, 495,208, 568,160],4,29,-.32,ink)
    ribbon(g,t,[305,80, 293,132, 235,158, 247,239],3,12,.3,ink)
  }
}

// Silken folds trailing behind the nearer shoulder, shaded by their angle.
const ivory = { core:'#efdae0', light:'#fff7e0', shadow:'#957eaa', edge:'#5d506f', thread:'#ffd481' }
const opal = { core:'#cfafbd', light:'#ffe8cf', shadow:'#665982', edge:'#705473', thread:'#e9aa60' }
export function mantle(g:G,t:number) {
  ribbon(g,t,[692,985, 1020,1092, 1410,721, 2215,1313],215,134,1.34,opal,true)
  ribbon(g,t,[695,984, 1180,893, 1424,673, 2223,1146],203,108,.91,ivory,true)
  ribbon(g,t,[780,1119, 1423,1109, 1490,589, 2327,1107],41,128,.91,night,true)
}
