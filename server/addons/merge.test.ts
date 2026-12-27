import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeText } from './merge.js'

function merge(file: string, old: string, ours: string, theirs: string) {
  return mergeText(file, Buffer.from(old), Buffer.from(ours), Buffer.from(theirs)).toString()
}

test('a translated JSON object follows independent nested edits and upstream deletions', () => {
  const original = '{"ui":{"title":"Ready","enabled":true},"obsolete":"ok"}'
  const local = '\uFEFF{"ui":{"title":"就绪","enabled":true},"obsolete":"ok","own":[1,2]}'
  const next = '{"ui":{"title":"Ready","enabled":false},"added":3}\r\n'
  const result = merge('zh-CN.json', original, local, next)
  assert.ok(result.startsWith('\uFEFF'))
  assert.ok(result.endsWith('\r\n'))
  assert.deepEqual(JSON.parse(result.slice(1)), {
    ui: { title: '就绪', enabled: false },
    own: [1, 2],
    added: 3
  })
})

test('ambiguous JSON keys, lossy numbers, array collisions and deletion conflicts stop the merge', () => {
  const base = '{"labels":["a","b"],"stage":1}'
  const translated = '{"labels":["一","二"],"stage":1}'
  for (const next of [
    '{"labels":["a","b"],"labels":["a","b"],"stage":2}',
    '{"labels":["a","b"],"stage":9007199254740993}',
    '{"labels":["c","b"],"stage":1}',
    '{"stage":2}',
    'broken'
  ])
    assert.throws(() => merge('translations.json', base, translated, next), /冲突/)
})

test('configuration merge checks the effective section and key independently of line positions', () => {
  const original = '[UI]\nname=Default\n[Options]\nname=Off\n'
  const local = original.replace('Default', '汉化')
  const next = original.replace('Off', 'On')
  assert.equal(merge('prefs.ini', original, local, next), next.replace('Default', '汉化'))
  assert.throws(() => merge('prefs.ini', original, local, next.replace('[UI]', '[Other]')), /冲突/)
  assert.throws(() => merge('prefs.ini', original, local, next + 'NAME=stray\n'), /冲突/)
})

test('insertion, deletion and translation keep BOM and CRLF, but repeated anchors require review', () => {
  const base = 'Open\nRemove\nClose\n'
  const local = '\uFEFF打开\r\nRemove\r\nClose\r\n'
  assert.equal(merge('labels.txt', base, local, 'Open\nClose\nHelp\n'), '\uFEFF打开\r\nClose\r\nHelp\r\n')
  assert.throws(() => merge('labels.txt', 'A\nA\n', '一\nA\n', 'A\n二\n'), /冲突/)
  assert.throws(
    () => merge('labels.txt', base, 'Open\nX\nRemove\nClose\n', 'Open\nY\nRemove\nClose\n'),
    /冲突/
  )
})

test('unsupported files and uncertain encodings never become overlays', () => {
  assert.throws(() => mergeText('extra.bin', undefined, Buffer.from('hello'), undefined))
  assert.throws(() => mergeText('zh.txt', undefined, Buffer.from([0xc0, 0xff]), undefined))
  assert.throws(() => mergeText('zh.txt', undefined, Buffer.alloc(16), undefined))
  assert.throws(() => mergeText('zh.txt', undefined, Buffer.alloc(1024 ** 2 + 1, 0x41), undefined))
  assert.throws(() => mergeText('zh.txt', Buffer.from('A'), Buffer.from('本地'), undefined))
  const local = Buffer.from('\uFEFF[Private]\r\nLanguage=zh-CN\r\n')
  assert.equal(mergeText('local.cfg', undefined, local, undefined), local)
})
