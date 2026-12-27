import './chart.css'
import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { RecordPoint, TimeSpan } from '../../shared/contracts.js'
import { time } from './format.js'
import { Empty, Panel, Select } from './ui.js'

export type Metric =
  | 'ups'
  | 'tps'
  | 'playerCount'
  | 'cpuPercent'
  | 'memoryBytes'
  | 'networkReceiveBytesPerSecond'
  | 'networkSendBytesPerSecond'
const periods: Record<TimeSpan, string> = {
  '1h': '最近 1 小时',
  '6h': '最近 6 小时',
  '24h': '最近 24 小时',
  '7d': '最近 7 天'
}
const lengths: Record<TimeSpan, number> = { '1h': 3600000, '6h': 21600000, '24h': 86400000, '7d': 604800000 }
const types: Record<Metric, { label: string; color: string; scale: number; unit: string }> = {
  ups: { label: 'UPS', color: '#4af6f5', scale: 1, unit: '' },
  tps: { label: 'TPS', color: '#ffca5c', scale: 1, unit: '' },
  playerCount: { label: '在线玩家', color: '#4af6f5', scale: 1, unit: '人' },
  cpuPercent: { label: 'CPU', color: '#51bcff', scale: 1, unit: '%' },
  memoryBytes: { label: '内存', color: '#ffca5c', scale: 1024 ** 3, unit: 'GiB' },
  networkReceiveBytesPerSecond: { label: '接收', color: '#4af6f5', scale: 1024, unit: 'KiB/s' },
  networkSendBytesPerSecond: { label: '发送', color: '#86f5a3', scale: 1024, unit: 'KiB/s' }
}
export const sets = {
  speed: ['ups', 'tps'],
  players: ['playerCount'],
  cpu: ['cpuPercent'],
  memory: ['memoryBytes'],
  network: ['networkReceiveBytesPerSecond', 'networkSendBytesPerSecond']
} satisfies Record<string, Metric[]>
type XY = { x: number; y: number }
const n = (v: number) => Number(v.toFixed(2))

export type Group = keyof typeof sets
export const groups: Record<Group, string> = {
  speed: '游戏帧率',
  cpu: 'CPU',
  memory: '内存',
  network: '网络',
  players: '在线人数'
}

function valueOf(point: RecordPoint, metric: Metric) {
  const value = point[metric]
  return value !== null && Number.isFinite(value) ? value / types[metric].scale : null
}

function sampledAt(data: RecordPoint[], metric: Metric) {
  const last = data.at(-1)
  return last && valueOf(last, metric) !== null ? last.time : null
}

function split(
  data: RecordPoint[],
  metric: Metric,
  x: (t: number) => number,
  y: (v: number) => number,
  gap: number
) {
  const result: XY[][] = []
  let previous = 0,
    segment: XY[] = []
  for (const row of data) {
    const value = valueOf(row, metric)
    if (value === null || row.time - previous > gap) segment = []
    if (value !== null) {
      if (!segment.length) result.push(segment)
      segment.push({ x: n(x(row.time)), y: n(y(value)) })
    }
    previous = row.time
  }
  return result
}

// Each curve passes through its measurements. Control points stay between adjacent
// samples, so smoothing cannot create a peak outside the measured range.
function trace(points: XY[]) {
  let d = 'M' + points[0].x + ',' + points[0].y
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = (b.x - a.x) * 0.34
    d += ' C' + n(a.x + dx) + ',' + a.y + ' ' + n(b.x - dx) + ',' + b.y + ' ' + b.x + ',' + b.y
  }
  return d
}

const Paths = memo(function Paths({
  sections,
  color,
  bottom,
  sample
}: {
  sections: XY[][]
  color: string
  bottom: number
  sample: number | null
}) {
  const id = 'shade-' + useId().replaceAll(':', '')
  const tip = sample === null ? null : sections.at(-1)?.at(-1)
  return (
    <g className="chart-series" color={color}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".28" />
          <stop offset=".54" stopColor={color} stopOpacity=".09" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {sections.map((points, i) => {
        const first = points[0]
        if (points.length === 1) return <circle key={i} cx={first.x} cy={first.y} r="2.6" fill={color} />
        const d = trace(points)
        return (
          <g key={i}>
            <path
              className="chart-shade"
              d={d + ' V' + bottom + ' H' + first.x + ' Z'}
              fill={'url(#' + id + ')'}
            />
            <path
              className="chart-trace"
              d={d}
              stroke={color}
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )
      })}
      {tip && (
        <g className="chart-tip" transform={'translate(' + tip.x + ',' + tip.y + ')'}>
          {/* Round caps keep the dot circular even in a stretched sparkline.
              Only the halo remounts when a new measurement arrives. */}
          <path key={sample} className="chart-halo" d="M0 0h0" />
          <path d="M0 0h0" />
          <path className="chart-core" d="M0 0h0" />
        </g>
      )}
    </g>
  )
})

// Average only inside a continuous segment. An outage must stay visible even if
// it is shorter than one sparkline bucket.
function condense(points: XY[]) {
  const stride = Math.ceil(points.length / 42)
  if (stride <= 1) return points
  const reduced = [points[0]]
  for (let i = 1; i < points.length - 1; i += stride) {
    const batch = points.slice(i, Math.min(points.length - 1, i + stride))
    reduced.push({
      x: n((batch[0].x + batch.at(-1)!.x) / 2),
      y: n(batch.reduce((sum, point) => sum + point.y, 0) / batch.length)
    })
  }
  reduced.push(points.at(-1)!)
  return reduced
}

export function Spark({ data, metric, color }: { data: RecordPoint[]; metric: Metric; color: string }) {
  const values = data.map(row => valueOf(row, metric)).filter(v => v !== null)
  if (!values.length) return null
  const high = Math.max(...values),
    low = Math.min(...values)
  const start = data[0].time,
    duration = data.at(-1)!.time - start
  const x = (t: number) => (duration ? 1 + ((t - start) / duration) * 118 : 60)
  const y = (v: number) => (high === low ? 17 : 7 + ((high - v) / (high - low)) * 18)
  const sections = split(data, metric, x, y, 65_000).map(condense)
  return (
    <svg viewBox="0 0 120 48" preserveAspectRatio="none" aria-hidden="true" className="spark">
      <Paths color={color} bottom={48} sections={sections} sample={sampledAt(data, metric)} />
    </svg>
  )
}

const dateLabel = (ms: number) => {
  const d = new Date(ms)
  return d.getMonth() + 1 + '/' + d.getDate()
}

function scale(values: number[], group: Group) {
  const low = Math.min(...values),
    high = Math.max(...values)
  // In the normal operating band keep 52, 56, 60, 64, 68, 72 stationary across refreshes.
  const min = group === 'speed' ? Math.min(52, low < 0 ? low - 1 : Math.max(0, low - 1)) : Math.min(0, low)
  const max =
    group === 'speed'
      ? Math.max(72, high + 1)
      : group === 'players'
        ? Math.max(5, high)
        : Math.max(group === 'cpu' ? 10 : 0.01, high)
  const ideal = (max - min) / 5
  const unit = 10 ** Math.floor(Math.log10(ideal))
  const factor = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(f => f * unit >= ideal) ?? 10
  const step = group === 'players' ? Math.ceil(ideal) : factor * unit
  const first = Math.floor(min / step),
    last = Math.ceil(max / step)
  const ticks = Array.from({ length: last - first + 1 }, (_, index) => {
    const value = Number(((first + index) * step).toPrecision(10))
    const label =
      Math.abs(value) >= 1e6 ? value.toExponential(1) : group === 'speed' ? value.toFixed(1) : String(value)
    return { value, label }
  })
  return { ticks, min: first * step, max: last * step }
}

function geometry(data: RecordPoint[], group: Group, span: TimeSpan, w: number, h: number) {
  const metrics = sets[group]
  const duration = lengths[span],
    start = (data.at(-1)?.time ?? 0) - duration
  const values = metrics.flatMap(m => data.map(row => valueOf(row, m)).filter(v => v !== null))
  if (!values.length) return null
  const axis = scale(values, group)
  const font = Math.max(11, Math.min(15, Math.round(9 + w / 120)))
  const inset = w < 450 ? 7 : 11
  const left = Math.ceil(font * 0.58 * Math.max(4, ...axis.ticks.map(t => t.label.length))) + inset
  const right = w - inset,
    top = Math.ceil(font * 0.64),
    bottom = h - Math.round(font * 1.8)
  const x = (t: number) => left + ((right - left) * (t - start)) / duration
  const y = (v: number) => bottom - ((bottom - top) * (v - axis.min)) / (axis.max - axis.min)
  const lines = metrics.map(m => split(data, m, x, y, Math.max(duration / 100, 65_000)))
  const intervals = span === '7d' ? 7 : 6
  const narrow = (right - left) / intervals < font * 3.8
  const times = Array.from({ length: intervals + 1 }, (_, i) => {
    const epoch = start + (i * duration) / intervals
    return { x: x(epoch), label: span === '7d' ? dateLabel(epoch) : time(epoch) }
  }).filter((_, i) => !narrow || i === intervals || (i % 2 === 0 && i < intervals - 1))
  return { left, right, top, bottom, inset, x, y, times, lines, ticks: axis.ticks, font }
}

function reading(value: number | null, metric: Metric) {
  if (value === null) return '—'
  if (Math.abs(value) >= 1e7) return value.toExponential(2)
  if (value && Math.abs(value) < 0.1) return String(Number(value.toPrecision(2)))
  return value.toFixed(metric === 'playerCount' ? 0 : 1)
}

function Tooltip({
  point,
  span,
  group,
  width,
  layout
}: {
  point: RecordPoint
  span: TimeSpan
  group: Group
  width: number
  layout: NonNullable<ReturnType<typeof geometry>>
}) {
  const { font, x, y, top, bottom } = layout
  const lines = sets[group].map(m => {
    const value = valueOf(point, m)
    return { ...types[m], value, text: reading(value, m) }
  })
  const timeLabel = (span === '7d' || span === '24h' ? dateLabel(point.time) + ' ' : '') + time(point.time)
  const sharedUnit = group === 'network' ? lines[0].unit : ''
  const columns = Math.max(
    ...lines.map(row => {
      const name = row.label.length * (/^[A-Z]+$/.test(row.label) ? 0.66 : 1)
      return name + 0.65 * (row.text.length + (sharedUnit ? 0 : row.unit.length))
    })
  )
  const minimum = sharedUnit && timeLabel.length > 5 ? 10 : 8.3
  const size = Math.min(width, Math.ceil(font * Math.max(minimum, 3.5 + columns)))
  const gap = font,
    anchor = x(point.time)
  const left =
    anchor + gap + size <= width
      ? anchor + gap
      : Math.min(width - size, Math.max(layout.left + 1, anchor - size - gap))
  const high = lines.some(row => row.value !== null && y(row.value) < top + (bottom - top) * 0.45)
  return (
    <div
      className="tooltip"
      style={{ left, width: size, ...(high ? { bottom: font * 2.25 } : { top: top + font * 0.64 }) }}
      role="status"
    >
      <time dateTime={new Date(point.time).toISOString()}>
        {timeLabel}
        {sharedUnit && <small>{sharedUnit}</small>}
      </time>
      {lines.map(row => (
        <div key={row.label}>
          <i style={{ color: row.color }} />
          <span>{row.label}</span>
          <b>
            {row.text}
            {!sharedUnit && row.unit && row.value !== null ? ' ' + row.unit : ''}
          </b>
        </div>
      ))}
    </div>
  )
}

export function Plot({ data, span, group }: { data: RecordPoint[]; span: TimeSpan; group: Group }) {
  const [{ w, h }, setSize] = useState({ w: 580, h: 210 })
  const [cursor, setCursor] = useState<number>()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect
      if (width && height) setSize({ w: Math.round(width), h: Math.round(height) })
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])

  const metrics = sets[group]
  const chart = useMemo(() => geometry(data, group, span, w, h), [data, group, span, w, h])
  const pos = cursor === undefined ? null : data[Math.min(cursor, data.length - 1)]
  const point = (event: PointerEvent<HTMLDivElement>) => {
    if (!chart) return
    const rect = event.currentTarget.getBoundingClientRect()
    const mx = ((event.clientX - rect.left) * w) / rect.width
    let best = 0
    for (let i = 1; i < data.length; i++) {
      if (Math.abs(chart.x(data[i].time) - mx) < Math.abs(chart.x(data[best].time) - mx)) best = i
    }
    setCursor(best)
  }
  return (
    <div
      className="plot"
      ref={ref}
      tabIndex={0}
      role="group"
      aria-label="趋势图，使用左右方向键查看采样值"
      style={{ fontSize: chart?.font }}
      onPointerMove={point}
      onPointerDown={e => {
        if (e.pointerType === 'touch') e.currentTarget.focus({ preventScroll: true })
        point(e)
      }}
      onPointerLeave={e => {
        if (e.pointerType !== 'touch') setCursor(undefined)
      }}
      onPointerCancel={() => setCursor(undefined)}
      onKeyDown={e => {
        if (e.key === 'Escape') setCursor(undefined)
        if (!chart) return
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          setCursor(e.key === 'Home' ? 0 : data.length - 1)
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          const delta = e.key === 'ArrowLeft' ? -1 : 1
          setCursor(i => Math.max(0, Math.min(data.length - 1, (i ?? data.length - 1) + delta)))
        }
      }}
      onBlur={() => setCursor(undefined)}
    >
      {!chart ? (
        <Empty>此时段暂无可用采样</Empty>
      ) : (
        <>
          <svg
            viewBox={'0 0 ' + w + ' ' + h}
            width={w}
            height={h}
            role="img"
            aria-label={periods[span] + metrics.map(m => types[m].label).join(' 和 ') + ' 趋势'}
          >
            {chart.ticks.map(({ value, label }, index) => (
              <g key={label}>
                <text
                  x={chart.left - chart.inset}
                  y={chart.y(value)}
                  textAnchor="end"
                  dominantBaseline="central"
                >
                  {label}
                </text>
                <line
                  className={index === 0 ? 'chart-axis' : 'chart-grid'}
                  x1={chart.left}
                  x2={chart.right}
                  y1={chart.y(value)}
                  y2={chart.y(value)}
                />
              </g>
            ))}
            {chart.times.map(({ x, label }, index) => {
              const first = index === 0,
                last = index === chart.times.length - 1
              return (
                <g key={index}>
                  <text
                    x={first ? x - 4 : last ? x + 5 : x}
                    y={h - 4}
                    textAnchor={first ? 'start' : last ? 'end' : 'middle'}
                  >
                    {label}
                  </text>
                  <line
                    className={first ? 'chart-axis' : 'chart-grid'}
                    x1={x}
                    x2={x}
                    y1={chart.top}
                    y2={chart.bottom}
                  />
                </g>
              )
            })}
            {metrics.map((m, i) => (
              <Paths
                key={m}
                sections={chart.lines[i]}
                color={types[m].color}
                bottom={chart.bottom}
                sample={sampledAt(data, m)}
              />
            ))}
            {pos && (
              <g className="chart-guide" transform={'translate(' + chart.x(pos.time) + ',0)'}>
                <line x1="0" x2="0" y1={chart.top} y2={chart.bottom} />
                <path d={'M-4 ' + chart.top + 'h8l-4 5z M-4 ' + chart.bottom + 'h8l-4 -5z'} />
                {metrics.toReversed().map(m => {
                  const value = valueOf(pos, m)
                  return value === null ? null : (
                    <circle key={m} cy={chart.y(value)} r={chart.font * 0.32} fill={types[m].color} />
                  )
                })}
              </g>
            )}
          </svg>
          {pos && <Tooltip point={pos} span={span} group={group} width={w} layout={chart} />}
        </>
      )}
    </div>
  )
}

export function Trend({
  data,
  span,
  setSpan,
  group = 'speed',
  setGroup,
  hint
}: {
  data: RecordPoint[]
  span: TimeSpan
  setSpan: (s: TimeSpan) => void
  group?: Group
  setGroup?: (value: Group) => void
  hint?: string
}) {
  const unit = types[sets[group][0]].unit
  return (
    <Panel className="trend">
      <div className={setGroup ? 'panel-head switchable' : 'panel-head'}>
        <h2>运行趋势</h2>
        <div className="legend">
          {sets[group].map(m => (
            <span key={m}>
              <i style={{ color: types[m].color }} />
              {types[m].label}
            </span>
          ))}
          {unit && <small>{unit}</small>}
        </div>
        {setGroup && (
          <Select
            className="metric-choice"
            label="趋势指标"
            value={group}
            onChange={e => setGroup(e.target.value as Group)}
          >
            {Object.entries(groups).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        )}
        <Select label="趋势时间范围" value={span} onChange={e => setSpan(e.target.value as TimeSpan)}>
          {Object.entries(periods).map(([v, t]) => (
            <option value={v} key={v}>
              {t}
            </option>
          ))}
        </Select>
      </div>
      {hint && <p className="chart-hint">{hint}</p>}
      <Plot key={group + span} data={data} span={span} group={group} />
    </Panel>
  )
}
