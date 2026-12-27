import stellar from './stellar.glsl?raw'
import vertex from './shell.vert?raw'
import fragment from './shell.frag?raw'
import { buildShell, extent, orientation, radius, stride, sun, transform, type Assembly } from './shell.js'
import { photosphere } from './photosphere.js'
import { software } from './software.js'
import { light } from './starlight.js'

function hardware(gl: WebGL2RenderingContext, star: HTMLCanvasElement, groups: Assembly[]) {
  const program = gl.createProgram()!
  function compile(type: number, source: string) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  compile(gl.VERTEX_SHADER, vertex)
  compile(gl.FRAGMENT_SHADER, fragment.replace('/* STELLAR */', stellar))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reason = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(reason || 'Could not link shell shader')
  }
  gl.useProgram(program)
  const triangles = gl.createBuffer()
  const mesh = gl.createBuffer()
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, star)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh)

  const disc = new Float32Array(
    [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0]
    ].flatMap(([s, t]) => [
      sun[0] + (s - 0.5) * 4 * radius,
      sun[1] + (0.5 - t) * 4 * radius,
      0,
      0,
      0,
      1,
      s,
      t,
      8,
      0
    ])
  )
  const parts = [...groups.map(group => group.vertices), disc]
  const floats = parts.reduce((n, p) => n + p.length, 0)
  const indices = new Uint32Array((floats / stride / 4) * 6)
  for (let i = 0, v = 0; i < indices.length; i += 6, v += 4)
    indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i)
  gl.bufferData(gl.ARRAY_BUFFER, floats * 4, gl.STATIC_DRAW)
  let offset = 0
  const draws = parts.map(part => {
    gl.bufferSubData(gl.ARRAY_BUFFER, offset * 4, part)
    const start = (offset / stride) * 6
    offset += part.length
    return { start, count: (part.length / stride / 4) * 6 }
  })
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
  for (const [index, size, first] of [
    [0, 3, 0],
    [1, 3, 3],
    [2, 2, 6],
    [3, 2, 8]
  ]) {
    gl.enableVertexAttribArray(index)
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, first * 4)
  }
  const rotation = gl.getUniformLocation(program, 'orientation')
  const time = gl.getUniformLocation(program, 'time')
  gl.uniform1f(gl.getUniformLocation(program, 'extent'), extent)
  gl.uniform3fv(gl.getUniformLocation(program, 'star'), sun)
  gl.enable(gl.DEPTH_TEST)
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  // The emissive disc is drawn last, at z=0. Depth testing naturally puts it
  // in front of far-side collectors and behind the ones sweeping past the viewer.
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  return {
    draw(t: number, rotations: number[][]) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.uniform1f(time, t)
      draws.forEach(({ start, count }, i) => {
        gl.uniformMatrix3fv(rotation, false, rotations[i] ?? identity)
        if (i === groups.length) gl.enable(gl.BLEND)
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, start)
      })
      gl.disable(gl.BLEND)
    },
    dispose() {
      gl.deleteBuffer(mesh)
      gl.deleteBuffer(triangles)
      gl.deleteTexture(texture)
      gl.deleteProgram(program)
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
}

type Renderer = { draw: (t: number, rotations: number[][]) => void; dispose: () => void }

export function station(host: HTMLDivElement, lattice = true) {
  const star = photosphere()
  let groups: Assembly[]
  let renderer: Renderer
  let canvas = document.createElement('canvas')
  let rotations: number[][] = []
  let accelerated = false
  let time = 0,
    bearing = 0
  const render = (t: number, angle = bearing) => {
    time = t
    bearing = angle
    rotations = groups.map(group => orientation(group, t, angle))
    renderer.draw(t, rotations)
  }
  function fallback() {
    accelerated = false
    canvas.removeEventListener('webglcontextlost', fallback)
    renderer?.dispose()
    const replacement = document.createElement('canvas')
    replacement.width = canvas.width
    replacement.height = canvas.height
    canvas = replacement
    groups = buildShell(true, lattice)
    renderer = software(canvas, star, groups)
    host.replaceChildren(canvas)
    render(time)
  }
  try {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true })
    if (!gl) throw new Error('WebGL 2 unavailable')
    groups = buildShell(false, lattice)
    renderer = hardware(gl, star, groups)
    accelerated = true
    canvas.addEventListener('webglcontextlost', fallback)
    host.replaceChildren(canvas)
  } catch {
    fallback()
  }
  const width = 2 * extent * 416,
    height = 2 * extent * 409
  return {
    render,
    get accelerated() { return accelerated },
    fit(x: number, y: number, scale: number, dpr: number) {
      const dim = Math.max(
        1,
        Math.min(1440, Math.round(width * scale * Math.max(scale < 0.61 ? 1.38 : 1, dpr)))
      )
      if (canvas.width !== dim) canvas.width = canvas.height = dim
      host.style.width = width * scale + 'px'
      host.style.height = height * scale + 'px'
      host.style.left = x + 'px'
      host.style.top = y + 'px'
    },
    visible(x: number, y: number) {
      let transmission = 1
      groups.forEach((group, i) => {
        transmission = Math.min(transmission, group.transmission(rotations[i], x, y))
      })
      return transmission
    },
    // Glints attach to the same vertices as the moving antennae and rim lights.
    lamps(g: CanvasRenderingContext2D, blue: CanvasGradient, amber: CanvasGradient) {
      groups.forEach(({ lamps }, i) => {
        for (const lamp of lamps) {
          const [x, y, z] = transform(rotations[i], ...lamp.point)
          if (z < 0) continue
          const f = 1 / (1 - 0.13 * z)
          let exposure = 1
          for (let j = 0; j < i; j++)
            exposure = Math.min(exposure, groups[j].transmission(rotations[j], x * f, y * f))
          if (exposure < 0.08) continue
          const pulse = Math.pow(0.5 + 0.5 * Math.sin(time * 1.68 + lamp.phase), 6)
          light(
            g,
            lamp.cool ? blue : amber,
            1180 + 416 * x * f,
            420 - 409 * y * f,
            lamp.size * 416 * f,
            exposure * Math.min(z * 7, 1) * (lamp.cool ? 0.72 + 0.27 * pulse : 0.48 + 0.44 * pulse),
            1.6
          )
        }
      })
    },
    dispose() {
      canvas.removeEventListener('webglcontextlost', fallback)
      renderer.dispose()
      canvas.remove()
    }
  }
}
