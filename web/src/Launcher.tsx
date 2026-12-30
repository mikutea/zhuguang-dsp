import { useEffect, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Clipboard,
  KeyRound,
  RefreshCw,
  Rocket,
  UserRoundX,
  UsersRound,
  MonitorCheck,
  Replace
} from 'lucide-react'
import type { CreatedInvite, Invite, LauncherChannel, LauncherState } from '../../shared/launcher.js'
import { issue, request, type useData } from './data.js'
import { bytes, copy, download, stamp } from './format.js'
import { Banner, Button, Copy, Fault, Pager, Sheet, type PageProps } from './ui.js'
import './launcher.css'

const channelName = { stable: '正式版', beta: 'Beta' }
type Dialog =
  | { kind: 'channel'; expected: LauncherChannel; channel: LauncherChannel; version: string }
  | { kind: 'create' }
  | { kind: 'issued'; result: CreatedInvite }
  | { kind: 'list' }
  | { kind: 'revoke' | 'replace'; invite: Invite }

export function Launcher({
  status,
  demo,
  notify
}: {
  status: ReturnType<typeof useData<LauncherState>>
  demo: boolean
  notify: PageProps['notify']
}) {
  const [dialog, setDialog] = useState<Dialog>()
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [page, setPage] = useState(0)
  const release = status.data?.release
  const channels = status.data?.channels
  const nextChannel = channels?.defaultChannel === 'beta' ? 'stable' : 'beta'
  const nextVersion = channels?.[nextChannel]
  const staleChannel =
    dialog?.kind === 'channel' &&
    (channels?.defaultChannel !== dialog.expected || channels[dialog.channel] !== dialog.version)
  const invites = status.data?.invites ?? []
  const active = invites.filter(i => !i.revokedAt).length
  const bound = invites.filter(i => !i.revokedAt && i.device).length
  const entry = status.data?.entry
  const size = 8
  const index = Math.min(page, Math.max(0, Math.ceil(invites.length / size) - 1))

  useEffect(() => {
    const clear = () => setDialog(undefined)
    window.addEventListener('pagehide', clear)
    return () => window.removeEventListener('pagehide', clear)
  }, [])

  function change(next?: Dialog) {
    setError('')
    setCopied('')
    setDialog(next)
  }
  function close() {
    if (!busy) change()
  }
  async function submit() {
    if (busy || !dialog || dialog.kind === 'list' || dialog.kind === 'issued' || staleChannel) return
    setBusy(true)
    setError('')
    const options = { headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(45_000) }
    try {
      if (dialog.kind === 'channel') {
        const { channel, expected } = dialog
        await request('launcher/channel', {
          ...options,
          method: 'POST',
          body: JSON.stringify({ channel, expected, confirmed: true })
        })
        change()
        notify('本站默认更新通道已切换到 ' + channelName[channel])
      } else if (dialog.kind === 'create') {
        const result = await request<CreatedInvite>('launcher/invites', {
          ...options,
          method: 'POST',
          body: JSON.stringify({ label: label.trim() })
        })
        change({ kind: 'issued', result })
      } else if (dialog.kind === 'replace') {
        const result = await request<CreatedInvite>('launcher/invites/' + encodeURIComponent(dialog.invite.id) + '/replace', {
          ...options, method:'POST', body: JSON.stringify({ confirmed:true })
        })
        change({ kind:'issued', result })
      } else {
        await request('launcher/invites/' + encodeURIComponent(dialog.invite.id), {
          ...options,
          method: 'DELETE',
          body: JSON.stringify({ confirmed: true })
        })
        change({ kind: 'list' })
        notify('已撤销这份玩家邀请')
      }
    } catch (e) {
      setError(issue(e))
    } finally {
      // A lost response may still have committed the change.
      status.refetch()
      setBusy(false)
    }
  }

  return (
    <section className="launcher-access stack compact" aria-label="逐光启动器">
      <div className="between">
        <h3>
          <Rocket />
          逐光启动器
          {release && <span className="chip">Windows x64</span>}
        </h3>
        <div className="row launcher-actions">
          {release && (
            <>
              <a className="button accent" download href={download('launcher/download')}>
                <ArrowDownToLine />
                下载启动器
              </a>
              <Button
                icon={KeyRound}
                onClick={() => {
                  setLabel('')
                  change({ kind: 'create' })
                }}
              >
                创建邀请
              </Button>
            </>
          )}
          {(release || invites.length > 0) && (
            <Button
              icon={UsersRound}
              onClick={() => {
                setPage(0)
                change({ kind: 'list' })
                status.refetch()
              }}
            >
              查看邀请
            </Button>
          )}
        </div>
      </div>
      {status.error ? (
        <Fault error={status.error} retry={status.refetch} />
      ) : release ? (
        <>
          {channels ? (
            <div className="row small">
              <span>本站默认更新通道 <strong>{channelName[channels.defaultChannel]}</strong></span>
              {channels.defaultChannel === 'beta' && !channels.beta && (
                <span className="secondary">暂无更新的 Beta，当前提供正式版</span>
              )}
              {nextVersion ? (
                <Button
                  icon={ArrowLeftRight}
                  tone="plain"
                  disabled={busy || status.loading}
                  onClick={() => {
                    change({
                      kind: 'channel',
                      expected: channels.defaultChannel,
                      channel: nextChannel,
                      version: nextVersion
                    })
                    status.refetch()
                  }}
                >
                  切换到 {channelName[nextChannel]} {nextVersion}
                </Button>
              ) : <span className="secondary">暂无可用的 Beta 版本</span>}
            </div>
          ) : status.data?.issue && (
            <div className="row small secondary">
              {status.data.issue}
              <Button tone="plain" icon={RefreshCw} disabled={status.loading} onClick={status.refetch}>
                重新检查
              </Button>
            </div>
          )}
          <div className="row small secondary">
            <span>
              版本 {release.version} · ZIP {bytes(release.size)} · {release.count} 个模组
            </span>
            <span>{active} 份有效邀请</span>
            <details className="launcher-hash">
              <summary>核对启动器 SHA-256</summary>
              <div className="hash">
                <code>{release.sha256}</code>
                <Copy text={release.sha256} label="复制启动器 SHA-256" />
              </div>
            </details>
          </div>
          <div className="row small">
            <span className={'chip' + (entry === 'ready' ? '' : ' caution')}>
              <MonitorCheck size={15} />
              {entry === 'ready' ? '游戏端验证在线' : entry === 'waiting' ? '等待游戏端连接' :
                entry === 'unavailable' ? '验证服务异常' : '未配置游戏端验证'}
            </span>
            <span>{bound} 台设备已绑定</span>
          </div>
          <p>玩家可在<a href="/" target="_blank" rel="noreferrer">官网</a>领取邀请。首次同步绑定一台设备，换机请先核实身份，再选择「换发」。</p>
        </>
      ) : (
        <div className="row secondary small">
          {status.data?.issue ?? '正在核对启动器发行包…'}
          {status.data?.issue && !demo && (
            <Button icon={RefreshCw} tone="plain" disabled={status.loading} onClick={status.refetch}>
              重新检查
            </Button>
          )}
        </div>
      )}
      {dialog?.kind === 'channel' && (
        <Sheet
          key="channel"
          title="切换本站默认更新通道"
          close={close}
          footer={
            <>
              <Button disabled={busy} onClick={close}>取消</Button>
              <Button tone="accent" disabled={busy || status.loading || staleChannel} onClick={submit}>
                {busy ? '正在切换…' : '确认切换到 ' + channelName[dialog.channel]}
              </Button>
            </>
          }
        >
          <p>
            从 <strong>{channelName[dialog.expected]}</strong> 切换到{' '}
            <strong>{channelName[dialog.channel]} {dialog.version}</strong> 后，
            本站新下载的启动器和选择「跟随服主」的玩家将使用该通道。
          </p>
          <p>玩家自行选择的通道保持不变。已关闭自动更新的玩家仍需手动更新。</p>
          {dialog.channel === 'beta' ? (
            <Banner kind="warn">Beta 是测试版本，可能遇到尚未解决的问题。</Banner>
          ) : (
            <Banner>已安装更高版本的玩家会保留当前版本，等正式版更新后再升级。</Banner>
          )}
          {!busy && staleChannel ? (
            <Banner kind="warn">
              {status.error ?? status.data?.issue ?? '通道或版本已变化。'}请关闭窗口后重新核对。
            </Banner>
          ) : error && <Banner kind="error">{error}</Banner>}
        </Sheet>
      )}
      {dialog?.kind === 'create' && (
        <Sheet
          key="create"
          title="创建玩家邀请"
          close={close}
          footer={
            <>
              <Button disabled={busy} onClick={close}>
                取消
              </Button>
              <Button
                type="submit"
                form="new-invite"
                tone="accent"
                icon={KeyRound}
                disabled={busy || !label.trim()}
              >
                {busy ? '正在生成…' : '生成口令'}
              </Button>
            </>
          }
        >
          <form
            id="new-invite"
            onSubmit={e => {
              e.preventDefault()
              void submit()
            }}
          >
            <label className="launcher-field">
              邀请备注
              <input
                autoFocus
                autoComplete="off"
                maxLength={36}
                required
                disabled={busy}
                placeholder="例如，周末小队 A"
                value={label}
                onChange={e => setLabel(e.target.value)}
              />
            </label>
          </form>
          <p className="small secondary">
            给每位玩家单独创建一份邀请，便于日后撤销。请使用便于辨认的代称，勿填写密码或个人资料。
          </p>
          {error && <Banner kind="error">{error} 如未收到口令，请先在邀请列表核对备注。</Banner>}
        </Sheet>
      )}
      {dialog?.kind === 'issued' && (
        <Sheet
          key="issued"
          title="玩家邀请口令"
          close={close}
          footer={
            <>
              <Button onClick={close}>完成</Button>
              <Button
                tone="accent"
                icon={Clipboard}
                onClick={async () => {
                  setCopied((await copy(dialog.result.code)) ? '邀请口令已复制' : '请手动选中并复制完整口令')
                }}
              >
                复制邀请口令
              </Button>
            </>
          }
        >
          <p>
            「<strong>{dialog.result.invite.label}</strong>」的口令仅显示这一次。请先复制，再关闭窗口。
          </p>
          <code className="launcher-code" dir="ltr">
            {dialog.result.code}
          </code>
          {copied && <div role="status">{copied}</div>}
          <p className="small secondary">
            请让玩家在游戏电脑上打开逐光 1.5.0 或新版进行绑定。请勿转发邀请或另发房间密码。
          </p>
        </Sheet>
      )}
      {dialog?.kind === 'list' && (
        <Sheet key="list" title="玩家邀请" close={close}>
          {status.error ? (
            <Fault error={status.error} retry={status.refetch} />
          ) : (
            <>
              <div className="between">
                <span>{active} 份有效邀请</span>
                <Button icon={RefreshCw} tone="plain" disabled={status.loading} onClick={status.refetch}>
                  {status.loading ? '正在读取' : '刷新邀请'}
                </Button>
              </div>
              {invites.length === 0 && !status.loading && (
                <p className="secondary">暂无邀请。请为每位玩家创建独立口令。</p>
              )}
              <ul className="launcher-invites">
                {invites.slice(index * size, (index + 1) * size).map(invite => (
                  <li key={invite.id}>
                    <div>
                      <strong>{invite.label}</strong>
                      <div className="small secondary">
                        创建于 {stamp(invite.createdAt)}
                        {invite.revokedAt ? <div>撤销于 {stamp(invite.revokedAt)}</div> :
                          <div>{invite.device ? invite.device.lastEntryAt ?
                            '上次验证 ' + stamp(invite.device.lastEntryAt) : '已绑定 · 尚未进房'
                            : '等待首次绑定'}</div>}
                      </div>
                    </div>
                    {invite.revokedAt ? (
                      <span className="secondary small">已撤销</span>
                    ) : (
                      <div className="row invite-actions">
                      {release && <Button icon={Replace} title={'换发「' + invite.label + '」的邀请'}
                        disabled={status.loading} onClick={() => change({kind:'replace',invite})}>换发</Button>}
                      <Button
                        icon={UserRoundX}
                        title={'撤销「' + invite.label + '」的邀请'}
                        disabled={status.loading}
                        onClick={() => change({ kind: 'revoke', invite })}
                      >
                        撤销
                      </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <Pager page={index} change={setPage} total={invites.length} size={size} />
              <p className="secondary small">旧口令无法查看。换发会立即撤销旧邀请，并允许新设备绑定。</p>
            </>
          )}
        </Sheet>
      )}
      {dialog?.kind === 'replace' && (
        <Sheet key="replace" title="换发个人邀请" close={close}
          footer={<>
              <Button disabled={busy} onClick={() => change({ kind:'list' })}>取消</Button>
              <Button tone="accent" icon={Replace} disabled={busy} onClick={submit}>
                {busy ? '正在换发…' : '确认换发'}
              </Button>
          </>}>
          <p>已核实「<strong>{dialog.invite.label}</strong>」的身份，准备换发邀请？</p>
          <Banner kind="warn">旧邀请和绑定立即失效，已连接的玩家不会被踢出。新口令只显示一次。换发不会迁移本地游戏数据。</Banner>
          {error && <Banner kind="error">{error} 请返回列表核对当前状态。</Banner>}
        </Sheet>
      )}
      {dialog?.kind === 'revoke' && (
        <Sheet
          key="revoke"
          title="撤销玩家邀请"
          close={close}
          footer={
            <>
              <Button disabled={busy} onClick={() => change({ kind: 'list' })}>
                取消
              </Button>
              <Button tone="danger" icon={UserRoundX} disabled={busy} onClick={submit}>
                {busy ? '正在撤销…' : '确认撤销'}
              </Button>
            </>
          }
        >
          <p>
            撤销「<strong>{dialog.invite.label}</strong>」在 {stamp(dialog.invite.createdAt)} 创建的邀请？
          </p>
          <Banner kind="warn">
            此邀请和绑定将永久失效。玩家无法再次通过该邀请同步或入服，已下载的文件保留，当前连接不受影响。
          </Banner>
          {error && <Banner kind="error">{error} 请返回列表核对当前状态。</Banner>}
        </Sheet>
      )}
    </section>
  )
}
