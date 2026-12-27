import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type Dispatch,
  type SetStateAction
} from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  CircleCheck,
  Copy as CopyIcon,
  Info,
  LoaderCircle,
  Search,
  X,
  type LucideIcon
} from 'lucide-react'
import type { Action, Job, Page, Snapshot } from '../../shared/contracts.js'
import { copy, isActive, jobState, stamp, time } from './format.js'

export interface PageProps {
  problem: string
  animated: boolean
  data: Snapshot
  revision: number
  tick: number
  busy: boolean
  run: (cmd: Action, detail?: string) => void
  go: (page: Page) => void
  showJob: (job: Job) => void
  notify: (text: string, failed?: boolean) => void
}
export function Button({
  icon: Icon,
  tone = 'normal',
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon
  tone?: 'normal' | 'accent' | 'plain' | 'danger' | 'soft'
}) {
  return (
    <button type="button" className={'button ' + tone + ' ' + className} {...props}>
      {Icon && <Icon />}
      {children}
    </button>
  )
}
export function IconButton({
  icon: Icon,
  label,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }) {
  return (
    <button type="button" title={label} aria-label={label} className={'icon-button ' + className} {...props}>
      <Icon />
    </button>
  )
}
export function Copy({
  text,
  label = '复制',
  className = ''
}: {
  text: string
  label?: string
  className?: string
}) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (status) {
      const id = setTimeout(() => setStatus(''), 1800)
      return () => clearTimeout(id)
    }
  }, [status])
  return (
    <span className="copy-wrap">
      <IconButton
        icon={status === '已复制' ? Check : CopyIcon}
        className={className}
        label={label}
        onClick={async () => setStatus((await copy(text)) ? '已复制' : '请手动复制')}
      />
      {status && (
        <span role="status" className="copy-tip">
          {status}
        </span>
      )}
    </span>
  )
}
export function Sheet({
  title,
  children,
  close,
  footer,
  wide = false
}: {
  title: string
  children: ReactNode
  close: () => void
  footer?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    const start = document.activeElement as HTMLElement | null
    dialog.showModal()
    return () => {
      dialog.close()
      start?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      aria-labelledby={id}
      ref={ref}
      className={wide ? 'sheet wide' : 'sheet'}
      onCancel={e => {
        e.preventDefault()
        close()
      }}
      onClick={e => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sheet-inner">
        <header>
          <h2 id={id}>{title}</h2>
          <IconButton label="关闭" icon={X} onClick={close} />
        </header>
        <div className="sheet-body stack">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  )
}
export function Banner({
  children,
  kind = 'info'
}: {
  children: ReactNode
  kind?: 'info' | 'error' | 'success' | 'warn'
}) {
  const Icon = kind === 'success' ? CircleCheck : kind === 'info' ? Info : AlertCircle
  return (
    <div className={'banner ' + kind} role={kind === 'error' ? 'alert' : 'note'}>
      <Icon />
      <div>{children}</div>
    </div>
  )
}
export function Loading() {
  return (
    <div className="empty loading" role="status">
      <LoaderCircle className="spin" />
      正在读取
    </div>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-orbit" aria-hidden="true">
        <i />
      </span>
      {children}
    </div>
  )
}
export function Status({ text, good, muted = false }: { text: string; good?: boolean; muted?: boolean }) {
  const Icon = good ? CircleCheck : AlertCircle
  return (
    <span className={'status ' + (muted ? 'subtle' : good ? 'ok' : 'warn')}>
      <Icon />
      {text}
    </span>
  )
}
export function Fault({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <Banner kind="error">
      {error}{' '}
      {retry && (
        <button className="text-link" onClick={retry}>
          重试
        </button>
      )}
    </Banner>
  )
}
export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={'panel ' + className}>{children}</section>
}
export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      <div className="row">{children}</div>
    </div>
  )
}
// Keep one travelling underline per group. Offset coordinates stay local
// even in horizontally scrolling tab strips or after a layout reflow.
export function useRail<T extends HTMLElement>(value: string) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const group = ref.current
    if (!group) return
    const items = group.querySelectorAll<HTMLElement>('a,button')
    const active = group.querySelector<HTMLElement>('a[aria-current="page"],button[aria-pressed="true"]')
    if (!active) return
    let last = ''
    const place = (resize = false) => {
      if (!active.offsetWidth || active.offsetParent !== group) return
      const x = active.offsetLeft
      const y = active.offsetTop + active.offsetHeight - 3
      const w = active.offsetWidth
      const next = [x, y, w].join(',')
      // A new observer always reports once, even when a tab click hasn't resized anything.
      if (last === next) return
      last = next
      group.dataset.tracking = resize ? 'snap' : 'true'
      group.style.setProperty('--rail-x', x + 'px')
      group.style.setProperty('--rail-y', y + 'px')
      group.style.setProperty('--rail-w', w + 'px')
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => place(true))
    observer.observe(group)
    items.forEach(item => observer.observe(item))
    return () => observer.disconnect()
  }, [value])
  return ref
}
export function Tabs<T extends string>({
  choices,
  value,
  change,
  children
}: {
  choices: Record<T, string>
  value: T
  change: (v: T) => void
  children?: ReactNode
}) {
  const rail = useRail<HTMLDivElement>(value)
  return (
    <div className="tab-bar">
      <div className="tabs" ref={rail}>
        {(Object.keys(choices) as T[]).map(id => (
          <button type="button" key={id} aria-pressed={value === id} onClick={() => change(id)}>
            {choices[id]}
          </button>
        ))}
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  )
}
export function Filter({
  text,
  change,
  placeholder = '搜索',
  ...rest
}: { text: string; change: (v: string) => void } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="filter">
      <Search />
      <input
        type="search"
        aria-label={placeholder}
        {...rest}
        placeholder={placeholder}
        value={text}
        onChange={event => change(event.target.value)}
      />
    </label>
  )
}
export function Select({
  label,
  className = '',
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <label className={'select ' + className}>
      <select {...rest} aria-label={label}>
        {children}
      </select>
      <ChevronDown />
    </label>
  )
}
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([label, content]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{content}</dd>
        </div>
      ))}
    </dl>
  )
}
export function Pager({
  page,
  size = 10,
  total,
  change
}: {
  page: number
  size?: number
  total: number
  change: Dispatch<SetStateAction<number>>
}) {
  const last = Math.ceil(total / size)
  if (last <= 1) return null
  return (
    <div className="pager">
      <span>共 {total} 条</span>
      <IconButton icon={ArrowLeft} label="上一页" disabled={page <= 0} onClick={() => change(page - 1)} />
      <span>
        {page + 1} / {last}
      </span>
      <IconButton
        icon={ArrowRight}
        label="下一页"
        disabled={page + 1 >= last}
        onClick={() => change(page + 1)}
      />
    </div>
  )
}
export function JobDetail({ job, close }: { job: Job; close: () => void }) {
  const success = job.state === 'succeeded',
    running = isActive(job)
  return (
    <Sheet title={job.label} close={close}>
      <div className="between">
        <Status good={success} muted={running} text={jobState[job.state]} />
        <span className="secondary">{stamp(job.createdAt, true)}</span>
      </div>
      <ol className="steps">
        {job.steps.map(({ at, text }, i) => (
          <li key={i}>
            <time>{time(at, true)}</time>
            <span>{text}</span>
          </li>
        ))}
      </ol>
      {running ? (
        <div className="row secondary">
          <LoaderCircle className="spin" />
          关闭此窗口后，任务仍会继续。
        </div>
      ) : (
        <Banner kind={success ? 'success' : 'error'}>{job.message}</Banner>
      )}
      <div className="secondary small row">
        任务编号 <code>{job.id}</code>
        <Copy text={job.id} label="复制任务编号" />
      </div>
    </Sheet>
  )
}
