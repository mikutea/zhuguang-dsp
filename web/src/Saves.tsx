import { useRef, useState } from 'react'
import {
  Archive,
  CalendarDays,
  Cloud,
  CloudUpload,
  Download,
  Ellipsis,
  FileStack,
  FlaskConical,
  RotateCcw,
  ShieldCheck,
  User
} from 'lucide-react'
import type { Backup, BackupReason, Save, StorageInfo } from '../../shared/contracts.js'
import { useData } from './data.js'
import { bytes, download, reason, stamp } from './format.js'
import {
  Banner,
  Button,
  Copy,
  Empty,
  Facts,
  Fault,
  Filter,
  IconButton,
  Loading,
  Pager,
  Panel,
  Select,
  Sheet,
  Status,
  Tabs,
  useRail,
  type PageProps
} from './ui.js'
import { RetentionSummary } from './Retention.js'
import './saves-review.css'

const tabs = { copies: '备份记录', saves: '游戏存档' }
const checks = { all: '全部', verified: '已校验', unchecked: '待校验', invalid: '异常' }
type Check = keyof typeof checks

function CheckFilter({
  items,
  value,
  change
}: {
  items: Backup[]
  value: Check
  change: (value: Check) => void
}) {
  const rail = useRail<HTMLDivElement>(value)
  const counts = { all: items.length, verified: 0, unchecked: 0, invalid: 0 }
  for (const backup of items) counts[backup.status]++
  return (
    <div className="backup-checks">
      <div className="segments" role="group" aria-label="备份校验状态" ref={rail}>
        {(Object.keys(checks) as Check[]).map(key => (
          <button key={key} type="button" aria-pressed={key === value} onClick={() => change(key)}>
            {checks[key]} <span>{counts[key]}</span>
          </button>
        ))}
      </div>
      {counts.unchecked > 0 && (
        <p className="small secondary">
          面板服务重启或备份文件变动后，备份可能变为“待校验”。这不代表文件已损坏。
        </p>
      )}
    </div>
  )
}

function backupLabel(backup: Backup) {
  return [backup.saveName || backup.id, reason[backup.reason], stamp(backup.createdAt, true)].join(' · ')
}

function DownloadButton({ backup }: { backup: Backup }) {
  return (
    <a
      className="icon-button"
      title="下载备份"
      aria-label={'下载备份 ' + backup.saveName}
      aria-description={backupLabel(backup)}
      href={download('backups/' + encodeURIComponent(backup.id) + '/download')}
      download
    >
      <Download />
    </a>
  )
}

function fileTypes(files: string[]) {
  return ['.dsv', '.server', '.moddsv'].filter(ext => files.some(name => name.toLowerCase().endsWith(ext)))
}

function Details({
  backup,
  target,
  rehearsing,
  run,
  busy,
  close
}: {
  backup: Backup
  target?: Save
  rehearsing: boolean
  run: PageProps['run']
  busy: boolean
  close: () => void
}) {
  const last = backup.rehearsal
  const incoming = fileTypes(backup.members.map(m => m.fileName))
  const existing = fileTypes(target?.members ?? [])
  const conflict =
    target && target.status !== 'complete'
      ? '恢复目标不可用。' + (target.issue ?? '请检查目标文件组。')
      : existing.includes('.moddsv') && !incoming.includes('.moddsv')
        ? '目标存档含有 .moddsv，所选备份缺少该文件。请改选包含 .moddsv 的备份。'
        : ''
  const invalid = backup.status === 'invalid'
  const added = target && !existing.includes('.moddsv') && incoming.includes('.moddsv')
  return (
    <Sheet
      title="备份详情"
      close={close}
      footer={
        <>
          <Button
            icon={ShieldCheck}
            disabled={busy}
            onClick={() => {
              close()
              run({ type: 'verify', id: backup.id })
            }}
          >
            重新校验
          </Button>
          <Button
            icon={RotateCcw}
            tone="accent"
            disabled={busy || invalid || !!conflict}
            onClick={() => {
              close()
              run(
                { type: 'restore', id: backup.id },
                backupLabel(backup) + ' → ' + (target?.name ?? '服务器保存目标')
              )
            }}
          >
            恢复备份
          </Button>
        </>
      }
    >
      {invalid ? (
        <Banner kind="error">{backup.issue ?? '备份异常，请重新校验。'}</Banner>
      ) : (
        conflict && <Banner kind="warn">{conflict}</Banner>
      )}
      <section className="restore-check" aria-label="恢复演练">
        <div className="restore-check-top">
          <h3>
            <FlaskConical />
            恢复演练
          </h3>
          <Button
            tone="soft"
            disabled={busy || invalid}
            onClick={() => run({ type: 'rehearse', id: backup.id })}
          >
            {rehearsing ? '演练中…' : last ? '重新演练' : '开始演练'}
          </Button>
        </div>
        <p className="small secondary">
          在临时目录还原并回读文件，不停服、不替换存档。演练不验证游戏能否载入。
        </p>
        <div role="status" className="rehearsal-status">
          {rehearsing ? (
            '正在重建和核对临时副本…'
          ) : last ? (
            <>
              <Status
                good={last.passed && last.matches}
                text={last.passed ? (last.matches ? '文件还原通过' : '请重新演练') : '上次演练未通过'}
              />
              <time dateTime={last.at}>{stamp(last.at, true)}</time>
              <span>
                {last.passed ? last.files + ' 个文件 · ' + bytes(last.bytes) + ' · ' : ''}
                {(last.elapsedMs / 1000).toFixed(2)} 秒
              </span>
              {last.passed && !last.matches && <span>副本变化或校验异常，请重新演练。</span>}
              {!last.passed && <span>{last.issue ?? '请在活动记录中查看原因。'}</span>}
            </>
          ) : invalid ? (
            '请先处理校验异常。'
          ) : (
            '尚无演练记录'
          )}
        </div>
      </section>
      <Facts
        rows={[
          [
            '备份存档',
            <>
              {backup.saveName || '未知'}
              <div className="small secondary">{incoming.join(' · ')}</div>
            </>
          ],
          [
            '恢复目标',
            target ? (
              <>
                {target.name}
                <div className="small secondary">{existing.join(' · ')}</div>
              </>
            ) : (
              '保存目标暂无文件'
            )
          ],
          ['来源', reason[backup.reason]],
          ['创建时间', stamp(backup.createdAt, true)],
          ['总大小', bytes(backup.bytes)],
          ['备份编号', <code>{backup.id}</code>]
        ]}
      />
      {!invalid && !conflict && (
        <Banner>
          {added && '恢复将新增 ' + target.name + '.moddsv。'}
          {backup.status === 'unchecked'
            ? '备份待校验。下载和恢复前，服务器会重新校验文件。恢复前还会核对目标存档。'
            : '恢复前，服务器会重新校验备份并核对目标存档。'}
        </Banner>
      )}
      {backup.members.length > 0 && <h3>文件与 SHA-256</h3>}
      {backup.members.map(m => (
        <div className="file-member" key={m.fileName}>
          <div className="between">
            <strong>{m.fileName}</strong>
            <span className="secondary">{bytes(m.bytes)}</span>
          </div>
          <div className="hash">
            <code>{m.sha256}</code>
            <Copy text={m.sha256} label="复制校验值" />
          </div>
        </div>
      ))}
    </Sheet>
  )
}
export default function Saves({
  data,
  busy,
  run,
  revision,
  upload,
  notify
}: PageProps & { upload: (file: File) => void }) {
  const [tab, setTab] = useState<keyof typeof tabs>('copies')
  const [q, setQ] = useState(''),
    [kind, setKind] = useState(''),
    [check, setCheck] = useState<Check>('all'),
    [page, setPage] = useState(0)
  const [chosenId, setChosenId] = useState<string>()
  const [importing, setImporting] = useState(false)
  const [file, setFile] = useState<File>()
  const input = useRef<HTMLInputElement>(null)
  const result = useData<StorageInfo>('storage', revision)
  const filter = q.trim().toLowerCase()
  const backups = result.data?.backups ?? []
  const chosen = backups.find(b => b.id === chosenId)
  const matching = backups.filter(
    b => (!kind || b.reason === kind) && (b.saveName + ' ' + b.id).toLowerCase().includes(filter)
  )
  const list = check === 'all' ? matching : matching.filter(b => b.status === check)
  const files = result.data?.saves.filter(f => f.name.toLowerCase().includes(filter)) ?? []
  const total = tab === 'copies' ? list.length : files.length
  const current = Math.max(0, Math.min(page, Math.ceil(total / 10) - 1))
  const range = [current * 10, current * 10 + 10] as const
  const { lastBackupSkippedAt, nextBackup } = data
  const nextCheck = nextBackup ? stamp(nextBackup) : data.settings.value.backupMinutes ? '待安排' : '未开启'
  const canBack = data.host.state === 'stopped' || data.host.capabilities.save
  function switchTab(next: keyof typeof tabs) {
    setTab(next)
    setQ('')
    setKind('')
    setCheck('all')
    setPage(0)
  }
  return (
    <Panel>
      <Tabs choices={tabs} value={tab} change={switchTab}>
        <Button
          icon={CloudUpload}
          onClick={() => {
            setFile(undefined)
            setImporting(true)
          }}
          disabled={busy}
        >
          上传备份
        </Button>
        <Button
          tone="accent"
          icon={Cloud}
          onClick={() => run({ type: 'backup' })}
          disabled={busy || !canBack}
        >
          立即备份
        </Button>
      </Tabs>
      {tab === 'copies' && result.data && !result.error && (
        <RetentionSummary
          inventory={result.data}
          enabled={data.settings.value.backupMinutes > 0}
          open={setChosenId}
          filter={key => {
            setKind(key)
            setQ('')
            setCheck('all')
            setPage(0)
          }}
        />
      )}
      <div className="filters">
        <Filter
          placeholder="搜索存档名称"
          text={q}
          change={v => {
            setPage(0)
            setQ(v)
          }}
        />
        {tab === 'copies' && (
          <Select
            label="备份类型"
            value={kind}
            onChange={e => {
              setKind(e.target.value)
              setPage(0)
            }}
          >
            <option value="">全部类型</option>
            {(Object.keys(reason) as BackupReason[])
              .filter(v => v !== 'unknown' || backups.some(b => b.reason === v))
              .map(v => (
                <option key={v} value={v}>
                  {reason[v]}
                </option>
              ))}
          </Select>
        )}
      </div>
      {tab === 'copies' && backups.length > 0 && (
        <CheckFilter
          items={matching}
          value={check}
          change={value => {
            setCheck(value)
            setPage(0)
          }}
        />
      )}
      {tab === 'copies' && lastBackupSkippedAt && (
        <Banner>
          <div className="row">
            <strong>已跳过定时备份</strong>
            <time dateTime={lastBackupSkippedAt}>{stamp(lastBackupSkippedAt, true)}</time>
          </div>
          检查时无人在线，未发现存档变化。
        </Banner>
      )}
      {result.error ? (
        <Fault error={result.error} retry={result.refetch} />
      ) : !result.data ? (
        <Loading />
      ) : total === 0 ? (
        <Empty>
          {q || kind || check !== 'all'
            ? '没有匹配的记录'
            : tab === 'saves'
              ? '未找到游戏存档'
              : '还没有备份，可立即备份或上传 ZIP'}
        </Empty>
      ) : tab === 'copies' ? (
        <table className="records">
          <thead>
            <tr>
              <th>存档名称</th>
              <th>来源</th>
              <th>创建时间</th>
              <th>大小</th>
              <th>完整性</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {list.slice(...range).map(b => (
              <tr key={b.id}>
                <td>
                  <button
                    onClick={() => setChosenId(b.id)}
                    className="item-name"
                    aria-description={backupLabel(b)}
                  >
                    <Archive />
                    {b.saveName || '无法识别的备份'}
                  </button>
                </td>
                <td data-label="来源">
                  <span className="chip">
                    {b.reason === 'scheduled' ? <CalendarDays /> : <User />}
                    {reason[b.reason]}
                  </span>
                </td>
                <td data-label="创建时间">{stamp(b.createdAt, true)}</td>
                <td data-label="大小">{bytes(b.bytes)}</td>
                <td data-label="完整性">
                  <Status
                    good={b.status === 'verified'}
                    muted={b.status === 'unchecked'}
                    text={checks[b.status]}
                  />
                  {b.rehearsal && (
                    <span className="drill-caption" title={stamp(b.rehearsal.at, true)}>
                      {!b.rehearsal.passed ? '演练未通过' : b.rehearsal.matches ? '已演练' : '需重演'}
                    </span>
                  )}
                </td>
                <td className="actions">
                  <div className="row right">
                    {b.status !== 'invalid' && <DownloadButton backup={b} />}
                    <IconButton
                      icon={Ellipsis}
                      label="备份详情与恢复"
                      aria-description={backupLabel(b)}
                      title={'备份详情与恢复 · ' + backupLabel(b)}
                      onClick={() => setChosenId(b.id)}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table className="records">
          <thead>
            <tr>
              <th>存档名称</th>
              <th>配套文件</th>
              <th>修改时间</th>
              <th>大小</th>
              <th>文件组</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {files.slice(...range).map(f => (
              <tr key={f.name}>
                <td>
                  <div className="item-name">
                    <FileStack />
                    {f.name}
                    {f.current && <span className="chip">保存目标</span>}
                  </div>
                </td>
                <td data-label="配套文件">
                  <div>
                    {f.members.map(m => (
                      <div key={m} className="small">
                        {m}
                      </div>
                    ))}
                  </div>
                </td>
                <td data-label="修改时间">{stamp(f.modifiedAt, true)}</td>
                <td data-label="大小">{bytes(f.bytes)}</td>
                <td data-label="文件组">
                  <Status good={f.status === 'complete'} text={f.issue ?? '完整'} />
                </td>
                <td className="actions">
                  <Button
                    disabled={busy || f.status !== 'complete' || (f.current && !canBack)}
                    onClick={() => run({ type: 'backup', name: f.name })}
                  >
                    备份
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager page={current} total={total} change={setPage} />
      <div className="panel-foot secondary small">
        <span>上次备份 {stamp(data.lastBackup, true)}</span>
        <span>下次检查 {nextCheck}</span>
      </div>
      {chosen && (
        <Details
          backup={chosen}
          target={result.data?.saves.find(save => save.current)}
          rehearsing={data.pending.some(j => j.action === 'rehearse')}
          close={() => setChosenId(undefined)}
          busy={busy}
          run={run}
        />
      )}
      {importing && (
        <Sheet
          title="上传备份"
          close={() => setImporting(false)}
          footer={
            <>
              <Button onClick={() => setImporting(false)}>取消</Button>
              <Button
                tone="accent"
                icon={CloudUpload}
                disabled={!file || busy}
                onClick={() => {
                  if (file) {
                    setImporting(false)
                    switchTab('copies')
                    upload(file)
                  }
                }}
              >
                上传并校验
              </Button>
            </>
          }
        >
          <p>
            选择面板导出的 ZIP，或将同名 .dsv、.server 和已有的 .moddsv 放在 ZIP 根目录。压缩包最大 17
            GiB，解压后总计不超过 16 GiB。
          </p>
          <button className="dropzone" type="button" onClick={() => input.current?.click()}>
            <CloudUpload />
            {file ? file.name + ' · ' + bytes(file.size) : '选择 ZIP 文件'}
          </button>
          <input
            hidden
            ref={input}
            type="file"
            accept=".zip"
            onChange={e => {
              const item = e.target.files?.[0]
              if (
                item &&
                (!item.name.toLowerCase().endsWith('.zip') || item.size <= 0 || item.size > 17 * 1024 ** 3)
              ) {
                setFile(undefined)
                notify('请选择大小符合要求的非空 ZIP 文件。', true)
              } else setFile(item)
            }}
          />
          <Banner>
            导入只会新增备份。
            {data.host.source === 'demo'
              ? '演示环境请只使用示例存档，无法恢复真实游戏文件。'
              : '要替换当前进度，请在校验后另行选择恢复。'}
          </Banner>
        </Sheet>
      )}
    </Panel>
  )
}
