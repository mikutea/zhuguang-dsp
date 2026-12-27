import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check, Clock3, Inbox, RefreshCw, Undo2, X } from 'lucide-react'
import { contactLabels, type ApplicationContact } from '../../shared/admission.js'
import type { Application, ApplicationDecision, Applications } from '../../shared/admission.js'
import { ApiIssue, issue, request, useData } from './data.js'
import { stamp } from './format.js'
import { Banner, Button, Fault, Filter, Pager, Select, Sheet, type PageProps } from './ui.js'
import {
  deadline,
  locatePending,
  queue,
  queues,
  reviewQueues,
  stillCurrent,
  verification,
  type Queue,
  type ReviewOrder
} from './reviewQueue.js'
import './reviews.css'

const labels = { ...queues, claimed: '已领取', rejected: '已驳回', cancelled: '已撤回' }
const actionLabels = { approve: '批准', reject: '驳回', cancel: '撤回' }
const messages = {
  approve: '已批准申请，玩家可凭查询码领取个人邀请。',
  reject: '已驳回申请。',
  cancel: '已撤回批准，这份申请不能再领取。'
}
const size = 5
type Review = { application: Application; decision: ApplicationDecision }
type Target = Application | 'locating' | 'missing' | 'unavailable'

function Details({ application, now, reveal }: { application: Application; now: number; reveal?: () => void }) {
  const { state, nickname, reason, createdAt, expiresAt } = application
  const due = deadline(application, now)
  return (
    <div className="review-summary">
      <div className="row">
        <strong>
          <bdi>{nickname}</bdi>
        </strong>
        <span className="chip">核对号 {verification(application)}</span>
        {queue(application) === 'finished' && <span className="chip">{labels[state]}</span>}
        <span className="small secondary">{stamp(createdAt)} 申请</span>
      </div>
      <p>
        <bdi>{reason}</bdi>
      </p>
      {queue(application) !== 'finished' && (
        <div className="review-deadline row small">
          <strong className={due.soon || due.expired ? 'urgent' : ''}>
            <Clock3 />
            {due.text}
          </strong>
          <time dateTime={expiresAt}>
            {state === 'approved' ? '领取截止' : '审核截止'} {stamp(expiresAt)}
          </time>
          {reveal && application.hasContact && !due.expired && (
            <button type="button" className="text-link review-reveal" onClick={reveal}>查看联系方式</button>
          )}
        </div>
      )}
    </div>
  )
}

// Only this short-lived sheet receives the account. Never put it into a list,
// notification, search result, URL or the approval confirmation.
function ContactSheet({ application, close, cleared }: {
  application: Application
  close: () => void
  cleared: () => void
}) {
  const [contact, setContact] = useState<ApplicationContact>()
  const [unreadable, setUnreadable] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = 'launcher/applications/' + encodeURIComponent(application.id) + '/contact'
  const hide = useEffectEvent(() => flushSync(close))
  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15_000)
    const remaining = Date.parse(application.expiresAt) - Date.now()
    const timer = window.setTimeout(hide, Math.min(60_000, remaining))
    const hidden = () => { if (document.hidden) hide() }
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', hidden)
    void request<ApplicationContact>(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reveal' }), signal: controller.signal,
      mode: 'same-origin', redirect: 'error', cache: 'no-store'
    }).then(
      data => {
        if (!controller.signal.aborted && !document.hidden && Date.parse(application.expiresAt) > Date.now())
          setContact(data)
      },
      e => {
        setError(issue(e))
        setUnreadable(e instanceof ApiIssue && e.code === 'CONTACT_UNREADABLE')
      }
    ).finally(() => window.clearTimeout(timeout))
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [path, application.expiresAt])

  async function clear() {
    if (!confirm || busy || (!contact && !unreadable)) return
    setBusy(true)
    setContact(undefined)
    setUnreadable(false)
    setConfirm(false)
    setError('')
    try {
      await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear', confirmed: true }), signal: AbortSignal.timeout(15_000),
        mode: 'same-origin', redirect: 'error', cache: 'no-store'
      })
      cleared()
    } catch (e) {
      setError(issue(e) + ' 请刷新申请核对。')
      setBusy(false)
    }
  }
  return (
    <Sheet title="申请人联系方式" close={() => { if (!busy) close() }} footer={<>
      <Button disabled={busy} onClick={close}>关闭</Button>
      {(contact || unreadable) && <Button tone="danger" onClick={() => confirm ? void clear() : setConfirm(true)}>
        {confirm ? '确认删除' : '删除联系方式'}
      </Button>}
    </>}>
      <div className="row">
        <strong><bdi>{application.nickname}</bdi></strong>
        <span className="chip">核对号 {verification(application)}</span>
      </div>
      {error ? <Banner kind="error">{error}</Banner> : !contact ? (
        <p role="status">{busy ? '正在删除…' : '正在读取…'}</p>
      ) : <>
        <div className="review-contact">
          <span>{contactLabels[contact.channel]}</span>
          <bdi dir="ltr" translate="no">{contact.value}</bdi>
        </div>
        <p>仅用于本次审核和联络。账号由玩家自填，请另行核实身份，勿索要查询码。</p>
        <p className="small secondary">切换标签页或 1 分钟后自动收起。</p>
      </>}
      {confirm && <Banner kind="warn">删除后无法恢复，不影响申请或邀请。</Banner>}
    </Sheet>
  )
}

type ReviewProps = Pick<PageProps, 'revision' | 'tick' | 'notify'> & {
  refreshInvites: () => void
  entry?: { key?: string }
}

export function Reviews({ revision, tick, notify, refreshInvites, entry }: ReviewProps) {
  const status = useData<Applications>('launcher/applications', revision, Math.floor(tick / 3))
  const heading = useRef<HTMLHeadingElement>(null)
  const [target, setTarget] = useState<Target | undefined>(entry?.key ? 'locating' : undefined)
  const [filter, setFilter] = useState<Queue>('pending')
  const [search, setSearch] = useState('')
  const [order, setOrder] = useState<ReviewOrder>('deadline')
  const [urgent, setUrgent] = useState(false)
  const [page, setPage] = useState(0)
  const [review, setReview] = useState<Review>()
  const [contact, setContact] = useState<Application>()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState('')
  const [, updateClock] = useState(0)
  const now = Date.now()
  const items = status.data?.applications ?? []
  const groups = reviewQueues(items, search, order, urgent ? now : undefined)
  const focused = typeof target === 'object' && stillCurrent(target, items, now)
    ? items.find(item => item.id === target.id) : undefined
  const current = target ? (focused ? [focused] : []) : groups[filter]
  const index = Math.min(page, Math.max(0, Math.ceil(current.length / size) - 1))
  const changed = review && !stillCurrent(review.application, items, now)
  const visibleContact = contact && stillCurrent(contact, items, now) &&
    items.some(item => item.id === contact.id && item.hasContact)

  useEffect(() => {
    if (contact && !visibleContact) setContact(undefined)
  }, [contact, visibleContact])

  useEffect(() => {
    if (!entry) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'start' })
  }, [entry])
  useEffect(() => {
    if (!entry?.key || target !== 'locating' || !status.data) return
    let active = true
    void locatePending(status.data.applications, entry.key, Date.now()).then(
      found => {
        if (active) setTarget(found ?? 'missing')
      },
      () => {
        if (active) setTarget('unavailable')
      }
    )
    return () => {
      active = false
    }
  }, [entry, target, status.data])
  useEffect(() => {
    // Update locally even when the overview is offline. Never poll for a countdown.
    if (!status.data) return
    const pending = status.data.applications.filter(item => queue(item) !== 'finished')
    const remaining = pending.map(item => Date.parse(item.expiresAt) - now).filter(ms => ms > 0)
    if (!remaining.length) return
    const timer = setTimeout(() => updateClock(value => value + 1), Math.min(60_000, ...remaining))
    return () => clearTimeout(timer)
  }, [status.data, now])

  // The launcher checks the release archive. Re-read it on explicit refresh or
  // newly claimed invitations, not on every application poll.
  const claimed = useRef<Set<string> | null>(null)
  const manual = useRef(false)
  useEffect(() => {
    if (!status.data) return
    const ids = status.data.applications.filter(item => item.state === 'claimed').map(item => item.id)
    const previous = claimed.current
    claimed.current = new Set(ids)
    if (manual.current || (previous && ids.some(id => !previous.has(id)))) refreshInvites()
    manual.current = false
  }, [status.data, refreshInvites])

  function refresh(explicit = false) {
    manual.current = explicit
    status.refetch()
    window.dispatchEvent(new Event('admissions-changed'))
  }

  function close() {
    if (lock.current) return
    setReview(undefined)
    setError('')
  }
  async function decide() {
    if (!review || lock.current || changed || error || status.loading) return
    const { application, decision } = review
    if (!stillCurrent(application, items, Date.now())) {
      setError('申请已到期或状态已变化，请返回列表核对。')
      refresh()
      return
    }
    lock.current = true
    setBusy(true)
    try {
      await request('launcher/applications/' + encodeURIComponent(application.id), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, confirmed: true }),
        signal: AbortSignal.timeout(30_000)
      })
      setReview(undefined)
      setTarget(undefined)
      notify(messages[decision])
    } catch (e) {
      setError(issue(e) + ' 请返回列表核对最新状态。')
    } finally {
      lock.current = false
      setBusy(false)
      refresh()
    }
  }

  return (
    <section className="admission-reviews stack compact" aria-label="入服申请">
      <div className="between">
        <div className="row">
          <h3 ref={heading} tabIndex={-1}>
            <Inbox />
            入服申请
          </h3>
          {filter !== 'finished' && (
            <span className="small secondary">
              {filter === 'pending' ? '提交后 72 小时内审核' : '批准后 24 小时内领取'}
            </span>
          )}
        </div>
        <Button tone="plain" icon={RefreshCw} disabled={status.loading || busy} onClick={() => refresh(true)}>
          刷新申请
        </Button>
      </div>
      {status.error ? (
        <Fault error={status.error} retry={() => refresh(true)} />
      ) : !status.data ? (
        <p role="status" className="secondary small">
          正在读取申请…
        </p>
      ) : (
        <>
          {target ? (
            <div className="between review-target">
              <span role="status">
                {focused
                  ? '已定位待审核申请'
                  : target === 'locating'
                    ? '正在核对申请状态…'
                    : target === 'unavailable'
                      ? '此浏览器无法定位申请，请在列表中核对。'
                      : '提醒中的申请已处理、已过期或状态已变化。'}
              </span>
              <Button tone="plain" onClick={() => setTarget(undefined)}>
                查看全部待审核
              </Button>
            </div>
          ) : (
            <div className="review-tools">
              <div className="segments row" role="group" aria-label="按申请状态筛选">
                {(Object.keys(queues) as Queue[]).map(key => (
                  <button
                    key={key}
                    aria-pressed={filter === key}
                    aria-label={queues[key]}
                    onClick={() => {
                      setFilter(key)
                      if (key === 'finished') setUrgent(false)
                      setPage(0)
                    }}
                  >
                    {queues[key]} <span>{groups[key].length}</span>
                  </button>
                ))}
              </div>
              <div className="filters">
                <Filter
                  text={search}
                  change={value => {
                    setSearch(value)
                    setPage(0)
                  }}
                  placeholder="搜索昵称或 8 位核对号"
                  autoComplete="off"
                  maxLength={24}
                  spellCheck={false}
                />
                <Select
                  label="申请排序"
                  value={filter === 'finished' && order === 'deadline' ? 'newest' : order}
                  onChange={event => {
                    setOrder(event.target.value as ReviewOrder)
                    setPage(0)
                  }}
                >
                  {filter !== 'finished' && <option value="deadline">即将到期优先</option>}
                  <option value="newest">最新申请优先</option>
                  <option value="oldest">最早申请优先</option>
                </Select>
                {filter !== 'finished' && (
                  <label className="review-urgent">
                    <input
                      type="checkbox"
                      checked={urgent}
                      onChange={event => {
                        setUrgent(event.target.checked)
                        setPage(0)
                      }}
                    />
                    6 小时内到期
                  </label>
                )}
              </div>
            </div>
          )}
          {current.length ? (
            <ul className="review-list">
              {current.slice(index * size, (index + 1) * size).map(application => (
                <li key={application.id}>
                  <Details application={application} now={now} reveal={() => setContact(application)} />
                  {filter === 'pending' ? (
                    <div className="row">
                      <Button
                        icon={Check}
                        tone="accent"
                        disabled={busy || status.loading || deadline(application, now).expired}
                        onClick={() => setReview({ application, decision: 'approve' })}
                      >
                        批准
                      </Button>
                      <Button
                        icon={X}
                        disabled={busy || status.loading || deadline(application, now).expired}
                        onClick={() => setReview({ application, decision: 'reject' })}
                      >
                        驳回
                      </Button>
                    </div>
                  ) : (
                    filter === 'approved' && (
                      <Button
                        icon={Undo2}
                        disabled={busy || status.loading || deadline(application, now).expired}
                        onClick={() => setReview({ application, decision: 'cancel' })}
                      >
                        撤回
                      </Button>
                    )
                  )}
                </li>
              ))}
            </ul>
          ) : target ? null : (
            <p className="secondary small">
              {search.trim() || urgent ? (
                <>
                  当前队列没有匹配的申请。{' '}
                  <button
                    className="text-link"
                    onClick={() => {
                      setSearch('')
                      setUrgent(false)
                      setPage(0)
                    }}
                  >
                    清除筛选
                  </button>
                </>
              ) : filter === 'pending' ? (
                '暂无待审核申请。玩家在官网提交后会出现在这里。'
              ) : filter === 'approved' ? (
                '暂无待领取的邀请。'
              ) : (
                '暂无已处理的申请。'
              )}
            </p>
          )}
          <Pager page={index} change={setPage} total={current.length} size={size} />
          {filter === 'finished' && current.length > 0 && (
            <p className="secondary small">
              已领取的个人邀请可在下方「查看邀请」中撤销。撤销将阻止下次同步和入服，当前连接不受影响。
            </p>
          )}
        </>
      )}
      {contact && visibleContact && (
        <ContactSheet
          application={contact}
          close={() => setContact(undefined)}
          cleared={() => {
            setContact(undefined)
            notify('已删除这份申请的联系方式。')
            refresh()
          }}
        />
      )}
      {review && (
        <Sheet
          title={actionLabels[review.decision] + (review.decision === 'cancel' ? '批准' : '入服申请')}
          close={close}
          footer={
            <>
              <Button disabled={busy} onClick={close}>
                {error || changed ? '返回列表' : '取消'}
              </Button>
              <Button
                tone={review.decision === 'approve' ? 'accent' : 'danger'}
                disabled={busy || status.loading || changed || !!error}
                onClick={decide}
              >
                {busy ? '正在处理…' : '确认' + actionLabels[review.decision]}
              </Button>
            </>
          }
        >
          <Details application={review.application} now={now} />
          {review.decision === 'approve' ? (
            <>
              <Banner kind="warn">
                昵称和理由由玩家自填，未经实名认证。请先核实身份，必要时通过已有联系渠道比对核对号。请勿索取私密查询码。
              </Banner>
              <p>
                批准后，持有查询码的人可在 24
                小时内领取个人邀请。请先核实申请人。首次同步会绑定一台设备，撤销邀请将阻止再次入服。
              </p>
            </>
          ) : review.decision === 'reject' ? (
            <p>驳回后，玩家将看到申请未通过，不能凭这份申请领取个人邀请。</p>
          ) : (
            <p>撤回后，这份申请无法再领取。已领取的邀请需另行撤销，撤销后不能再次同步或入服。</p>
          )}
          {error ? (
            <Banner kind="error">{error}</Banner>
          ) : changed ? (
            <Banner kind="warn">无法确认这份申请的当前状态，请返回列表核对。</Banner>
          ) : null}
        </Sheet>
      )}
    </section>
  )
}
