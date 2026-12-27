import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  Archive,
  ArrowRight,
  Bell,
  Box,
  CheckCircle2,
  ChevronDown,
  FlaskConical,
  Folder,
  House,
  Inbox,
  Layers3,
  LoaderCircle,
  LogOut,
  Menu,
  Orbit,
  Monitor,
  Power,
  RefreshCw,
  ScrollText,
  Server,
  Settings,
  Users,
  X,
  type LucideIcon
} from 'lucide-react'
import {
  actionTitle,
  needsConfirmation,
  needsGameCheck,
  version,
  pages,
  type Page,
  type Session,
  type Job,
  type Action,
  type Snapshot
} from '../../shared/contracts.js'
import { useAlerts, useReviewAlerts, watchConsoleUpdates } from './browserAlerts.js'
import { session, issue, logout, request, randomId, submit, importBackup } from './data.js'
import { isActive, stamp, stateText, time } from './format.js'
import {
  Banner,
  Button,
  Empty,
  Fault,
  IconButton,
  JobDetail,
  Loading,
  Sheet,
  useRail,
  type PageProps
} from './ui.js'
import Overview from './Overview.js'
import Signin, { OrbitalWordmark, FullscreenButton, PortalLink } from './Signin.js'
import Flight, { LocateSphere, SphereTarget } from './Flight.js'
import './freshness.css'

const Saves = lazy(() => import('./Saves.js'))
const Players = lazy(() => import('./Players.js'))
const Mods = lazy(() => import('./Mods.js'))
const Versions = lazy(() => import('./Versions.js'))
const Clients = lazy(() => import('./Clients.js'))
const System = lazy(() => import('./System.js'))
const Activity = lazy(() => import('./Activity.js'))
const Preferences = lazy(() => import('./Preferences.js'))

const icons: Record<Page, LucideIcon> = {
  overview: House,
  players: Users,
  saves: Folder,
  mods: Box,
  versions: Layers3,
  clients: Monitor,
  server: Server,
  activity: ScrollText,
  settings: Settings
}
const groups: Page[][] = [
  ['overview', 'players', 'saves'],
  ['mods', 'versions', 'clients'],
  ['server', 'activity', 'settings']
]
const address = (): Page => {
  const key = location.hash.split('/')[1]
  return Object.hasOwn(pages, key) ? (key as Page) : 'overview'
}
function Brand() {
  return (
    <div className="brand">
      <OrbitalWordmark />
      <span className="brand-caption">控制台</span>
    </div>
  )
}
function ModuleHeading({ page, data, problem }: { page: Page; data?: Snapshot; problem: string }) {
  const Icon = icons[page]
  const status = problem || (data ? stateText(data.host, data.pending) : '正在连接')
  return (
    <header className="module-heading">
      <div className="module-icon" aria-hidden="true">
        <svg viewBox="0 0 80 80" fill="none" stroke="currentColor" className="azimuth">
          <circle cx="40" cy="40" r="38" opacity=".22" />
          <circle cx="40" cy="40" r="34" strokeDasharray="1 4.34" opacity=".68" />
          <g className="tracker">
            <circle cx="40" cy="40" r="38" strokeDasharray="16 28 2 72 43 78" strokeWidth="1.6" />
            <circle cx="78" cy="40" r="2" fill="white" />
          </g>
          <circle cx="40" cy="40" r="29" opacity=".55" strokeDasharray="72 8 3 8" />
        </svg>
        <Icon />
      </div>
      <div className="module-copy">
        <div className="page-title" aria-hidden="true">
          {pages[page]}
        </div>
        <div className="telemetry">
          {data && <strong title={data.settings.value.name}>{data.settings.value.name}</strong>}
          <span
            className={'presence ' + (status === '运行中' ? 'live' : status === '已停止' ? 'off' : 'check')}
          >
            <i />
            {status}
          </span>
          {data && !problem && (
            <span className="sample">
              采样{' '}
              <time key={data.host.sampledAt} dateTime={data.host.sampledAt}>
                {time(data.host.sampledAt, true)}
              </time>
            </span>
          )}
        </div>
      </div>
      <SphereTarget compact />
    </header>
  )
}
function Navigation({ page, go, waiting = 0 }: { page: Page; go: (p: Page) => void; waiting?: number }) {
  const rail = useRail<HTMLElement>(page)
  return (
    <nav ref={rail} aria-label="主导航">
      {groups.map(group => (
        <div className="nav-group" key={group[0]}>
          {group.map(id => {
            const Icon = icons[id]
            return (
              <a
                href={'#/' + id}
                key={id}
                aria-description={id === 'clients' && waiting > 0 ? waiting + ' 份入服申请待审核' : undefined}
                aria-current={page === id ? 'page' : undefined}
                onClick={e => {
                  e.preventDefault()
                  go(id)
                }}
              >
                <Icon />
                {pages[id]}
                {id === 'clients' && waiting > 0 && (
                  <span
                    className="pending-applications"
                    title={waiting + ' 份入服申请待审核'}
                    aria-hidden="true"
                  >
                    {waiting}
                  </span>
                )}
              </a>
            )
          })}
        </div>
      ))}
    </nav>
  )
}
function useSceneMotion() {
  const [animated, setAnimated] = useState(() => {
    try {
      return localStorage.getItem('dyson.motion') !== 'off'
    } catch {
      return true
    }
  })
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(media.matches)
    const sync = (event: StorageEvent) => {
      if (event.key === 'dyson.motion') setAnimated(event.newValue !== 'off')
    }
    media.addEventListener('change', update)
    window.addEventListener('storage', sync)
    return () => {
      media.removeEventListener('change', update)
      window.removeEventListener('storage', sync)
    }
  }, [])
  const toggle = () => {
    try {
      localStorage.setItem('dyson.motion', animated ? 'off' : 'on')
    } catch {
      /* A private window can keep this choice in memory. */
    }
    setAnimated(!animated)
  }
  return { animated: animated && !reduced, reduced, toggle }
}

function Admin({ signout, motion }: { signout: () => void; motion: ReturnType<typeof useSceneMotion> }) {
  return (
    <div className="admin">
      <div className="profile-label">
        <span className="avatar" aria-hidden="true" />
        <span>
          <strong>管理员</strong>
          <small>Dyson Control · {version}</small>
        </span>
      </div>
      <button
        className="menu-action"
        role="switch"
        aria-checked={motion.animated}
        aria-label="星图动效"
        disabled={motion.reduced}
        onClick={motion.toggle}
      >
        <Orbit />
        星图动效
        <span className="motion-switch" aria-hidden="true" />
      </button>
      {motion.reduced && <small>系统已启用减少动态效果</small>}
      <button className="menu-action" onClick={signout}>
        <LogOut />
        退出登录
      </button>
    </div>
  )
}

function Account({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className="account" ref={menu}>
      <button
        ref={trigger}
        aria-label="管理员菜单"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="管理员菜单"
      >
        <span className="avatar" />
        <ChevronDown />
      </button>
      {open && children}
    </div>
  )
}
type Prompt = { action: Action; detail?: string; info: Snapshot; invalid?: string }
function checkPrompt(prompt: Prompt | undefined, host: Snapshot['host']) {
  if (!prompt || prompt.invalid || host.state === 'unknown') return prompt
  const { action, info } = prompt
  const previous = info.host
  let invalid = ''
  if (action.type === 'kick') {
    if (!host.players?.some(p => p.id === action.id)) invalid = '目标玩家的连接已变化'
  } else if (needsGameCheck(action)) {
    if (previous.state !== host.state || previous.pid !== host.pid) invalid = '游戏进程或运行状态已变化'
    else if (host.state === 'running') {
      const ids = new Set(previous.players?.map(p => p.id))
      if (
        previous.playerCount !== host.playerCount ||
        previous.players?.length !== host.players?.length ||
        host.players?.some(p => !ids.has(p.id))
      )
        invalid = '在线人数或玩家名单已变化'
    }
  }
  // Keep the original consent invalid even if the roster changes back.
  return invalid ? { ...prompt, invalid: invalid + '。请取消后重新确认。' } : prompt
}
function Confirm({
  prompt,
  blocked,
  pause,
  close,
  accept
}: {
  prompt: Prompt
  blocked: boolean
  pause: string
  close: () => void
  accept: () => void
}) {
  const { action, detail, info } = prompt
  const unavailable = needsGameCheck(action) && info.host.state === 'unknown'
  const count = info.host.playerCount
  const title = actionTitle(action)
  let warning = ''
  if (action.type === 'kick') warning = '仅断开本次连接。该玩家可以再次加入。'
  else if (action.type === 'rollback') warning = '此版本会立即生效，现有设置也会保留在历史记录中。'
  else if (info.host.state === 'stopped') warning = '当前游戏已停止。操作完成后保持停服。'
  else
    warning =
      (count === null ? '暂时无法确认在线人数，操作会断开所有在线玩家' : '将断开 ' + count + ' 名玩家') +
      '。先保存并校验保护副本，成功后再停服。' +
      (action.type === 'stop' ? '' : '完成后自动启动。')
  if (action.type === 'restore') warning += ' 恢复会替换当前存档整组文件。'
  if (unavailable) warning = '暂时无法确认游戏状态，请关闭窗口并核对宿主连接。'
  return (
    <Sheet
      title={title + '？'}
      close={close}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button tone="accent" disabled={blocked || unavailable || !!prompt.invalid} onClick={accept}>
            {action.type === 'restore'
              ? '确认恢复'
              : action.type === 'stop'
                ? '确认停止'
                : action.type === 'restart'
                  ? '确认重启'
                  : '确认执行'}
          </Button>
        </>
      }
    >
      <div className="confirm-target">
        {action.type === 'restore' ? <Archive /> : <Power />}
        <div>
          <strong>{detail ?? info.settings.value.name}</strong>
          {!detail && <p className="secondary">{info.settings.value.address}</p>}
        </div>
      </div>
      <Banner kind="warn">{warning}</Banner>
      {(pause || prompt.invalid) && <Banner kind="error">{pause || prompt.invalid}</Banner>}
    </Sheet>
  )
}
class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <Fault error="该页面加载失败，请刷新后重试。" retry={() => location.reload()} />
    ) : (
      this.props.children
    )
  }
}

type Sample = { at: number; seen: number; wall: number; stale?: boolean }
function remaining(sample: Sample) {
  // The server checks sample age. Allow for clock skew and for sleeping mobile tabs.
  return 45_000 - Math.max(performance.now() - sample.seen, Date.now() - sample.wall)
}
type Read = { controller: AbortController; manual: boolean; queued: boolean }

function Console({
  done,
  motion
}: {
  done: (info: Session) => void
  motion: ReturnType<typeof useSceneMotion>
}) {
  const [page, setPage] = useState(address)
  const [drawer, setDrawer] = useState(false)
  const drawerRef = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<Snapshot>()
  const [sample, setSample] = useState<Sample>()
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0),
    [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [prompt, setPrompt] = useState<Prompt>()
  const [notices, setNotices] = useState(false)
  const [reviewEntry, setReviewEntry] = useState<{ sequence: number; key?: string } | undefined>(() =>
    location.hash === '#/clients/reviews' ? { sequence: 1 } : undefined
  )
  const [selected, setSelected] = useState<Job>()
  const [sending, setSending] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number>()
  const [toast, setToast] = useState<{ text: string; failed: boolean }>()
  const reading = useRef<Read | null>(null)
  const closed = useRef(false)
  const actionLock = useRef(false)
  const watch = useRef<string | null>(null)
  const lastCompleted = useRef<string | null | undefined>(undefined)
  const notify = useCallback((text: string, failed = false) => setToast({ text, failed }), [])
  useAlerts(data?.alerts?.history, notify)
  const openReviews = useCallback((key?: string) => {
    if (closed.current) return
    setNotices(false)
    setDrawer(false)
    // The target stays in this signed-in console only. Reloads reopen the queue.
    setReviewEntry(previous => ({ sequence: (previous?.sequence ?? 0) + 1, key }))
    location.hash = '/clients/reviews'
  }, [])
  const { recent, dismiss } = useReviewAlerts(data?.pendingApplicationKeys, openReviews)
  // A timer job can complete as a quiet check while its detail sheet is open.
  // Resolve it by ID if the recent list no longer contains the result.
  useEffect(() => {
    if (!selected || !isActive(selected) || !data) return
    const id = selected.id
    if (data.pending.some(j => j.id === id) || data.feed.some(event => event.id === id)) return
    const controller = new AbortController()
    const { signal } = controller
    void request<Job>('jobs/' + id, { signal })
      .then(job => {
        if (!signal.aborted && !isActive(job)) setSelected(current => (current?.id === id ? job : current))
      })
      .catch(() => {
        /* Retry with the next overview refresh. */
      })
    return () => controller.abort()
  }, [data, selected])
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(undefined), toast.failed ? 6500 : 3200)
      return () => clearTimeout(timer)
    }
  }, [toast])
  useEffect(() => {
    if (!sample || sample.stale) return
    const expire = () => setSample(current => (current === sample ? { ...sample, stale: true } : current))
    const check = () => {
      if (remaining(sample) <= 0) expire()
    }
    const timer = setTimeout(expire, Math.ceil(remaining(sample)))
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [sample])
  const load = useCallback(
    async function read(manual = false): Promise<void> {
      if (closed.current) return
      // Merge polling, SSE and job updates into one trailing read. Only a manual
      // refresh may preempt a background request, never the other way around.
      const active = reading.current
      if (active) {
        if (!manual) {
          active.queued = true
          return
        }
        if (active.manual) return
        active.controller.abort()
      }
      const controller = new AbortController()
      const { signal } = controller
      const task: Read = { controller, manual, queued: false }
      reading.current = task
      const id = watch.current
      const finish = () => {
        if (reading.current !== task) return
        reading.current = null
        if (manual) setRefreshing(false)
        if (task.queued) void read()
      }
      // The host probe on POST /refresh has its own 32-second deadline.
      const timer = setTimeout(
        () => {
          if (reading.current !== task) return
          controller.abort()
          setError('读取状态超时，请检查网络后重试。')
          finish()
        },
        manual ? 40_000 : 25_000
      )
      if (manual) setRefreshing(true)
      try {
        const response = await request<Snapshot>(manual ? 'refresh' : 'overview', {
          method: manual ? 'POST' : 'GET',
          signal
        })
        signal.throwIfAborted()
        const at = Date.parse(response.host.sampledAt)
        if (response.host.state !== 'unknown' && Number.isFinite(at)) {
          const next = { at, seen: performance.now(), wall: Date.now() }
          setSample(current => (current && current.at >= at ? current : next))
        }
        setData(response)
        setPrompt(current => checkPrompt(current, response.host))
        setTick(x => x + 1)
        setError('')
        // A short job in another tab can start and finish during one SSE debounce.
        if (
          manual ||
          (lastCompleted.current !== undefined && lastCompleted.current !== response.lastCompletedId)
        )
          setRevision(x => x + 1)
        lastCompleted.current = response.lastCompletedId
        if (id && watch.current === id) {
          const job =
            response.pending.find(j => j.id === id) ??
            response.feed.find(f => f.id === id)?.job ??
            (await request<Job>('jobs/' + id, { signal }))
          signal.throwIfAborted()
          if (watch.current !== id) return
          if (!isActive(job)) {
            watch.current = null
            actionLock.current = false
            setSending(false)
            notify(job.state === 'succeeded' ? job.label + '完成' : job.message, job.state !== 'succeeded')
          }
        }
        setSelected(cur =>
          cur && isActive(cur)
            ? (response.pending.find(j => j.id === cur.id) ??
              response.feed.find(f => f.id === cur.id)?.job ??
              cur)
            : cur
        )
      } catch (err) {
        if (reading.current === task) setError(issue(err))
      } finally {
        clearTimeout(timer)
        finish()
      }
    },
    [notify]
  )
  useEffect(() => {
    closed.current = false
    void load()
    const stopUpdates = watchConsoleUpdates(() => void load())
    const check = setInterval(() => {
      if (document.visibilityState === 'visible' || watch.current) void load()
    }, 10000)
    const visible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('admissions-changed', visible)
    return () => {
      window.removeEventListener('admissions-changed', visible)
      closed.current = true
      reading.current?.controller.abort()
      reading.current = null
      stopUpdates()
      clearInterval(check)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [load])
  useEffect(() => {
    const route = () => {
      setPage(address())
      setReviewEntry(entry =>
        location.hash === '#/clients/reviews' ? (entry ?? { sequence: 1 }) : undefined
      )
      window.scrollTo(0, 0)
      setDrawer(false)
      setNotices(false)
      setPrompt(undefined)
      setSelected(undefined)
    }
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  useEffect(() => {
    document.title = pages[page] + ' · Dyson Control'
  }, [page])
  useEffect(() => {
    const modal = drawerRef.current!
    if (drawer) modal.showModal()
    else modal.close()
  }, [drawer])
  const go = (to: Page) => {
    setDrawer(false)
    setNotices(false)
    location.hash = '/' + to
  }
  const unconfirmed =
    data && (data.host.state === 'unknown' || sample?.at !== Date.parse(data.host.sampledAt))
  const problem = sample?.stale ? '数据已过期' : error ? '连接中断' : unconfirmed ? '采样未确认' : ''
  const pause = problem
    ? (sample?.stale ? '数据已过期，已超过 45 秒没有新采样。' : error || '暂时无法确认游戏状态。') +
      (sample ? ' 上次有效采样 ' + stamp(sample.at, true) + '。' : ' 尚无有效采样。') +
      ' 操作已暂停。'
    : ''
  const blocked = !!pause || !!data?.pending.length || sending
  // The deadline timer may be throttled when resuming a background tab.
  const canRun = () => !blocked && !prompt?.invalid && sample && remaining(sample) > 0
  const activate = async (command: Action | File, basis = data) => {
    if (actionLock.current || !basis || !canRun()) return
    setPrompt(undefined)
    actionLock.current = true
    setSending(true)
    const id = randomId()
    try {
      if (command instanceof File) setUploadProgress(0)
      const job =
        command instanceof File
          ? await importBackup(command, id, setUploadProgress)
          : await submit(command, id, basis.host)
      watch.current = job.id
      await load()
    } catch (err) {
      actionLock.current = false
      setSending(false)
      notify(issue(err) + ' 可在活动记录中核对结果。', true)
      void load()
    } finally {
      setUploadProgress(undefined)
    }
  }
  const run: PageProps['run'] = (action, detail) => {
    if (!data || !canRun()) return
    if (needsConfirmation(action)) setPrompt({ action, detail, info: data })
    else void activate(action)
  }
  const signout = async () => {
    try {
      done(await logout())
    } catch (e) {
      notify(issue(e), true)
    }
  }
  const common: PageProps | undefined = data
    ? {
        data,
        animated: motion.animated,
        problem,
        revision,
        tick,
        busy: blocked,
        run,
        go,
        showJob: setSelected,
        notify
      }
    : undefined
  const panels = {
    overview: Overview,
    players: Players,
    saves: Saves,
    mods: Mods,
    versions: Versions,
    clients: Clients,
    server: System,
    activity: Activity,
    settings: Preferences
  }
  const Content = panels[page]
  const nav = <Navigation page={page} go={go} waiting={data?.pendingApplications} />
  const admin = <Admin signout={signout} motion={motion} />
  const current = data?.pending[0]
  const waiting = data?.pendingApplications ?? 0
  const unavailable = data?.host.source === 'windows' && !data.pendingApplicationKeys
  const reviewNotice = waiting > 0 || unavailable
  const reviewTitle = unavailable ? '暂时无法读取入服申请' : waiting + ' 份入服申请待审核'
  const visit = (keys?: string[]) => {
    dismiss()
    openReviews(keys?.length === 1 ? keys[0] : undefined)
  }
  return (
    <div data-page={page} className={'shell ' + (page === 'overview' ? 'is-home' : 'is-internal')}>
      <dialog
        ref={drawerRef}
        aria-label="导航菜单"
        className="drawer"
        onCancel={() => setDrawer(false)}
        onClick={e => {
          if (e.target === drawerRef.current) setDrawer(false)
        }}
      >
        <aside>
          <Brand />
          <PortalLink />
          {nav}
          {admin}
          <IconButton icon={X} label="收起菜单" className="drawer-close" onClick={() => setDrawer(false)} />
        </aside>
      </dialog>
      <main className="workspace">
        <header className="topbar">
          <svg
            className="header-rail"
            preserveAspectRatio="none"
            viewBox="0 0 1600 10"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
          >
            <path d="M0 1H14L22 9H551L558 2H1324L1332 9H1578L1586 1H1600" />
          </svg>
          <IconButton className="mobile-menu" icon={Menu} label="展开菜单" onClick={() => setDrawer(true)} />
          <a
            className="home-link"
            href="#/overview"
            aria-label="Dyson Control"
            onClick={e => {
              e.preventDefault()
              go('overview')
            }}
          >
            <Brand />
          </a>
          <h1>{pages[page]}</h1>
          {nav}
          {data?.host.source === 'demo' && (
            <span className="demo-tag" title="仅修改隔离环境中的示例文件">
              <FlaskConical />
              演示环境
            </span>
          )}
          <div className="tools">
            <PortalLink />
            <span className="freshness" aria-live="polite">
              {problem || (refreshing ? '正在更新' : data ? '刚刚更新' : '正在连接')}
            </span>
            <IconButton
              className={'framed ' + (refreshing ? 'rotating' : '')}
              label="刷新状态"
              icon={RefreshCw}
              disabled={refreshing}
              onClick={() => void load(true)}
            />
            <div className="bell">
              <IconButton
                className="framed"
                icon={Bell}
                label="告警通知"
                aria-description={reviewNotice ? reviewTitle : undefined}
                onClick={() => setNotices(true)}
              />
              {(!!data?.notices.length || reviewNotice) && <i />}
            </div>
            <Account>{admin}</Account>
            <FullscreenButton onError={text => notify(text, true)} />
          </div>
        </header>
        <div className="surface" key={page}>
          {page !== 'overview' && <ModuleHeading page={page} data={data} problem={problem} />}
          {pause && (
            <div className="top-alert">
              <Fault error={pause} retry={refreshing ? undefined : () => void load(true)} />
            </div>
          )}
          {common ? (
            <ViewBoundary key={page}>
              <Suspense fallback={<Loading />}>
                <Content {...common} reviewEntry={reviewEntry} upload={(file: File) => void activate(file)} />
              </Suspense>
            </ViewBoundary>
          ) : (
            !pause && <Loading />
          )}
        </div>
      </main>
      {prompt && data && (
        <Confirm
          prompt={prompt}
          blocked={blocked}
          pause={pause}
          close={() => setPrompt(undefined)}
          accept={() => void activate(prompt.action, prompt.info)}
        />
      )}
      {notices && (
        <Sheet
          title="告警通知"
          close={() => setNotices(false)}
          footer={
            <Button
              icon={Bell}
              onClick={() => {
                setNotices(false)
                location.hash = '/settings/alerts'
              }}
            >
              通知设置与记录
            </Button>
          }
        >
          {reviewNotice && (
            <button className="notification" onClick={() => visit(data?.pendingApplicationKeys)}>
              <Inbox />
              <div>
                <strong>{reviewTitle}</strong>
                <p>{unavailable ? '打开申请列表重试' : '前往审核'}</p>
              </div>
              <ArrowRight />
            </button>
          )}
          {!data ? (
            <Loading />
          ) : data.notices.length ? (
            data.notices.map(o => (
              <button className="notification" key={o.code} onClick={() => go(o.page)}>
                <AlertCircle />
                <div>
                  <strong>{o.title}</strong>
                  <p>{o.text}</p>
                </div>
                <ArrowRight />
              </button>
            ))
          ) : (
            !reviewNotice && <Empty>当前没有需要处理的告警</Empty>
          )}
        </Sheet>
      )}
      {selected && <JobDetail job={selected} close={() => setSelected(undefined)} />}
      <div className="toast-zone" role="status" aria-live="polite">
        {uploadProgress !== undefined ? (
          <div className="toast upload">
            <LoaderCircle className="spin" />
            上传备份 {uploadProgress}%<i aria-hidden="true" style={{ width: uploadProgress + '%' }} />
          </div>
        ) : current ? (
          <button key={current.id} className="toast active" onClick={() => setSelected(current)}>
            <LoaderCircle className="spin" />
            {current.label} · {current.message}
            <ArrowRight />
          </button>
        ) : toast ? (
          <button className={'toast ' + (toast.failed ? 'failed' : '')} onClick={() => setToast(undefined)}>
            {toast.failed ? <AlertCircle /> : <CheckCircle2 />}
            {toast.text}
            <X />
          </button>
        ) : (
          recent.length > 0 && (
            <button className="toast" onClick={() => visit(recent)}>
              <Inbox />
              新增 {recent.length} 份入服申请，前往审核
              <ArrowRight />
            </button>
          )
        )}
      </div>
    </div>
  )
}
export default function App() {
  const motion = useSceneMotion()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [info, setInfo] = useState<Session>(),
    [error, setError] = useState('')
  useEffect(() => {
    void session()
      .then(setInfo)
      .catch(e => setError(issue(e)))
    const expired = () => {
      sessionStorage.setItem('dyson.signedOut', '1')
      setInfo(i => i && { ...i, authenticated: false, csrf: null })
    }
    window.addEventListener('expired', expired)
    return () => window.removeEventListener('expired', expired)
  }, [])
  if (error)
    return (
      <div className="splash">
        <Fault error={error} retry={() => location.reload()} />
      </div>
    )
  if (!info)
    return (
      <div className="splash">
        <Brand />
        <Loading />
      </div>
    )
  return (
    <div
      className="theatre"
      data-motion={motion.animated ? 'on' : 'off'}
      data-scene={
        !info.authenticated ? 'login' : anchor?.hasAttribute('data-compact') ? 'section' : 'overview'
      }
    >
      <LocateSphere.Provider value={setAnchor}>
        <Flight animated={motion.animated} signedIn={info.authenticated} anchor={anchor} />
        {info.authenticated ? (
          <Console done={setInfo} motion={motion} />
        ) : (
          <Signin info={info} done={setInfo} motion={motion} />
        )}
      </LocateSphere.Provider>
    </div>
  )
}
