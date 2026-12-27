import type { ClientRecipe } from '../../shared/preflight.js'

export function preflightDocument(
  recipe: ClientRecipe,
  demo: boolean,
  assets: { form: string; css: string; runtime: string }
) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
  const payload = JSON.stringify({
    game: recipe.game,
    mods: recipe.mods.map(({ id, version }) => ({ id, version }))
  }).replaceAll('<', '\\u003c')
  const at = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
<title>逐光 · 好友入服体检</title>
<style nonce="${nonce}">${assets.css}</style>
</head>
<body class="pf-offline">
<main>
<header>
<div class="pf-star" aria-hidden="true"><i></i><i></i><i></i></div>
<span>逐光　/　${demo ? '演示清单' : '离线工具'}</span>
<h1>好友入服体检</h1>
<p>清单生成于 ${at}（北京时间）。游戏或模组更新后请换用新版。</p>
</header>
<noscript>请在启用 JavaScript 的浏览器中打开此文件。</noscript>
<div class="pf-check">${assets.form}</div>
</main>
<script nonce="${nonce}" type="module">
${assets.runtime}
mountPreflight(document.querySelector('.pf-check'), ${payload})
</script>
</body>
</html>`
}
