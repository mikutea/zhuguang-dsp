import './entry.css'

import { consolePage, isConsole as admin } from './site.js'

function moveBookmark() {
  if (!admin && consolePage && location.hash.startsWith('#/')) {
    location.replace(consolePage + location.hash)
    return true
  }
  return false
}

if (admin) {
  document.title = '逐光 · 服务器控制台'
  void import('./Console.js')
} else if (!moveBookmark()) {
  window.addEventListener('hashchange', moveBookmark)
  void import('./Portal.js')
}
