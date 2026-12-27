import { useEffect, useState } from 'react'
import { ArrowUpRight, BellRing, History, Monitor, ShieldCheck } from 'lucide-react'
import { alertLabels, pages, type AlertKind, type Page } from '../../shared/contracts.js'
import { Button, Empty, type PageProps } from './ui.js'
import { browserCapable, browserEnabled, setBrowserNotices, testBrowserNotice } from './browserAlerts.js'
import { stamp } from './format.js'
import './notifications.css'

const destinations: Record<AlertKind, Page> = {
  backup: 'activity',
  cleanup: 'activity',
  queue: 'activity',
  overdue: 'saves',
  stopped: 'server',
  exhausted: 'activity',
  blocked: 'activity',
  signal: 'server',
  disk: 'server',
  systemDisk: 'server',
  backupDisk: 'server',
  ups: 'server'
}
const filters = { all: '全部', raised: '异常', resolved: '已解除' }
type Scope = keyof typeof filters

function Desktop() {
  const [enabled, set] = useState(browserEnabled)
  const [waiting, wait] = useState(false)
  const [message, tip] = useState('')
  const supported = browserCapable()
  useEffect(() => {
    const update = () => {
      set(browserEnabled())
      tip('')
    }
    const storage = (e: StorageEvent) => {
      if (!e.key || e.key === 'dyson.browser-notices.v1') update()
    }
    window.addEventListener('focus', update)
    window.addEventListener('storage', storage)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('storage', storage)
    }
  }, [])
  async function toggle() {
    wait(true)
    try {
      const next = await setBrowserNotices(!enabled)
      set(next)
      tip(!next && !enabled ? '未获通知权限，请检查浏览器的站点设置。' : '')
    } catch {
      set(browserEnabled())
      tip('当前设备无法显示系统通知，站内记录仍然可用。')
    } finally {
      wait(false)
    }
  }
  function test() {
    try {
      testBrowserNotice()
      tip('已请求显示本机提醒。没有看到时，请检查浏览器和系统通知权限。')
    } catch {
      set(browserEnabled())
      tip('本机测试未完成，请检查浏览器权限。')
    }
  }
  return (
    <section className="channel">
      <div className="channel-head">
        <h3>
          <Monitor />
          本机浏览器
        </h3>
        <span className={'channel-light' + (enabled ? ' on' : '')}>
          {!supported ? '不支持' : enabled ? '已开启' : '未开启'}
        </span>
      </div>
      <p>
        {supported
          ? '面板打开且已登录时，当前浏览器可接收异常、解除和入服申请提醒。申请通知只显示数量，点击前往审核。'
          : '此浏览器不支持系统通知，仍可在站内查看异常和解除记录。'}
      </p>
      <div className="channel-tools">
        <Button
          disabled={waiting || !supported}
          icon={BellRing}
          tone={enabled ? 'normal' : 'accent'}
          onClick={toggle}
        >
          {enabled ? '关闭本机通知' : '开启本机通知'}
        </Button>
        {enabled && (
          <Button tone="soft" disabled={waiting} onClick={test}>
            测试本机提醒
          </Button>
        )}
      </div>
      {message && (
        <p role="status" className="hint">
          {message}
        </p>
      )}
    </section>
  )
}

export default function Notifications({ data, go, problem }: PageProps) {
  const [scope, filter] = useState<Scope>('all')
  const [limit, show] = useState(8)
  const { history, active = [] } = data.alerts
  const rows = history.filter(e => scope === 'all' || e.resolved === (scope === 'resolved'))
  const unavailable = !!problem || data.notices.some(n => n.code === 'notifications')
  return (
    <div className="notification-center">
      <div className="channel-grid">
        <section className="channel">
          <div className="channel-head">
            <h3>
              <ShieldCheck />
              站内自动提醒
            </h3>
            <span className={'channel-light' + (!unavailable ? ' on' : '')}>
              {unavailable ? '请检查连接' : '运行中'}
            </span>
          </div>
          <p>监测意外停服、自动恢复、备份、各盘余量、心跳和持续低帧。每类异常首次出现和解除时各提醒一次。</p>
          <div className="channel-summary">
            <strong className={active.length ? 'hint' : ''}>
              {unavailable
                ? '暂时无法确认状态'
                : active.length
                  ? active.length + ' 项异常未解除'
                  : '当前无异常'}
            </strong>
            {!unavailable &&
              active.map(k => (
                <button type="button" key={k} onClick={() => go(destinations[k])}>
                  {alertLabels[k]}
                  <ArrowUpRight size={15} />
                </button>
              ))}
          </div>
        </section>
        <Desktop />
      </div>
      <section className="alert-records">
        <div className="channel-head">
          <h3>
            <History />
            通知记录<small>最近 40 条</small>
          </h3>
          {history.length > 0 && (
            <div className="channel-filter" role="group" aria-label="筛选通知记录">
              {(Object.keys(filters) as Scope[]).map(k => (
                <button
                  type="button"
                  key={k}
                  aria-pressed={scope === k}
                  onClick={() => {
                    filter(k)
                    show(8)
                  }}
                >
                  {filters[k]}
                </button>
              ))}
            </div>
          )}
        </div>
        {!rows.length ? (
          <Empty>{history.length ? '没有符合筛选条件的记录' : '暂无异常与恢复记录'}</Empty>
        ) : (
          <div className="notice-log">
            {rows.slice(0, limit).map(event => {
              const page = destinations[event.kind]
              return (
                <div key={event.id}>
                  <span className={'alert-type' + (event.resolved ? ' clear' : '')}>
                    {event.resolved ? '已解除' : '异常'}
                  </span>
                  <strong>{alertLabels[event.kind]}</strong>
                  <time dateTime={event.at}>{stamp(event.at, true)}</time>
                  <button type="button" className="event-link" onClick={() => go(page)}>
                    {pages[page]}
                    <ArrowUpRight size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {rows.length > limit && (
          <Button tone="plain" onClick={() => show(limit + 8)}>
            查看更多记录
          </Button>
        )}
      </section>
      <p className="small secondary">
        提醒仅在控制台和本机浏览器显示。关闭网页后，面板服务仍会记录事件，重新登录即可查看。
      </p>
    </div>
  )
}
