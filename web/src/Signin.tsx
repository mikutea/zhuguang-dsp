import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  Compass,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Maximize,
  Minimize,
  ShieldAlert,
  ShieldCheck,
  UserRound
} from 'lucide-react'
import { type Session, version } from '../../shared/contracts.js'
import { ApiIssue, issue, login } from './data.js'
import { playerPage } from './site.js'
import { DeckLights } from './ConstructionDeck.js'
import { time } from './format.js'

type Motion = { animated: boolean; reduced: boolean; toggle: () => void }

function OrbitMark({ stopped = false }: { stopped?: boolean }) {
  return (
    <svg viewBox="0 0 62 42" aria-hidden="true" className="orbit-mark" fill="none" stroke="currentColor">
      <circle cx="31" cy="21" r="16.4" />
      <path d="M15 28Q2 37 2 39Q10 39 39 21T58 5" strokeLinecap="round" />
      <path d="M56 0l1.7 4.4L62 6l-4.3 1.6L56 12l-1.7-4.4L50 6l4.3-1.6Z" fill="#ffe1a6" stroke="none" />
      {stopped && <path d="m11 3 40 36" strokeWidth="3" />}
    </svg>
  )
}

export function PortalLink() {
  if (!playerPage) return null
  return (
    <a className="portal-link" href={playerPage} aria-label="返回玩家首页" title="返回玩家首页">
      <Compass aria-hidden="true" />
      <span>玩家首页</span>
    </a>
  )
}

export function Signature() {
  return (
    <div className="gate-signature" aria-label="Dyson Control" role="img">
      <OrbitMark />
      <svg viewBox="0 0 290 14" aria-hidden="true" fill="none" stroke="currentColor">
        <path d="M1 2h7l2 2v6l-2 2H1zM24 2l5 6 5-6m-5 6v5M58 2h-9l-1 1v3l1 1h8l1 1v3l-1 1h-9M73 2h8l1 1v8l-1 1h-8l-1-1V3zM96 13V2h1l8 10h1V1m40 1h-8l-1 1v8l1 1h8M162 2h8l1 1v8l-1 1h-8l-1-1V3zM185 13V2h1l8 10h1V1m14 1h10m-5 0v11m19 0V2h8l1 1v4l-1 1h-8m5 0 5 5m15-11h8l1 1v8l-1 1h-8l-1-1V3zM281 1v11h9" />
      </svg>
    </div>
  )
}

export function Zhuguang() {
  return (
    <svg className="zhuguang" viewBox="144 224 304 112" role="img" aria-label="逐光">
      <path
        fill="currentColor"
        d="M196 226h18l6 14-5 5h-14zM176 259l10-9h31l-20 46 9 6h93l-13 11h-88l-10-8-44 30 37-43 11-33zM231 227h59l-6 6-19 10 9 14 22-12 9 8-23 12 17 21-16 7-16-20-10 24h-26l12-8 3-7-29 13h-12l4-8 41-18 3-6-30 14h-10l4-8 35-15-3-4-20 8h-10l4-8 28-13h-25zM297 227h16l-5 10h-26zM335 229h20l4 26h-19zM426 228h21l-27 27h-20zM381 224h20l-14 36h55l-10 10h-26l-13 32h23l27-9-18 20h-56l16-43h-22l-42 43h-22l42-43h-28l6-10h48z"
      />
    </svg>
  )
}

export function OrbitalWordmark() {
  return (
    <span className="orbital-wordmark">
      <svg className="wordmark-orbit" viewBox="0 0 216 101" fill="currentColor" aria-hidden="true">
        <path d="M16 79C-6 91 2 102 94 72C198 37 226 -12 156 15C221 -7 193 36 93 70C36 90 -9 96 16 79Z" />
        <path d="M190 0L193.6 12.4L207 16L193.6 19.6L190 33L186.4 19.6L173 16L186.4 12.4Z" fill="#ffe0a0" />
        <path d="M204 28L206 34L212 36L206 38L204 44L202 38L196 36L202 34Z" fill="#fff6e3" />
      </svg>
      <Zhuguang />
    </span>
  )
}

function Wordmark() {
  return (
    <div className="gate-title">
      <OrbitalWordmark />
      <span className="gate-subtitle">服务器控制台</span>
    </div>
  )
}

export function FullscreenButton({ onError }: { onError: (message: string) => void }) {
  const [full, setFull] = useState(Boolean(document.fullscreenElement))
  useEffect(() => {
    const sync = () => setFull(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  if (!document.fullscreenEnabled) return null
  const action = full ? '退出全屏' : '进入全屏'
  return (
    <button
      className="icon-button framed fullscreen"
      type="button"
      title={action}
      aria-label={action}
      onClick={async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else await document.documentElement.requestFullscreen()
        } catch {
          onError('浏览器暂时无法切换全屏')
        }
      }}
    >
      {full ? <Minimize /> : <Maximize />}
    </button>
  )
}

function DisplayTools({ motion }: { motion: Motion }) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])
  const toggle = motion.reduced ? '系统已启用减少动态效果' : motion.animated ? '暂停背景动效' : '开启背景动效'
  return (
    <div className="gate-tools">
      <PortalLink />
      <button
        type="button"
        role="switch"
        aria-label="星图动效"
        aria-checked={motion.animated}
        aria-disabled={motion.reduced}
        title={toggle}
        onClick={() => {
          if (motion.reduced) setNotice(toggle)
          else motion.toggle()
        }}
      >
        <OrbitMark stopped={!motion.animated} />
      </button>
      <FullscreenButton onError={setNotice} />
      <span role="status">{notice}</span>
    </div>
  )
}

// Keep the foreground outside the moving projection. The camera and the
// same station canvas survive the transition from sign-in to overview.
export function Dockside() {
  return <div className="dockside" aria-hidden="true"><DeckLights /></div>
}

function ScreenFrame() {
  return (
    <div className="screen-frame" aria-hidden="true">
      <svg viewBox="0 0 1600 1000" preserveAspectRatio="none" fill="none" stroke="currentColor">
        <path d="M1 92V17L17 1H328M1272 1H1583L1599 17V92M1 908V983L17 999H562M1038 999H1583L1599 983V908" />
        <path d="M1 32V17L17 1H42M1558 1H1583L1599 17V32M1 968V983L17 999H42M1558 999H1583L1599 983V968" strokeWidth="2" />
      </svg>
      <i />
    </div>
  )
}

// Keep one input for autofill, keyboard navigation and pasting codes with separators.
export function CodeInput({ recovery = false, ...props }: ComponentProps<'input'> & { recovery?: boolean }) {
  return (
    <input
      name="code"
      type="text"
      autoComplete={recovery ? 'off' : 'one-time-code'}
      autoCapitalize={recovery ? 'characters' : 'off'}
      autoCorrect="off"
      spellCheck={false}
      required
      inputMode={recovery ? 'text' : 'numeric'}
      placeholder={recovery ? 'XXXX-XXXX-XXXX-XXXX' : '输入 6 位动态码'}
      pattern={recovery ? '[a-zA-Z0-9]{4}(-?[a-zA-Z0-9]{4}){3}' : '[0-9]{6}'}
      title={recovery ? '请输入一组 16 位恢复码' : '请输入 6 位数字'}
      maxLength={recovery ? 19 : 6}
      onPaste={e => {
        const code = e.clipboardData.getData('text').replace(/[\s-]/g, '')
        if (!(recovery ? /^[a-z0-9]{16}$/i : /^\d{6}$/).test(code)) return
        e.preventDefault()
        e.currentTarget.value = recovery ? code.toUpperCase().match(/.{4}/g)!.join('-') : code
        e.currentTarget.dispatchEvent(new Event('input', { bubbles: true }))
      }}
      {...props}
    />
  )
}

export default function Signin({
  info,
  done,
  motion
}: {
  info: Session
  done: (s: Session) => void
  motion: Motion
}) {
  const username = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const code = useRef<HTMLInputElement>(null)
  const [challenge, setChallenge] = useState<Session['challenge']>()
  const [recovery, setRecovery] = useState(false)
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  const [caps, setCaps] = useState(false)
  const [pending, setPending] = useState(false)
  const demo = info.mode === 'demo'
  const https = location.protocol === 'https:'
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  const hint = (event: KeyboardEvent<HTMLInputElement>) => setCaps(event.getModifierState('CapsLock'))
  const reveal = show ? '隐藏密码' : '显示密码'
  const back = (message = '') => {
    setChallenge(undefined)
    setRecovery(false)
    setError(message)
  }
  useEffect(() => {
    if (!challenge || pending) return
    const timer = window.setTimeout(
      () => back('登录验证已过期，请重新登录。'),
      Math.max(0, Date.parse(challenge.expiresAt) - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [challenge, pending])
  return (
    <main className="gate">
      <Dockside />
      <ScreenFrame />
      <header className="gate-header">
        <Signature />
        <DisplayTools motion={motion} />
      </header>
      <form
        className={demo ? 'gate-form' : 'gate-form gate-auth'}
        method="post"
        aria-labelledby="login-heading"
        onInput={() => setError('')}
        onSubmit={async e => {
          e.preventDefault()
          if (pending) return
          if (challenge && Date.now() >= Date.parse(challenge.expiresAt))
            return back('登录验证已过期，请重新登录。')
          setPending(true)
          setShow(false)
          setError('')
          try {
            const result = await login(
              demo
                ? { password: '' }
                : challenge
                  ? { challenge: challenge.token, code: code.current!.value.toUpperCase() }
                  : { username: username.current!.value.trim(), password: password.current!.value }
            )
            if (result.authenticated) done(result)
            else if (result.challenge) {
              setChallenge(result.challenge)
              setRecovery(false)
              setCaps(false)
            } else back('登录未完成，请重试。')
          } catch (err) {
            if (err instanceof ApiIssue && err.code === 'CHALLENGE_EXPIRED') return back(issue(err))
            setError(issue(err))
            const input = challenge ? code.current : password.current
            input?.focus()
            input?.select()
          } finally {
            setPending(false)
          }
        }}
      >
        <h1 id="login-heading">{demo ? '隔离演示' : challenge ? '两步验证' : '管理员登录'}</h1>
        <Wordmark />
        {demo ? (
          <p className="gate-demo">仅操作本机示例文件，不会连接到你的游戏服务器。</p>
        ) : challenge ? (
          <div className="gate-verification">
            <div className="gate-method">
              <label htmlFor="code">{recovery ? '一次性恢复码' : '两步验证'}</label>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setError('')
                  setRecovery(!recovery)
                }}
              >
                {recovery ? '使用动态码' : '使用恢复码'}
              </button>
            </div>
            <div className="gate-field" data-invalid={!!error}>
              <span className="gate-key">
                <ShieldCheck aria-hidden="true" />
              </span>
              <CodeInput
                key={recovery ? 'recovery' : 'totp'}
                ref={code}
                id="code"
                aria-label={recovery ? '一次性恢复码' : '6 位动态码'}
                autoFocus
                recovery={recovery}
                readOnly={pending}
                aria-invalid={!!error}
                aria-describedby="login-feedback"
              />
            </div>
          </div>
        ) : (
          <>
            <label htmlFor="username">管理员账号</label>
            <div className="gate-field" data-invalid={!!error}>
              <span className="gate-key">
                <UserRound aria-hidden="true" />
              </span>
              <input
                ref={username}
                autoFocus={matchMedia('(hover: hover) and (pointer: fine)').matches}
                id="username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                required
                readOnly={pending}
                placeholder="输入管理员账号"
                aria-invalid={!!error}
                aria-describedby="login-feedback"
              />
            </div>
            <label htmlFor="pass">管理员密码</label>
            <div className="gate-field" data-invalid={!!error}>
              <span className="gate-key">
                <KeyRound aria-hidden="true" />
              </span>
              <input
                ref={password}
                id="pass"
                name="password"
                autoCapitalize="off"
                spellCheck={false}
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                required
                maxLength={160}
                readOnly={pending}
                placeholder="输入管理密码"
                aria-invalid={!!error}
                aria-describedby="login-feedback"
                onKeyDown={hint}
                onKeyUp={hint}
                onBlur={() => setCaps(false)}
              />
              <button
                type="button"
                aria-label={reveal}
                title={reveal}
                disabled={pending}
                onClick={() => {
                  setShow(!show)
                  password.current?.focus()
                }}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>
          </>
        )}
        <div className="gate-feedback" id="login-feedback" role="status" data-invalid={!!error}>
          {error ||
            (challenge
              ? (recovery ? '每组恢复码仅限使用一次' : '请打开验证器查看动态码') +
                ' · ' +
                time(challenge.expiresAt, true) +
                ' 前有效'
              : caps && '大写锁定已开启')}
        </div>
        <button className="gate-submit" type="submit" disabled={pending}>
          {pending ? '正在登录' : demo ? '进入演示环境' : challenge ? '验证并登录' : '登录控制台'}
          {pending ? (
            <LoaderCircle className="spin" aria-hidden="true" />
          ) : (
            <svg viewBox="0 0 28 22" aria-hidden="true" fill="none" stroke="currentColor">
              <path d="M1 11h24m-9-8 9 8-9 8" />
            </svg>
          )}
        </button>
        {challenge && (
          <button className="gate-back" type="button" disabled={pending} onClick={() => back()}>
            <ArrowLeft aria-hidden="true" />
            返回登录
          </button>
        )}
      </form>
      <footer className="gate-footer">
        <span>
          {https ? <LockKeyhole aria-hidden="true" /> : <ShieldAlert aria-hidden="true" />}
          {demo ? '隔离演示' : https ? '安全连接' : local ? '本机连接' : '未加密连接'}
        </span>
        <span>V {version.toUpperCase()}</span>
      </footer>
    </main>
  )
}
