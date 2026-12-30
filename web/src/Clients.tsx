import { useRef, useState } from 'react'
import {
  ArrowDownToLine,
  CheckCircle2,
  ChevronRight,
  Clipboard,
  FileArchive,
  PackageOpen,
  ScanLine,
  ShieldCheck
} from 'lucide-react'
import type { AddonSnapshot, ClientArchive, PackageKind } from '../../shared/contracts.js'
import type { LauncherState } from '../../shared/launcher.js'
import { useData } from './data.js'
import { LanExport } from './LanExport.js'
import { Launcher } from './Launcher.js'
import { WorldGuide } from './WorldGuide.js'
import { playerPage } from './site.js'
import { Reviews } from './Reviews.js'
import { Preflight } from './Preflight.js'
import { bytes, copy, download, sideName } from './format.js'
import {
  Banner,
  Button,
  Copy,
  Empty,
  Fault,
  Heading,
  Loading,
  Panel,
  Sheet,
  Tabs,
  type PageProps
} from './ui.js'

function Package({ kind, archive }: { kind: PackageKind; archive: ClientArchive }) {
  const input = useRef<HTMLInputElement>(null)
  const check = useRef(0)
  const [message, setMessage] = useState<{ ok: boolean; text: string }>()
  const verify = async (file?: File) => {
    const seq = ++check.current
    setMessage(undefined)
    if (!file) return
    if (file.size !== archive.size) {
      setMessage({ ok: false, text: '文件大小不同，请重新下载。' })
      return
    }
    try {
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      if (seq !== check.current) return
      const ok =
        Array.from(new Uint8Array(hash))
          .map(b => b.toString(16).padStart(2, '0'))
          .join('') === archive.sha256
      setMessage({ ok, text: ok ? '文件与面板上的下载包一致。' : '文件校验值不一致，请重新下载。' })
    } catch {
      if (seq === check.current)
        setMessage({ ok: false, text: '当前浏览器不支持本地校验，请从 HTTPS 或本机访问。' })
    }
  }
  return (
    <div className="package">
      <div className="between">
        <div className="item-name">
          <FileArchive />
          {archive.name}
        </div>
        {archive.stale ? (
          <span className="chip caution">清单已变化，请刷新</span>
        ) : (
          <a className="button" download href={download('clients/' + kind)}>
            <ArrowDownToLine />
            下载
          </a>
        )}
      </div>
      <div className="row secondary small">
        {!archive.stale && (
          <span className="chip">
            <CheckCircle2 size={14} />
            已同步
          </span>
        )}
        {archive.count} 个模组　·　{bytes(archive.size)}
      </div>
      <details>
        <summary>查看并核对 SHA-256</summary>
        <div className="hash">
          <code>{archive.sha256}</code>
          <Copy text={archive.sha256} label="复制 SHA-256" />
        </div>
        <p className="small secondary">选择下载好的文件，在当前浏览器核对，不会上传。</p>
        <Button icon={ShieldCheck} onClick={() => input.current?.click()}>
          选择文件校验
        </Button>
        <input
          hidden
          ref={input}
          type="file"
          aria-label="选择本机下载包"
          accept={kind === 'direct' ? '.zip' : '.r2z'}
          onChange={e => {
            void verify(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {message && <Banner kind={message.ok ? 'success' : 'warn'}>{message.text}</Banner>}
      </details>
    </div>
  )
}
const tabs = { guide: '联机指引', check: '版本清单', trouble: '连接排查' }
export default function Clients(props: PageProps & { reviewEntry?: { sequence: number; key?: string } }) {
  const { revision, tick, notify, reviewEntry } = props
  const status = useData<LauncherState>('launcher', revision)
  return (
    <div className="stack">
      {!status.data?.local && <Panel>
        <Reviews
          key={reviewEntry?.sequence ?? 0}
          entry={reviewEntry}
          revision={revision}
          tick={tick}
          notify={notify}
          refreshInvites={status.refetch}
        />
      </Panel>}
      <Distribution {...props} status={status} />
    </div>
  )
}

function Distribution({
  revision,
  data,
  notify,
  go,
  status
}: PageProps & {
  status: ReturnType<typeof useData<LauncherState>>
}) {
  const [tab, setTab] = useState<keyof typeof tabs>('guide')
  const [sharing, setSharing] = useState(false)
  const [checking, setChecking] = useState(false)
  const result = useData<AddonSnapshot>('addons', revision)
  const local = status.data?.local
  const lan = local?.address
  const launcher = local ? null : <Launcher status={status} demo={data.host.source === 'demo'} notify={notify} />
  const released = !!status.data?.release
  const entry = status.data?.entry
  const gated = entry === 'ready'
  const link = playerPage ? location.origin + playerPage : null
  const { address: configured, name, seed } = data.settings.value
  const address = lan ?? status.data?.release?.host ?? configured
  const { game, nebula } = data.host.versions
  if (result.error)
    return (
      <Panel>
        {launcher}
        <Fault error={result.error} retry={result.refetch} />
      </Panel>
    )
  if (!result.data) return <Loading />
  const { direct, directIssue, profile, issues, mods } = result.data
  const ready = direct && !direct.stale
  const enabled = mods.filter(m => m.enabled && ['both', 'client'].includes(m.side))
  const manual = [
    '登录拥有《戴森球计划》的 Steam 账号。打开 r2modman，选择 Dyson Sphere Program。',
    '从 Import/Update 选择 Import new profile → From file，导入 Dyson-Zhuguang.r2z，等待模组安装完成。',
    ...(lan ? [] : [
      (ready ? '' : '如需通过域名直连，先向房主索取完整 ZIP。') +
        '在 Settings → Locations 打开档案文件夹。合并直连 ZIP 内的 BepInEx 文件夹，确认 plugins 下有 ZhuguangDirect/ZhuguangDirect.dll。'
    ]),
    '选择 Dyson-Zhuguang，点击 Start modded。在主菜单选择「多人游戏 → 加入游戏」，输入 ' +
      address + (lan ? '。' : '。开启个人验证的服务器须改用逐光启动器同步后加入。')
  ]
  const steps = lan ? [
    '解压逐光局域网版，把房主私发的 world.zglan 放到本机 Zhuguang-LAN.exe 旁。',
    '先核对启动器来源。打开后，粘贴房主通过另一可信渠道提供的房间包 SHA-256，核对服名、地址和模组。',
    '登录拥有游戏的 Steam 账号。确认信任后，先点「复制地址」，再点「同步并启动」。',
    '在「多人游戏 → 加入游戏」填入 ' + lan + '。如需房间密码，请单独向房主确认。'
  ] : released
    ? [
        link
          ? '打开 ' + link + '#apply 申请入服，私下保存 ZGA1. 开头的查询码。审核通过后，24 小时内点「查进度」领取激活码。已有个人邀请可跳过。'
          : '向房主私下领取个人邀请和启动器，勿转发邀请。',
        '登录拥有《戴森球计划》的 Steam 账号，先别启动游戏。解压逐光启动器 ZIP，打开 Zhuguang.exe，粘贴 ZG1. 开头的激活码（旧版叫「专属邀请」）。',
        '要保留个人模组和汉化，请选择并带入原模组档案。点「仅同步模组」，再点「开始游戏」。提示设置玩家 ID 时，填自己取的联机昵称，支持中文。如提示缺少引导，请确认后安装。',
        '在游戏中选择「多人游戏 → 加入游戏」，确认地址 ' + address +
          (gated ? '，密码留空，由服务端验证本机身份。' : '。请向房主确认本服的验证方式。')
      ]
    : manual
  const compatibility = lan ? '局域网模式无需域名。请确保玩家设备与游戏主机互通，管理面板无需对外开放。' : (gated ? '加入本服需用逐光启动器完成设备验证。'
    : entry && entry !== 'absent' ? '设备验证未就绪，请房主检查准入服务后再邀请玩家。'
    : '启动器邀请只授权同步，不代表游戏已开启个人验证。') +
    '基础档案从上游安装模组，可能覆盖本地修订。'
  const info = [
    name + (seed ? ' · 星团 ' + seed : ''),
    '连接地址 ' + address,
    '游戏 ' + (game ?? '待房主确认') + ' · Nebula ' + (nebula ?? '待房主确认'),
    lan ? '只向同一局域网的受邀玩家分享联机包。' : released
      ? (link ? '启动器下载与申请 ' + link : '请向房主索取 Windows 启动器。') + ' 请勿转发查询码或邀请。'
      : ready
        ? '首次加入请解压房主提供的完整直连包。'
        : '基础档案不含直连插件。仅使用原生 Nebula 地址时可跳过第 3 步。',
    compatibility,
    ...steps.map((v, i) => i + 1 + '. ' + v)
  ]
  if (data.host.source === 'demo') info.unshift('演示环境 · 以下为示例地址，无法连接真实游戏')
  const shareText = info.join('\n')
  return (
    <>
      <Panel>
        <Heading title="客户端分发">
          <Button
            icon={ScanLine}
            tone={released || lan ? 'normal' : 'accent'}
            onClick={() => {
              result.refetch()
              setChecking(true)
            }}
          >
            入服体检
          </Button>
          <Button icon={Clipboard} onClick={() => setSharing(true)}>
            预览邀请说明
          </Button>
        </Heading>
        {(!lan || issues.length > 0) && (
          <div className="client-address">
            <div>
              <strong>{name}</strong>
              <span className="secondary">{seed ? '星团 ' + seed : '未填写星团'}</span>
            </div>
            <span className="row">
              {address}
              <Copy text={address} label="复制地址" />
            </span>
          </div>
        )}
        {launcher}
        {released && configured.toLowerCase() !== address.toLowerCase() && (
          <Banner kind="warn">
            设置里的连接地址与启动器绑定域名不同。此页的加入说明使用启动器域名，请核对设置。换站需要重新构建直连插件和启动器。
          </Banner>
        )}
        {local && !lan && <p className="small secondary">本机管理模式。若要让局域网玩家加入，请在设置中填写主机的内网 IPv4 和游戏端口。</p>}
        {local && lan && !status.loading && (status.error || local.base !== data.settings.id) && (
          <Banner kind="warn">
            房间信息需要更新。{' '}
            <button className="text-link" onClick={() => { status.refetch(); result.refetch() }}>重新核对</button>
          </Banner>
        )}
        {issues.length ? (
          <Banner kind="warn">
            {lan ? '局域网包和基础档案暂停分发。' : '直连包和基础档案暂停分发。'}{issues[0]}{' '}
            <button className="text-link" onClick={() => go('mods')}>
              核对模组
            </button>
          </Banner>
        ) : local && lan ? (
          <LanExport
            key={JSON.stringify([local.base, local.revision, lan, data.settings.id, enabled.map(m => [m.id, m.version])])}
            local={local}
            name={name}
            seed={seed}
            mods={enabled.map(m => m.id + ' ' + (m.version || '版本未知'))}
            disabled={!!status.error || local.base !== data.settings.id || status.loading || result.loading}
          />
        ) : (
          <>
            <p className="secondary small">{compatibility} 手动安装时，清单变化后需重新下载并导入。</p>
            <div className="two packages">
              <div className="stack compact">
                <h3>
                  <PackageOpen />
                  Windows 直连包
                </h3>
                {direct ? (
                  <>
                    <Package key={direct.sha256} kind="direct" archive={direct} />
                    <p>含档案及手动安装的直连插件。仅发给受邀玩家。</p>
                  </>
                ) : directIssue ? (
                  <Banner kind="warn">{directIssue}</Banner>
                ) : (
                  <p>尚未接入完整 ZIP。房主可在私有配置里指定直连包及 SHA-256。</p>
                )}
              </div>
              <div className="stack compact">
                <h3>
                  <FileArchive />
                  基础档案
                </h3>
                {profile && <Package key={profile.sha256} kind="profile" archive={profile} />}
                <p>在 r2modman 中导入并联网安装模组。仅含版本清单，无直连插件。</p>
              </div>
            </div>
          </>
        )}
      </Panel>
      <Panel>
        <Tabs value={tab} change={setTab} choices={tabs} />
        {tab === 'guide' ? (
          <>
            {!lan && !released && !ready && (
              <Banner kind="warn">
                基础档案不含 Zhuguang Direct。仅使用原生 Nebula 地址时可跳过第 3 步。
              </Banner>
            )}
            <ol className="guide">
              {steps.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ol>
            {(released || lan) && (
              <details className="route">
                <summary>{lan ? '通过 r2modman 手动安装' : '手动导入直连包和基础档案'}</summary>
                <p className="small secondary">{compatibility}</p>
                {lan && !issues.length && profile && (
                  <div className="lan-manual">
                    <h3><FileArchive />基础档案</h3>
                    <p>联网安装上游模组，可能缺少房主的本地修改。请先与房主核对版本。</p>
                    <Package key={profile.sha256} kind="profile" archive={profile} />
                  </div>
                )}
                <ol className="guide">
                  {manual.map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
                </ol>
              </details>
            )}
            <WorldGuide seed={seed} />
          </>
        ) : tab === 'check' ? (
          enabled.length ? (
            <table className="records">
              <thead>
                <tr>
                  <th>包名</th>
                  <th>档案版本</th>
                  <th>适用端</th>
                </tr>
              </thead>
              <tbody>
                {enabled.map(m => (
                  <tr key={m.id}>
                    <td>{m.id}</td>
                    <td data-label="档案版本">{m.version || '未知'}</td>
                    <td data-label="适用端">{sideName[m.side]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty>没有确认适用端的启用模组</Empty>
          )
        ) : (
          <div className="faq">
            {[
              [
                '主菜单里没有多人游戏',
                '请用逐光启动器同步并启动，或在 r2modman 里选择正确档案并点击 Start modded。检查 BepInEx 和 Nebula 是否加载。'
              ],
              ...(lan ? [
                [
                  '局域网内连接超时',
                  '请确认游戏主机已进入联机世界，双方设备在同一可互通的网络，并核对主机内网 IPv4 和游戏端口。访客 Wi-Fi 可能隔离设备。只需让受信任的局域网访问游戏端口，管理面板保持本机访问。'
                ],
                [
                  '房主换了网络或更新了模组',
                  '请房主核对当前内网地址和模组清单，重新导出 world.zglan。关闭游戏后打开新包，单独核对新的 SHA-256，再同步并按新地址加入。'
                ]
              ] : [
              [
                '使用域名一直连接超时',
                '重新核对直连插件是否放入此档案的 BepInEx/plugins 目录。更新已有档案可能移除手工安装内容。连接失败后先退出游戏再重开。'
              ],
              [
                '能访问面板，游戏仍无法加入',
                '请检查游戏就绪、个人邀请与设备绑定，确认电脑日期时间已同步。网页与游戏协议独立，公网请核对 WSS 和 /socket 路由，保留证书验证。'
              ]
              ]),
              [
                '进图后显示不同步',
                '核对双方实际游戏版本、Nebula 和模组清单。记录发生时间及双方日志，分享前移除口令与个人信息。'
              ]
            ].map(([k, v]) => (
              <details key={k}>
                <summary>
                  {k}
                  <ChevronRight />
                </summary>
                <p>{v}</p>
              </details>
            ))}
          </div>
        )}
      </Panel>
      {checking && (
        <Preflight
          snapshot={result.data}
          game={game}
          demo={data.host.source === 'demo'}
          loading={result.loading}
          close={() => setChecking(false)}
          review={() => go('mods')}
        />
      )}
      {sharing && (
        <Sheet
          title="邀请说明"
          close={() => setSharing(false)}
          footer={
            <>
              <Button onClick={() => setSharing(false)}>关闭</Button>
              <Button
                tone="accent"
                icon={Clipboard}
                onClick={async () => {
                  const ok = await copy(shareText)
                  setSharing(false)
                  notify(ok ? '邀请说明已复制' : '请手动选择并复制文字', !ok)
                }}
              >
                复制说明
              </Button>
            </>
          }
        >
          <div className="text-block">{shareText}</div>
          <p className="row secondary small">
            <ShieldCheck />
            未包含邀请口令、房间密码、管理入口或玩家资料。
          </p>
        </Sheet>
      )}
    </>
  )
}
