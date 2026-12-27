// The assemblies turn in their own inclined orbits. Coordinates are in
// shell radii, +Y is north and +Z faces the observer. Both renderers use this mesh.
export type Vector = [number, number, number]
type Occluder = (m: number[], x: number, y: number) => number
type Lamp = { point: Vector; cool: boolean; phase: number; size: number }
export type Assembly = {
  tilt: number
  roll: number
  speed: number
  vertices: Float32Array
  lamps: Lamp[]
  transmission: Occluder
}
export const extent = 1.32
export const stride = 10
export const sun: Vector = [0, 0, 0]
export const radius = 0.286
const pi = Math.PI
const tau = 2 * pi
const { sin, cos } = Math

export function orientation({ tilt, roll, speed }: Assembly, t: number, turn = 0) {
  // Slow independent precession changes the silhouette with the surface spin.
  const node = roll + 0.34 * sin(speed * t * 0.86)
  const pitch = tilt + 0.057 * sin(speed * t * 1.29)
  const cr = cos(node),
    sr = sin(node),
    cx = cos(pitch),
    sx = sin(pitch)
  const a = (speed * t) % tau,
    ca = cos(a),
    sa = sin(a)
  // Column-major Rz(roll) Rx(tilt) Ry(spin).
  const m = [
    cr * ca - sr * sx * sa,
    sr * ca + cr * sx * sa,
    -cx * sa,
    -sr * cx,
    cr * cx,
    sx,
    cr * sa + sr * sx * ca,
    sr * sa - cr * sx * ca,
    cx * ca
  ]
  // The drag gesture pans the camera around all of the mechanical layers.
  if (turn) {
    const c = cos(turn),
      s = sin(turn)
    for (let i = 0; i < 9; i += 3) {
      const x = m[i],
        z = m[i + 2]
      m[i] = x * c + z * s
      m[i + 2] = z * c - x * s
    }
  }
  return m
}

export function transform(m: number[], x: number, y: number, z: number): Vector {
  return [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z]
}

export enum Finish {
  Frame,
  Alloy,
  Solar,
  Edge,
  Window,
  Signal,
  Prism,
  Graphite
}

// A spherical band has independent radius, spin axis and angular velocity.
// Size and sector counts stay fixed with the resolution of the drawing buffer.
type Orbit = { r: number; tilt: number; roll: number; speed: number; count: number; half: number }
const belts: Orbit[] = [
  { r: 1, tilt: 0.968, roll: 0.755, speed: 0.074, count: 48, half: 0.307 },
  { r: 0.894, tilt: -0.781, roll: 0.449, speed: -0.112, count: 40, half: 0.119 },
  { r: 0.787, tilt: 0.61, roll: -0.184, speed: 0.128, count: 42, half: 0.091 },
  { r: 0.677, tilt: 0.696, roll: 1.304, speed: -0.166, count: 38, half: 0.105 }
]

const sub = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
function normal(a: Vector, b: Vector, c: Vector): Vector {
  const [u, v, w] = sub(b, a),
    [x, y, z] = sub(c, a)
  const i = v * z - w * y,
    j = w * x - u * z,
    k = u * y - v * x
  const length = Math.hypot(i, j, k) || 1
  return [i / length, j / length, k / length]
}

// Intersect the camera ray with the near side of each rotating belt.
// The sun can disappear behind collectors when the user turns the camera.
function transmission({ r, half, count }: Orbit, gaps: Set<number>): Occluder {
  return (m, x, y) => {
    const d = x * x + y * y,
      a = 1 + 0.13 * 0.13 * d
    const z = (0.13 * d + Math.sqrt(Math.max(0, r * r * a - d))) / a
    const k = 1 - 0.13 * z
    const sample = (i: number) => (m[i] * x * k + m[i + 1] * y * k + m[i + 2] * z) / r
    const latitude = Math.asin(Math.min(1, Math.max(-1, sample(3))))
    const longitude = (Math.atan2(sample(6), sample(0)) + tau) % tau
    if (gaps.has(Math.floor((longitude * count) / tau))) return 1
    const t = Math.min(1, Math.max(0, 0.5 + 16 * (Math.abs(latitude) - half)))
    return t * t * (3 - 2 * t)
  }
}

export function buildShell(simple = false, lattice = false): Assembly[] {
  if (lattice) return [geodesic(simple),
    buildBelt({...belts[1],r:.86,half:.105,tilt:.77,roll:.56},1,simple)]
  return belts.map((belt, layer) => buildBelt(belt, layer, simple))
}

function buildBelt(belt: Orbit, layer: number, simple: boolean): Assembly {
  const { r, half, count, tilt, roll, speed } = belt
  let seed = 34797 + 817 * layer
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const data: number[] = [],
    lamps: Lamp[] = []
  const gaps = new Set<number>()
  const outer = layer === 0,
    aqua = layer === 1
  // Use longitude in sectors and latitude in half-widths. Height above the
  // shell is independent of both so the decks really project above the rim.
  function at(u: number, v: number, height = 0): Vector {
    const lng = (tau * u) / count,
      lat = v * half
    const radius = r + height
    return [radius * cos(lng) * cos(lat), radius * sin(lat), radius * sin(lng) * cos(lat)]
  }
  function quad(
    a: Vector,
    b: Vector,
    c: Vector,
    d: Vector,
    mat: Finish,
    key: number,
    u = 0,
    v = 0,
    w = 1,
    h = 1
  ) {
    const n = normal(a, b, d)
    const put = (p: Vector, s: number, t: number) => data.push(...p, ...n, s, t, mat, key)
    put(a, u, v)
    put(b, u + w, v)
    put(c, u + w, v + h)
    put(d, u, v + h)
  }
  function tile(
    i: number,
    j: number,
    b: number,
    t: number,
    height: number,
    m: Finish,
    key: number,
    steps = 1,
    rows = 1
  ) {
    for (let row = 0; row < rows; row++)
      for (let s = 0; s < steps; s++) {
        const x = i + ((j - i) * s) / steps,
          y = b + ((t - b) * row) / rows
        const w = (j - i) / steps,
          h = (t - b) / rows
        quad(
          at(x, y, height),
          at(x + w, y, height),
          at(x + w, y + h, height),
          at(x, y + h, height),
          m,
          key,
          s / steps,
          row / rows,
          1 / steps,
          1 / rows
        )
      }
  }
  function beacon(u: number, v: number, height: number, cool: boolean, size: number) {
    lamps.push({ point: at(u, v, height), phase: tau * rand(), size, cool })
  }
  // Enclosed service channels with a sunlit inner face and two edge rails.
  function rail(i: number, j: number, b: number, t: number, base: number, h: number, m: Finish, key: number) {
    tile(i, j, b, t, h, m, key)
    if (!simple) {
      tile(i, j, b, t, base, Finish.Frame, key)
      for (const v of [b, t]) {
        quad(at(i, v, base), at(j, v, base), at(j, v, h), at(i, v, h), Finish.Frame, key)
      }
      for (const u of [i, j]) {
        quad(at(u, b, base), at(u, t, base), at(u, t, h), at(u, b, h), Finish.Frame, key)
      }
    }
  }
  // A lattice trestle remains exposed at each gap between the collectors.
  function bridge(x: number, y: number, from: number, to: number, thick: number, h: number) {
    const inSector = Math.abs(to - from) > 0.35
    const u = inSector ? thick : 0,
      v = inSector ? 0 : thick
    quad(
      at(x - u, from - v, h),
      at(y - u, to - v, h),
      at(y + u, to + v, h),
      at(x + u, from + v, h),
      Finish.Alloy,
      0.22
    )
  }
  const band = outer ? Finish.Solar : aqua ? Finish.Prism : Finish.Graphite
  const depth = outer ? 0.024 : 0.017
  const railWidth = outer ? 0.03 : 0.066
  for (let i = 0; i < count; i++) {
    const key = rand(),
      v = rand()
    const bay = i % (outer ? 16 : aqua ? 10 : 13)
    const gap = outer ? bay === 0 || bay === 1 || bay === 8 : bay === 3
    if (gap) gaps.add(i)
    const start = i + 0.011,
      end = i + 0.989
    for (const side of [-1, 1]) {
      const rim = side * (outer ? 0.89 : 0.98)
      rail(i, i + 1, rim - railWidth, rim + railWidth, -depth, 0.005, Finish.Alloy, key)
      if (!simple) {
        tile(i + 0.1, i + 0.92, rim - 0.021, rim + 0.021, 0.0055, Finish.Frame, key)
        if (v > 0.55 || aqua)
          tile(i + 0.08, i + 0.46, rim - 0.009, rim + 0.009, 0.0062, aqua ? Finish.Signal : Finish.Window, v)
        // Separate modules on the rim make the silhouette change as it turns.
        if ((side > 0 ? key : v) > 0.69) {
          const A = rim + side * railWidth
          const B = A + side * (0.035 + v * 0.16)
          rail(i + 0.12, i + 0.75, A, B, -0.007, 0.007 + v * 0.011, Finish.Frame, v)
          tile(i + 0.21, i + 0.67, A, (A + B) * 0.5, 0.008 + v * 0.011, Finish.Alloy, key)
          if (key > 0.74) {
            rail(i + 0.45, i + 0.49, B, B + 0.014 * side, -0.003, 0.049, Finish.Alloy, key)
            beacon(i + 0.47, B, 0.05, false, 0.018)
          }
        }
      }
    }
    if (!simple && (outer || layer === 2)) {
      // Two unpressurised gantries outside the envelope. Their tiny support
      // towers stand proud of both edges at regular service intervals.
      for (const side of [-1, 1]) {
        const lat = side * (outer ? 1.11 : 1.34),
          h = outer ? 0.012 : 0.008
        tile(i, i + 1, lat - 0.009, lat + 0.009, h, Finish.Alloy, key)
        if (i % 2 === 1) {
          rail(i - 0.018, i + 0.018, side * 0.93, lat, -0.012, h, Finish.Frame, key)
          tile(i - 0.027, i + 0.026, lat - 0.022, lat + 0.022, h + 0.001, Finish.Window, key)
        }
        if (i % 6 === 2) {
          rail(
            i - 0.044,
            i + 0.044,
            side * 0.92,
            side * (outer ? 1.17 : 1.48),
            -0.02,
            h + 0.02,
            Finish.Alloy,
            0.52
          )
          beacon(i, lat, h + 0.027, aqua || outer, 0.041)
        }
      }
    }
    if (gap) {
      bridge(i + 0.01, i + 0.98, -0.86, 0.86, 0.015, -0.012)
      bridge(i + 0.015, i + 0.982, 0.86, -0.86, 0.014, -0.013)
      rail(i + 0.02, i + 0.98, -0.027, 0.027, -0.018, -0.01, Finish.Frame, v)
    } else if (outer) {
      // Offset armour and blue photovoltaic tiles with missing sections,
      // exposing the service deck underneath. No two banks are mirrored.
      const shift = [-0.07, -0.07, 0.03, 0.03, 0.03, 0.12, 0.12, 0.03][i % 8]
      const lower = shift - 0.388,
        upper = shift + 0.388
      const n = simple ? 1 : 3
      tile(start, end, lower, upper, 0.005, band, key, n, simple ? 1 : 4)
      for (const side of [-1, 1]) {
        const edge = side < 0 ? lower : upper
        const cut = side < 0 ? key : v
        const from = side * (0.79 + (cut > 0.74 ? 0.25 : cut > 0.26 ? 0.145 : 0.02))
        if (cut > 0.16) {
          tile(start, end, edge + side * 0.02, from, 0.001, Finish.Alloy, cut, n, simple ? 1 : 4)
        } else {
          tile(start, end, edge, from, -0.015, Finish.Frame, key)
          if (!simple) tile(i + 0.02, i + 0.69, edge, edge + side * 0.12, -0.007, Finish.Alloy, v)
        }
        if (!simple) {
          rail(i, i + 1, edge - 0.013, edge + 0.013, -depth, 0.012, Finish.Frame, v)
          tile(
            i + 0.09,
            i + 0.8,
            edge - 0.005,
            edge + 0.005,
            0.013,
            v < 0.82 ? Finish.Alloy : Finish.Signal,
            key
          )
          if (cut > 0.8) {
            rail(i + 0.16, i + 0.78, from - 0.018, from + 0.014, -0.02, 0.012, Finish.Alloy, v)
          }
        }
      }
    } else {
      const m = !aqua && (i % 8 === 1 || i % 8 === 2) ? Finish.Alloy : band
      tile(start, end, -0.915, 0.915, 0.002, m, key, simple ? 1 : 3, simple ? 1 : 4)
      if (!simple) {
        rail(i + 0.02, i + 0.98, -0.967, -0.91, -depth, 0.005, Finish.Frame, key)
        tile(i + 0.07, i + 0.96, 0.8, 0.848, 0.004, aqua ? Finish.Signal : Finish.Alloy, v)
      }
    }
    if (!simple || i % 2 === 0) {
      // The node spans both banks, with a lit docking socket on its end.
      const w = i % 4 === 0 ? 0.052 : 0.021
      rail(i - w, i + w, -0.912, 0.912, -depth, 0.009, Finish.Frame, key)
      if (!simple) {
        for (const side of [-1, 1]) {
          const a = side * 0.91
          tile(i - w * 0.6, i + w * 0.6, a - side * 0.32, a, 0.01, Finish.Alloy, key)
          if (i % 4 !== 0) continue
          rail(i - 0.082, i + 0.082, a - 0.091, a + 0.091, -0.005, 0.018, Finish.Alloy, v)
          tile(
            i - 0.045,
            i + 0.045,
            a - 0.043,
            a + 0.043,
            0.019,
            layer < 2 ? Finish.Signal : Finish.Window,
            v
          )
        }
      }
      if (i % 4 === 0) {
        beacon(i, 0.91, 0.02, layer < 2, outer ? 0.075 : 0.049)
        if (outer || aqua) beacon(i, -0.91, 0.02, aqua, 0.048)
      }
    }
  }
  return {
    tilt,
    roll,
    speed,
    vertices: new Float32Array(data),
    lamps,
    transmission: transmission(belt, gaps)
  }
}

// A geodesic layer in construction. Adjacent faces use the same great-circle
// arcs and docking nodes. The polar panels leave an open equatorial window.
function geodesic(simple: boolean): Assembly {
  const data: number[] = [], lamps: Lamp[] = []
  const units = 16, rows = 8
  const grid = (i: number, j: number, r=1): Vector => {
    const a = tau * (i + .5 * (j%2)) / units, b = (j-rows/2)*pi/rows
    return [r*cos(a)*cos(b),r*sin(b),r*sin(a)*cos(b)]
  }
  function place(a:Vector,b:Vector,v:number,height=1): Vector {
    const p=a.map((x,k)=>x+(b[k]-x)*v)
    const f=height/Math.hypot(...p)
    return [p[0]*f,p[1]*f,p[2]*f]
  }
  function quad(a:Vector,b:Vector,c:Vector,d:Vector,mat:Finish,key:number,u=1,v=1) {
    const n=normal(a,b,d)
    data.push(...a,...n,0,0,mat,key,...b,...n,u,0,mat,key,
              ...c,...n,u,v,mat,key,...d,...n,0,v,mat,key)
  }
  function beam(a:Vector,b:Vector) {
    const side=normal([0,0,0],a,b)
    const steps=simple ? 2 : 6
    const point=(i:number,d:number,h:number) => {
      const p=place(a,b,i/steps,h)
      return p.map((x,k)=>x+d*side[k]) as Vector
    }
    for(let k=0;k<steps;k++) {
      const bar=(left:number,right:number,h:number,m:Finish) =>
        quad(point(k,left,h),point(k+1,left,h),point(k+1,right,h),point(k,right,h),m,k/steps)
      bar(-.010,.010,1.003,Finish.Frame)
      if(simple) continue
      bar(-.003,.003,1.005,k%3===0 ? Finish.Window : Finish.Edge)
      for(const sign of [-1,1]) {
        const w = sign*.01
        quad(point(k,w,.985),point(k+1,w,.985),point(k+1,w,1.003),point(k,w,1.003),Finish.Graphite,.35)
      }
    }
  }
  function sail(a:Vector,b:Vector,c:Vector,key:number) {
    const n=simple ? 2 : 5
    const at=(i:number,j:number)=>place(place(a,b,i/n),place(c,b,i/n),j/n,.994)
    for(let i=0;i<n;i++)for(let j=0;j<n;j++) {
      quad(at(i,j),at(i+1,j),at(i+1,j+1),at(i,j+1), key>.8?Finish.Prism:Finish.Solar,key,.68,.7)
    }
  }
  for(let j=0;j<=rows;j++) {
    const pole=j===0||j===rows
    for(let i=0;i<units;i++) {
      const a=grid(i,j), b=grid(i+1,j)
      if(j===4 && i%8!==0) continue
      if(!pole && j!==4) beam(a,b)
      if(!pole||i===0) {
        const vertex=(dx:number,dy:number,h:number) => grid(i+dx,j+dy,h)
        if(!pole) {
          const w=.085/cos((j-rows/2)*pi/rows)
          quad(vertex(-w,0,1.018),vertex(0,.092,1.018),vertex(w,0,1.018),vertex(0,-.092,1.018),Finish.Alloy,.71)
          quad(vertex(-w*.47,0,1.019),vertex(0,.044,1.019),vertex(w*.47,0,1.019),vertex(0,-.044,1.019),Finish.Signal,.57)
        }
        lamps.push({point:grid(i,j,1.022),cool:(i+j)%3!==0,phase:i*2.1+j,size:.051})
      }
      if(j===rows) continue
      const c=grid(i+(j%2),j+1), d=grid(i+(j%2)-1,j+1)
      // Preserve a clear equatorial slot for the revolving inner collector.
      if (j!==3 || (i+1)%8===0) beam(a,c)
      if(j>0 && j<rows-1 && (j!==3 && j!==4 || i%8===0)) beam(a,d)
      const key=(i*67+j*13)%101/101
      if((j<=1||j>=6||((j===2||j===5)&&i%4<2)) && key>.12){
        if(j>0) sail(a,b,c,key)
        if(j<rows-1) sail(c,d,a,1-key)
      }
    }
  }
  return {tilt:.045,roll:-.46,speed:.048,vertices:new Float32Array(data),lamps,transmission:()=>1}
}
