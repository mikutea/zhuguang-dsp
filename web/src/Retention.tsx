import { ChevronDown, DatabaseBackup } from 'lucide-react'
import type { Backup, BackupReason, StorageInfo } from '../../shared/contracts.js'
import { bytes, reason, stamp } from './format.js'
import './retention.css'

const order: BackupReason[] = ['scheduled', 'manual', 'protection', 'imported', 'legacy', 'unknown']

export function RetentionSummary({
  inventory,
  enabled,
  open,
  filter
}: {
  inventory: StorageInfo
  enabled: boolean
  open: (id: string) => void
  filter: (kind: BackupReason) => void
}) {
  const { backups, retention } = inventory
  if (!retention) return <p className="small hint">暂时无法核实定时备份归属，请刷新后重试。</p>
  const { groups, limit, managed, candidates, unreadable } = retention
  const byType = (key: BackupReason) => groups.find(g => g.reason === key)
  const count = (key: BackupReason) => byType(key)?.count ?? 0
  const scheduled = count('scheduled')
  const other = backups.length - managed - count('manual') - count('protection')
  const set = new Map(backups.map((b): [string, Backup] => [b.id, b]))
  return (
    <details className="retention">
      <summary>
        <span className="retention-total">
          <DatabaseBackup aria-hidden />共 {backups.length} 份<span>{bytes(retention.bytes)}</span>
        </span>
        <span className="retention-count">
          <span>
            定时{' '}
            <strong>
              {managed} / {limit}
            </strong>
          </span>
          <span>
            手动 <strong>{count('manual')}</strong>
          </span>
          <span>
            保护 <strong>{count('protection')}</strong>
          </span>
          {other > 0 && (
            <span>
              其他 <strong>{other}</strong>
            </span>
          )}
        </span>
        <span className="retention-open">
          轮换明细
          <ChevronDown aria-hidden />
        </span>
      </summary>
      <div className="retention-body">
        <div className="retention-stats">
          {order.map(k => {
            const g = byType(k)
            return (
              g && (
                <button key={k} type="button" onClick={() => filter(k)} title={'筛选' + reason[k]}>
                  <span>{reason[k]}</span>
                  <strong>{g.count} 份</strong>
                  <span>{bytes(g.bytes)}</span>
                </button>
              )
            )
          })}
        </div>
        <p>
          上限只计算能核实归属的定时备份。已核实 {managed}{' '}
          份，手动、保护、导入和旧版备份均保留。容量按清单中的文件大小合计。
        </p>
        {scheduled > managed && (
          <p className="hint">另有 {scheduled - managed} 份标为定时，但未核实归属，不参与轮换。</p>
        )}
        {unreadable > 0 && <p className="hint">{unreadable} 份备份存在异常，实际占用可能与清单不同。</p>}
        {!enabled ? (
          <p>定时备份未开启，当前不会轮换。</p>
        ) : candidates.length ? (
          <>
            <p>
              下一次定时备份写入并校验成功后，预计轮换以下 {candidates.length}{' '}
              份。空服跳过时保留全部副本，执行时会再次核对。
            </p>
            <div className="retention-next">
              {candidates.map(id => {
                const b = set.get(id)
                return (
                  b && (
                    <button
                      key={id}
                      type="button"
                      className="text-link"
                      title="查看备份详情"
                      onClick={() => open(id)}
                    >
                      {stamp(b.createdAt, true)} · {b.saveName} · {bytes(b.bytes)}
                    </button>
                  )
                )
              })}
            </div>
          </>
        ) : (
          <p>还可新增 {Math.max(0, limit - managed)} 份定时备份，下一次写入后无需轮换。</p>
        )}
      </div>
    </details>
  )
}
