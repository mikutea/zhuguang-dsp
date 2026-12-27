import { isDeepStrictEqual } from 'node:util'
import { fail } from './files.js'

function conflict(): never {
  fail('本服和作者的文本改动存在冲突或无法安全合并，请人工核对。')
}

function decode(data: Buffer) {
  if (data.length > 1024 ** 2) fail('本服文本超过 1 MiB，请人工核对。')
  const text = data.toString('utf8')
  if (!Buffer.from(text).equals(data) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
    fail('本服文件不是可确认的 UTF-8 文本，请人工核对。')
  }
  return text
}

function format(text: string) {
  if (/\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?<!\r)\n/.test(text))) conflict()
  return {
    bom: text.startsWith('\uFEFF') ? '\uFEFF' : '',
    newline: text.includes('\r\n') ? '\r\n' : '\n',
    body: text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  }
}

function choose<T>(base: T, local: T, next: T): T {
  if (local === base) return next
  if (next === base || next === local) return local
  conflict()
}

type Hunk = { start: number; end: number; lines: string[] }
function unique(lines: string[]) {
  const indices = new Map<string, number>()
  lines.forEach((line, i) => indices.set(line, indices.has(line) ? -1 : i))
  return indices
}

// Only use lines unique on both sides as anchors. Reordering or edits in
// ambiguous repeated regions require review instead of guessing an alignment.
function differences(base: string[], side: string[]) {
  const source = unique(base),
    target = unique(side)
  const changes: Hunk[] = []
  let start = 0,
    offset = 0
  for (let end = 0; end <= base.length; end++) {
    const line = base[end]
    const at = line === undefined ? side.length : source.get(line) === end ? target.get(line) : -1
    if (at === undefined || at < 0) continue
    if (at < offset) conflict()
    if (end !== start || at !== offset) {
      const lines = side.slice(offset, at)
      if (!isDeepStrictEqual(base.slice(start, end), lines)) changes.push({ start, end, lines })
    }
    start = end + 1
    offset = at + 1
  }
  return changes
}

function mergeLines(base: string, local: string, next: string) {
  const source = base.split('\n')
  const hunks = [...differences(source, local.split('\n')), ...differences(source, next.split('\n'))]
  hunks.sort((a, b) => a.start - b.start || a.end - b.end)
  let cursor = 0,
    previous: Hunk | undefined
  const output: string[] = []
  for (const hunk of hunks) {
    if (previous && isDeepStrictEqual(hunk, previous)) continue
    if (hunk.start < cursor || (hunk.start === previous?.start && hunk.start === hunk.end)) conflict()
    for (; cursor < hunk.start; cursor++) output.push(source[cursor]!)
    for (const line of hunk.lines) output.push(line)
    cursor = hunk.end
    previous = hunk
  }
  return output.concat(source.slice(cursor)).join('\n')
}

type Dict = Record<string, unknown>
const object = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
function json(text: string): unknown {
  // JSON.parse alone discards duplicate keys and may round numbers. Reject
  // both before considering a key-based merge.
  let count = 0
  const result: unknown = JSON.parse(text, (_key, value) => {
    if (object(value)) count += Object.keys(value).length
    return value
  })
  const syntax = text.replace(/"(?:[^"\\]|\\.)*"/g, '')
  if (syntax.split(':').length - 1 !== count) conflict()
  for (const [value] of syntax.matchAll(/-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g)) {
    if (String(Number(value)) !== value) conflict()
  }
  return result
}

function mergeKeys(base: unknown, local: unknown, next: unknown, depth = 0): unknown {
  if (depth > 32) conflict()
  if (isDeepStrictEqual(local, base)) return next
  if (isDeepStrictEqual(next, base) || isDeepStrictEqual(local, next)) return local
  if (!object(base) || !object(local) || !object(next)) conflict()
  const result: Dict = Object.create(null)
  for (const name of new Set([...Object.keys(next), ...Object.keys(local)])) {
    const at = (source: Dict) => (Object.hasOwn(source, name) ? source[name] : undefined)
    const value = mergeKeys(at(base), at(local), at(next), depth + 1)
    if (value !== undefined) result[name] = value
  }
  return result
}

// A line merge must also agree with the key-by-key merge. Inserting the same
// key at two different positions, moving it across sections, and ambiguous
// continuation syntax must never silently change the effective setting.
function settings(text: string) {
  const fields: Dict = Object.create(null)
  const sections = new Set<string>()
  let section = ''
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || /^[#;!]/.test(line)) continue
    const header = line.match(/^\[([^\[\]]+)\]$/)
    if (header) {
      section = header[1]!.trim().toLowerCase()
      if (!section || sections.has(section)) conflict()
      sections.add(section)
      continue
    }
    const at = line.indexOf('=')
    if (at <= 0 || line.endsWith('\\')) conflict()
    const key = line.slice(0, at).trim().toLowerCase()
    if (!key || /[\\:]/.test(key)) conflict()
    const id = section + '\0' + key
    if (Object.hasOwn(fields, id)) conflict()
    fields[id] = line.slice(at + 1)
  }
  return { sections: [...sections], fields }
}

/** Caller must establish file identity and reject binary/manifest edits first. */
export function mergeText(name: string, base: Buffer | undefined, local: Buffer, next: Buffer | undefined) {
  if (!/\.(?:cfg|ini|json|txt|md|lang|properties|csv|tsv|yaml|yml|toml|xml)$/i.test(name)) {
    fail('本服修改了未识别的文件或二进制内容，请人工核对。')
  }
  const text = decode(local)
  if (!base) {
    if (next && !next.equals(local)) conflict()
    return local
  }
  if (!next) fail('作者已移除本服改过的文件，存在删除冲突，请人工核对。')
  if (next.equals(base) || next.equals(local)) return local
  const a = format(decode(base)),
    b = format(text),
    c = format(decode(next))
  const bom = choose(a.bom, b.bom, c.bom)
  const eol = choose(a.newline, b.newline, c.newline)
  let body: string
  if (/\.json$/i.test(name)) {
    try {
      const result = mergeKeys(json(a.body), json(b.body), json(c.body))
      const indent = c.body.match(/\n([ \t]+)"/)?.[1] ?? ''
      body = JSON.stringify(result, null, indent) + (c.body.endsWith('\n') ? '\n' : '')
    } catch {
      conflict()
    }
  } else {
    // Multiple edits to structured documents need their own parser.
    if (!/\.(?:txt|md|lang|ini|cfg|properties)$/i.test(name)) conflict()
    if ([a, b, c].some(s => s.body.split('\n', 20_001).length > 20_000)) conflict()
    body = mergeLines(a.body, b.body, c.body)
    if (/\.(?:cfg|ini|properties)$/i.test(name) || /^\s*[\w.-]+\s*=/m.test(body)) {
      const old = settings(a.body),
        left = settings(b.body),
        right = settings(c.body),
        out = settings(body)
      if (![left, right, out].every(s => isDeepStrictEqual(old.sections, s.sections))) conflict()
      const expected = mergeKeys(old.fields, left.fields, right.fields)
      if (!isDeepStrictEqual(out.fields, expected)) conflict()
    }
  }
  const merged = Buffer.from(bom + body.replaceAll('\n', eol))
  if (merged.length > 1024 ** 2) conflict()
  return merged
}
