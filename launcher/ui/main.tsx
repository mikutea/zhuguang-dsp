import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleHelp, ChevronRight, FolderOpen, Gamepad2, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react'
import { useLauncher, type LauncherState, type Send } from './bridge.js'
import { Dashboard, LaunchButton } from './Dashboard.js'
import { Header, Sky, useMotion } from './Scene.js'
import { BootstrapConsent, EntryCheck, NicknameDialog, Panel, UpdateChoice, type Page } from './Panel.js'
import '../../web/src/login.css'
import './launcher.css'

type Choices = { autoLaunch: boolean; importProfile: boolean }

function Setup({
  state, send, help, choices, remember
}: {
  state: LauncherState
  send: Send
  help: () => void
  choices?: Choices
  remember: (choices: Choices) => void
}) {
  const invite = useRef<HTMLInputElement>(null)
  const [auto, setAuto] = useState(choices?.autoLaunch ?? state.autoLaunch)
  const [include, setInclude] = useState(choices?.importProfile ?? true)
  const check = state.installation
  const clean = !state.profile && !state.hasProfile
  const missing = check?.kind === 'missing'
  const summary = missing ? '首次启动时，逐光会询问是否安装联机引导。无需 r2modman。' : check?.summary
  const original = useRef(state.profile)
  const [editing, setEditing] = useState(false)
  const error = state.phase === 'error' && !editing
  const importing = !state.hasProfile && Boolean(state.profile) && include

  useEffect(() => {
    if (state.profile !== original.current) setInclude(true)
    original.current = state.profile
  }, [state.profile])
  useEffect(() => setEditing(false), [state])

  return (
    <form
      autoComplete="off"
      aria-label="首次设置"
      onSubmit={event => {
        event.preventDefault()
        const input = invite.current!
        const value = input.value.trim()
        const wrongCode = /^ZGA1\./i.test(value) ? '这是网页查询码，请在官网「查进度」里领取 ZG1. 开头的激活码。'
          : /^[a-f0-9]{8}$/i.test(value) ? '这是给房主的核对号，请在官网审核通过后领取 ZG1. 开头的激活码。' : ''
        if (wrongCode || !value || value.length > 2048) {
          input.setCustomValidity(wrongCode || (value ? '邀请过长，请只复制个人邀请' : '请粘贴 ZG1. 开头的激活码'))
          input.reportValidity()
          return
        }
        if (send({ action: 'setup', invite: value, autoLaunch: auto, importProfile: importing })) {
          remember({ autoLaunch: auto, importProfile: importing })
          input.value = ''
        }
      }}
    >
      {error && <p className="warning" id="setup-error" role="alert"><CircleAlert aria-hidden />{state.message || '请检查邀请后重试。'}</p>}
      {!error && check && check.kind !== 'ready' && !(clean && missing) && (
        <p className="check-note" role="status">{missing ? <ShieldCheck aria-hidden /> : <CircleAlert aria-hidden />}{summary}
          <button type="button" onClick={()=>send({action:'rescan'})}>重新检测</button>
        </p>
      )}
      <div className="binding">
        <div className="slot">
          <div className="label">
            <label htmlFor="invite">激活码（个人邀请）</label>
            <button type="button" title="首次使用说明" aria-label="首次使用说明" onClick={help}><CircleHelp aria-hidden /></button>
          </div>
          <div className="field" data-invalid={error}>
            <KeyRound aria-hidden />
            <input ref={invite} id="invite" type="password" autoComplete="off" autoCapitalize="off"
              spellCheck={false} placeholder="粘贴 ZG1. 开头的激活码"
              aria-describedby={error ? 'setup-error' : undefined}
              onInput={event => { event.currentTarget.setCustomValidity(''); setEditing(true) }}
            />
          </div>
          <span className="hint"><ShieldCheck aria-hidden />邀请加密保存在本机，请勿转发</span>
        </div>
        <div className="slot">
          <span className="label">{state.hasProfile ? '独立模组档案' : clean && check ? '游戏环境' : '原模组档案'}</span>
          {state.hasProfile ? <>
            <div className="field"><FolderOpen aria-hidden />沿用当前独立档案</div>
            <span className="hint">保留已导入的个人模组和汉化</span>
          </> : clean && check ? <>
            <button type="button" className="field precheck" data-ok={check.kind === 'ready'} onClick={() => send({action:'rescan'})}
              aria-label={summary + ' 重新检测'} title={summary}>
              <Gamepad2 aria-hidden/><span>{check.kind === 'ready' ? 'Steam 游戏已就绪' :
                missing ? '逐光可按需安装联机引导' : check.kind === 'busy' ? '请先退出游戏' :
                check.kind === 'conflict' ? '检测到其他引导' : '未能确认游戏位置'}</span>
              <RefreshCw aria-hidden />
            </button>
            <button className="hint secondary-import" type="button" onClick={() => send({action:'browse'})}>
              <FolderOpen aria-hidden />导入已有模组和汉化（可选）
            </button>
          </> : <>
            <button type="button" className="field profile" title={state.profile || '选择原模组档案'} aria-label={'选择原模组档案' + (state.profile ? '，当前为 ' + state.profile : '')}
              onClick={() => send({ action: 'browse' })}>
              <FolderOpen aria-hidden />
              <span>{state.profile || '选择已有档案（可选）'}</span>
              <ChevronRight aria-hidden />
            </button>
            {state.profile ?
              <label className="check">
                <input type="checkbox" checked={include} onChange={event => setInclude(event.target.checked)} />
                带入个人模组和汉化
              </label>
              : <span className="hint">留空时只安装联机模组</span>}
          </>}
        </div>
        <div className="slot launch-slot">
          <LaunchButton type="submit" sync={!auto}>{auto ? '同步并启动' : '仅同步模组'}</LaunchButton>
          <label className="check">
            <input type="checkbox" checked={auto} onChange={event => setAuto(event.target.checked)} />
            以后自动同步并启动游戏
          </label>
        </div>
      </div>
    </form>
  )
}

function App() {
  const { state, send, disconnected, reconnect } = useLauncher()
  const motion = useMotion()
  const [classic, setClassic] = useState(() => {
    try { return localStorage.getItem('zhuguang.scene') === 'orbit' } catch { return false }
  })
  const swap = () => {
    setClassic(!classic)
    try { localStorage.setItem('zhuguang.scene', classic ? 'dawn' : 'orbit') } catch { /* session only */ }
  }
  const [page, setPage] = useState<Page>()
  const [choices, remember] = useState<Choices>()
  const paused = useRef(false)
  const setup = state && (state.phase === 'setup' || (state.phase === 'error' && !state.bound))
  const consent = state?.bound && state.phase === 'consent' && !disconnected
  const naming = state?.bound && state.phase === 'nickname' && !disconnected
  const choosing = state?.bound && state.phase === 'updateChoice' && !disconnected
  const inspecting = !disconnected && Boolean(state?.inspecting || state?.preflight)
  const canInspect = state && !disconnected && ['setup', 'error', 'countdown', 'ready', 'running', 'rolledBack'].includes(state.phase)
  const canConfigure = state?.bound && state.phase !== 'updating' && !setup && !consent && !naming && !choosing && !disconnected
  const showPanel = !inspecting && (canConfigure || (setup && (page === 'help' || page === 'removeBootstrap') && !disconnected)) && page

  // A failed or cancelled first sync must keep the player's opt-outs, never the invitation.
  useEffect(() => {
    if (state?.bound && state.phase !== 'checking' && state.phase !== 'syncing') remember(undefined)
  }, [state?.bound, state?.phase])

  // A sync may finish while a panel is open. Pause the native countdown then, too.
  useEffect(() => {
    if (!showPanel) {
      paused.current = false
      setPage(undefined)
    } else if (state?.phase === 'countdown' && !paused.current) {
      paused.current = send({ action: 'pause' })
    }
  }, [showPanel, state?.phase, send])

  function close(resume = true) {
    if (paused.current && resume && state?.phase === 'countdown') send({ action: 'resume' })
    paused.current = false
    setPage(undefined)
  }

  function inspect() {
    if (send({ action: 'preflight' })) close(false)
  }

  const animateScene = motion.animated && !showPanel && !consent && !naming && !choosing && !inspecting && state?.phase !== 'running'
  return (
    <div className="theatre launcher" data-motion={motion.animated ? 'on' : 'off'}>
      <Sky animated={animateScene} classic={classic} />
      <main className="desk">
        <Header motion={motion} classic={classic} swap={swap} site={state?.site}
          inspect={canInspect ? inspect : undefined}
          help={!setup && canConfigure ? () => setPage('help') : undefined}
          settings={canConfigure ? () => setPage('settings') : undefined} />
        <div className="dock" data-setup={Boolean(setup)}>
          {disconnected ? (
            <section className="dashboard">
              <p role="alert">无法连接本机服务，请从逐光启动器打开此窗口。</p>
              <LaunchButton onClick={reconnect}>重新连接</LaunchButton>
            </section>
          ) : !state ? (
            <p role="status">正在读取本机配置…</p>
          ) : setup ? (
            <Setup state={state} send={send} help={() => setPage('help')} choices={choices} remember={remember} />
          ) : (
            <Dashboard state={state} send={send} rebind={() => setPage('forget')} changes={() => setPage('changes')} />
          )}
        </div>
      </main>
      {showPanel && state && <Panel page={showPanel} state={state} send={send} close={close} go={setPage}
        inspect={canInspect ? inspect : undefined} />}
      {inspecting && state && <EntryCheck state={state} send={send} />}
      {consent && <BootstrapConsent send={send} />}
      {naming && <NicknameDialog state={state} send={send} />}
      {choosing && <UpdateChoice state={state} send={send} />}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
