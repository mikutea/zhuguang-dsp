import { strict as assert } from 'node:assert'
import test from 'node:test'
import { isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Dashboard, LaunchButton } from '../ui/Dashboard.js'
import type { Command, LauncherState } from '../ui/bridge.js'

const base: LauncherState = {
  type: 'state', site: 'room.example.invalid', phase: 'ready', bound: true, deviceBound: true,
  autoJoin: true, canAutoJoin: true, autoUpdate: true, hasProfile: true, canRollback: true,
  profile: '', message: '', completed: 0, total: 0, changed: 0,
  game: '', mods: [], version: '1.6.0'
}

// Exercise the production button's handler without a browser, Steam or a WebView.
function screen(overrides: Partial<LauncherState>) {
  const sent: Command[] = []
  const buttons = new Map<string, () => void>()
  const view = Dashboard({
    state: { ...base, ...overrides },
    send(command) { sent.push(command); return true },
    changes: () => {},
    rebind: () => {}
  })
  function visit(node: ReactNode): string {
    if (Array.isArray(node)) return node.map(visit).join('')
    if (!isValidElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => void }>(node))
      return typeof node === 'string' ? node : ''
    if (node.type === LaunchButton) return visit(LaunchButton(node.props))
    const text = visit(node.props.children)
    if (node.type === 'button' && !node.props.disabled && node.props.onClick) buttons.set(text, node.props.onClick)
    return text
  }
  visit(view)
  return {
    html: renderToStaticMarkup(view),
    click(label: string) {
      const button = buttons.get(label)
      assert.ok(button, 'missing action ' + label)
      button()
      return sent
    }
  }
}

test('automatic join is offered on bound profiles with no automatic game launch', () => {
  assert.doesNotMatch(screen({}).html, /自动启动游戏|倒计时|立即启动/)
  assert.match(screen({}).html, /开始游戏.*游戏启动后自动入服/)
  assert.match(screen({}).html, /type="checkbox" checked=""\/>游戏启动后自动入服/)
  assert.match(screen({ autoJoin: false }).html, /type="checkbox"\/>游戏启动后自动入服/)
  for (const opts of [{ bound: false }, { canAutoJoin: false }, { phase: 'running' as const }])
    assert.doesNotMatch(screen(opts).html, /游戏启动后自动入服/)
})

test('player ID can be set or edited while idle and is hidden while running', () => {
  assert.deepEqual(screen({}).click('设置玩家 ID'), [{ action: 'editNickname' }])
  assert.deepEqual(screen({ nickname: '星河' }).click('玩家 ID 星河'), [{ action: 'editNickname' }])
  assert.doesNotMatch(screen({ phase: 'running', nickname: '星河' }).html, /设置玩家 ID|星河/)
})

test('retry preserves manual sync even when automatic join is enabled', () => {
  for (const autoJoin of [true, false]) {
    assert.deepEqual(screen({ autoJoin }).click('仅同步模组'), [{ action: 'sync' }])
    const failed = screen({ phase: 'error', retry: 'sync', autoJoin })
    assert.deepEqual(failed.click('重试同步'), [{ action: 'sync' }])
    assert.doesNotMatch(failed.html, /重试启动|重新尝试/)
  }
})

test('launch retry is explicit and a failed rollback has no retry-launch shortcut', () => {
  const launch = screen({ phase: 'error', retry: 'launch' })
  assert.deepEqual(launch.click('重试启动'), [{ action: 'launch' }])
  assert.doesNotMatch(screen({ phase: 'error', retry: null }).html, /重试启动|已回滚档案/)
  assert.match(screen({ phase: 'rolledBack' }).html, /已回滚档案/)
})

test('the idle dashboard offers the display version and keeps updates separate from game launch', () => {
  const updated = screen({ availableVersion: '1.6.4-beta.1' })
  assert.deepEqual(updated.click('更新至 1.6.4-beta.1'), [{ action: 'checkUpdate' }])
  assert.deepEqual(updated.click('开始游戏'), [{ action: 'checkUpdate' }, { action: 'launch' }])
  assert.doesNotMatch(screen({ phase: 'running', availableVersion: '1.6.4-beta.1' }).html, /更新至/)
})

test('rejected invitation state has no verification badge', () => {
  assert.match(screen({}).html, /个人设备已验证/)
  const denied = screen({ phase: 'error', deviceBound: false, needsInvite: true, retry: 'sync', message: '邀请无效或已撤销' })
  assert.match(denied.html, /邀请无效或已撤销/)
  assert.match(denied.html, /需重新授权 · 更换邀请/)
  assert.deepEqual(denied.click('需重新授权 · 更换邀请'), [])
  const offline = screen({ phase: 'error', deviceBound: false, retry: 'sync' })
  assert.match(offline.html, /本机已保存邀请/)
  assert.doesNotMatch(offline.html, /需重新授权|个人设备已验证/)
  assert.doesNotMatch(denied.html, /个人设备已验证/)
})
