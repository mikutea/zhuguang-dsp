import fragment from './earth.frag.glsl?raw'

type Mode = 'login' | 'overview' | 'section'
type Frame = ReturnType<typeof frame>
type Maps = [HTMLImageElement, HTMLImageElement]
type Renderer = {
  fit: (box: Frame, dpr: number) => void
  draw: (ground: number, cloud: number) => void
  dispose: () => void
}

// Two points and the initial tangent define the whole projected limb. Use
// bottom-left CSS coordinates throughout, independent of the drawing budget.
function frame(w: number, h: number, mode: Mode) {
  const overview = mode === 'overview'
  const narrow = overview && w < 760
  const portrait = !overview && (w / h <= 0.875 || (w <= 660 && w / h <= 1.15))
  // Keep the luminous horizon below the sign-in controls, also on short screens.
  const left = overview ? (narrow ? 90 : Math.min(130, h * 0.2))
    : portrait ? Math.max(32, Math.min(h * .108, (h - 656) * .55))
    : Math.min(h * .167, Math.max(34, (h - 405) * .49))
  const run = w * (overview ? (narrow ? 0.86 : 0.54) : portrait ? .76 : .594)
  const rise = left
  const slope = Math.atan2(rise, run)
  const start = slope * (overview ? -0.13 : 0.39)
  const radius = Math.hypot(run, rise) / (2 * Math.sin(slope - start))
  const cx = -radius * Math.sin(start),
    cy = left - radius * Math.cos(start)
  const air = Math.max(0.55, Math.min(1.45, left / (overview ? 140 : 270)))
  const reach = radius + air * 76
  const width = Math.min(w, Math.ceil(cx + Math.sqrt(reach * reach - cy * cy)))
  const height = Math.min(h, Math.ceil(left + 76 * air + (overview ? radius * (1 - Math.cos(start)) : 0)))
  const roll = start + 0.75 * (slope - start)
  const tilt = portrait ? 0.37 : overview ? 0.53 : 0.51
  return { w, h, mode, width, height, cx, cy, radius, air, narrow, roll, tilt }
}

function resize(canvas: HTMLCanvasElement, f: Frame, ratio: number, maxPixels: number) {
  const scale = Math.min(ratio, Math.sqrt(maxPixels / (f.width * f.height)), 2800 / f.width)
  const width = Math.max(1, Math.round(scale * f.width))
  const height = Math.max(1, Math.round(scale * f.height))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
}

// The texture strip covers 0 to 56.25 degrees north. Store only intensity
// in GPU memory, and scale down for devices with a smaller texture limit.
function scaled(image: HTMLImageElement, limit: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.min(limit, image.naturalWidth)
  canvas.height = Math.round((canvas.width * 5) / 32)
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

function hardware(gl: WebGL2RenderingContext, maps: Maps): Renderer {
  const program = gl.createProgram()!
  function attach(kind: number, source: string) {
    const shader = gl.createShader(kind)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(
    gl.VERTEX_SHADER,
    '#version 300 es\nvoid main(){ gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.); }'
  )
  attach(gl.FRAGMENT_SHADER, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reason = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(reason || 'Earth shader unavailable')
  }
  gl.useProgram(program)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const phase = uniform('phase')
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const textures = maps.map((image, i) => {
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(uniform(i ? 'clouds' : 'cities'), i)
    const field = image.naturalWidth > limit ? scaled(image, limit) : image
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, field)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, i ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.generateMipmap(gl.TEXTURE_2D)
    return texture
  })
  if (gl.getError() !== gl.NO_ERROR) {
    for (const texture of textures) gl.deleteTexture(texture)
    gl.deleteProgram(program)
    throw new Error('Earth texture upload failed')
  }
  return {
    fit(f, dpr) {
      resize(gl.canvas as HTMLCanvasElement, f, dpr, 840000)
      const w = gl.drawingBufferWidth,
        h = gl.drawingBufferHeight
      gl.viewport(0, 0, w, h)
      gl.uniform2f(uniform('pixel'), f.width / w, f.height / h)
      gl.uniform4f(uniform('globe'), f.cx, f.cy, f.radius, f.air)
      gl.uniform4f(uniform('axis'), Math.cos(f.roll), Math.sin(f.roll), Math.cos(f.tilt), Math.sin(f.tilt))
    },
    draw(ground, cloud) {
      gl.uniform2f(phase, ground, cloud)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      for (const texture of textures) gl.deleteTexture(texture)
      gl.deleteProgram(program)
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
}

function software(canvas: HTMLCanvasElement, maps: Maps): Renderer {
  const g = canvas.getContext('2d')!
  // Cache the two ray intersections and atmospheric scattering on resize.
  // During animation only the longitudes change.
  const width = 4096,
    height = (width * 5) / 32
  const [cities, clouds] = maps.map(image => {
    const plane = scaled(image, width)
    const rgba = plane.getContext('2d')!.getImageData(0, 0, width, plane.height).data
    const field = new Uint8Array(width * height)
    for (let i = 0; i < field.length; i++) field[i] = rgba[4 * i]
    return field
  })
  let image: ImageData, sky: Uint8ClampedArray, light: Float32Array
  let ground: Float32Array, weather: Float32Array
  function sample(field: Uint8Array, uv: Float32Array, at: number, shift: number) {
    const x = uv[at] + shift,
      y = uv[at + 1]
    const row = Math.floor(y) * width
    const a = row + (x & (width - 1)),
      b = row + ((x + 1) & (width - 1))
    const fx = x - Math.floor(x),
      fy = y - Math.floor(y)
    const top = field[a] + (field[b] - field[a]) * fx
    const bottom = field[a + width] + (field[b + width] - field[a + width]) * fx
    return (top + (bottom - top) * fy) / 255
  }
  return {
    fit(f) {
      resize(canvas, f, 1, 320000)
      const { width: w, height: h } = canvas
      image = g.createImageData(w, h)
      sky = new Uint8ClampedArray(w * h * 4)
      light = new Float32Array(w * h)
      ground = new Float32Array(w * h * 2)
      weather = new Float32Array(w * h * 2)
      const cr = Math.cos(f.roll),
        sr = Math.sin(f.roll)
      const ct = Math.cos(f.tilt),
        st = Math.sin(f.tilt)
      function hit(uv: Float32Array, i: number, x: number, y: number, r2: number, altitude: number) {
        const t = (Math.sqrt(72) - Math.sqrt(8 * (1 - r2) + (8 + r2) * altitude)) / (8 + r2)
        const z = 3 - Math.sqrt(8) * t
        const lon = Math.atan2(x * t, y * t * st + z * ct)
        const lat = Math.asin((y * t * ct - z * st) / Math.sqrt(1 + altitude))
        uv[i * 2] = width * (0.5 + lon / (2 * Math.PI)) - 0.5
        uv[i * 2 + 1] = Math.min(height - 1.001, Math.max(0, height - 0.5 - (lat * width) / (2 * Math.PI)))
      }
      for (let i = 0; i < w * h; i++) {
        const x = ((((i % w) + 0.5) * f.width) / w - f.cx) / f.radius
        const y = (((h - Math.floor(i / w) - 0.5) * f.height) / h - f.cy) / f.radius
        const r2 = x * x + y * y
        const d = ((1 - Math.sqrt(r2)) * f.radius) / f.air
        const depth = Math.abs(d)
        const a = Math.exp(-depth * 0.17),
          b = Math.exp(-depth * 0.072)
        const day = d >= 0 ? Math.exp(-d * 0.015) : 0
        const glow = Math.exp(-0.55 * d * d)
        const p = 4 * i
        sky[p] = 157 * glow + 68 * a + 12 * b + 21 * day
        sky[p + 1] = 122 * glow + 117 * a + 83 * b + 45 * day
        sky[p + 2] = 243 * a + 178 * b + 78 * day
        sky[p + 3] = d < 0 ? Math.min(255, sky[p + 2]) : 255
        if (d < 0) continue
        const u = x * cr - y * sr,
          v = x * sr + y * cr
        hit(ground, i, u, v, r2, 0)
        hit(weather, i, u, v, r2, 0.0023)
        light[i] = 0.32 + day * 0.68
      }
    },
    draw(planet, air) {
      const rgba = image.data
      rgba.set(sky)
      for (let i = 0; i < light.length; i++) {
        if (!light[i]) continue
        const city = sample(cities, ground, i * 2, planet * width)
        const cloud = sample(clouds, weather, i * 2, air * width)
        const haze = cloud * cloud * cloud
        const white = light[i] * haze * 204
        const hot = Math.max(0, city - 0.12) * (1 - 0.74 * haze) * Math.min(1, (1 - light[i]) * 6)
        const p = 4 * i
        rgba[p] += 4 + 377 * hot + white
        rgba[p + 1] += 14 + 181 * hot + 99 * hot * hot + white * 1.13
        rgba[p + 2] += 29 + 26 * hot + 148 * hot * hot + white * 1.34
      }
      g.putImageData(image, 0, 0)
    },
    dispose() {}
  }
}

export function earth(host: HTMLDivElement, repaint: () => void) {
  let canvas = document.createElement('canvas')
  let box: Frame | undefined, renderer: Renderer | undefined
  let ratio = 1,
    disposed = false
  const maps: Maps = [new Image(), new Image()]
  function fitCanvas() {
    if (!box) {
      canvas.style.display = 'none'
      return
    }
    canvas.style.cssText =
      'position:absolute;inset:auto auto 0 0;pointer-events:none;width:' +
      box.width +
      'px;height:' +
      box.height +
      'px;opacity:' +
      (box.narrow ? 0.37 : 1)
    renderer?.fit(box, ratio)
  }
  function fallback() {
    canvas.removeEventListener('webglcontextlost', fallback)
    renderer?.dispose()
    canvas = document.createElement('canvas')
    renderer = software(canvas, maps)
    host.replaceChildren(canvas)
    fitCanvas()
    repaint()
  }
  function start() {
    if (disposed || renderer || !box || !maps.every(image => image.complete && image.naturalWidth)) return
    try {
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        depth: false,
        antialias: false,
        preserveDrawingBuffer: true
      })
      if (gl) renderer = hardware(gl, maps)
    } catch {
      return fallback()
    }
    if (!renderer) return fallback()
    canvas.addEventListener('webglcontextlost', fallback)
    host.replaceChildren(canvas)
    fitCanvas()
    repaint()
  }
  maps.forEach((image, index) => {
    image.onload = start
    image.src = index ? '/earth-clouds.webp' : '/earth-lights.webp'
  })
  return {
    fit(width: number, height: number, dpr: number, mode: Mode) {
      if (mode === 'section' || width <= 0 || height <= 0) {
        box = undefined
        canvas.style.display = 'none'
        return
      }
      if (box && box.w === width && box.h === height && box.mode === mode && ratio === dpr) return
      box = frame(width, height, mode)
      ratio = dpr
      if (renderer) fitCanvas()
      else start()
    },
    render(seconds: number) {
      if (!box || !renderer) return
      // Both phases use the flight clock, including pauses and reduced motion.
      const longitude = 116.5 / 360 - seconds / 1190
      const cloud = 0.364 - seconds / 981
      renderer.draw(longitude - Math.floor(longitude), cloud - Math.floor(cloud))
    },
    dispose() {
      disposed = true
      for (const image of maps) image.onload = null
      canvas.removeEventListener('webglcontextlost', fallback)
      renderer?.dispose()
      renderer = undefined
      box = undefined
      canvas.remove()
    }
  }
}
