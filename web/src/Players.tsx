import { useEffect, useState } from 'react'
import { LogOut, Orbit, UserRound } from 'lucide-react'
import type { Activity, HostPlayer, PlayerLatency } from '../../shared/contracts.js'
import { request, useData } from './data.js'
import { elapsed, playerEvent, stamp } from './format.js'
import { Banner, Button, Empty, Fault, Filter, Loading, Pager, Panel, Tabs, type PageProps } from './ui.js'

const latencyTitle = '玩家与游戏服务器之间的 WebSocket 往返时间'

function freshLatency(samples: PlayerLatency['samples'], elapsedMs: number) {
  const values = new Map<string, string>()
  let next = Infinity
  for (const { id, latencyMs, ageMs } of samples) {
    if (!Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 20_000) continue
    if (!Number.isSafeInteger(ageMs) || ageMs < 0) continue
    const left = 15_000 - ageMs - elapsedMs
    if (left <= 0) continue
    values.set(id, latencyMs + ' ms')
    next = Math.min(next, left)
  }
  return { values, next }
}

function usePlayerLatency(players: HostPlayer[] | null) {
  // A new snapshot may reorder the same connections. Rejoining must invalidate an in-flight read.
  const connections = players?.length ? JSON.stringify(players.map(p => [p.id, p.connectedAt]).sort()) : ''
  const [result, setResult] = useState<{ connections: string; values: Map<string, string> }>()
  useEffect(() => {
    if (!connections) {
      setResult(undefined)
      return
    }
    let active: AbortController | undefined
    let interval: number, expiry: number
    const read = async () => {
      if (active || document.visibilityState !== 'visible') return
      const controller = new AbortController()
      active = controller
      const timeout = window.setTimeout(() => controller.abort(), 10_000)
      const started = performance.now()
      const wall = Date.now()
      try {
        const { samples } = await request<PlayerLatency>('player-latency', {
          signal: controller.signal,
          cache: 'no-store'
        })
        if (active !== controller) return
        controller.signal.throwIfAborted()
        clearTimeout(expiry)
        // Count time in transit and expire individual measurements even if the next poll stalls.
        const display = () => {
          const elapsedMs = Math.max(performance.now() - started, Date.now() - wall)
          const { values, next } = freshLatency(samples, elapsedMs)
          setResult({ connections, values })
          if (next < Infinity) expiry = window.setTimeout(display, Math.ceil(next))
        }
        display()
      } catch {
        if (active === controller) {
          clearTimeout(expiry)
          setResult(undefined)
        }
      } finally {
        clearTimeout(timeout)
        if (active === controller) active = undefined
      }
    }
    const stop = () => {
      clearInterval(interval)
      clearTimeout(expiry)
      active?.abort()
      active = undefined
    }
    const visibility = () => {
      stop()
      setResult(undefined)
      if (document.visibilityState !== 'visible') return
      void read()
      interval = window.setInterval(read, 5_000)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      stop()
    }
  }, [connections])
  return result?.connections === connections ? result.values : undefined
}

export default function Players({ data, tick, busy, run }: PageProps) {
  const [view, setView] = useState<'online' | 'history'>('online')
  const [q, search] = useState('')
  const [page, setPage] = useState(0)
  const { players, capabilities, state } = data.host
  const latency = usePlayerLatency(view === 'online' ? players : null)
  const history = useData<Activity>(view === 'history' ? 'activity' : null, 0, tick)
  const match = (text: string) => text.toLowerCase().includes(q.trim().toLowerCase())
  const roster = players?.filter(p => match(p.name + ' ' + (p.planet ?? '')))
  const events = history.data?.players.filter(e => match(playerEvent(e))) ?? []
  const current = Math.min(page, Math.max(0, Math.ceil(events.length / 12) - 1))
  return (
    <Panel>
      <Tabs
        choices={{ online: '在线玩家' + (players ? ' · ' + players.length : ''), history: '进出记录' }}
        value={view}
        change={v => {
          setView(v)
          search('')
          setPage(0)
        }}
      />
      <div className="filters">
        <Filter
          text={q}
          change={v => {
            search(v)
            setPage(0)
          }}
          placeholder={view === 'history' ? '搜索玩家或事件' : '搜索玩家或星球'}
        />
      </div>
      {view === 'online' ? (
        <>
          {!roster ? (
            <Banner kind="warn">没有可核验的玩家快照。请先检查 Bridge 和游戏状态。</Banner>
          ) : roster.length === 0 ? (
            <Empty>{q ? '没有匹配的玩家' : state === 'stopped' ? '游戏已停止' : '当前没有玩家在线'}</Empty>
          ) : (
            <table className="records">
              <thead>
                <tr>
                  <th>玩家</th>
                  <th>所在星球</th>
                  <th>首次观测</th>
                  <th>连接时长</th>
                  <th title={latencyTitle}>连接延迟</th>
                  {capabilities.playerActions && <th />}
                </tr>
              </thead>
              <tbody>
                {roster.map((p, i) => (
                  <tr key={p.id}>
                    <td>
                      <div className="item-name">
                        <span className={'badge-icon c' + (i % 4)}>
                          <UserRound />
                        </span>
                        {p.name}
                      </div>
                    </td>
                    <td data-label="所在星球">
                      <span className="row">
                        <Orbit />
                        {p.planet || '未知'}
                      </span>
                    </td>
                    <td data-label="首次观测">{stamp(p.connectedAt)}</td>
                    <td data-label="连接时长">{elapsed((Date.now() - Date.parse(p.connectedAt)) / 1000)}</td>
                    <td data-label="连接延迟" title={latencyTitle}>
                      {latency?.get(p.id) ?? '—'}
                    </td>
                    {capabilities.playerActions && (
                      <td className="actions">
                        <Button
                          icon={LogOut}
                          disabled={busy}
                          onClick={() => run({ type: 'kick', id: p.id }, p.name)}
                        >
                          断开连接
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="panel-foot secondary small">
            连接时长从本次游戏会话首次观测到玩家时算起。
            连接延迟为 WebSocket 往返时间，15 秒内没有有效测量时显示「—」。
            {!capabilities.playerActions && '当前实例未提供可核验的断开能力。'}
          </div>
        </>
      ) : history.error ? (
        <Fault error={history.error} retry={history.refetch} />
      ) : !history.data ? (
        <Loading />
      ) : !events.length ? (
        <Empty>没有匹配的进出记录</Empty>
      ) : (
        <>
          <div className="line-list">
            {events.slice(current * 12, current * 12 + 12).map(e => (
              <div key={e.sessionId + ':' + e.sequence}>
                <span className="row">
                  <UserRound />
                  {playerEvent(e)}
                </span>
                <time>{stamp(e.occurredAt, true)}</time>
              </div>
            ))}
          </div>
          <Pager page={current} size={12} total={events.length} change={setPage} />
          <p className="secondary small panel-foot">
            展示最近 1,000 条事件。首次观测仅代表开始读取名单时玩家已在线。
          </p>
        </>
      )}
    </Panel>
  )
}
