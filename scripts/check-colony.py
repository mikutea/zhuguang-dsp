"""Follow physical interchange locations through a full day in the isolated renderer."""
import argparse
from pathlib import Path
import statistics
import subprocess
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

# Compile only the real paint module. Never expose a clock control on the website.
BUILD = """
import {build} from 'vite'
import {resolve} from 'node:path'
await build({
  root: 'web', configFile: false, publicDir: false, logLevel: 'error',
  build: {
    outDir: process.argv[1], emptyOutDir: false, assetsInlineLimit: 0,
    rollupOptions: {
      input: resolve('web/src/industrialPlanet.ts'),
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'probe.js', assetFileNames: 'assets/[name][extname]' }
    }
  }
})
"""
PAGE = """<!doctype html><meta charset="utf-8">
<div id="field"><div id="host" style="width:580px;height:580px"></div></div>
<script type="module">
  import { industrialPlanet } from '/probe.js'
  window.mount = () => { window.orbit = industrialPlanet(document.querySelector('#host')) }
  mount()
</script>
"""

# Project the known longitudes and axis into the framebuffer independently of
# the shader. A static night layer or whole-planet fade must fail this test.
SAMPLE = """() => {
  const s = document.querySelector('.freight')
  const p = document.createElement('canvas')
  p.width = p.height = s.width
  const g = p.getContext('2d', {willReadFrequently:true})
  window.sample = t => {
    orbit.draw(t)
    g.clearRect(0, 0, p.width, p.height)
    g.drawImage(s, 0, 0)
    const img = g.getImageData(0, 0, p.width, p.height).data
    const {PI, cos, sin, hypot, round, max} = Math
    const metrics = []
    for (let i = 0; i < 16; i++) {
      const lon = ((i*256+17)/4096 - .5 - .464 - t/72)*2*PI
      const a = sin(lon), b = -sin(.168)*cos(lon), z = cos(.168)*cos(lon)
      if (z < .30) continue
      const x = cos(.258)*a + sin(.258)*b, y = -sin(.258)*a + cos(.258)*b
      const mu = .754*x + .653*y - .066*z
      const cx = p.width*(.5+.461*x), cy = p.width*(.5-.461*y)
      const r = p.width*.461*(i%2 ? 27 : 37)*2*PI/4096
      let amber = 0, count = 0
      for (let u = round(cx-r); u <= round(cx+r); u++) {
        for (let v = round(cy-r); v <= round(cy+r); v++) {
          const dx = (u-cx)/r, dy = (cy-v)/r
          if (hypot((cos(.258)*dx-sin(.258)*dy)/z, sin(.258)*dx+cos(.258)*dy) > 1.09) continue
          const off = 4*(v*p.width+u)
          amber += max(0, img[off]-img[off+2]-15)
          count++
        }
      }
      metrics.push([i, mu, amber/count])
    }
    return metrics
  }
}"""


def check(browser, folder, mode):
    def serve(route):
        uri = urlsplit(route.request.url)
        assert uri.netloc == "colony.test"
        if uri.path == "/":
            return route.fulfill(status=200, content_type="text/html", body=PAGE)
        if uri.path == "/earth-clouds.webp":
            return route.fulfill(path=ROOT / "web/public/earth-clouds.webp")
        file = (folder / uri.path.lstrip("/")).resolve()
        assert folder in file.parents and file.is_file()
        return route.fulfill(path=file)

    page = browser.new_page(viewport={"width": 800, "height": 800})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", serve)
    page.goto("https://colony.test/")
    page.wait_for_selector(f"#field[data-renderer={mode}] canvas", timeout=15000)
    page.evaluate(SAMPLE)
    sites = [[] for _ in range(16)]
    for t in range(73):
        for site, elevation, amber in page.evaluate("t => sample(t)", t):
            sites[site].append((elevation, amber))

    result = []
    for index, samples in enumerate(sites):
        sun = statistics.mean(v for mu, v in samples if mu > .24)
        dusk = statistics.mean(v for mu, v in samples if -.05 < mu < .025)
        night = statistics.mean(v for mu, v in samples if mu < -.26)
        assert night > sun + 7, (index, sun, night)
        result.append((sun, dusk, night))
    means = [round(statistics.mean(s), 2) for s in zip(*result)]
    assert means[0] < means[1] < means[2], means
    print(mode, "sun/dusk/night amber signal at 16 interchanges", means)
    if mode == "webgl":
        page.evaluate("() => document.querySelector('canvas').getContext('webgl2')"
                      ".getExtension('WEBGL_lose_context').loseContext()")
        page.wait_for_selector("#field[data-renderer=fallback] .freight")
        assert page.locator("canvas").count() == 1
    page.evaluate("() => { orbit.dispose(); dispatchEvent(new Event('resize')) }")
    assert page.locator("canvas").count() == 0 and not errors, errors

    if mode == "webgl":
        # At sign-out the compositor still holds the last frame of the old
        # scene. The canvas must detach now, then lose its context after paint.
        page.evaluate("() => mount()")
        page.wait_for_selector("#field[data-renderer=webgl] .freight")
        assert page.evaluate("""() => {
            const canvas = document.querySelector('canvas')
            window.retired = canvas.getContext('webgl2')
            orbit.dispose()
            return !canvas.isConnected && !retired.isContextLost()
        }""")
        page.wait_for_function("() => retired.isContextLost()", timeout=5000)
        assert page.locator("canvas").count() == 0 and not errors, errors
        print("Canvas detached, then context released after paint")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--chrome", help="Chromium executable (defaults to Playwright Chromium)")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="colony-") as tmp, sync_playwright() as pw:
        folder = Path(tmp).resolve()
        subprocess.run(["node", "--input-type=module", "-e", BUILD, str(folder)], cwd=ROOT, check=True)
        for mode in ("webgl", "fallback"):
            flags = ["--disable-webgl"] if mode == "fallback" else ["--enable-gpu"]
            browser = pw.chromium.launch(executable_path=args.chrome, headless=True, args=flags)
            try:
                check(browser, folder, mode)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
