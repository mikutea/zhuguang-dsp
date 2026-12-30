/** @jsxRuntime automatic */
import type { ComponentProps } from 'react'
import { CircleAlert, ChevronRight, Gamepad2, History, ListFilter, LoaderCircle, Play, RefreshCw, X } from 'lucide-react'
import type { LauncherState, Phase, Send } from './bridge.js'
import { Frame } from '../../web/src/PortalArt.js'

export function LaunchButton({ children, sync, ...props }: ComponentProps<'button'> & { sync?: boolean }) {
  return (
    <button className="start" type="button" {...props}>
      <Frame />
      {sync ? <RefreshCw aria-hidden /> : <Play aria-hidden="true" fill="currentColor" />}
      {children}
    </button>
  )
}

const phases: Record<Phase, string> = {
  nickname: '等待设置玩家 ID',
  updateChoice: '发现新版逐光',
  setup: '首次设置', updating: '启动器更新', checking: '正在检查模组', syncing: '正在同步模组', consent: '等待安装确认', ready: '准备启动',
  launching: '正在启动游戏', running: '游戏运行中', error: '操作未完成',
  rollingBack: '正在回滚档案', rolledBack: '已回滚档案'
}

export function JoinOption({ value, change }: { value: boolean; change: (value: boolean) => void }) {
  return (
    <label className="check join-option" title="点「开始游戏」后会先同步模组。进入主菜单后只尝试连接本站一次，取消勾选可手动选服。">
      <input type="checkbox" checked={value} onChange={event => change(event.target.checked)} />
      游戏启动后自动入服
    </label>
  )
}

export function Dashboard({ state, send, changes, rebind }: { state: LauncherState; send: Send; changes: () => void; rebind: () => void }) {
  const { phase, mods, total, completed, message } = state
  const updating = phase === 'updating'
  const busy = updating || phase === 'checking' || phase === 'syncing'
  const game = phase === 'running' || phase === 'launching'
  const failed = phase === 'error'
  const retrySync = failed && state.retry === 'sync'
  const retryLaunch = failed && state.retry === 'launch'
  const waiting = busy || phase === 'rollingBack'
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.floor(completed / total * 100))) : undefined
  const heading = phases[phase]
  const Icon = failed ? CircleAlert : waiting ? LoaderCircle : game ? Gamepad2 :
    phase === 'rolledBack' ? History : null
  return (
    <section className="dashboard" aria-label="游戏启动">
      <div className="information" role={failed ? 'alert' : 'status'} aria-atomic="true">
        <div className="state-line" data-error={failed}>
          <h2>
            {Icon ? <Icon className={waiting ? 'spin' : ''} aria-hidden /> : <i className="online" aria-hidden />}
            {heading}
          </h2>
          {busy && percent !== undefined && <strong>{percent}%</strong>}
          {mods.length > 0 && !waiting && <button className="count" onClick={changes}>{mods.length} 个联机模组 <ChevronRight aria-hidden /></button>}
        </div>
        {busy && <progress max={100} value={percent} aria-label={updating ? '启动器更新进度' : '同步进度'} />}
        {message && message !== heading && <p>{message}</p>}
        <div className="versions">
          {state.hasProfile && ['ready', 'rolledBack'].includes(phase) &&
            <span><button className="rebind-link name-link" onClick={() => send({ action: 'editNickname' })}>
              {state.nickname ? <>玩家 ID <bdi>{state.nickname}</bdi></> : '设置玩家 ID'}<ChevronRight aria-hidden />
            </button></span>}
          {state.game && <span>游戏版本 {state.game}</span>}
          {state.availableVersion && phase === 'ready' ?
            <span><button className="rebind-link" onClick={() => send({ action: 'checkUpdate' })}>更新至 {state.availableVersion}<ChevronRight aria-hidden /></button></span> :
            <span>启动器版本 {state.version}</span>}
          {state.needsInvite && !waiting && !game && phase !== 'consent' ?
            <span><button className="rebind-link" onClick={rebind}>需重新授权 · 更换邀请<ChevronRight aria-hidden /></button></span> :
            state.deviceBound ? <span>个人设备已验证</span> : state.bound && !waiting ? <span>本机已保存邀请</span> : null}
        </div>
      </div>
      <div className="launch-slot actions">
        {waiting ? (
          <button className="start stop" disabled={!busy} onClick={() => send({ action: 'cancel' })}>
            {busy ? <><X aria-hidden />{updating ? '本次跳过' : '取消同步'}</> : phases[phase]}
          </button>
        ) : (
          <LaunchButton sync={retrySync} disabled={game || phase === 'consent' || phase === 'nickname' || phase === 'updateChoice'}
            onClick={() => send({ action: retrySync ? 'sync' : 'launch' })}>
            {game || phase === 'consent' ? phases[phase] :
              retrySync ? '重试同步' : retryLaunch ? '重试启动' : '开始游戏'}
          </LaunchButton>
        )}
        {state.bound && state.canAutoJoin && ['ready', 'error', 'rolledBack'].includes(phase) &&
          <JoinOption value={state.autoJoin} change={autoJoin => send({ action: 'autoJoin', autoJoin })} />}
        <div className="quick-actions">
          {!waiting && !game && !retrySync ? (
            <button onClick={() => send({ action: 'sync' })}><RefreshCw aria-hidden />仅同步模组</button>
          ) : null}
          {updating ? <span>跳过后继续使用当前版本</span> : <button onClick={changes}><ListFilter aria-hidden />变更清单</button>}
        </div>
      </div>
    </section>
  )
}
