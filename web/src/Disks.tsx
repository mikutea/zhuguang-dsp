import { useState } from 'react'
import { ChevronRight, DatabaseBackup, HardDrive, History } from 'lucide-react'
import { diskTitle, type DiskStatus, type Snapshot } from '../../shared/contracts.js'
import { bytes } from './format.js'
import { Button, Sheet, type PageProps } from './ui.js'
import './disks.css'

const direction = (n: number | null) =>
  n === null ? '待采样' : n === 0 ? '持平' : (n < 0 ? '减少 ' : '增加 ') + bytes(Math.abs(n))

function outlook(disk: DiskStatus) {
  if (disk.freeBytes === null) return '余量未知'
  if (disk.daysLeft === 0) return '空间已用尽'
  if (disk.daysLeft === null) return disk.measuredDays < 3 ? '积累满 3 天后估算' : '暂无持续下降趋势'
  if (disk.daysLeft > 365) return '预计可用超过 1 年'
  return disk.daysLeft === 1 ? '预计 1 天内用满' : '预计约 ' + disk.daysLeft + ' 天用满'
}

function trace(series: DiskStatus['week']) {
  const values = series.filter((n): n is number => n !== null)
  if (values.length < 2) return <span className="disk-wait">积累趋势数据中</span>
  const low = Math.min(...values)
  const high = Math.max(...values)
  const line: string[] = []
  const dots: { x: number; y: number }[] = []
  series.forEach((v, i) => {
    if (v === null) return
    const x = 2 + (i * 316) / (series.length - 1)
    const y = high === low ? 31 : 52 - ((v - low) / (high - low)) * 42
    dots.push({ x, y })
    line.push((series[i - 1] == null ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1))
  })
  return (
    <svg className="disk-trace" aria-hidden="true" viewBox="0 0 320 62" preserveAspectRatio="none">
      <path d="M0 10H320M0 31H320M0 52H320" stroke="currentColor" strokeDasharray="2 4" opacity=".25" />
      <path
        d={line.join(' ')}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
      />
      {dots.map(({ x, y }, i) => (
        <circle key={i} cx={x} cy={y} r={i === dots.length - 1 ? 2.6 : 1.1} fill="currentColor" />
      ))}
    </svg>
  )
}

function state(v: DiskStatus, threshold: number) {
  return v.freeBytes === null ? 'unknown' : v.freeBytes < threshold * 1024 ** 3 ? 'low' : 'normal'
}
function usage(v: DiskStatus) {
  return v.totalBytes && v.freeBytes !== null
    ? Math.max(0, Math.min(100, (1 - v.freeBytes / v.totalBytes) * 100))
    : null
}

export function DiskDetails({ data, go }: Pick<PageProps, 'data' | 'go'>) {
  const limit = data.settings.value.lowDiskGB
  return (
    <div className="disk-details">
      <div className="disk-head">
        <h3>
          <HardDrive aria-hidden />
          磁盘空间
        </h3>
        <span>各盘可用空间低于 {limit} GiB 时提醒</span>
      </div>
      <div className="disk-readings">
        {data.volumes?.map(disk => {
          const used = usage(disk)
          const kind = state(disk, limit)
          return (
            <section key={disk.roles.join('-')} data-level={kind}>
              <div className="disk-row">
                <h4>{diskTitle(disk.roles)}</h4>
                <span>
                  {used === null ? '读取失败' : kind === 'low' ? '空间不足' : '已用 ' + used.toFixed(1) + '%'}
                </span>
              </div>
              <p className="disk-amount">
                <strong>{disk.freeBytes === null ? '余量未知' : bytes(disk.freeBytes, 2)}</strong>
                {disk.totalBytes !== null && <span>可用 / 共 {bytes(disk.totalBytes, 2)}</span>}
              </p>
              {used !== null && (
                <span className="disk-meter">
                  <i style={{ width: used + '%' }} />
                </span>
              )}
              <div className="disk-row disk-trend-label">
                <span>近 7 天可用空间</span>
                <span>{outlook(disk)}</span>
              </div>
              {trace(disk.week)}
              <div className="disk-row disk-change">
                <span>24 小时　{direction(disk.change24h)}</span>
                <span>7 天　{direction(disk.change7d)}</span>
              </div>
            </section>
          )
        })}
      </div>
      <div className="disk-head disk-foot">
        <span>
          {data.volumes?.some(v => v.roles.includes('save') && v.roles.includes('backup')) &&
            '存档和备份共用同一磁盘。'}
          每小时记录一次，按最近 3 至 7 天每日净增量的中位数估算。记录不足或用量未持续增长时不做预测。
        </span>
        <Button icon={DatabaseBackup} tone="soft" onClick={() => go('saves')}>
          备份明细
        </Button>
      </div>
    </div>
  )
}

export function DiskBar({ data, go }: { data: Snapshot; go: PageProps['go'] }) {
  const [open, setOpen] = useState(false)
  if (!data.volumes?.length) return null
  return (
    <>
      <button
        className="disk-bar"
        type="button"
        aria-label={
          '查看磁盘用量趋势，' +
          data.volumes
            .map(v => diskTitle(v.roles) + (v.freeBytes === null ? '未知' : '剩余' + bytes(v.freeBytes, 2)))
            .join('，')
        }
        title="查看各盘余量与七天趋势"
        onClick={() => setOpen(true)}
      >
        <span className="disk-tag">
          <HardDrive aria-hidden />
          可用空间
        </span>
        <span className="disk-items">
          {data.volumes.map(v => {
            const percent = usage(v)
            return (
              <span key={v.roles.join('-')} data-level={state(v, data.settings.value.lowDiskGB)}>
                <span>{diskTitle(v.roles)}</span>
                <strong>{v.freeBytes === null ? '未知' : bytes(v.freeBytes, 2)}</strong>
                {percent !== null && (
                  <span className="disk-meter">
                    <i style={{ width: percent + '%' }} />
                  </span>
                )}
              </span>
            )
          })}
        </span>
        <span className="disk-detail-link">
          <History aria-hidden />
          <span>用量趋势</span>
          <ChevronRight aria-hidden />
        </span>
      </button>
      {open && (
        <Sheet title="磁盘与备份" wide close={() => setOpen(false)}>
          <DiskDetails
            data={data}
            go={page => {
              setOpen(false)
              go(page)
            }}
          />
        </Sheet>
      )}
    </>
  )
}
