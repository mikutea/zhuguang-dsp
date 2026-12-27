import { useState, type CSSProperties } from 'react'
import {
  Activity,
  ArchiveRestore,
  ArrowUpFromLine,
  Box,
  ChevronRight,
  Clock3,
  Layers3,
  Monitor,
  Cpu,
  DatabaseBackup,
  HardDrive,
  MemoryStick,
  Power,
  Square,
  RotateCw,
  Save,
  Settings,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  type LucideIcon
} from 'lucide-react'
import type { FeedItem, RecordPoint, Snapshot, TimeSpan } from '../../shared/contracts.js'
import { DiskBar } from './Disks.js'
import { useData } from './data.js'
import { copy, decimal, elapsed, stamp, stateText, time } from './format.js'
import { SphereTarget } from './Flight.js'
import { Dockside, OrbitalWordmark } from './Signin.js'
import { Spark, Trend, type Metric, type Group } from './Chart.js'
import { Button, Copy, Empty, Fault, Heading, Panel, type PageProps } from './ui.js'

const eventIcons: Record<FeedItem['kind'], LucideIcon> = {
  join: UserPlus,
  firstObserved: Users,
  gap: Activity,
  leave: UserMinus,
  backup: Layers3,
  save: Save,
  start: Power,
  stop: Power,
  restart: RotateCw,
  settings: Settings,
  rollback: RotateCw,
  kick: UserMinus,
  verify: ShieldCheck,
  rehearse: ArchiveRestore,
  restore: ArchiveRestore,
  addon: Box,
  import: ArrowUpFromLine,
  steam: HardDrive,
  'check-steam': HardDrive
}
export function Lifecycle({ data, busy, run }: { data: Snapshot; busy: boolean; run: PageProps['run'] }) {
  const { host } = data,
    cap = host.capabilities
  const stopped = host.state === 'stopped'
  return (
    <div className="controls">
      {stopped ? (
        <Button
          icon={Power}
          disabled={busy || !cap.start}
          onClick={() => run({ type: 'start' })}
          aria-label="启动服务器"
        >
          <span>启动服务器</span>
        </Button>
      ) : (
        <Button
          icon={Save}
          disabled={busy || !cap.save}
          aria-label="保存游戏"
          title="保存游戏"
          onClick={() => run({ type: 'save' })}
        >
          <span>保存游戏</span>
        </Button>
      )}
      <Button
        icon={Layers3}
        aria-label="立即备份"
        title="立即备份"
        disabled={busy || (!stopped && !cap.save)}
        onClick={() => run({ type: 'backup' })}
      >
        <span>立即备份</span>
      </Button>
      {!stopped && (
        <>
          <Button
            icon={RotateCw}
            aria-label="重启"
            title="重启"
            disabled={busy || !cap.stop || !cap.save}
            onClick={() => run({ type: 'restart' })}
          >
            <span>重启</span>
          </Button>
          <Button
            icon={Square}
            aria-label="停止"
            tone="danger"
            title="停止"
            disabled={busy || !cap.stop || !cap.save}
            onClick={() => run({ type: 'stop' })}
          >
            <span>停止</span>
          </Button>
        </>
      )}
    </div>
  )
}
const metrics: { label: string; id: Metric; icon: LucideIcon; unit: string; color: string }[] = [
  { label: '在线玩家', id: 'playerCount', icon: Users, unit: '人', color: '#88e0ff' },
  { label: '逻辑帧率', id: 'ups', icon: Activity, unit: 'UPS', color: '#86e5bf' },
  { label: 'CPU 使用率', id: 'cpuPercent', icon: Cpu, unit: '%', color: '#70adff' },
  { label: '内存占用', id: 'memoryBytes', icon: MemoryStick, unit: 'GiB', color: '#ffc56b' }
]
function SaveTimes({ data, go }: Pick<PageProps, 'data' | 'go'>) {
  const { host, lastBackup, nextBackup } = data
  const today = stamp(host.sampledAt).slice(0, 10)
  function when(value: string | null, missing: string) {
    if (!value) return <span>{missing}</span>
    const full = stamp(value, true)
    const sameDay = full.startsWith(today)
    return (
      <time title={full} dateTime={value}>
        {sameDay ? time(value) : full.slice(full.slice(0, 4) === today.slice(0, 4) ? 5 : 0, 16)}
      </time>
    )
  }
  return (
    <button className="save-times" onClick={() => go('saves')} title="查看存档与备份">
      <DatabaseBackup aria-hidden="true" />
      <span>确认保存{when(host.lastSavedAt, '暂无回执')}</span>
      <span>整组备份{when(lastBackup, '暂无记录')}</span>
      <span>下次检查{when(nextBackup, data.settings.value.backupMinutes ? '待安排' : '未开启')}</span>
      <ChevronRight aria-hidden="true" />
    </button>
  )
}
export default function Overview({
  data,
  problem,
  go,
  busy,
  run,
  showJob,
  tick,
  animated,
  notify
}: PageProps) {
  const [group, setGroup] = useState<Group>('speed')
  const [span, setSpan] = useState<TimeSpan>('1h')
  const series = useData<RecordPoint[]>('series?span=' + span, 0, tick)
  const short = useData<RecordPoint[]>(span === '1h' ? null : 'series?span=1h', 0, tick)
  const { host, settings, feed } = data
  const seed = settings.value.seed
  const state = problem || stateText(host, data.pending)
  const readings = span === '1h' ? series.data : short.data
  const { cpuPercent, ups, memoryBytes } = host.metrics
  const noFrameRate =
    !problem &&
    group === 'speed' &&
    host.state === 'running' &&
    host.bridgeReady &&
    ups === null &&
    host.metrics.tps === null
  const numbers = [
    host.playerCount ?? '—',
    decimal(ups),
    decimal(cpuPercent),
    memoryBytes === null ? '—' : (memoryBytes / 1024 ** 3).toFixed(1)
  ]
  return (
    <div className={'overview' + (animated ? ' motion' : '')}>
      <section
        className={
          'hero' + (settings.value.name.length > 7 || settings.value.address.length > 26 ? ' expanded' : '')
        }
      >
        <Dockside />
        <SphereTarget />
        {seed && (
          <button
            className="seed-marker"
            aria-label={'复制星团种子 ' + seed}
            title="复制星团种子"
            onClick={async () => {
              const ok = await copy(seed)
              notify(ok ? '已复制星团种子 ' + seed : '请手动复制星团种子 ' + seed, !ok)
            }}
          >
            <span aria-hidden="true" className="seed-leader">
              <i />
            </span>
            <span>星团种子</span>
            <strong>{seed}</strong>
          </button>
        )}
        <div className="hero-copy">
          <div className="eyebrow">
            <i className="slashes" aria-hidden="true" />
            服务器总览
          </div>
          <div className="identity">
            <h2>
              {settings.value.name === '逐光' ? (
                <>
                  <span className="name-text">逐光</span>
                  <span aria-hidden="true">
                    <OrbitalWordmark />
                  </span>
                </>
              ) : (
                settings.value.name
              )}
            </h2>
            <span
              className={'presence ' + (state === '运行中' ? 'live' : state === '已停止' ? 'off' : 'check')}
            >
              <i />
              {state}
            </span>
          </div>
          <div className="address">
            <div>
              <Monitor />
              <span>{settings.value.address}</span>
              <Copy text={settings.value.address} label="复制连接地址" />
            </div>
            <span className="uptime">
              <Clock3 />
              <span>
                {problem
                  ? '上次采样 ' + stamp(host.sampledAt, true)
                  : host.state === 'running'
                    ? '已运行 ' + elapsed(host.uptimeSeconds)
                    : '状态采样 ' + stamp(host.sampledAt)}
              </span>
            </span>
          </div>
        </div>
        <Lifecycle data={data} busy={busy} run={run} />
        <SaveTimes data={data} go={go} />
      </section>
      {data.notices.length > 0 && (
        <button className="notice-row" onClick={() => go(data.notices[0].page)}>
          <HardDrive />
          {data.notices[0].title}
          <span>{data.notices[0].text}</span>
          <ChevronRight />
        </button>
      )}
      <div className="metrics">
        {metrics.map(({ id, icon: Icon, label, color, unit }, i) => (
          <button
            key={id}
            className="metric"
            style={{ '--trace': color } as CSSProperties}
            title={i === 3 ? '游戏进程内存，按 1024³ 字节折算' : label}
            onClick={() => go(i === 0 ? 'players' : 'server')}
          >
            <div className="metric-title">
              <Icon />
              {label}
            </div>
            <div className="metric-line">
              <strong>
                <span className="reading" key={numbers[i]}>
                  {numbers[i]}
                </span>{' '}
                {numbers[i] !== '—' && <small>{unit}</small>}
              </strong>
              {readings && numbers[i] !== '—' && <Spark metric={id} data={readings} color={color} />}
            </div>
          </button>
        ))}
        <DiskBar data={data} go={go} />
      </div>
      {series.error && <Fault error={series.error} retry={series.refetch} />}
      <div className="lower">
        <Trend
          data={series.data ?? []}
          span={span}
          setSpan={setSpan}
          group={group}
          setGroup={setGroup}
          hint={
            noFrameRate
              ? (host.playerCount === 0 ? '当前无人在线，暂无新帧率读数。' : '暂未收到新帧率读数。') +
                '可切换到 CPU、内存或网络。'
              : undefined
          }
        />
        <Panel className="recent">
          <Heading title="最近活动">
            <Button tone="plain" onClick={() => go('activity')}>
              查看全部
              <ChevronRight />
            </Button>
          </Heading>
          <div className="feed">
            {!feed.length && <Empty>还没有操作或玩家记录</Empty>}
            {feed.slice(0, 4).map(event => {
              const Icon = eventIcons[event.kind] ?? DatabaseBackup
              return (
                <button
                  key={event.id}
                  className={'event ' + (event.job?.state === 'failed' ? 'failed' : '')}
                  onClick={() => (event.job ? showJob(event.job) : go('players'))}
                >
                  <span className="event-icon">
                    <Icon />
                  </span>
                  <strong>{event.label}</strong>
                  <time title={stamp(event.at, true)}>{time(event.at)}</time>
                </button>
              )
            })}
          </div>
        </Panel>
      </div>
    </div>
  )
}
