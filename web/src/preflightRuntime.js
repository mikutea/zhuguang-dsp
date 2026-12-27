// @ts-check
// Keep this module import-free. Vite imports it normally for the console and as
// source for the standalone HTML. Both surfaces run these exact same checks.
/** @typedef {import('../../shared/preflight.js').ClientRecipe} ClientRecipe */
/** @typedef {import('../../shared/preflight.js').LocalMod} LocalMod */
/** @typedef {import('../../shared/preflight.js').LocalProfile} LocalProfile */
/** @typedef {import('../../shared/preflight.js').ProfileReport} ProfileReport */

const maxBytes = 1024 * 1024
const namePattern = /^[a-zA-Z0-9_]{1,80}-[a-zA-Z0-9_]{1,96}$/
const versionPattern = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/
class ManifestError extends Error {}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** @param {string} line */
function listedMod(line) {
  const item = /^([\w]+-[\w]+)(?:-|@|[,\s]+)v?(\d+\.\d+\.\d+)(?:[,\s]+(true|false|enabled|disabled))?$/i.exec(
    line
  )
  if (!item) throw new ManifestError('无法识别清单行。请每行写一个已启用包，如 xiaoye97-BepInEx-5.4.17。')
  return { name: item[1], version: item[2], enabled: !/^(false|disabled)$/i.test(item[3]) }
}

/** @param {unknown} value @returns {LocalMod} */
function localMod(value) {
  const row = typeof value === 'string' ? listedMod(value) : value
  if (!object(row)) throw new ManifestError('清单中有无法识别的模组记录。')
  const ids = [row.id, row.fullName, row.full_name].filter(v => v !== undefined)
  if (typeof row.name === 'string') {
    if (row.name.includes('-')) ids.push(row.name)
    else if (!ids.length && typeof row.authorName === 'string') ids.push(row.authorName + '-' + row.name)
  }
  const id = ids[0]
  if (
    typeof id !== 'string' ||
    !namePattern.test(id) ||
    ids.some(v => typeof v !== 'string' || v.toLowerCase() !== id.toLowerCase())
  ) {
    throw new ManifestError('清单包名缺失或有冲突，请使用完整的 作者-模组名。')
  }
  const versions = [row.version, row.versionNumber, row.version_number].filter(v => v !== undefined)
  const v = versions[0]
  const parts = object(v) && Object.keys(v).length === 3 ? [v.major, v.minor, v.patch] : []
  const version =
    typeof v === 'string'
      ? v
      : parts.every(p => typeof p === 'string' || Number.isInteger(p))
        ? parts.join('.')
        : ''
  if (versions.length !== 1 || !versionPattern.test(version))
    throw new ManifestError(id + ' 的版本无效或不明确，请核对原始清单。')
  return { id, version, enabled: typeof row.enabled === 'boolean' ? row.enabled : null }
}

/** @param {string} text */
function jsonRows(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new ManifestError('JSON 格式错误，请粘贴完整的导出清单。')
  }
  // JSON.parse otherwise silently keeps the last of two conflicting keys.
  /** @type {Set<string>[]} */
  const stack = []
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') {
      if (stack.length >= 32) throw new ManifestError('JSON 嵌套过深。')
      stack.push(new Set())
    } else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      const keys = stack[stack.length - 1]
      if (keys.has(key)) throw new ManifestError('JSON 含重复字段，请检查原始清单。')
      keys.add(key)
    }
  }
  if (Array.isArray(data)) return data
  if (object(data) && Array.isArray(data.mods)) return data.mods
  throw new ManifestError('JSON 中未找到 mods 数组。')
}

/** @param {string} value */
function scalar(value) {
  const comment = value.search(/\s#/)
  const clean = comment < 0 ? value : value.slice(0, comment).trimEnd()
  return /^("[^"]*"|'[^']*')$/.test(clean) ? clean.slice(1, -1) : clean
}

// Deliberately parse only r2modman's list fields. Indented metadata such as
// dependencies must never be counted as additional installed packages.
/** @param {string[]} lines */
function yamlRows(lines) {
  /** @type {Record<string,unknown>[]} */
  const rows = []
  /** @type {Record<string,unknown>|undefined} */
  let row
  let indent = -1,
    fieldIndent = -1,
    versionIndent = -1
  /** @type {Record<string, string>|undefined} */
  let version
  let metadata = false
  let dependencyList = false
  const invalid = new ManifestError('无法可靠读取此 YAML 清单，请使用标准 mods.yml 或 export.r2x。')
  for (const raw of lines) {
    const padding = raw.length - raw.trimStart().length
    let line = raw.trim()
    if (!line || line.startsWith('#') || line === '---' || line === '...') continue
    if (/^\s*\t/.test(raw)) throw invalid
    if (!row && /^(?:profileName:.*|mods:\s*)$/.test(line)) continue
    // r2modman can emit a YAML sequence at the same indentation as its key.
    // Accept scalar dependency IDs only. Never promote them to installed rows.
    if (
      dependencyList &&
      padding === fieldIndent &&
      /^-\s+[a-zA-Z0-9_]{1,80}-[a-zA-Z0-9_]{1,96}-\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(line)
    )
      continue
    const start = /^-\s+/.exec(line)
    if (start && (!row || padding === indent)) {
      if (rows.length >= 512) throw new ManifestError('模组超过 512 项，请只选择一个档案。')
      row = Object.create(null)
      rows.push(/** @type {Record<string,unknown>} */ (row))
      indent = padding
      fieldIndent = indent + start[0].length
      line = line.slice(start[0].length)
    } else if (!row || padding < fieldIndent) throw invalid
    else if (padding > fieldIndent) {
      if (metadata) continue
      const part = /^(major|minor|patch):\s*(.+)$/.exec(line)
      if (!version || !part || part[1] in version || (versionIndent !== -1 && versionIndent !== padding))
        throw invalid
      versionIndent = padding
      version[part[1]] = scalar(part[2])
      continue
    }
    const field = /^([\w-]+):(?:\s+(.*))?$/.exec(line)
    if (!row || !field) throw invalid
    const key = field[1]
    dependencyList = !field[2] && /^(?:dependencies|optionalDependencies|incompatibilities)$/.test(key)
    version = undefined
    versionIndent = -1
    metadata =
      !/^(?:name|fullName|full_name|id|authorName|enabled|version|versionNumber|version_number)$/.test(key)
    if (metadata) continue
    if (key in row) throw new ManifestError('YAML 含重复字段，请检查原始清单。')
    const rawValue = field[2] ?? ''
    const value = scalar(rawValue)
    if (/^version/.test(key) && !rawValue) row[key] = version = {}
    else if (/^version/.test(key) && value.startsWith('{')) {
      if (!value.endsWith('}')) throw invalid
      const components = new Map()
      for (const component of value.slice(1, -1).split(',')) {
        const pair = /^(major|minor|patch):\s*(\d+)$/.exec(component.trim())
        if (!pair || components.has(pair[1])) throw invalid
        components.set(pair[1], pair[2])
      }
      row[key] = Object.fromEntries(components)
    } else if (key === 'enabled')
      row[key] = /^(true|false)(?:\s+#.*)?$/i.test(rawValue) ? /^true$/i.test(value) : null
    else row[key] = value
  }
  return rows
}

/** @param {string} text @returns {LocalMod[]} */
export function parseManifest(text) {
  if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes)
    throw new ManifestError('清单超过 1 MiB，请选择较小的文本清单。')
  const content = text.trim()
  if (!content) throw new ManifestError('清单为空，请重新选择或粘贴。')
  if (content.includes('\u0000')) throw new ManifestError('请使用 UTF-8 文本清单。')
  let rows
  if (/^[\[{]/.test(content)) rows = jsonRows(content)
  else {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
    if (lines.length > 32768) throw new ManifestError('清单行数过多。')
    if (lines.some(line => line.length > 8192)) throw new ManifestError('清单包含过长的文本行。')
    const useful = lines.filter(line => line.trim() && !line.trim().startsWith('#'))
    rows = useful.some(line => /^\s*(?:-\s+[\w-]+:|mods:|profileName:)/.test(line))
      ? yamlRows(useful)
      : useful.map(line => line.trim().replace(/^-\s+/, ''))
  }
  if (!rows.length) throw new ManifestError('清单为空，无法完成体检。')
  if (rows.length > 512) throw new ManifestError('模组超过 512 项，请只选择一个档案。')
  const seen = new Set()
  return rows.map(value => {
    const mod = localMod(value)
    const key = mod.id.toLowerCase()
    if (seen.has(key)) throw new ManifestError(mod.id + ' 重复出现，请核对档案后重试。')
    seen.add(key)
    return mod
  })
}

/** Read one manifest from a bounded r2modman export. No paths are materialized on
 * disk. Deliberately skip configuration entries, even when offered in the ZIP.
 * @param {File} file @returns {Promise<string>} */
async function readArchive(file) {
  const bad = new ManifestError('无法确认档案包中的唯一清单，请手动解压并选择 export.r2x。')
  if (file.size < 22 || file.size > 16 * maxBytes)
    throw new ManifestError('请选择不超过 16 MiB 的 .r2z 档案，或解压后选择 export.r2x。')
  try {
    const end = file.size - 22
    const tail = new DataView(await file.slice(end).arrayBuffer())
    const count = tail.getUint16(10, true)
    const start = tail.getUint32(16, true)
    if (
      tail.getUint32(0, true) !== 0x06054b50 ||
      tail.getUint32(4, true) !== 0 ||
      tail.getUint16(8, true) !== count ||
      !count ||
      count > 512 ||
      tail.getUint16(20, true) !== 0 ||
      start + tail.getUint32(12, true) !== end ||
      end - start > maxBytes
    )
      throw bad
    const index = new DataView(await file.slice(start, end).arrayBuffer())
    const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let at = 0
    let entry
    for (let n = 0; n < count; n++) {
      if (index.getUint32(at, true) !== 0x02014b50 || index.getUint16(at + 34, true) !== 0) throw bad
      const length = index.getUint16(at + 28, true)
      const name = decode.decode(new Uint8Array(index.buffer, at + 46, length))
      if (
        !length ||
        name.includes('\x00') ||
        name.includes('\\') ||
        name.startsWith('/') ||
        name.split('/').some(p => p === '..' || p === '.')
      )
        throw bad
      if (name.toLowerCase() === 'export.r2x') {
        if (entry || name !== 'export.r2x') throw bad
        entry = {
          flags: index.getUint16(at + 8, true),
          method: index.getUint16(at + 10, true),
          crc: index.getUint32(at + 16, true),
          length: index.getUint32(at + 20, true),
          size: index.getUint32(at + 24, true),
          offset: index.getUint32(at + 42, true)
        }
      }
      at += 46 + length + index.getUint16(at + 30, true) + index.getUint16(at + 32, true)
    }
    if (at !== index.byteLength || !entry) throw bad
    const { flags, method, crc, length, size, offset } = entry
    if (
      flags & ~0x080e ||
      ![0, 8].includes(method) ||
      !size ||
      size > maxBytes ||
      !length ||
      length > maxBytes + 65536 ||
      offset + 40 > start
    )
      throw bad
    const local = new DataView(await file.slice(offset, offset + 40).arrayBuffer())
    if (
      local.getUint32(0, true) !== 0x04034b50 ||
      local.getUint16(6, true) !== flags ||
      local.getUint16(8, true) !== method ||
      local.getUint16(26, true) !== 10 ||
      decode.decode(new Uint8Array(local.buffer, 30, 10)) !== 'export.r2x'
    )
      throw bad
    if (
      !(flags & 8) &&
      (local.getUint32(14, true) !== crc ||
        local.getUint32(18, true) !== length ||
        local.getUint32(22, true) !== size)
    )
      throw bad
    const from = offset + 40 + local.getUint16(28, true)
    if (from + length > start || (!method && length !== size)) throw bad
    const payload = file.slice(from, from + length)
    const result = new Uint8Array(size)
    if (method === 8) {
      const stream = payload.stream().pipeThrough(new DecompressionStream('deflate-raw'))
      const reader = stream.getReader()
      let written = 0
      try {
        for (;;) {
          const block = await reader.read()
          if (block.done) break
          if (written + block.value.length > size) throw bad
          result.set(block.value, written)
          written += block.value.length
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      if (written !== size) throw bad
    } else {
      result.set(new Uint8Array(await payload.arrayBuffer()))
    }
    let sum = 0xffffffff
    for (const byte of result) {
      sum ^= byte
      for (let n = 0; n < 8; n++) sum = (sum >>> 1) ^ (sum & 1 ? 0xedb88320 : 0)
    }
    if (~sum >>> 0 !== crc) throw bad
    return decode.decode(result)
  } catch {
    throw bad
  }
}

/** @param {ArrayLike<File>} files @param {boolean} folder @returns {Promise<LocalProfile>} */
export async function readProfile(files, folder) {
  if (files.length > 10000) throw new ManifestError('文件超过 1 万个，请只选择一个档案目录。')
  /** @type {File|undefined} */
  let file
  /** @type {LocalProfile['direct']} */
  let direct = 'unknown'
  if (folder) {
    direct = 'missing'
    let root
    for (const item of Array.from(files)) {
      const [base, ...parts] = item.webkitRelativePath.split('/')
      if (!base || !parts.length || (root && root !== base))
        throw new ManifestError('请只选择一个完整的 r2modman 档案目录。')
      root = base
      const path = parts.join('/').toLowerCase()
      if (/^(mods\.ya?ml|export\.r2x)$/.test(path)) {
        if (file) throw new ManifestError('档案根目录有多个清单，请单独选择当前的 mods.yml。')
        file = item
      }
      if (parts.at(-1)?.toLowerCase() === 'zhuguangdirect.dll') {
        direct =
          direct === 'missing' &&
          path === 'bepinex/plugins/zhuguangdirect/zhuguangdirect.dll' &&
          item.size > 0
            ? 'present'
            : 'invalid'
      }
    }
    if (!file) throw new ManifestError('没有在档案根目录找到 mods.yml 或 export.r2x，请检查所选目录。')
  } else {
    file = files[0]
    if (files.length === 1 && /\.r2z$/i.test(file.name))
      return { mods: parseManifest(await readArchive(file)), direct, archive: true }
    if (files.length !== 1 || !/\.(?:ya?ml|r2x|json|txt)$/i.test(file.name))
      throw new ManifestError('请选择一个文本清单或 .r2z 档案包。')
  }
  if (file.size > maxBytes) throw new ManifestError('清单超过 1 MiB，请选择较小的文本清单。')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new ManifestError('无法读取清单，请确认它是可访问的 UTF-8 文本。')
  }
  return { mods: parseManifest(text), direct }
}

/** @param {ClientRecipe} recipe @param {LocalProfile} profile @param {string} game @returns {ProfileReport} */
export function compareProfile(recipe, profile, game) {
  const installed = new Map(profile.mods.map(m => [m.id.toLowerCase(), m]))
  let matched = 0
  /** @type {ProfileReport['differences']} */
  const differences = []
  for (const mod of recipe.mods) {
    const actual = installed.get(mod.id.toLowerCase())
    if (!actual) differences.push({ mod, kind: '缺失' })
    else {
      if (actual.enabled !== true)
        differences.push({ mod, actual, kind: actual.enabled === false ? '禁用' : '待确认' })
      if (mod.version !== actual.version) differences.push({ mod, actual, kind: '版本冲突' })
      if (actual.enabled && mod.version === actual.version) matched++
    }
    installed.delete(mod.id.toLowerCase())
  }
  for (const actual of installed.values()) differences.push({ mod: actual, actual, kind: '多余项' })
  const input = game.trim().replace(/^v/i, '')
  return {
    matched,
    differences,
    game: !game.trim()
      ? 'unknown'
      : !/^\d{1,8}(?:\.\d{1,8}){2,3}$/.test(input)
        ? 'invalid'
        : !recipe.game
          ? 'unknown'
          : input === recipe.game
            ? 'match'
            : 'different'
  }
}

/** @param {HTMLElement} root @param {ClientRecipe} recipe */
export function mountPreflight(root, recipe) {
  /** @param {string} id */
  function element(id) {
    const node = root.querySelector('#pf-' + id)
    if (!(node instanceof HTMLElement)) throw new Error('缺少体检控件')
    return node
  }
  /** @param {string} id */
  function input(id) {
    return /** @type {HTMLInputElement} */ (element(id))
  }
  /** @param {string} label @param {string} name @param {string} hint */
  function entry(label, name, hint) {
    const row = document.createElement('li')
    const tag = document.createElement('b')
    const title = document.createElement('span')
    const detail = document.createElement('small')
    tag.textContent = label
    title.textContent = name
    detail.textContent = hint
    row.append(tag, title, detail)
    if (label === '一致' || label === '已找到') row.className = 'pf-good'
    return row
  }
  const status = element('status')
  const results = element('results')
  const game = input('game')
  const direct = input('direct')
  const paste = /** @type {HTMLDetailsElement} */ (element('paste'))
  const text = /** @type {HTMLTextAreaElement} */ (element('text'))
  const waiting = status.textContent || ''
  let sequence = 0
  /** @type {LocalProfile|undefined} */
  let profile
  element('target').textContent = recipe.game ?? '待房主确认'
  element('count').textContent = '查看 ' + recipe.mods.length + ' 个目标模组'
  element('expected').replaceChildren(
    ...recipe.mods.map(mod => {
      const item = document.createElement('li')
      item.textContent = mod.id + '  ·  ' + mod.version
      return item
    })
  )

  function show() {
    if (!profile) return
    const { matched, differences, game: check } = compareProfile(recipe, profile, game.value)
    const plugin = profile.direct
    const match = !differences.length && check === 'match' && (!direct.checked || plugin === 'present')
    status.className = match ? 'pf-good' : 'pf-warn'
    status.textContent =
      (match ? '清单与所选检查项一致' : '有差异或待确认项') +
      ' · 已匹配 ' +
      matched +
      ' / ' +
      recipe.mods.length +
      ' 个模组' +
      (profile.archive ? ' · 仅核对档案包，未确认本机安装。' : '')
    const target = recipe.game ? '房主 ' + recipe.game : '房主游戏版本未知，请联系房主核对。'
    const gameInfo = {
      match: ['一致', target],
      different: ['版本冲突', target + '，请核对游戏版本。'],
      invalid: ['待确认', '请按游戏主菜单填写完整的数字版本号。'],
      unknown: ['待确认', recipe.game ? target + '，请填写本机版本。' : target]
    }[check]
    results.replaceChildren(entry(gameInfo[0], '游戏版本', gameInfo[1]))
    if (direct.checked) {
      const hint = {
        present: ['已找到', '仅核对位置和非空文件，未验证内容。'],
        missing: ['缺失', '请把房主直连包中的 BepInEx 合并到当前档案目录。'],
        invalid: ['待确认', '请确认文件非空且仅放在 BepInEx/plugins/ZhuguangDirect/。'],
        unknown: ['未核实', '请选择完整的档案目录，单独的清单不含手动安装信息。']
      }[plugin]
      results.append(entry(hint[0], '直连插件 ZhuguangDirect.dll', hint[1]))
    } else results.append(entry('已跳过', '直连插件', '仅适用于原生 Nebula 连接。'))
    for (const { kind, mod, actual } of differences) {
      const enabled = actual?.enabled === false ? '已禁用' : actual?.enabled ? '已启用' : '启用状态未知'
      const hint = {
        缺失: '请在当前档案中安装 ' + mod.version,
        禁用: '本机 ' + actual?.version + '，请在档案中启用。',
        版本冲突: '本机 ' + actual?.version + '，请切换至 ' + mod.version,
        多余项: '本机 ' + mod.version + '，' + enabled + '。请与房主确认是否保留。',
        待确认: '无法确认是否启用，请检查原始 mods.yml。'
      }
      results.append(entry(kind, mod.id, hint[kind]))
    }
    results.hidden = false
  }

  /** @param {string} message @param {boolean} [error] */
  function reset(message, error = false) {
    sequence++
    profile = undefined
    results.hidden = true
    results.replaceChildren()
    status.textContent = message
    status.className = error ? 'pf-warn' : ''
  }
  /** @param {unknown} e */
  function failed(e) {
    reset(e instanceof ManifestError ? e.message : '读取失败，请确认所选档案和清单格式。', true)
  }

  for (const mode of ['folder', 'file']) {
    const picker = input(mode)
    const trigger = element('pick-' + mode)
    if (mode === 'folder' && !('webkitdirectory' in picker)) {
      trigger.hidden = true
      status.textContent = '当前浏览器不支持目录选择，请选择清单文件或粘贴内容。'
      continue
    }
    trigger.onclick = () => picker.click()
    picker.onchange = async () => {
      if (!picker.files?.length) return
      text.value = ''
      paste.open = false
      reset('正在读取本机清单…')
      const token = sequence
      try {
        const reading = readProfile(picker.files, mode === 'folder')
        picker.value = ''
        const value = await reading
        if (token !== sequence) return
        profile = value
        show()
      } catch (e) {
        if (token === sequence) failed(e)
      }
    }
  }
  game.oninput = direct.onchange = show
  text.oninput = () => reset('编辑后请点击「开始体检」。')
  element('run').onclick = () => {
    reset(waiting)
    try {
      profile = { mods: parseManifest(text.value), direct: 'unknown' }
      show()
    } catch (e) {
      failed(e)
    }
  }
  element('clear').onclick = () => {
    game.value = text.value = ''
    direct.checked = true
    paste.open = false
    reset(waiting)
  }
}
