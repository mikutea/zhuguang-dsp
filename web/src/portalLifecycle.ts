// Vite changes the entry URL when the code it loads changes. A launcher release
// alone says nothing about the instructions in this tab.
export function watchPortalBuild(report: (update: string) => void) {
  const loaded = document.querySelector('script[type="module"][src^="/assets/index-"]')?.getAttribute('src')
  if (!loaded) return

  let pending: AbortController | undefined
  async function check() {
    if (document.hidden || pending) return
    const controller = new AbortController()
    pending = controller
    const timeout = window.setTimeout(() => controller.abort(), 12_000)
    try {
      const response = await fetch(window.location?.pathname ?? '/', {
        mode: 'same-origin', cache: 'no-store', credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: controller.signal
      })
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) return
      // Read only the hashed module path. Never insert the fetched HTML into a document.
      const html = await response.text()
      const latest = /<script\b(?=[^>]*\btype=["']module["'])[^>]*\bsrc=["'](\/assets\/index-[\w-]+\.js)["']/i.exec(html)?.[1]
      if (latest && !controller.signal.aborted) report(latest === loaded ? '' : latest)
    } catch { /* An offline check must not interfere with applications or downloads. */ }
    finally {
      window.clearTimeout(timeout)
      pending = undefined
    }
  }

  void check()
  window.addEventListener('pageshow', check)
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', check)
  return () => {
    pending?.abort()
    window.removeEventListener('pageshow', check)
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', check)
  }
}

// Register only while claiming or displaying the one-time invitation. Browsers
// choose whether to show this prompt and supply the text themselves.
export function protectInvitation() {
  function warn(event: BeforeUnloadEvent) {
    event.preventDefault()
    event.returnValue = true
  }
  window.addEventListener('beforeunload', warn)
  return () => window.removeEventListener('beforeunload', warn)
}
