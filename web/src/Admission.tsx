import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check, Copy, KeyRound, Orbit, RefreshCw, Search, X } from 'lucide-react'
import type { AdmissionClaim, AdmissionReceipt, AdmissionStatus } from '../../shared/admission.js'
import { contactChannels, contactIssue, contactLabels, type ContactChannel } from '../../shared/admission.js'
import { protectInvitation } from './portalLifecycle.js'
import './admission.css'

const storageKey = 'dyson.admission.ticket'
const validTicket = /^ZGA1\.[A-Za-z0-9_-]{43}$/
const unavailable = '查询码无效或已过期，请核对完整查询码。'
const invalidText = /[\p{C}\p{Zl}\p{Zp}]/u
const titles = {
  pending: '等待房主审核',
  approved: '审核通过',
  rejected: '申请未通过',
  cancelled: '房主已撤回批准',
  claimed: '已领取'
}
type Action = 'apply' | 'status' | 'claim' | 'forget-contact'

// Expire the tab's copy even after the dialog closes. Only the ticket goes into storage.
let expiry: number | undefined
function remember(ticket: string, expiresAt?: string) {
  window.clearTimeout(expiry)
  try {
    if (ticket && expiresAt) {
      sessionStorage.setItem(storageKey, ticket)
      expiry = window.setTimeout(() => remember(''), Math.max(0, Date.parse(expiresAt) - Date.now()))
    } else sessionStorage.removeItem(storageKey)
  } catch { /* Private browsing may block storage. The player can still save the code. */ }
}

function recall() {
  try {
    const ticket = sessionStorage.getItem(storageKey)
    if (ticket && validTicket.test(ticket)) return ticket
    if (ticket) remember('')
  } catch { /* Manual lookup is always available. */ }
  return ''
}

async function post<T>(action: Action, body: object, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/admission/' + action, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'x-dyson': 'console' },
    body: JSON.stringify(body),
    signal
  })
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}))
    if (error?.code === 'CAPACITY') throw error.code
    throw response.status
  }
  const { data } = await response.json()
  if (!data) throw new Error()
  return data
}

function CopyField({ label, value }: { label: '个人邀请' | '私密查询码' | '核对号'; value: string }) {
  const [message, setMessage] = useState('')
  const field = useRef<HTMLElement>(null)
  const verification = label === '核对号'
  const action = label === '私密查询码' ? '复制查询码' : '复制' + label
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setMessage('已复制')
    } catch {
      if (field.current) window.getSelection()?.selectAllChildren(field.current)
      setMessage('请手动复制')
    }
  }
  const code = <code ref={field} aria-label={label} dir="ltr" translate="no">{value}</code>
  return (
    <div className={verification ? 'admission-verify' : 'admission-secret'}>
      <div>
        <strong>{label}{verification && code}</strong>
        <button className={label === '个人邀请' ? 'admission-primary' : undefined}
          type="button" aria-label={action} onClick={copy}>
          {message === '已复制' ? <Check /> : <Copy />}
          <span aria-live="polite">{message || action}</span>
        </button>
      </div>
      {verification ? <p>房主核实时，只发这 8 位核对号。请勿转发私密查询码。</p> : code}
    </div>
  )
}

function TicketBackup({ ticket, busy, clear }: { ticket: string; busy: boolean; clear: () => void }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="admission-backup" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>离开前保存查询码 · 换设备查询</summary>
      {expanded && <>
        <CopyField label="私密查询码" value={ticket} />
        <p>换设备时在首页点「查进度」并粘贴查询码。持码人可领取个人邀请，请勿转发。</p>
        <button className="admission-clear" disabled={busy} onClick={clear}>清除查询码</button>
      </>}
    </details>
  )
}

export function Admission({ start, close }: { start: 'apply' | 'lookup'; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState<Action>()
  const [error, setError] = useState('')
  const [mode, setMode] = useState(start)
  const [nickname, setNickname] = useState('')
  const [reason, setReason] = useState('')
  const [channel, setChannel] = useState<ContactChannel | ''>('')
  const [account, setAccount] = useState('')
  const [forget, setForget] = useState<'confirm' | 'done'>()
  const [input, setInput] = useState('')
  const [ticket, setTicket] = useState(recall)
  const [status, setStatus] = useState<AdmissionStatus>()
  const [claim, setClaim] = useState<string>()
  const [confirmClose, setConfirmClose] = useState(false)
  const state = status?.state
  const verification = state === 'pending' && status?.verification
  const approved = state === 'approved'
  const applying = mode === 'apply'
  const title = claim ? '领取成功' : state ? titles[state] : ticket ? '申请进度' : applying ? '申请入服' : '查进度'
  const sending = busy === 'apply' || busy === 'claim' || busy === 'forget-contact'
  const protecting = busy === 'claim' || !!claim

  function requestClose() {
    if (sending) return
    if (claim) setConfirmClose(true)
    else close()
  }

  function save(code: string, expiresAt?: string) {
    setTicket(code)
    remember(code, expiresAt)
    setInput('')
  }

  function change(next: typeof start) {
    save('')
    setStatus(undefined)
    setChannel('')
    setAccount('')
    setForget(undefined)
    setMode(next)
    setError('')
  }

  async function send(action: Action) {
    if (active.current) return
    const code = ticket || input.trim()
    const name = nickname.normalize('NFKC').trim()
    const why = reason.normalize('NFKC').trim()
    const contact = channel ? { channel, value: account } : undefined
    if (action === 'apply') {
      if (invalidText.test(nickname + reason) || invalidText.test(name + why))
        return setError('请将昵称和理由分别写在一行，去掉换行和特殊控制字符。')
      if (!name || name.length > 24 || !why || why.length > 160)
        return setError('请填写 1 至 24 字的昵称和 1 至 160 字的申请理由。')
      const issue = contact && contactIssue(contact, name, why)
      if (issue) return setError(issue)
    } else if (!validTicket.test(code)) {
      return setError(unavailable)
    }
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    const timer = window.setTimeout(() => controller.abort(), 20_000)
    setBusy(action)
    setError('')
    try {
      if (action === 'apply') {
        const result = await post<AdmissionReceipt>(action, {
          nickname: name, reason: why, contact: contact?.value.trim() ? contact : undefined
        }, signal)
        signal.throwIfAborted()
        if (!validTicket.test(result.ticket) || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error()
        setNickname('')
        setReason('')
        setChannel('')
        setAccount('')
        save(result.ticket, result.expiresAt)
        setStatus({ state: 'pending', expiresAt: result.expiresAt, verification: result.verification })
      } else if (action === 'status') {
        const result = await post<AdmissionStatus>(action, { ticket: code }, signal)
        signal.throwIfAborted()
        if (!Object.hasOwn(titles, result.state) || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error()
        save(result.state === 'pending' || result.state === 'approved' ? code : '', result.expiresAt)
        setStatus(result)
      } else if (action === 'forget-contact') {
        const result = await post<{ cleared: true }>(action, { ticket: code }, signal)
        signal.throwIfAborted()
        if (!result.cleared) throw new Error()
        setForget('done')
      } else {
        const result = await post<AdmissionClaim>(action, { ticket: code }, signal)
        signal.throwIfAborted()
        if (typeof result.code !== 'string' || !result.code) throw new Error()
        save('')
        setStatus(undefined)
        setClaim(result.code)
      }
    } catch (e) {
      if (active.current !== controller) return
      if (e === 404 && action !== 'apply') {
        change('lookup')
        setError(unavailable)
      } else if (e === 'CAPACITY') {
        setError('申请名额暂满，请稍后再试或联系房主。')
      } else if (e === 429) {
        setError('操作较多，请稍等一分钟再试。')
      } else if (action === 'forget-contact') {
        setError('无法确认是否已删除，请稍后重试。')
      } else if (action === 'claim') {
        // A response can be lost after consumption. Never retry a claim automatically.
        setStatus(undefined)
        setError('未能确认领取结果。请刷新进度，若已领取但没看到邀请，请联系房主。')
      } else if (action === 'apply') {
        setError(e === 400 ? '请检查昵称、申请理由和选填信息。' : '未收到查询码，请稍后再试或联系房主核对申请。')
      } else {
        setError('暂时无法查询，请稍后重试。')
      }
    } finally {
      window.clearTimeout(timer)
      if (active.current === controller) {
        active.current = null
        setBusy(undefined)
      }
    }
  }

  const check = useEffectEvent(() => {
    if (ticket && !document.hidden) void send('status')
  })
  const exit = useEffectEvent(() => {
    active.current?.abort()
    // Drop both the rendered secrets and component state before a history snapshot.
    flushSync(close)
  })
  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    check()
    window.addEventListener('pagehide', exit)
    return () => {
      active.current?.abort()
      active.current = null
      window.removeEventListener('pagehide', exit)
      dialog.close()
    }
  }, [])
  useEffect(() => {
    if (protecting) return protectInvitation()
  }, [protecting])
  useEffect(() => {
    if (!ticket || !status) return
    const timer = window.setInterval(check, 30_000)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [ticket, status])
  useEffect(() => {
    if (modal.current) modal.current.scrollTop = 0
  }, [title])
  useEffect(() => {
    if (error) modal.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
  }, [error])

  return (
    <dialog className="admission" aria-labelledby="admission-title" ref={modal}
      onCancel={event => {
        event.preventDefault()
        if (confirmClose) setConfirmClose(false)
        else requestClose()
      }}
      onClick={event => { if (!claim && event.target === modal.current) requestClose() }}>
      <div className="admission-body">
        <div className="admission-heading">
          <h2 id="admission-title" aria-live="polite"><Orbit />{title}</h2>
          <button className="round-tool" aria-label="关闭" onClick={requestClose} disabled={sending}><X /></button>
        </div>
        {claim ? (
          <>
            <p className="admission-warning">个人邀请只显示这一次。请先保存，切勿转发。也可长按或选中文字手动复制。</p>
            <CopyField label="个人邀请" value={claim} />
            <p>粘贴到逐光启动器的「专属邀请」，点「仅同步模组」，准备好后点「开始游戏」。</p>
            <p>请在游戏电脑上打开逐光 1.5.0 或新版。首次同步会绑定这台设备，加入时密码留空。</p>
            <div className="admission-saved" data-confirm={confirmClose}>
              {confirmClose && <>
                <p role="alert">关闭后无法再次查看。已保存个人邀请吗？</p>
                <button autoFocus className="admission-primary" onClick={() => setConfirmClose(false)}>返回查看</button>
              </>}
              <button className="admission-finish" onClick={close}><Check />已保存，关闭</button>
            </div>
          </>
        ) : ticket ? (
          <>
            {status && (
              <p>
                {approved ? '只能领取一次，建议在游戏电脑上操作。请在 ' : '申请已提交，本页会自动更新。申请有效至 '}
                <time dateTime={status.expiresAt}>{new Date(status.expiresAt).toLocaleString('zh-CN', {
                  month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
                })}</time>
                {approved ? ' 前领取。' : '。'}
              </p>
            )}
            {verification && /^[A-Z0-9]{8}$/.test(verification) && (
              <CopyField label="核对号" value={verification} />
            )}
            {approved && (
              <button className="admission-primary" disabled={!!busy} onClick={() => void send('claim')}>
                <KeyRound />{busy === 'claim' ? '正在领取…' : '领取个人邀请'}
              </button>
            )}
            <div className="admission-tools">
              <button disabled={!!busy} onClick={() => void send('status')}>
                <RefreshCw />{busy === 'status' ? '正在查询…' : '刷新进度'}
              </button>
              {(verification || approved) && !forget && (
                <button disabled={!!busy} onClick={() => setForget('confirm')}>删除预留联系方式</button>
              )}
            </div>
            {forget === 'confirm' && <>
              <p>如曾留下联系方式，删除后无法恢复。申请进度和邀请领取不受影响。</p>
              <div className="admission-tools">
                <button disabled={!!busy} onClick={() => setForget(undefined)}>取消</button>
                <button disabled={!!busy} onClick={() => void send('forget-contact')}>
                  {busy === 'forget-contact' ? '正在删除…' : '确认删除联系方式'}
                </button>
              </div>
            </>}
            {forget === 'done' && <p role="status">这份申请已不再保留联系方式。</p>}
            <TicketBackup ticket={ticket} busy={!!busy} clear={() => change('lookup')} />
          </>
        ) : state ? (
          <>
            <p>{state === 'claimed'
              ? '这份邀请已经领取，无法再次显示。如果没有保存，请联系房主。'
              : '这份申请已结束，无法领取邀请。如有疑问，请联系房主核实。'}</p>
            <button className="admission-primary" onClick={() => change('lookup')}>查询其他申请</button>
          </>
        ) : (
          <form autoComplete="off" onSubmit={event => {
            event.preventDefault()
            void send(applying ? 'apply' : 'status')
          }}>
            {applying ? (
              <>
                <p>审核通过后领取个人邀请，在游戏电脑上粘贴到逐光。首次同步会绑定本机，请勿转发。</p>
                <label>游戏昵称
                  <input required value={nickname} maxLength={24} disabled={!!busy} placeholder="房主熟悉的称呼"
                    onChange={event => setNickname(event.target.value)} />
                </label>
                <label>申请理由
                  <textarea required rows={3} value={reason} maxLength={160} disabled={!!busy}
                    placeholder="写上介绍人或约好的称呼，方便房主核实"
                    onChange={event => setReason(event.target.value)} />
                </label>
                <div className="admission-hint">
                  <span>请勿在昵称或理由里填写姓名、联系方式或密码。</span>
                  <span>{reason.length} / 160</span>
                </div>
                <div className="admission-contact">
                  <label className="admission-opt-in">
                    <input type="checkbox" disabled={!!busy} checked={!!channel} onChange={event => {
                      setChannel(event.target.checked ? 'qq' : '')
                      setAccount('')
                      setError('')
                    }} />
                    我愿意留下联系方式（选填）
                  </label>
                  {channel && <>
                    <div className="admission-account">
                      <select aria-label="联系渠道" disabled={!!busy} value={channel}
                        onChange={event => {
                          setChannel(event.target.value as ContactChannel)
                          setAccount('')
                          setError('')
                        }}>
                        {contactChannels.map(key => <option key={key} value={key}>{contactLabels[key]}</option>)}
                      </select>
                      <input aria-label={contactLabels[channel]} aria-describedby="admission-contact-note"
                        disabled={!!busy} autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
                        inputMode={channel === 'qq' ? 'numeric' : channel === 'email' ? 'email' : 'text'}
                        dir="ltr" value={account} maxLength={128} placeholder={'填写你的' + contactLabels[channel]}
                        onChange={event => setAccount(event.target.value)} />
                    </div>
                    <p id="admission-contact-note">
                      仅供房主审核和联系你，留空也能申请。待审 72 小时，通过后可再保留 24 小时。
                      领取、驳回、撤回或到期即失效。可在「查进度」中提前删除。
                    </p>
                  </>}
                </div>
              </>
            ) : (
              <>
                <p>粘贴申请时保存的查询码。查看进度不会领取邀请。</p>
                <label>私密查询码
                  <input required spellCheck={false} autoCapitalize="off" autoCorrect="off" dir="ltr"
                    placeholder="粘贴 ZGA1. 开头的完整查询码" value={input} maxLength={128} disabled={!!busy}
                    onChange={event => setInput(event.target.value)} />
                </label>
              </>
            )}
            <button type="submit" className="admission-primary" disabled={!!busy}>
              {applying ? <><KeyRound />{busy ? '正在提交…' : '提交申请'}</> :
                <><Search />{busy ? '正在查询…' : '查询进度'}</>}
            </button>
            <button type="button" className="admission-link" disabled={!!busy}
              onClick={() => change(applying ? 'lookup' : 'apply')}>
              {applying ? '已有查询码，查进度' : '还没有查询码，申请入服'}
            </button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  )
}
