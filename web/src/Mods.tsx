import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowDownToLine,
  Box,
  ChevronRight,
  FileCog,
  Globe,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Unlock
} from 'lucide-react'
import type {
  Addon,
  AddonOffer,
  AddonSide,
  AddonSnapshot,
  AuthorStatus,
  AuthorUpdate,
  ConfigView
} from '../../shared/contracts.js'
import { issue, request, useData } from './data.js'
import { bytes, sideName, stamp } from './format.js'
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
  type PageProps
} from './ui.js'
import './mods.css'

const tabs = {
  list: '已安装',
  updates: '作者更新',
  discover: '发现模组',
  config: '配置文件',
  history: '变更记录'
}
type Actions = Pick<PageProps, 'run' | 'busy'>
type DialogProps = Actions & { close: () => void }
function Inspector({ item, mods, run, busy, close }: { item: Addon; mods: Addon[] } & DialogProps) {
  const [side, setSide] = useState(item.side)
  const actionable = item.managed && !!item.version
  const requiredBy = item.enabled
    ? mods
        .filter(
          m =>
            m.enabled &&
            m !== item &&
            m.dependencies.some(d => d.slice(0, d.lastIndexOf('-')).toLowerCase() === item.id.toLowerCase())
        )
        .map(m => m.name)
    : []
  const required = requiredBy.length > 0
  const submit: PageProps['run'] = (command, detail) => {
    close()
    run(command, detail)
  }
  return (
    <Sheet
      title={item.name}
      close={close}
      footer={
        <>
          {actionable && !item.protected && (
            <Button
              tone="danger"
              icon={Trash2}
              disabled={busy || required || !!item.locked}
              onClick={() =>
                submit(
                  { type: 'addon', change: { type: 'remove', id: item.id } },
                  item.id + ' · 将保留可恢复副本'
                )
              }
            >
              移除
            </Button>
          )}
          {actionable && (
            <Button
              icon={item.locked ? Unlock : Lock}
              disabled={busy}
              onClick={() =>
                submit({ type: 'addon', change: { type: 'pin', id: item.id, locked: !item.locked } })
              }
            >
              {item.locked ? '解锁版本' : '锁定版本'}
            </Button>
          )}
          {actionable && !item.protected && (
            <Button
              tone="accent"
              disabled={busy || required}
              onClick={() =>
                submit(
                  { type: 'addon', change: { type: item.enabled ? 'disable' : 'enable', id: item.id } },
                  item.id
                )
              }
            >
              {item.enabled ? '停用' : '启用'}
            </Button>
          )}
        </>
      }
    >
      <Facts
        rows={[
          ['包名', item.id],
          ['安装版本', item.version ?? '未知'],
          ['状态', item.enabled ? '已启用' : '已停用'],
          ['版本锁', item.locked ?? '未锁定']
        ]}
      />
      {item.issues.map(v => (
        <Banner key={v} kind="warn">
          {v}
        </Banner>
      ))}
      {item.verifiedFrom === 'archive' && <Banner>本地清单缺失，已逐项核对受信安装包，确认当前版本。</Banner>}
      {item.protected && <Banner>受保护的组件不能在普通模组列表中停用或移除。</Banner>}
      {required && <Banner>{requiredBy.join('、')} 正在使用此模组，当前不能停用或移除。</Banner>}
      <h3>适用端</h3>
      {actionable ? (
        <>
          <div className="row">
            <Select label="适用端" value={side} onChange={e => setSide(e.target.value as AddonSide)}>
              {Object.entries(sideName).map(([v, text]) => (
                <option key={v} value={v} disabled={v === 'unknown'}>
                  {text}
                </option>
              ))}
            </Select>
            <Button
              disabled={side === item.side || side === 'unknown' || busy}
              onClick={() => {
                if (side !== 'unknown') submit({ type: 'addon', change: { type: 'side', id: item.id, side } })
              }}
            >
              保存适用端
            </Button>
          </div>
          <p className="secondary small">
            请按作者说明确认此版本的安装范围。仅服务端的模组会从客户端档案中排除。
          </p>
        </>
      ) : (
        <p>{sideName[item.side]}</p>
      )}
      <h3>依赖项</h3>
      {item.dependencies.length ? (
        <ul className="simple-list">
          {item.dependencies.map(d => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : (
        <p className="secondary">没有可读取的依赖声明。</p>
      )}
    </Sheet>
  )
}
function ConfigForm({ file, run, close, busy }: DialogProps & { file: string }) {
  const { data, error, refetch } = useData<ConfigView>('addons/config?file=' + encodeURIComponent(file))
  const [values, setValues] = useState<Record<number, string>>({})
  const changes =
    data?.fields.flatMap((field, i) =>
      values[i] !== undefined && values[i] !== field.value
        ? [{ section: field.section, key: field.key, value: values[i] }]
        : []
    ) ?? []
  return (
    <Sheet
      wide
      title={file}
      close={close}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button
            tone="accent"
            disabled={busy || !changes.length}
            onClick={() => {
              if (data) {
                close()
                run(
                  { type: 'addon', change: { type: 'config', file, revision: data.revision, changes } },
                  file + ' · 修改 ' + changes.length + ' 项'
                )
              }
            }}
          >
            应用更改{changes.length ? ' (' + changes.length + ')' : ''}
          </Button>
        </>
      }
    >
      {error ? (
        <Fault error={error} retry={refetch} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          {data.hidden > 0 && (
            <Banner>已隐藏 {data.hidden} 项敏感或不支持编辑的字段。保存时将保留原值。</Banner>
          )}
          {data.fields.length === 0 && <Empty>该文件没有可编辑字段</Empty>}
          {data.fields.map((field, i) => {
            const options = field.type === 'boolean' ? ['true', 'false'] : field.options
            const value = values[i] ?? field.value
            const set = (v: string) => setValues({ ...values, [i]: v })
            return (
              <div className="form-row" key={field.section + '|' + field.key}>
                <div>
                  <strong>{field.key}</strong>
                  <p className="secondary small">
                    {field.section}
                    {field.min !== null ? ' · 最小 ' + field.min : ''}
                    {field.max !== null ? ' · 最大 ' + field.max : ''}
                  </p>
                </div>
                {options.length ? (
                  <Select value={value} label={field.key} onChange={e => set(e.target.value)}>
                    {options.map(v => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <input
                    aria-label={field.key}
                    type={field.type === 'string' ? 'text' : 'number'}
                    min={field.min ?? undefined}
                    max={field.max ?? undefined}
                    step={field.type === 'integer' ? 1 : 'any'}
                    value={value}
                    onChange={e => set(e.target.value)}
                  />
                )}
                {value !== field.value && <span className="old-value">原值 {field.value || '空'}</span>}
              </div>
            )
          })}
        </>
      )}
    </Sheet>
  )
}

type Offer = AddonOffer & { current?: Addon; author?: AuthorUpdate }
const stageLabel = { staged: '已隔离暂存', approved: '已核准原包', blocked: '已拦截', failed: '下载失败' }
const upstreamPage = (id: string) =>
  'https://thunderstore.io/c/dyson-sphere-program/p/' + id.split('-').map(encodeURIComponent).join('/') + '/'
const offerKey = (o: AddonOffer) => o.id + '@' + o.version
const versionLabel = (o: Offer) => (o.current?.version ? o.current.version + ' → ' : '') + o.version

function syncSummary({ sync }: AddonOffer) {
  if (!sync) return ''
  if (sync.conflicts) return '已阻止更新 · ' + sync.conflicts + ' 处冲突'
  if (!sync.retained && !sync.merged) return '无需迁移本服改动'
  return '本服文件（含依赖）· 保留 ' + sync.retained + ' 个，合并 ' + sync.merged + ' 个'
}
function installDetail(offer: Offer) {
  const target = offer.id + ' ' + versionLabel(offer)
  if (!offer.sync) return target
  return (
    target + ' · ' + syncSummary(offer) + '。本服改动仅保存在服务器。玩家分发使用核准原包，不含本服私密配置。'
  )
}
export function Offers({
  items,
  busy,
  run,
  inspect,
  review
}: Actions & { items: Offer[]; inspect?: (mod: Addon) => void; review?: (item: AuthorUpdate) => void }) {
  if (!items.length) return <Empty>没有匹配的模组</Empty>
  return (
    <div className="line-list offers">
      {items.map(m => (
        <div key={offerKey(m)}>
          <div className="growing">
            <div className="row">
              <Box />
              <strong>{m.id}</strong>
              <span className="chip">{versionLabel(m)}</span>
              {m.author && <Status text={stageLabel[m.author.stage]} good={!!m.author.review} />}
              {m.current?.locked && inspect && (
                <button className="text-link" onClick={() => inspect(m.current!)}>
                  <Lock />
                  管理版本锁
                </button>
              )}
            </div>
            {m.sync && (
              <p>
                <Status
                  text={syncSummary(m)}
                  good={!m.sync.conflicts && (m.installable || !!m.author?.review)}
                />
              </p>
            )}
            {m.reason && <p className="secondary small">{m.reason}</p>}
            <details>
              <summary>依赖和校验值</summary>
              <div className="stack compact">
                <span className="small">{m.dependencies.join('、') || '未声明依赖'}</span>
                <code>{m.sha256 ? 'SHA-256 · ' + m.sha256 : '尚无校验值'}</code>
                {m.author && (
                  <a className="text-link" target="_blank" rel="noreferrer" href={upstreamPage(m.id)}>
                    查看作者发布页
                  </a>
                )}
                <span className="row small">
                  复制包名、版本和依赖
                  <Copy
                    text={JSON.stringify(
                      { id: m.id, version: m.version, dependencies: m.dependencies },
                      null,
                      2
                    )}
                    label={'复制 ' + m.id + ' 核对信息'}
                  />
                </span>
              </div>
            </details>
          </div>
          {m.source === 'local' && m.installable && !m.reason && !m.sync?.conflicts && !m.current?.locked ? (
            <Button
              icon={ArrowDownToLine}
              disabled={busy}
              onClick={() =>
                run(
                  {
                    type: 'addon',
                    change: { type: 'install', id: m.id, version: m.version, sha256: m.sha256 ?? undefined }
                  },
                  installDetail(m)
                )
              }
            >
              {m.current ? '更新' : '安装'}
            </Button>
          ) : m.author?.review && review ? (
            <Button tone="accent" icon={FileCog} disabled={busy} onClick={() => review(m.author!)}>
              审核更新
            </Button>
          ) : m.source === 'thunderstore' ? (
            <a className="button" target="_blank" rel="noreferrer" href={upstreamPage(m.id)}>
              <Globe />
              查看来源
            </a>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function StagingGuide() {
  return (
    <details className="faq">
      <summary>如何将新模组加入本地仓库？</summary>
      <div className="stack compact small">
        <p>
          展开「依赖和校验值」，复制包名与版本。在作者发布页确认游戏版本、依赖和适用端，另行核实 ZIP 的
          SHA-256。
        </p>
        <p>
          请在主机上暂停面板写入，打开安装目录。已有可信记录时可用入库工具获取或导入指定版本。新包需先生成待审记录，核对后写入仓库清单。
        </p>
        <div className="row">
          <code>node dist/server/addons/stage.js --help</code>
          <Copy label="复制入库工具帮助命令" text="node dist/server/addons/stage.js --help" />
        </div>
        <p>重新打开面板，回到本地仓库检查依赖和锁定状态。准备文件不会重启游戏。演示环境只安装示例包。</p>
      </div>
    </details>
  )
}

function AuthorReview({ item, run, busy, close }: DialogProps & { item: AuthorUpdate }) {
  const [approved, setApproved] = useState(false)
  const { id, version, currentVersion, sha256, review, side } = item
  const submit = () => {
    if (!approved || !review || !sha256 || (side !== 'both' && side !== 'server')) return
    close()
    run(
      { type: 'addon', change: { type: 'follow', id, version, sha256, review, side, approved: true } },
      id +
        ' · ' +
        currentVersion +
        ' → ' +
        version +
        ' · ' +
        sideName[side] +
        '。' +
        syncSummary(item) +
        '。确认后核准此版本原包，更新前会再次检查文件并保留回退副本。'
    )
  }
  return (
    <Sheet
      title="审核作者更新"
      close={close}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button tone="accent" disabled={busy || !approved} onClick={submit}>
            继续确认更新
          </Button>
        </>
      }
    >
      <Facts
        rows={[
          ['作者与模组', id],
          ['更新版本', currentVersion + ' → ' + version],
          ['适用端', sideName[side]],
          ['依赖', item.dependencies.join('、') || '无'],
          ['本服改动', syncSummary(item)],
          [
            '来源',
            <a className="text-link" target="_blank" rel="noreferrer" href={upstreamPage(id)}>
              <Globe /> Thunderstore 作者发布页
            </a>
          ]
        ]}
      />
      <div className="author-hash stack compact">
        <div className="between">
          <strong>原包 SHA-256 · {bytes(item.size)}</strong>
          {sha256 && <Copy text={sha256} label="复制原包 SHA-256" />}
        </div>
        <code>{sha256}</code>
      </div>
      <Banner kind="warn">
        摘要用于核对文件。请另行核实来源、适用端和游戏兼容性，更新后插件会随游戏加载。
        {side === 'both' && '双端发行包已通过预检，玩家仍需同步新版并测试入服。'}
      </Banner>
      <label className="author-consent">
        <input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} />
        我已核对作者、版本、摘要和适用端，同意核准此原包并更新。
      </label>
    </Sheet>
  )
}

function Updates({
  data,
  busy,
  run,
  inspect
}: Actions & { data: AddonSnapshot; inspect: (mod: Addon) => void }) {
  const remote = useData<AuthorStatus>('addons/follow')
  const status = remote.data
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<string | null>(null)
  const { refetch } = remote
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(refetch, status.running ? 1500 : 60_000)
    return () => clearTimeout(timer)
  }, [status, refetch])
  const check = async () => {
    setSubmitting(true)
    setError('')
    try {
      await request<AuthorStatus>('addons/follow', { method: 'POST' })
      refetch()
    } catch (e) {
      setError(issue(e))
    } finally {
      setSubmitting(false)
    }
  }
  const installed = new Map(
    data.mods
      .filter(m => m.enabled && m.managed && m.id.toLowerCase() !== 'xiaoye97-bepinex')
      .map(m => [m.id, m])
  )
  const newer = (offer: AddonOffer) => {
    const current = installed.get(offer.id)
    return current?.version && offer.version.localeCompare(current.version, 'en', { numeric: true }) > 0
      ? [{ ...offer, current }]
      : []
  }
  const found = (status?.updates ?? []).flatMap(author =>
    newer(author).map(o => ({
      ...o,
      author: o.current.version === author.currentVersion ? author : undefined
    }))
  )
  const visible = new Set(found.map(offerKey))
  const local = data.offers.flatMap(newer).filter(m => !visible.has(offerKey(m)) || m.installable)
  const checking = submitting || status?.running
  const ready = found.filter(item => item.author?.review).length
  const selected = review && found.find(item => item.author?.review === review)?.author
  return (
    <div className="stack">
      <div className="stack compact">
        <div className="between">
          <h3>跟随作者更新</h3>
          <Button icon={RefreshCw} onClick={check} disabled={busy || checking}>
            {checking ? '正在检查' : '检查作者更新'}
          </Button>
        </div>
        {remote.error || error ? (
          <Fault error={remote.error || error} retry={busy ? undefined : check} />
        ) : !status ? (
          <Loading />
        ) : (
          <>
            <div className="author-schedule small secondary">
              <span>{status.automatic ? '每 6 小时自动检查' : '仅手动检查'}</span>
              {status.checkedAt && <span>上次成功 {stamp(status.checkedAt)}</span>}
              {status.nextAt && <span>下次检查 {stamp(status.nextAt)}</span>}
            </div>
            {status.error && (
              <Banner kind="warn">
                {status.error}
                {status.checkedAt && ' 下方保留最近一次成功结果，暂不能批准。'}
              </Banner>
            )}
            <div className="author-result" role="status" aria-live="polite">
              {checking ? (
                '正在核对作者目录和原包，可离开此页。'
              ) : !status.checkedAt ? (
                '还没有成功的检查记录。'
              ) : !status.checked ? (
                '当前没有可跟随的已启用模组。'
              ) : (
                <>
                  <span>
                    目录匹配 {status.matched} / {status.checked} 项
                  </span>
                  {found.length ? (
                    <strong>
                      发现新版 {found.length} 项 · 可审核 {ready} 项
                    </strong>
                  ) : (
                    <span>
                      {status.matched ? '匹配项中未发现更高版本。' : '未匹配到完整的作者发布记录。'}
                    </span>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
      {found.length > 0 && (
        <Offers
          items={found}
          busy={busy || !!checking}
          run={run}
          inspect={inspect}
          review={item => setReview(item.review)}
        />
      )}
      <Banner>
        只跟随已启用且能确认身份的模组，BepInEx 单独维护。检查和暂存不会停服或加载插件。
        更新会保留可合并的本服文本和原有配置。改过的 DLL、冲突和双端不一致会阻止更新。
      </Banner>
      {local.length > 0 && (
        <div>
          <h3>本地仓库中的其他版本</h3>
          <Offers items={local} busy={busy} run={run} inspect={inspect} />
        </div>
      )}
      {selected && (
        <AuthorReview
          key={selected.review}
          item={selected}
          run={run}
          busy={busy}
          close={() => setReview(null)}
        />
      )}
    </div>
  )
}
function Discovery({ items, run, busy }: Actions & { items: AddonOffer[] }) {
  const [term, setTerm] = useState(''),
    [remote, setRemote] = useState('')
  const results = useData<AddonOffer[]>(remote ? 'addons/discover?q=' + encodeURIComponent(remote) : null)
  const search = (e: FormEvent) => {
    e.preventDefault()
    if (term.trim() === remote) results.refetch()
    setRemote(term.trim())
  }
  const local = items.filter(
    i => i.reason !== '已经安装该版本。' && i.id.toLowerCase().includes(term.trim().toLowerCase())
  )
  return (
    <div className="stack">
      <form className="filters" onSubmit={search}>
        <Filter
          text={term}
          change={v => {
            setTerm(v)
            setRemote('')
          }}
          placeholder="搜索包名或作者"
          maxLength={80}
        />
        <Button type="submit" icon={Search} disabled={!term.trim() || results.loading}>
          搜索 Thunderstore
        </Button>
      </form>
      <StagingGuide />
      {remote ? (
        <>
          <div className="between">
            <h3>Thunderstore 搜索结果</h3>
            <Button
              onClick={() => {
                setTerm('')
                setRemote('')
              }}
            >
              返回本地仓库
            </Button>
          </div>
          {results.error ? (
            <Fault error={results.error} retry={results.refetch} />
          ) : !results.data ? (
            <Loading />
          ) : (
            <Offers run={run} busy={busy} items={results.data} />
          )}
        </>
      ) : (
        <>
          <h3>本地仓库</h3>
          <p className="secondary">只安装与本地校验清单一致的版本。使用上方按钮可在线查找更多模组。</p>
          <Offers items={local} run={run} busy={busy} />
        </>
      )}
    </div>
  )
}
function StarterSides({ targets, run, busy }: Actions & { targets: NonNullable<AddonSnapshot['starterSides']> }) {
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (!busy) setSubmitted(false)
  }, [busy])
  return (
    <section className="starter-sides" aria-label="基础模组适用端">
      <div>
        <strong role="status">
          {submitted && busy ? '正在复核并保存 ' + targets.length + ' 项…' : '基础模组 · 已确认 ' + (8 - targets.length) + ' / 8 项'}
        </strong>
        <p className="secondary small">仅将下列模组设为双端。保留已有选择，不下载文件或重启游戏。</p>
        <ul className="small">
          {targets.map(item => <li key={item.id}>{item.id} <span>{item.version}</span></li>)}
        </ul>
      </div>
      <Button tone="accent" disabled={busy} onClick={() => {
        setSubmitted(true)
        run({ type: 'addon', change: { type: 'side', side: 'both', starter: targets } })
      }}>
        确认基础模组两端安装（{targets.length} 项）
      </Button>
    </section>
  )
}

export default function Mods({ revision, run, busy }: PageProps) {
  const { data, error, refetch, loading } = useData<AddonSnapshot>('addons', revision)
  const [tab, setTab] = useState<keyof typeof tabs>('list')
  const [q, setQ] = useState(''),
    [side, filter] = useState(''),
    [page, setPage] = useState(0)
  const [mod, setMod] = useState<Addon>(),
    [file, setFile] = useState('')
  const list =
    data?.mods.filter(
      m => (!side || side === m.side) && m.id.toLowerCase().includes(q.trim().toLowerCase())
    ) ?? []
  const current = Math.max(0, Math.min(page, Math.ceil(list.length / 10) - 1))
  return (
    <Panel className="addon-panel">
      <Tabs choices={tabs} value={tab} change={setTab} />
      {error ? (
        <Fault error={error} retry={refetch} />
      ) : !data ? (
        <Loading />
      ) : tab === 'list' ? (
        <>
          <div className="filters">
            <Filter
              text={q}
              change={v => {
                setQ(v)
                setPage(0)
              }}
              placeholder="搜索已安装的模组"
            />
            <Select
              label="适用端筛选"
              value={side}
              onChange={e => {
                filter(e.target.value)
                setPage(0)
              }}
            >
              <option value="">全部适用端</option>
              {Object.entries(sideName).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
            <span className="secondary small">
              已启用 {data.mods.filter(m => m.enabled).length} / {data.mods.length}
            </span>
          </div>
          {!!data.starterSides?.length && (
            <StarterSides targets={data.starterSides} run={run} busy={busy || loading} />
          )}
          {data.issues.length > 0 && <Banner kind="warn">{data.issues[0]}</Banner>}
          {list.length ? (
            <table className="records mod-list">
              <thead>
                <tr>
                  <th>模组</th>
                  <th>安装版本</th>
                  <th>适用端</th>
                  <th>状态</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.slice(current * 10, current * 10 + 10).map(m => (
                  <tr key={m.id}>
                    <td>
                      <button className="item-name" onClick={() => setMod(m)}>
                        <Box />
                        {m.name}
                      </button>
                    </td>
                    <td data-label="安装版本">
                      <span className="row">
                        {m.version ?? '未知'}
                        {m.locked && <Lock aria-label="已锁定" />}
                      </span>
                    </td>
                    <td data-label="适用端">{sideName[m.side]}</td>
                    <td data-label="状态">
                      <Status
                        good={m.enabled && !m.issues.length}
                        muted={!m.enabled}
                        text={m.issues.length ? '需核对' : m.enabled ? '已启用' : '已停用'}
                      />
                    </td>
                    <td className="actions">
                      <IconButton label={'管理 ' + m.name} icon={ChevronRight} onClick={() => setMod(m)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>没有匹配的模组</Empty>
          )}
          <Pager page={current} total={list.length} change={setPage} />
        </>
      ) : tab === 'updates' ? (
        <Updates key={revision} data={data} run={run} busy={busy || loading} inspect={setMod} />
      ) : tab === 'discover' ? (
        <Discovery items={data.offers} run={run} busy={busy} />
      ) : tab === 'config' ? (
        <div className="line-list">
          {data.configs.length ? (
            data.configs.map(name => (
              <button key={name} onClick={() => setFile(name)}>
                <span className="item-name">
                  <FileCog />
                  {name}
                </span>
                <ChevronRight />
              </button>
            ))
          ) : (
            <Empty>未找到可用配置</Empty>
          )}
        </div>
      ) : (
        <div className="line-list">
          {data.changes.length ? (
            data.changes.map(h => (
              <div key={h.id}>
                <div className="growing">
                  <strong className="row">
                    <History />
                    {h.summary}
                  </strong>
                  <time>{stamp(h.at, true)}</time>
                </div>
                {h.restorable && (
                  <Button
                    icon={RotateCcw}
                    disabled={busy}
                    onClick={() => run({ type: 'addon', change: { type: 'restore', id: h.id } }, h.summary)}
                  >
                    回退
                  </Button>
                )}
              </div>
            ))
          ) : (
            <Empty>暂无模组变更</Empty>
          )}
        </div>
      )}
      {mod && data && (
        <Inspector item={mod} mods={data.mods} close={() => setMod(undefined)} run={run} busy={busy} />
      )}
      {file && <ConfigForm file={file} close={() => setFile('')} run={run} busy={busy} />}
    </Panel>
  )
}
