import fragment from './colony.frag.glsl?raw'
import terrain from './orbit-terrain.webp'
import works from './orbit-works.webp'

type Maps = [HTMLImageElement, HTMLImageElement, HTMLImageElement]
type Painter = {
  fit: (size: number) => void
  render: (seconds: number) => void
  dispose: () => void
}

// One local day per 72 seconds of *playing* time. The polar axis tips toward
// the viewer and the equator descends to the right. The sun is fixed in space.
const radius = 0.461
const axis = [Math.cos(0.258), Math.sin(0.258), Math.cos(0.168), Math.sin(0.168)]
const sun = [0.754, 0.653, -0.066]
const turn = (seconds: number) => (0.464 + seconds / 72) % 1
const drift = (seconds: number) => (0.128 + seconds / 63) % 1
const cargo = (seconds: number) => (seconds * 0.674) % 1
const clamp = (x: number) => Math.max(0, Math.min(1, x))

function scaleMap(map: HTMLImageElement, width: number, height: number) {
  const tile = document.createElement('canvas')
  tile.width = width
  tile.height = height
  const g = tile.getContext('2d')!
  g.imageSmoothingQuality = 'high'
  g.drawImage(map, 0, 0, width, height)
  return tile
}

function hardware(gl: WebGL2RenderingContext, maps: Maps, compact: boolean): Painter {
  const program = gl.createProgram()!
  const textures: WebGLTexture[] = []
  function attach(type: number, source: string) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  function dispose() {
    for (const texture of textures) gl.deleteTexture(texture)
    gl.deleteProgram(program)
    if (gl.isContextLost()) return
    const context = gl.getExtension('WEBGL_lose_context')
    if (!context) return
    // A layout-effect cleanup runs before React removes the canvas. Let the
    // compositor retire its last frame before explicitly dropping that buffer.
    if (gl.canvas instanceof HTMLCanvasElement && gl.canvas.isConnected) {
      requestAnimationFrame(() => requestAnimationFrame(() => context.loseContext()))
    } else {
      context.loseContext()
    }
  }
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  try {
    attach(
      gl.VERTEX_SHADER,
      '#version 300 es\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}'
    )
    attach(gl.FRAGMENT_SHADER, fragment)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) || 'Planet shader unavailable')
    gl.useProgram(program)
    gl.uniform4fv(uniform('axis'), axis)
    gl.uniform3fv(uniform('sun'), sun)
    // A phone doesn't need a 4K control texture or an 8K cloud strip.
    const limit = Math.min(compact ? 2048 : 4096, gl.getParameter(gl.MAX_TEXTURE_SIZE))
    const ext = gl.getExtension('EXT_texture_filter_anisotropic')
    maps.forEach((image, index) => {
      const width = Math.min(limit, image.naturalWidth)
      const map =
        width === image.naturalWidth
          ? image
          : scaleMap(image, width, Math.round((width * image.naturalHeight) / image.naturalWidth))
      const texture = gl.createTexture()!
      textures.push(texture)
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.uniform1i(uniform(['terrain', 'works', 'weather'][index]), index)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        index === 2 ? gl.R8 : gl.RGBA,
        index === 2 ? gl.RED : gl.RGBA,
        gl.UNSIGNED_BYTE,
        map
      )
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, index === 2 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      if (ext && index < 2) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 2)
      gl.generateMipmap(gl.TEXTURE_2D)
    })
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Planet texture upload failed')
  } catch (error) {
    dispose()
    throw error
  }
  const phase = uniform('clockPhase')
  return {
    fit(size) {
      gl.viewport(0, 0, size, size)
      gl.uniform2f(uniform('disc'), size * 0.5, size * radius)
    },
    render(seconds) {
      gl.uniform3f(phase, turn(seconds), drift(seconds), cargo(seconds))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose
  }
}

// The software path still projects the sphere. A fixed view and sun allow
// caching each camera ray and its solar elevation; only longitude advances.
function software(canvas: HTMLCanvasElement, maps: Maps): Painter {
  const g = canvas.getContext('2d')!
  const width = 1024,
    mask = width - 1,
    height = width / 2
  const [land, grid, clouds] = maps.map(
    map => scaleMap(map, width, height).getContext('2d')!.getImageData(0, 0, width, height).data
  )
  // Precompute the unlit material and two emissive circuits in texture space.
  for (let k = 0; k < land.length; k += 4) {
    const metal = grid[k] / 255
    const cover = clamp(metal * 5)
    const plate = Math.pow(metal, 1.48) * 255
    land[k] = land[k] * (1 - cover) + (21 + plate + 0.32 * grid[k + 2]) * cover
    land[k + 1] = land[k + 1] * (1 - cover) * 0.9 + (31 + plate + 0.11 * grid[k + 1]) * cover
    land[k + 2] = (land[k + 2] + 17) * (1 - cover) + (46 + plate + 0.21 * grid[k + 1]) * cover
  }
  const smooth = (t: number) => {
    const s = clamp(t)
    return s * s * (3 - 2 * s)
  }
  let pixels: ImageData, rays: Float32Array, sky: Uint8ClampedArray
  let last = -1
  return {
    fit(size) {
      pixels = g.createImageData(size, size)
      sky = new Uint8ClampedArray(pixels.data.length)
      rays = new Float32Array(size * size * 8)
      last = -1
      const [cr, sr, ct, st] = axis
      for (let i = 0; i < size * size; i++) {
        const x = (((i % size) + 0.5) / size - 0.5) / radius
        const y = (0.5 - (Math.floor(i / size) + 0.5) / size) / radius
        const r = Math.hypot(x, y),
          z = Math.sqrt(Math.max(0, 1 - r * r))
        const mu = x * sun[0] + y * sun[1] + z * sun[2]
        const edge = Math.abs(1 - r)
        const rim =
          (0.64 + 0.39 * mu) *
          (1.15 * Math.exp(-edge * 132) + 0.78 * Math.exp(-edge * 46) + 0.33 * Math.exp(-edge * 19))
        const scatter = r <= 1 ? (1 - z) ** 3 * (0.5 + 0.4 * mu) : 0
        const p = i * 4
        sky[p] = 52 * rim + 35 * scatter + 3
        sky[p + 1] = 122 * rim + 99 * scatter + 8
        sky[p + 2] = 255 * (rim + scatter) + 18
        sky[p + 3] = r <= 1 ? 255 : 255 * rim * clamp((1.083 - r) * 26)
        if (r > 1) continue
        const a = cr * x - sr * y,
          b = sr * x + cr * y
        const u = 0.5 + Math.atan2(a, ct * z - st * b) / (Math.PI * 2)
        const v = 0.5 - Math.asin(clamp((ct * b + st * z + 1) * 0.5) * 2 - 1) / Math.PI
        const day = smooth((mu + 0.17) / 0.49)
        const base = i * 8
        rays[base] = u * width
        rays[base + 1] = Math.min(height - 1, Math.floor(v * height)) * width
        rays[base + 2] = day * (0.43 + 0.55 * Math.sqrt(Math.max(0, mu)))
        rays[base + 3] = (1 - smooth((mu + 0.17) / 0.29)) * smooth(z / 0.46)
        rays[base + 4] = Math.floor((1 - Math.abs(((v * 2.57) % 2) - 1)) * (height - 1)) * width
        const lane = Math.abs(v - 0.5)
        rays[base + 5] = clamp(1 - 275 * Math.min(lane, Math.abs(lane - 21 / 2048)))
        rays[base + 6] = lane < 0.005 ? 1 : -1
        rays[base + 7] = 1
      }
    },
    render(seconds) {
      if (seconds >= last && seconds - last < 1 / 24) return
      last = seconds
      const rgba = pixels.data
      rgba.set(sky)
      const s = turn(seconds) * width,
        c = drift(seconds) * width,
        pulse = cargo(seconds)
      for (let k = 0, b = 0; k < rgba.length; k += 4, b += 8) {
        if (!rays[b + 7]) continue
        const x = rays[b] + s
        const j = 4 * (rays[b + 1] + (x & mask)),
          next = 4 * (rays[b + 1] + ((x + 1) & mask))
        const t = x - Math.floor(x)
        const light = rays[b + 2],
          dusk = rays[b + 3]
        const cold = (grid[j + 1] * (1 - t) + grid[next + 1] * t) * dusk
        const hot = (grid[j + 2] * (1 - t) + grid[next + 2] * t) * dusk
        let haze = clouds[4 * (rays[b + 4] + ((rays[b] + c) & mask))] / 255
        haze = haze * haze * haze * 0.81
        const mist = (20 + 238 * light) * haze
        const freight = rays[b + 5] * clamp(1 - 7 * Math.abs(((x / 32 + 1 + pulse * rays[b + 6]) % 1) - 0.5))
        for (let ch = 0; ch < 3; ch++) {
          const base = land[j + ch] * (1 - t) + land[next + ch] * t
          const lit = base * (0.06 + ch * 0.062 + light)
          const energy =
            ch === 0
              ? hot * 2.85 + cold * 0.23
              : ch === 1
                ? hot * 1.34 + cold * 1.18
                : cold * 2.95 + hot * 0.19
          rgba[k + ch] += (lit + energy) * (1 - haze) + mist + freight * (100 + ch * 57)
        }
      }
      g.putImageData(pixels, 0, 0)
    },
    dispose() {}
  }
}

export function industrialPlanet(host: HTMLDivElement) {
  const field = host.parentElement!
  let renderer: Painter | undefined, canvas: HTMLCanvasElement
  let seconds = 0,
    closed = false,
    loading = false,
    cpu = false
  const maps: Maps = [new Image(), new Image(), new Image()]
  function fit() {
    const width = host.clientWidth
    if (!width || closed) return
    if (!loading) {
      loading = true
      maps.forEach((image, i) => {
        image.onload = fit
        image.src = [terrain, works, '/earth-clouds.webp'][i]
      })
      return
    }
    if (!renderer) {
      if (!maps.every(m => m.complete && m.naturalWidth > 0)) return
      const node = document.createElement('canvas')
      node.className = 'freight'
      node.setAttribute('aria-hidden', 'true')
      const pixels = width * (devicePixelRatio || 1)
      try {
        if (!cpu) {
          const gl = node.getContext('webgl2', {
            alpha: true,
            antialias: false,
            depth: false,
            preserveDrawingBuffer: true
          })
          if (gl) {
            renderer = hardware(gl, maps, pixels < 510)
            node.addEventListener('webglcontextlost', fallback)
          }
        }
        if (!renderer) {
          cpu = true
          renderer = software(node, maps)
        }
      } catch {
        if (!cpu) fallback()
        return
      }
      canvas = node
      host.replaceChildren(canvas)
      field.dataset.renderer = cpu ? 'fallback' : 'webgl'
    }
    const pixels = width * Math.max(devicePixelRatio || 1, cpu ? 1 : 1.35)
    const size = Math.min(cpu ? 408 : 1440, Math.max(2, Math.round(pixels)))
    if (canvas.width !== size || canvas.height !== size) {
      canvas.width = canvas.height = size
      renderer.fit(size)
      renderer.render(seconds)
    }
  }
  function release() {
    canvas?.removeEventListener('webglcontextlost', fallback)
    renderer?.dispose()
    renderer = undefined
    canvas?.remove()
    delete field.dataset.renderer
  }
  function fallback() {
    release()
    cpu = true
    fit()
  }
  const observer = new ResizeObserver(fit)
  observer.observe(host)
  window.addEventListener('resize', fit)
  fit()
  return {
    draw(t: number) {
      seconds = t
      renderer?.render(t)
    },
    dispose() {
      closed = true
      observer.disconnect()
      window.removeEventListener('resize', fit)
      for (const image of maps) image.onload = null
      release()
    }
  }
}
