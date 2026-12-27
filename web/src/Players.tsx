import { useState } from 'react'
import { LogOut, Orbit, UserRound } from 'lucide-react'
import type { Activity } from '../../shared/contracts.js'
import { useData } from './data.js'
import { elapsed, playerEvent, stamp } from './format.js'
import { Banner, Button, Empty, Fault, Filter, Loading, Pager, Panel, Tabs, type PageProps } from './ui.js'

export default function Players({ data, tick, busy, run }: PageProps) {
  const [view, setView] = useState<'online' | 'history'>('online')
  const [q, search] = useState('')
  const [page, setPage] = useState(0)
  const { players, capabilities, state } = data.host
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
