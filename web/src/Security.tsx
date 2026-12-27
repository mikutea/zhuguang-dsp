import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  UserRound
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import type { SecuritySetup, SecurityStatus } from '../../shared/contracts.js'
import { ApiIssue, beginSetup, cancelSetup, changeSecurity, issue, useData } from './data.js'
import { copy, stamp, time } from './format.js'
import { CodeInput } from './Signin.js'
import { Banner, Button, Fault, IconButton, Loading, Sheet, Status } from './ui.js'
import './security.css'

type Step =
  | { kind: 'confirm'; setup: SecuritySetup }
  | { kind: 'disable' | 'recovery' }
  | { kind: 'codes'; codes: string[] }

function CurrentPassword({ username, pending }: { username: string; pending: boolean }) {
  const [show, setShow] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="security-field">
      <label htmlFor="security-password">当前密码</label>
      <input type="text" hidden readOnly autoComplete="username" value={username} />
      <div className="security-password">
        <input
          id="security-password"
          name="password"
          ref={input}
          type={show && !pending ? 'text' : 'password'}
          autoComplete="current-password"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={160}
          readOnly={pending}
          required
          placeholder="输入当前密码"
        />
        <IconButton
          icon={show ? EyeOff : Eye}
          label={show ? '隐藏密码' : '显示密码'}
          disabled={pending}
          onClick={() => {
            setShow(!show)
            input.current?.focus()
          }}
        />
      </div>
    </div>
  )
}

function CopyText({ value, label }: { value: string; label: string }) {
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => setNotice(''), 3000)
    return () => window.clearTimeout(id)
  }, [notice])
  return (
    <Button
      icon={notice === '已复制' ? Check : Copy}
      onClick={async () => setNotice((await copy(value).catch(() => false)) ? '已复制' : '请手动复制')}
    >
      <span aria-live="polite">{notice || label}</span>
    </Button>
  )
}

function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  const [warning, setWarning] = useState(false)
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  const text = codes.join('\r\n')
  const save = () => {
    const file = new Blob(
      ['\uFEFF逐光 · 两步验证恢复码\r\n每组仅可使用一次，请妥善保管。\r\n\r\n', text, '\r\n'],
      {
        type: 'text/plain;charset=utf-8'
      }
    )
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = '逐光-两步验证恢复码.txt'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <Sheet
      title="保存恢复码"
      close={() => setWarning(true)}
      footer={
        <Button icon={Check} tone="accent" onClick={done}>
          我已妥善保存
        </Button>
      }
    >
      <p>
        两步验证已启用。无法使用验证器时，可用以下任一组恢复码完成验证。每组只能使用一次，关闭后将无法再次查看。
      </p>
      <ul className="security-codes" aria-label="一次性恢复码">
        {codes.map(code => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="row security-code-tools">
        <CopyText label="复制恢复码" value={text} />
        <Button icon={Download} onClick={save}>
          保存为文本
        </Button>
      </div>
      <p className="secondary small">请存放在安全的位置。下载的文本文件未经加密。</p>
      {warning && <Banner kind="warn">请先保存恢复码，再点击“我已妥善保存”。</Banner>}
    </Sheet>
  )
}

function Pairing({ setup }: { setup: SecuritySetup }) {
  return (
    <div className="security-pairing">
      <QRCodeSVG
        value={setup.uri}
        role="img"
        aria-label="验证器绑定二维码"
        size={256}
        marginSize={4}
        level="M"
      />
      <div className="stack compact">
        <h3>
          <Smartphone />
          添加到验证器
        </h3>
        <p>用验证器应用扫描二维码。使用同一台设备时，可手动输入下方密钥，选择基于时间的动态码。</p>
        <code className="security-secret">{setup.secret}</code>
        <div className="row">
          <CopyText label="复制密钥" value={setup.secret} />
          <span className="secondary small">{time(setup.expiresAt, true)} 前有效</span>
        </div>
      </div>
    </div>
  )
}

function SecuritySettings({ initial }: { initial: SecurityStatus }) {
  const [status, setStatus] = useState(initial)
  const [step, setStep] = useState<Step>()
  const [recovery, setRecovery] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [warning, setWarning] = useState('')
  const mounted = useRef(false)
  const activeSetup = useRef('')
  const release = () => {
    const id = activeSetup.current
    activeSetup.current = ''
    if (id)
      void cancelSetup(id).catch(() => {
        if (mounted.current) setWarning('未能确认取消绑定。请重新开始绑定，或等待旧二维码过期。')
      })
  }
  useEffect(() => {
    mounted.current = true
    const leave = () => {
      release()
      setStep(undefined)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', leave)
      release()
    }
  }, [])
  const reset = (message = '') => {
    release()
    setStep(undefined)
    setRecovery(false)
    setError('')
    setWarning(message)
  }
  const setup = step?.kind === 'confirm' ? step.setup : undefined
  useEffect(() => {
    if (!setup || pending) return
    const timer = window.setTimeout(
      () => reset('绑定已过期，请重新开始。'),
      Math.max(0, Date.parse(setup.expiresAt) - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [setup, pending])
  const start = (kind: 'recovery' | 'disable') => {
    setError('')
    setNotice('')
    setWarning('')
    setStep({ kind })
  }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending || step?.kind === 'codes') return
    if (setup && Date.now() >= Date.parse(setup.expiresAt)) return reset('绑定已过期，请重新开始。')
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = String(fields.get('password') ?? '')
    const code = String(fields.get('code') ?? '').toUpperCase()
    setPending(true)
    setNotice('')
    setError('')
    setWarning('')
    try {
      if (!step) {
        const next = await beginSetup(password)
        activeSetup.current = next.id
        if (!mounted.current) return release()
        form.reset()
        setStep({ kind: 'confirm', setup: next })
        return
      }
      const result =
        step.kind === 'confirm'
          ? await changeSecurity('confirm', { id: step.setup.id, code })
          : await changeSecurity(step.kind, { password, code })
      activeSetup.current = ''
      setStatus(result.status)
      setRecovery(false)
      if (result.recoveryCodes?.length) {
        setStep({ kind: 'codes', codes: result.recoveryCodes })
      } else {
        setStep(undefined)
        if (!result.status.enabled) setNotice('两步验证已关闭。')
        else setWarning('未收到恢复码，请重新生成。')
      }
    } catch (err) {
      if (err instanceof ApiIssue && err.code === 'SETUP_EXPIRED') {
        activeSetup.current = ''
        return reset(issue(err))
      }
      setError(issue(err))
      const field = form.querySelector<HTMLInputElement>(step ? '#security-code' : '#security-password')
      field?.focus()
      field?.select()
    } finally {
      setPending(false)
    }
  }
  const disable = step?.kind === 'disable'
  return (
    <div className="account-security">
      <div className="security-account">
        <UserRound aria-hidden="true" />
        管理员账号
        <strong>{status.username}</strong>
      </div>
      <section className="security-section">
        <div className="stack compact">
          <h3>
            <ShieldCheck />
            两步验证
            <Status
              good={status.enabled}
              muted={!status.enabled}
              text={status.enabled ? '已启用' : '未启用'}
            />
          </h3>
          <p>
            {status.enabled
              ? '登录时，输入账号和密码后还需要验证器动态码或一次性恢复码。'
              : '绑定验证器后，登录时还需要输入 6 位动态码。请准备好支持 TOTP 的验证器应用。'}
          </p>
          {status.enabled && status.enabledAt && (
            <small className="secondary">启用于 {stamp(status.enabledAt)}</small>
          )}
        </div>
        {status.enabled ? (
          <Button icon={ShieldOff} onClick={() => start('disable')}>
            关闭两步验证
          </Button>
        ) : (
          <form className="security-begin" method="post" onSubmit={submit} onInput={() => setError('')}>
            <CurrentPassword username={status.username} pending={pending} />
            <Button type="submit" icon={Smartphone} tone="accent" disabled={pending || !!step}>
              {pending && !step ? '正在准备' : '开始绑定'}
            </Button>
          </form>
        )}
      </section>
      {status.enabled && (
        <section className="security-section">
          <div className="stack compact">
            <h3>
              <KeyRound />
              一次性恢复码<strong>剩余 {status.remaining} 组</strong>
            </h3>
            <p>
              {status.remaining === 0
                ? '恢复码已用完，请用验证器动态码重新生成并保存。'
                : status.remaining === 1
                  ? '仅剩最后一组恢复码，请及时重新生成并保存。'
                  : '无法使用验证器时，可用恢复码登录或管理两步验证。每组只能使用一次。'}
            </p>
          </div>
          <Button tone="accent" icon={RefreshCw} onClick={() => start('recovery')}>
            重新生成恢复码
          </Button>
        </section>
      )}
      {notice && <Banner kind="success">{notice}</Banner>}
      {warning && <Banner kind="warn">{warning}</Banner>}
      {!step && error && <Banner kind="error">{error}</Banner>}
      {step?.kind === 'codes' ? (
        <RecoveryCodes codes={step.codes} done={() => reset()} />
      ) : (
        step && (
          <Sheet
            wide={!!setup}
            title={setup ? '绑定验证器' : disable ? '关闭两步验证' : '重新生成恢复码'}
            close={() => {
              if (!pending) reset()
            }}
            footer={
              <>
                <Button disabled={pending} onClick={() => reset()}>
                  {setup ? '取消绑定' : '取消'}
                </Button>
                <Button
                  type="submit"
                  form="security-confirm"
                  disabled={pending}
                  tone={disable ? 'danger' : 'accent'}
                >
                  {pending ? '正在验证' : setup ? '验证并启用' : disable ? '确认关闭' : '确认重新生成'}
                </Button>
              </>
            }
          >
            <form
              className="security-confirm stack"
              id="security-confirm"
              method="post"
              onSubmit={submit}
              onInput={() => setError('')}
            >
              {setup ? (
                <Pairing setup={setup} />
              ) : (
                <>
                  <Banner kind="warn">
                    {disable
                      ? '关闭后，原有动态码和恢复码将失效。以后只需账号和密码即可登录。'
                      : '生成新恢复码后，所有旧恢复码立即失效。请在下一步保存新恢复码。'}
                  </Banner>
                  <CurrentPassword username={status.username} pending={pending} />
                </>
              )}
              <div className="security-field">
                <div className="between">
                  <label htmlFor="security-code">{recovery ? '一次性恢复码' : '6 位动态码'}</label>
                  {!setup && (
                    <button
                      className="text-link"
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        setError('')
                        setRecovery(!recovery)
                      }}
                    >
                      {recovery ? '使用动态码' : '使用恢复码'}
                    </button>
                  )}
                </div>
                <CodeInput
                  key={recovery ? 'recovery' : 'totp'}
                  recovery={recovery}
                  id="security-code"
                  readOnly={pending}
                />
              </div>
              {error && <Banner kind="error">{error}</Banner>}
            </form>
          </Sheet>
        )
      )}
    </div>
  )
}

export default function Security() {
  const status = useData<SecurityStatus>('security')
  if (status.error) return <Fault error={status.error} retry={status.refetch} />
  if (!status.data) return <Loading />
  if (!status.data.available) return <Banner>演示环境不使用真实账号，无法绑定验证器或管理恢复码。</Banner>
  return <SecuritySettings initial={status.data} />
}
