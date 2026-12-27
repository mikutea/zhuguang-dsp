import { useEffect, useState } from 'react'
import { ArrowRight, RotateCcw, Save } from 'lucide-react'
import type { Revision, Settings } from '../../shared/contracts.js'
import { useData } from './data.js'
import { stamp } from './format.js'
import { Banner, Button, Empty, Fault, Loading, Panel, Sheet, Tabs, type PageProps } from './ui.js'
import Notifications from './Notifications.js'
import Security from './Security.js'
const tabs = { options: '面板与策略', security: '账号安全', alerts: '异常通知', history: '设置历史' }
function settingsTab() {
  if (location.hash === '#/settings/security') return 'security'
  if (location.hash === '#/settings/alerts') return 'alerts'
  return 'options'
}
const labels: Record<keyof Settings, string> = {
  name: '服务器名称',
  address: '游戏连接地址（不改变启动器绑定）',
  seed: '星团种子',
  backupMinutes: '定时备份间隔',
  keep: '保留定时备份',
  lowDiskGB: '磁盘空间告警',
  lowUps: '逻辑帧率告警',
  restart: '故障自动恢复'
}
function display(k: keyof Settings, v: string | number | boolean) {
  if (k === 'restart') return v ? '开启' : '关闭'
  if (k === 'backupMinutes' && !v) return '关闭'
  const units: Partial<Record<keyof Settings, string>> = {
    backupMinutes: ' 分钟',
    keep: ' 份',
    lowDiskGB: ' GiB',
    lowUps: ' UPS'
  }
  return (v || '未填写') + (units[k] ?? '')
}
const numeric: {
  k: keyof Pick<Settings, 'backupMinutes' | 'keep' | 'lowDiskGB' | 'lowUps'>
  min: number
  max: number
  note: string
}[] = [
  {
    k: 'backupMinutes',
    min: 0,
    max: 10080,
    note: '5 至 10080 分钟，填 0 关闭。游戏就绪时按设定间隔检查。确认无人在线、无玩家进出且存档未变时，跳过本次定时备份。手动备份和停服保护不受影响。'
  },
  { k: 'keep', min: 1, max: 500, note: '份，1 至 500。只清理本面板生成的定时副本，保留手动和保护备份。' },
  {
    k: 'lowDiskGB',
    min: 1,
    max: 10240,
    note: '系统盘、存档盘和备份盘分别预警，共用此阈值（GiB）。同盘只提醒一次。'
  },
  { k: 'lowUps', min: 1, max: 240, note: '有实际测量且持续 1 分钟低于此值时提醒，单位 UPS。' }
]
function Diff({ current, next }: { current: Settings; next: Settings }) {
  return (
    <div className="diff">
      {(Object.keys(labels) as (keyof Settings)[])
        .filter(k => current[k] !== next[k])
        .map(k => (
          <div key={k}>
            <strong>{labels[k]}</strong>
            <span>{display(k, current[k])}</span>
            <ArrowRight />
            <span>{display(k, next[k])}</span>
          </div>
        ))}
    </div>
  )
}
function Form({ data, run, busy }: PageProps) {
  const [base] = useState(data.settings)
  const [draft, set] = useState(base.value)
  const [dialog, open] = useState(false)
  const [pending, setPending] = useState(false)
  const changed = JSON.stringify(draft) !== JSON.stringify(base.value)
  const intervalError = draft.backupMinutes > 0 && draft.backupMinutes < 5
  const stale = base.id !== data.settings.id
  if (stale)
    return (
      <Banner kind="warn">
        设置已更新，请重新载入以查看最新版本。{' '}
        <button className="text-link" onClick={() => location.reload()}>
          重新载入
        </button>
      </Banner>
    )
  return (
    <form
      className="preferences"
      onSubmit={e => {
        e.preventDefault()
        if (!intervalError && changed) open(true)
      }}
    >
      <h3>服务器资料</h3>
      <p className="secondary small">
        用于面板显示和生成邀请说明。不会改变正在运行的星团、端口、域名解析或房间密码。
      </p>
      {(['name', 'address', 'seed'] as const).map(k => (
        <label className="form-row" key={k}>
          <strong>{labels[k]}</strong>
          <input
            value={draft[k]}
            required={k !== 'seed'}
            pattern={k === 'seed' ? '[0-9]{8}' : undefined}
            placeholder={k === 'seed' ? '8 位数字，可留空' : undefined}
            maxLength={k === 'address' ? 160 : k === 'seed' ? 8 : 36}
            onChange={e => set({ ...draft, [k]: e.target.value })}
          />
        </label>
      ))}
      <h3>备份与告警</h3>
      {numeric.map(({ k, min, max, note }) => (
        <label className="form-row" key={k}>
          <span>
            <strong>{labels[k]}</strong>
            <span className="caption">{note}</span>
          </span>
          <input
            required
            type="number"
            min={min}
            max={max}
            step="1"
            value={Number.isNaN(draft[k]) ? '' : draft[k]}
            onChange={e => set({ ...draft, [k]: e.target.valueAsNumber })}
          />
        </label>
      ))}
      {intervalError && <Banner kind="warn">备份最短间隔为 5 分钟。关闭请填 0。</Banner>}
      <label className="form-row">
        <span>
          <strong>故障自动恢复</strong>
          <span className="caption">
            仅在意外停服且启动任务可用时尝试，30 分钟最多重试 3 次。手动停服后保持停止。
          </span>
        </span>
        <input
          className="switch"
          type="checkbox"
          role="switch"
          checked={draft.restart}
          onChange={e => set({ ...draft, restart: e.target.checked })}
        />
      </label>
      <div className="row right">
        <Button disabled={!changed || busy} onClick={() => set(base.value)}>
          撤销编辑
        </Button>
        <Button
          icon={Save}
          tone="accent"
          type="submit"
          disabled={!changed || busy || intervalError || pending}
        >
          预览更改
        </Button>
      </div>
      {dialog && (
        <Sheet
          title="确认设置更改"
          close={() => open(false)}
          footer={
            <>
              <Button onClick={() => open(false)}>继续编辑</Button>
              <Button
                tone="accent"
                disabled={busy}
                onClick={() => {
                  open(false)
                  setPending(true)
                  run({ type: 'settings', base: base.id, value: draft })
                  setTimeout(() => setPending(false), 1200)
                }}
              >
                保存设置
              </Button>
            </>
          }
        >
          <Diff current={base.value} next={draft} />
          <p className="secondary">保存后生效。原有设置可从设置历史恢复。</p>
        </Sheet>
      )}
    </form>
  )
}
export default function Preferences(props: PageProps) {
  const [view, setView] = useState<keyof typeof tabs>(settingsTab)
  useEffect(() => {
    const sync = () => setView(settingsTab())
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  const selectTab = (tab: keyof typeof tabs) => {
    setView(tab)
    history.replaceState(
      null,
      '',
      tab === 'alerts' || tab === 'security' ? '#/settings/' + tab : '#/settings'
    )
  }
  const list = useData<Revision[]>(view === 'history' ? 'settings/history' : null, props.revision)
  const { settings } = props.data
  return (
    <Panel>
      <Tabs choices={tabs} value={view} change={selectTab} />
      {view === 'options' ? (
        <Form {...props} key={settings.id} />
      ) : view === 'security' ? (
        <Security />
      ) : view === 'alerts' ? (
        props.data.alerts ? (
          <Notifications {...props} />
        ) : (
          <Banner kind="warn">通知服务尚未就绪，请稍后刷新页面。</Banner>
        )
      ) : list.error ? (
        <Fault error={list.error} retry={list.refetch} />
      ) : !list.data ? (
        <Loading />
      ) : list.data.length <= 1 ? (
        <Empty>暂无先前的设置版本</Empty>
      ) : (
        <div className="line-list">
          {list.data
            .filter(item => item.id !== settings.id)
            .map(item => {
              const same = JSON.stringify(item.value) === JSON.stringify(settings.value)
              return (
                <div key={item.id}>
                  <div className="growing">
                    <strong>
                      第 {item.id} 版 · {item.value.name}
                    </strong>
                    <p className="secondary small">{stamp(item.at, true)}</p>
                    {same ? (
                      <p className="secondary small">与当前一致</p>
                    ) : (
                      <Diff current={settings.value} next={item.value} />
                    )}
                  </div>
                  {!same && (
                    <Button
                      icon={RotateCcw}
                      disabled={props.busy}
                      onClick={() =>
                        props.run(
                          { type: 'rollback', base: settings.id, revision: item.id },
                          '第 ' + item.id + ' 版 · ' + stamp(item.at, true)
                        )
                      }
                    >
                      恢复
                    </Button>
                  )}
                </div>
              )
            })}
        </div>
      )}
    </Panel>
  )
}
