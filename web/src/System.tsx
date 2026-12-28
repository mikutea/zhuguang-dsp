import { useEffect, useState, type CSSProperties } from 'react'
import { ArrowDownToLine, Pause, Play, Shield, Terminal } from 'lucide-react'
import type { HostLog, RecordPoint, TimeSpan } from '../../shared/contracts.js'
import { useData } from './data.js'
import { bytes, decimal, download, elapsed, stamp, stateText } from './format.js'
import { Lifecycle } from './Overview.js'
import { Performance } from './Performance.js'
import { DiskDetails } from './Disks.js'
import Updates from './Updates.js'
import { Trend, groups, type Group } from './Chart.js'
import {
  Banner,
  Button,
  Empty,
  Facts,
  Fault,
  Filter,
  Heading,
  Loading,
  Pager,
  Panel,
  Select,
  Tabs,
  useRail,
  type PageProps
} from './ui.js'

const tabs = { status: '运行状态', performance: '性能记录', logs: '游戏日志', updates: '系统更新' }
const serverTab = () => (location.hash === '#/server/updates' ? 'updates' : 'status')
const levels = { info: '信息', warning: '警告', error: '错误' }
function Selector({ group, change }: { group: Group; change: (key: Group) => void }) {
  const ref = useRail<HTMLDivElement>(group)
  return (
    <div className="segments" ref={ref}>
      {Object.entries(groups).map(([k, v]) => (
        <button key={k} aria-pressed={k === group} onClick={() => change(k as Group)}>
          {v}
        </button>
      ))}
    </div>
  )
}
function gauge(value: number | null, total: number | null, label: string, color: string) {
  if (value === null || !total || value < 0 || value > total) return label
  return (
    <span className="load-gauge">
      <i aria-hidden="true" style={{ '--amount': value / total, color } as CSSProperties} />
      <span className="reading" key={label}>
        {label}
      </span>
    </span>
  )
}
function Logs({ tick }: { tick: number }) {
  const [q, search] = useState(''),
    [level, filter] = useState(''),
    [page, setPage] = useState(0)
  const [frozen, setFrozen] = useState<HostLog[]>()
  const result = useData<HostLog[]>(frozen ? null : 'logs', 0, tick)
  const list = (frozen ?? result.data ?? []).filter(
    row => (!level || row.level === level) && row.message.toLowerCase().includes(q.trim().toLowerCase())
  )
  const current = Math.min(page, Math.max(Math.ceil(list.length / 50) - 1, 0))
  return (
    <>
      <div className="filters">
        <Filter
          text={q}
          change={v => {
            search(v)
            setPage(0)
          }}
          placeholder="搜索日志内容"
        />
        <Select
          label="日志等级"
          value={level}
          onChange={e => {
            filter(e.target.value)
            setPage(0)
          }}
        >
          <option value="">全部等级</option>
          {Object.entries(levels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Button
          icon={frozen ? Play : Pause}
          disabled={!result.data && !frozen}
          onClick={() => setFrozen(frozen ? undefined : result.data)}
        >
          {frozen ? '继续刷新' : '暂停刷新'}
        </Button>
        <a download className="button" href={download('logs/download')}>
          <ArrowDownToLine />
          下载近期日志
        </a>
      </div>
      {!frozen && result.error ? (
        <Fault error={result.error} retry={result.refetch} />
      ) : !frozen && !result.data ? (
        <Loading />
      ) : !list.length ? (
        <Empty>没有符合条件的日志</Empty>
      ) : (
        <div className="logs" role="region" aria-label="日志条目">
          {list.slice(current * 50, current * 50 + 50).map((entry, i) => (
            <div key={i} className={'log ' + entry.level}>
              <time>{entry.time ? stamp(entry.time, true) : '时间未记录'}</time>
              <span>{levels[entry.level]}</span>
              <code>{entry.message}</code>
            </div>
          ))}
        </div>
      )}
      <Pager page={current} size={50} total={list.length} change={setPage} />
      <p className="panel-foot secondary small">
        <Terminal />
        按文件顺序从新到旧。下载的是最近的脱敏日志，分享前请再次检查私人信息。
      </p>
    </>
  )
}
export default function System(props: PageProps) {
  const [view, setView] = useState<keyof typeof tabs>(serverTab)
  useEffect(() => {
    const sync = () => setView(serverTab())
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  const selectTab = (next: keyof typeof tabs) => {
    setView(next)
    history.replaceState(null, '', next === 'updates' ? '#/server/updates' : '#/server')
  }
  const [group, setGroup] = useState<Group>('speed')
  const [span, setSpan] = useState<TimeSpan>('1h')
  const { data, tick, go } = props
  const series = useData<RecordPoint[]>(view === 'status' ? 'series?span=' + span : null, 0, tick)
  const { host, recovery, settings, lastBackupSkippedAt, nextBackup } = data,
    { backupMinutes } = settings.value,
    m = host.metrics
  const speed = (v: number | null) => (v === null ? '—' : bytes(v) + '/s')
  return (
    <div className="stack">
      <Panel>
        <Tabs choices={tabs} value={view} change={selectTab} />
        {view === 'updates' ? (
          <Updates {...props} />
        ) : view === 'logs' ? (
          <Logs tick={tick} />
        ) : view === 'performance' ? (
          <Performance tick={tick} demo={host.source === 'demo'} />
        ) : (
          <>
            <div className="between system-head">
              <h3>
                <Shield />
                {settings.value.name} · {props.problem || stateText(host, data.pending)}
              </h3>
              <Lifecycle {...props} />
            </div>
            {data.notices.map(o => (
              <Banner key={o.code} kind="warn">
                {o.title}。{o.text}
              </Banner>
            ))}
            {!props.problem && host.state === 'running' && host.playerCount === 0 && m.ups === null && (
              <Banner>当前无人在线，空服自动暂停可能让帧率采样暂时不可用。</Banner>
            )}
            <div className="two">
              <Facts
                rows={[
                  ['进程 ID', host.pid ?? '—'],
                  ['运行时间', elapsed(host.uptimeSeconds)],
                  [
                    '游戏心跳',
                    props.problem
                      ? '待确认'
                      : host.bridgeReady
                        ? '已就绪'
                        : host.state === 'stopped'
                          ? '游戏停止'
                          : '未确认'
                  ],
                  ['当前存档', host.currentSave ?? '未确认'],
                  ['上次确认保存', stamp(host.lastSavedAt, true)],
                  ['上次采样', stamp(host.sampledAt, true)]
                ]}
              />
              <Facts
                rows={[
                  ['UPS / TPS', decimal(m.ups) + ' / ' + decimal(m.tps)],
                  ['进程 CPU', gauge(m.cpuPercent, 100, decimal(m.cpuPercent, '%'), '#58c6ff')],
                  [
                    '进程内存 / 主机总量',
                    gauge(
                      m.memoryBytes,
                      m.totalMemoryBytes,
                      bytes(m.memoryBytes) + ' / ' + bytes(m.totalMemoryBytes),
                      '#ffc573'
                    )
                  ],
                  ['磁盘空间告警', settings.value.lowDiskGB + ' GiB 以下'],
                  ['主机接收', speed(m.networkReceiveBytesPerSecond)],
                  ['主机发送', speed(m.networkSendBytesPerSecond)]
                ]}
              />
            </div>
            <div className="panel-foot small secondary">
              网络速率来自可用的主机物理网卡。游戏就绪仅说明本机游戏已加载，异地连接仍需在客户端核验。
            </div>
          </>
        )}
      </Panel>
      {view === 'status' && (
        <>
          {data.volumes?.length ? (
            <Panel>
              <DiskDetails data={data} go={go} />
            </Panel>
          ) : null}
          <Selector group={group} change={setGroup} />
          {series.error ? (
            <Fault error={series.error} retry={series.refetch} />
          ) : (
            <Trend data={series.data ?? []} span={span} setSpan={setSpan} group={group} />
          )}
          <Panel>
            <Heading title="无人值守">
              <Button onClick={() => go('settings')}>调整策略</Button>
            </Heading>
            <Facts
              rows={[
                [
                  '自动备份',
                  <>
                    {backupMinutes ? '每 ' + backupMinutes + ' 分钟检查一次' : '未开启'}
                    {lastBackupSkippedAt && (
                      <div className="small secondary">
                        {stamp(lastBackupSkippedAt, true)} · 空服且存档未变，已跳过定时备份
                      </div>
                    )}
                  </>
                ],
                ['下次检查', nextBackup ? stamp(nextBackup) : backupMinutes ? '待安排' : '未开启'],
                ['上次备份', stamp(data.lastBackup, true)],
                [
                  '故障恢复',
                  recovery.locked
                    ? '已暂停'
                    : !settings.value.restart
                      ? '未开启'
                      : recovery.wanted
                        ? '已开启，保持运行'
                        : '已开启，保持停服'
                ],
                ['最近 30 分钟重试', recovery.attempts + ' / 3']
              ]}
            />
          </Panel>
        </>
      )}
    </div>
  )
}
