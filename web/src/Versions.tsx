import { useState } from 'react'
import {
  ArrowUpRight,
  ArrowUpToLine,
  CircleHelp,
  CloudDownload,
  HardDrive,
  Lock,
  RefreshCw,
  RotateCcw,
  Unlock
} from 'lucide-react'
import { version, type AddonSnapshot, type SteamSnapshot } from '../../shared/contracts.js'
import { useData } from './data.js'
import { stamp } from './format.js'
import { Banner, Button, Empty, Facts, Fault, Heading, Loading, Panel, Tabs, type PageProps } from './ui.js'
import { Offers } from './Mods.js'

const versions: Record<string, string> = {
  '0.9.27': '0.10.35.29659',
  '0.9.26': '0.10.35.29642',
  '0.9.25': '0.10.35.29642',
  '0.9.24': '0.10.35.29145',
  '0.9.23': '0.10.35.29088',
  '0.9.22': '0.10.34.28518'
}
const changeStates = {
  pending: '待修复',
  installed: '已安装',
  'rolled-back': '已回退',
  reverted: '已复原',
  failed: '未完成'
}
const tabs = { game: '游戏更新', packages: '组件与模组', history: '更新记录' }
export default function Versions({ data, revision, run, busy }: PageProps) {
  const [tab, setTab] = useState<keyof typeof tabs>('game')
  const addons = useData<AddonSnapshot>('addons', revision)
  const steam = useData<SteamSnapshot>('steam', revision)
  const current = steam.data
  const { game, nebula, bepinex, bridge } = data.host.versions
  const pair = nebula ? versions[nebula] : null
  const inventory = addons.data?.mods ?? []
  const find = (id: string) => inventory.find(m => m.id === id)
  const candidates = addons.data?.offers.filter(o => find(o.id) && find(o.id)?.version !== o.version) ?? []
  const versionsTable = [
    ['戴森球计划', game, current?.installed ? 'Build ' + current.installed : null, 'Steam'],
    ['Nebula', nebula, find('nebula-NebulaMultiplayerMod')?.version, 'Thunderstore'],
    ['BepInEx', bepinex, find('xiaoye97-BepInEx')?.version, 'Thunderstore'],
    ['Control Bridge', bridge, null, '服务端插件'],
    ['Dyson Control', version, version, '本机发布包']
  ]
  return (
    <div className="stack">
      <Panel>
        <Heading title="版本核对">
          <a href="#/server/updates" className="text-link">
            <CloudDownload />
            系统更新
          </a>
          <a
            href="https://thunderstore.io/c/dyson-sphere-program/p/nebula/NebulaMultiplayerMod/changelog/"
            target="_blank"
            rel="noreferrer"
            className="text-link"
          >
            Nebula 更新说明
            <ArrowUpRight />
          </a>
        </Heading>
        {addons.error && <Fault error={addons.error} retry={addons.refetch} />}
        <table className="records">
          <thead>
            <tr>
              <th>组件</th>
              <th>运行版本</th>
              <th>安装版本</th>
              <th>来源</th>
            </tr>
          </thead>
          <tbody>
            {versionsTable.map(([label, live, installed, source]) => (
              <tr key={label}>
                <td>
                  <strong>{label}</strong>
                </td>
                <td data-label="运行版本">{live ?? '未读取'}</td>
                <td data-label="安装版本">{installed ?? '—'}</td>
                <td data-label="来源">{source}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Banner kind={pair && game ? (game === pair ? 'success' : 'warn') : 'info'}>
          {pair && game
            ? game === pair
              ? '游戏和 Nebula 的运行版本符合已知发布配对。其他模组仍需各自核对。'
              : '此 Nebula 版本对应游戏 ' + pair + '，与运行版本不同。'
            : '暂时无法确认配对。请查看运行时数据及上游更新说明。'}
        </Banner>
      </Panel>
      <Panel>
        <Tabs choices={tabs} value={tab} change={setTab} />
        {tab === 'packages' ? (
          addons.data ? (
            <>
              <div className="hint-row">
                <CircleHelp />
                仅列出本地仓库中与安装版本不同的候选。锁定和适用端可在模组详情调整。
              </div>
              <Offers items={candidates} run={run} busy={busy} />
            </>
          ) : addons.error ? (
            <Fault error={addons.error} />
          ) : (
            <Loading />
          )
        ) : steam.error ? (
          <Fault error={steam.error} retry={steam.refetch} />
        ) : !current ? (
          <Loading />
        ) : tab === 'history' ? (
          <div className="line-list">
            {!current.changes.length ? (
              <Empty>还没有 Steam 更新记录</Empty>
            ) : (
              current.changes.map(change => (
                <div key={change.id}>
                  <div className="growing">
                    <strong>
                      {change.type === 'install' ? '安装' : '回退'} {change.from} → {change.to} ·{' '}
                      {changeStates[change.state]}
                    </strong>
                    <p className="secondary small">
                      {stamp(change.at, true)} · {change.count} 个文件
                    </p>
                    <details>
                      <summary>清单摘要</summary>
                      <code>{change.digest}</code>
                    </details>
                  </div>
                  {(change.restorable || change.state === 'pending') && (
                    <Button
                      icon={RotateCcw}
                      disabled={busy}
                      onClick={() =>
                        run(
                          {
                            type: 'steam',
                            change: {
                              type: change.state === 'pending' ? 'recover' : 'rollback',
                              id: change.id
                            }
                          },
                          '恢复至 Steam Build ' + change.from
                        )
                      }
                    >
                      {change.state === 'pending' ? '修复中断' : '回退版本'}
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="stack">
            <div className="between">
              <h3>
                <HardDrive />
                Steam 公共分支
              </h3>
              <div className="row">
                {current.installed && (
                  <Button
                    icon={current.locked ? Unlock : Lock}
                    disabled={busy}
                    onClick={() => run({ type: 'steam', change: { type: 'pin', locked: !current.locked } })}
                  >
                    {current.locked ? '解除锁定' : '锁定当前构建'}
                  </Button>
                )}
                <Button
                  icon={RefreshCw}
                  disabled={busy || !current.available}
                  onClick={() => run({ type: 'check-steam' })}
                >
                  检查更新
                </Button>
                {current.available && current.latest && current.installed !== current.latest && (
                  <Button
                    tone="accent"
                    disabled={busy || !!current.locked}
                    icon={ArrowUpToLine}
                    onClick={() =>
                      run(
                        { type: 'steam', change: { type: 'install', build: current.latest! } },
                        'Steam Build ' + current.installed + ' → ' + current.latest + ' · 请先确认模组兼容性'
                      )
                    }
                  >
                    安装构建 {current.latest}
                  </Button>
                )}
              </div>
            </div>
            <Facts
              rows={[
                ['已安装构建', current.installed ?? '未知'],
                ['已发现构建', current.latest ?? '未检查'],
                ['上次检查', stamp(current.checkedAt)],
                ['版本锁', current.locked ?? '未锁定']
              ]}
            />
            {current.issue && <Banner kind="warn">{current.issue}</Banner>}
            <p className="secondary small">
              Steam
              构建号与游戏内的版本号分别记录。更新游戏前请先核对联机模组的适配范围。控制台和玩家站点请在「系统更新」中管理。
            </p>
          </div>
        )}
      </Panel>
    </div>
  )
}
