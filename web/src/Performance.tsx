import { useState } from 'react'
import { ArrowDownToLine, RefreshCw } from 'lucide-react'
import type { PerformanceReport, TimeSpan, Workload } from '../../shared/contracts.js'
import { useData } from './data.js'
import { bytes, decimal, download, stamp } from './format.js'
import { Banner, Button, Empty, Fault, Loading, Select } from './ui.js'

const labels: Record<Workload, string> = { idle: '无人在线', solo: '1 人在线', multi: '2 人及以上' }
const windows: Record<TimeSpan, string> = {
  '1h': '最近 1 小时',
  '6h': '最近 6 小时',
  '24h': '最近 24 小时',
  '7d': '最近 7 天'
}
function ratio(count: number, total: number) {
  return total ? ((100 * count) / total).toFixed(1) + '%' : '—'
}
export function Performance({ tick, demo }: { tick: number; demo: boolean }) {
  const [span, setSpan] = useState<TimeSpan>('1h')
  const {
    data: report,
    loading,
    error,
    refetch
  } = useData<PerformanceReport>('performance?span=' + span, Math.floor(tick / 6))
  const active = report?.groups.filter(r => r.kind !== 'idle') ?? []
  const tested = active.reduce((sum, row) => sum + row.measured, 0)
  const hit = active.reduce((sum, row) => sum + row.achieved, 0)
  return (
    <div className="stack performance">
      <div className="between">
        <h3>在线人数与性能</h3>
        <div className="row">
          <Select label="统计时段" value={span} onChange={e => setSpan(e.target.value as TimeSpan)}>
            {Object.entries(windows).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Button disabled={loading} icon={RefreshCw} onClick={refetch}>
            重新统计
          </Button>
          {!!report?.received && (
            <a
              className="button"
              href={download('performance/download?span=' + span + '&until=' + report.until)}
              download
            >
              <ArrowDownToLine />
              导出 CSV
            </a>
          )}
        </div>
      </div>
      {error ? (
        <Fault error={error} retry={refetch} />
      ) : !report ? (
        <Loading />
      ) : !report.received ? (
        <Empty>暂无完整采样，请在下一次采样后重新统计</Empty>
      ) : (
        <>
          <div className="readouts">
            <div>
              <span>有玩家时达到 60 UPS</span>
              <strong>{ratio(hit, tested)}</strong>
              <small>
                {hit} / {tested} 个有效读数
              </small>
            </div>
            <div>
              <span>时段采样覆盖率</span>
              <strong>{ratio(report.received, report.expected)}</strong>
              <small>
                {report.received} / {report.expected} 个时间段
              </small>
            </div>
            <div>
              <span>峰值在线人数</span>
              <strong>{report.peakPlayers ?? '—'}</strong>
              <small>状态或人数未知 {report.unknown} 次</small>
            </div>
          </div>
          <table className="records">
            <thead>
              <tr>
                <th>游戏负载</th>
                <th>有效 UPS / 采样</th>
                <th>UPS P5</th>
                <th>UPS 中位数</th>
                <th>CPU P95</th>
                <th>峰值内存</th>
              </tr>
            </thead>
            <tbody>
              {report.groups.map(g =>
                !g.observations ? (
                  <tr key={g.kind} className="no-sample">
                    <td>
                      <strong>{labels[g.kind]}</strong>
                    </td>
                    <td className="secondary" colSpan={5}>
                      暂无样本
                    </td>
                  </tr>
                ) : (
                  <tr key={g.kind}>
                    <td>
                      <strong>{labels[g.kind]}</strong>
                    </td>
                    <td data-label="有效 UPS / 采样">
                      {g.measured} / {g.observations}
                    </td>
                    <td data-label="UPS P5">{decimal(g.lowUps)}</td>
                    <td data-label="UPS 中位数">{decimal(g.medianUps)}</td>
                    <td data-label="CPU P95">{decimal(g.highCpu, '%')}</td>
                    <td data-label="峰值内存">{bytes(g.peakMemory)}</td>
                  </tr>
                )
              )}
            </tbody>
          </table>
          <div className="secondary small">
            统计区间 {stamp(new Date(report.from).toISOString(), true)} 至{' '}
            {stamp(new Date(report.until).toISOString(), true)}，其中停服 {report.stopped} 次采样。
          </div>
          {demo && <Banner>演示环境使用合成数据。较早的样本每 30 秒生成一次，不代表实际游戏性能。</Banner>}
          {!tested && <Banner kind="warn">此时段没有玩家在线时的有效 UPS，暂时无法判断负载表现。</Banner>}
          <details className="route">
            <summary>如何读这份统计</summary>
            <p>
              每 {report.intervalSeconds}{' '}
              秒取最后一次采样。手动刷新不会加重某个时段的权重。未采样、停服、人数未知或没有 UPS
              的读数不计入在线达标比例。空服可能自动暂停，单独列出。
            </p>
            <p>
              P5 是第 5 百分位，用来观察低帧情况。CPU P95 反映较高负载。读数取各指标有效样本，目标判断使用原始
              UPS，显示值保留一位小数。
            </p>
            <p>
              CSV 使用 UTC 时间，仅包含来源、时间、进程状态、人数和性能指标，不含玩家身份、游戏地址或日志。
            </p>
          </details>
        </>
      )}
    </div>
  )
}
