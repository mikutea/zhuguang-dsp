import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, ClipboardCheck, Copy, FolderOpen, History, LoaderCircle, RefreshCw, Undo2, Unlink, X } from 'lucide-react'
import type { LauncherState, Send } from './bridge.js'

const titles = {
  help: '首次使用说明',
  settings: '启动器设置',
  changes: '变更清单',
  removeBootstrap: '撤销联机引导？',
  forget: '解除当前绑定？',
  rollback: '回滚到上版模组？'
}
export type Page = keyof typeof titles

function useSheet() {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return dialog
}

export function EntryCheck({ state, send }: { state: LauncherState; send: Send }) {
  const dialog = useSheet()
  const report = state.preflight
  const [notice, setNotice] = useState('')
  const [manual, setManual] = useState('')
  const close = () => send({ action: 'closePreflight' })
  useEffect(() => { setNotice(''); setManual('') }, [state.inspecting])

  async function copy(value: string, title: string) {
    setManual('')
    try {
      await navigator.clipboard.writeText(value)
      setNotice(title + '已复制')
    } catch {
      setNotice('请按 Ctrl+C 复制所选内容')
      setManual(value)
    }
  }
  const issues = report?.rows.filter(row => row.level !== 'ok').length
  return (
    <dialog className="sheet wide inspection" ref={dialog} aria-labelledby="entry-heading"
      onCancel={event => { event.preventDefault(); close() }}>
      <div className="sheet-inner">
        <header>
          <h2 id="entry-heading">入服检查</h2>
          <button className="icon-button" aria-label="关闭" onClick={close}><X aria-hidden /></button>
        </header>
        <div className="sheet-body">
          {!report ? (
            <p role="status" className="inspect-pending">
              <LoaderCircle aria-hidden className="spin" />正在核对本机环境和联机清单…
            </p>
          ) : (
            <>
              <p className="inspect-result" role="status">
                <strong>{issues ? issues + ' 项需确认' : '本机检查通过'}</strong>
                只读检查，未修改设置或启动游戏。
              </p>
              <ul className="inspect-rows">
                {report.rows.map(row => (
                  <li key={row.title} data-level={row.level}>
                    <strong>{row.title}</strong>
                    <span>{row.level === 'ok' ? <CircleCheck aria-hidden /> : <CircleAlert aria-hidden />}{row.status}</span>
                    <p>{row.hint}</p>
                  </li>
                ))}
              </ul>
              {report.server && (
                <div className="room">
                  <div>
                    <code>{report.server}</code>
                    <p>多人游戏 → 加入游戏。已启用设备验证时，密码留空。</p>
                  </div>
                  <button className="button" onClick={() => copy(report.server, '地址')}><Copy aria-hidden />复制地址</button>
                </div>
              )}
            </>
          )}
          {manual && <textarea aria-label="待复制内容" readOnly rows={3} value={manual}
            ref={el => { if (el) { el.focus(); el.select() } }} />}
        </div>
        <footer>
          {report && <>
            <span className="notice" role="status">{notice || '摘要仅含版本号和检查结果'}</span>
            <button className="button" onClick={() => send({ action: 'preflight' })}><RefreshCw aria-hidden />重新检查</button>
            <button className="button" onClick={() => copy(report.summary, '摘要')}><Copy aria-hidden />复制摘要</button>
          </>}
          <button className="button" onClick={close}>{report ? '完成' : '取消检查'}</button>
        </footer>
      </div>
    </dialog>
  )
}

function BootstrapFiles() {
  return (
    <div className="bootstrap-files">
      <FolderOpen aria-hidden />
      <code>winhttp.dll</code>
      <code>doorstop_config.ini</code>
    </div>
  )
}

export function UpdateChoice({ state, send }: { state: LauncherState; send: Send }) {
  const dialog = useSheet()
  const cancel = () => send({ action: 'cancel' })
  return (
    <dialog ref={dialog} className="sheet bootstrap-consent" aria-labelledby="update-title" aria-describedby="update-help"
      onCancel={event => { event.preventDefault(); cancel() }}>
      <div className="sheet-inner">
        <header>
          <h2 id="update-title">发现新版逐光</h2>
          <button type="button" className="icon-button" aria-label="取消启动" onClick={cancel}><X aria-hidden /></button>
        </header>
        <div className="sheet-body bootstrap-details" id="update-help">
          <p>当前版本 {state.version}，可更新至 <strong>{state.availableVersion}</strong>。</p>
          <p>更新后逐光会重新打开，届时再点「开始游戏」。这次跳过会继续检查模组并启动游戏。</p>
        </div>
        <footer>
          <button className="button" onClick={() => send({ action: 'skipUpdate' })}>这次跳过</button>
          <button className="button" onClick={() => send({ action: 'acceptUpdate' })}><RefreshCw aria-hidden />立即更新</button>
        </footer>
      </div>
    </dialog>
  )
}

export function NicknameDialog({ state, send }: { state: LauncherState; send: Send }) {
  const dialog = useSheet()
  const [value, setValue] = useState(state.nickname ?? '')
  const [submitted, setSubmitted] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { field.current?.select() }, [])
  const name = value.trim()
  const problem = /^ZGA?1\./i.test(name) ? '这里填联机昵称，请勿粘贴激活码或查询码。'
    : name.length > 32 ? '玩家 ID 过长，请缩短后再保存。'
    : /[<>\\\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? '请去掉尖括号、反斜杠或不可见字符。'
    : value && !/[^\s\p{Mn}\p{Me}]/u.test(name) ? '请填写可见的联机昵称。' : ''
  const error = problem || (submitted === name && state.nicknameError)
  const cancel = () => send({ action: 'cancel' })
  return (
    <dialog ref={dialog} className="sheet nickname" aria-labelledby="nickname-title" aria-describedby="nickname-help"
      onCancel={event => { event.preventDefault(); cancel() }}>
      <form className="sheet-inner" autoComplete="off" onSubmit={event => {
        event.preventDefault()
        if (name && !problem && send({ action: 'saveNickname', nickname: name })) setSubmitted(name)
      }}>
        <header>
          <h2 id="nickname-title">{state.nickname ? '修改' : '设置'}玩家 ID</h2>
          <button type="button" className="icon-button" aria-label="关闭" onClick={cancel}><X aria-hidden /></button>
        </header>
        <div className="sheet-body">
          <p id="nickname-help">联机时，其他玩家会看到这个昵称。保存后可在「启动器设置」里修改。</p>
          <label htmlFor="nickname">玩家 ID</label>
          <div className="name-field" data-invalid={!!error}>
            <input id="nickname" ref={field} value={value} autoComplete="off" spellCheck={false} autoCapitalize="off"
              placeholder="给自己取一个联机昵称" aria-invalid={!!error} aria-describedby="nickname-note"
              onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }}
              onChange={event => setValue(event.target.value)} />
            <span aria-hidden>{name.length}/32</span>
          </div>
          <p id="nickname-note" role="status" data-invalid={!!error}>{error || '支持中文、英文和数字，无需填写 Steam ID。'}</p>
        </div>
        <footer>
          <button type="button" className="button" onClick={cancel}>{state.launchAfterNickname ? '暂不启动' : '取消'}</button>
          <button type="submit" className="button" disabled={!name || !!problem}>{state.launchAfterNickname ? '保存并继续' : '保存'}</button>
        </footer>
      </form>
    </dialog>
  )
}

export function BootstrapConsent({ send }: { send: Send }) {
  const dialog = useSheet()
  const cancel = () => send({ action: 'cancel' })
  return (
    <dialog
      className="sheet bootstrap-consent"
      aria-labelledby="bootstrap-heading"
      aria-describedby="bootstrap-details"
      ref={dialog}
      onCancel={event => {
        event.preventDefault()
        cancel()
      }}
    >
      <div className="sheet-inner">
        <header><h2 id="bootstrap-heading">安装联机引导？</h2></header>
        <div className="sheet-body bootstrap-details" id="bootstrap-details">
          <p>联机模组已同步。逐光将安装官方 <strong>BepInEx 5.4.17</strong> 引导，只在 Steam 游戏目录新增两个文件。</p>
          <BootstrapFiles />
          <p>已有文件不会被覆盖，原模组档案和游戏存档保持不变。</p>
          <p>引导默认关闭，直接从 Steam 启动游戏时不会启用。可在「启动器设置」中撤销。</p>
          <p className="notice">暂不安装会保留同步结果，并暂停自动启动。</p>
        </div>
        <footer>
          <button type="button" className="button" onClick={cancel}>暂不安装</button>
          <button type="button" className="button" onClick={() => send({ action: 'installLaunch' })}>同意安装并启动</button>
        </footer>
      </div>
    </dialog>
  )
}

function Changes({ state }: { state: LauncherState }) {
  const [onlyChanged, setOnlyChanged] = useState(false)
  const changed = state.mods.filter(mod => mod.changed)
  const list = onlyChanged ? changed : [...changed, ...state.mods.filter(mod => !mod.changed)]
  if (!state.mods.length) return <p>尚未获取联机模组清单。同步模组后再查看。</p>
  return (
    <>
      <div className="changes-head">
        <span>共 {state.mods.length} 个联机模组，{state.changed} 个文件变更</span>
        <label className="check">
          <input type="checkbox" checked={onlyChanged} onChange={event => setOnlyChanged(event.target.checked)} />
          只看本次下载（{changed.length}）
        </label>
      </div>
      <ul className="mod-list">
        {list.map(mod => (
          <li key={mod.id}>
            <span>{mod.id}</span>
            <code>{mod.version}</code>
            <span className={mod.changed ? 'updated' : undefined}>{mod.changed ? '已请求下载' : '未下载'}</span>
          </li>
        ))}
      </ul>
      {!list.length && <p>本次没有请求下载模组包。</p>}
    </>
  )
}

export function Panel({
  page,
  state,
  send,
  inspect,
  go,
  close
}: {
  page: Page
  state: LauncherState
  send: Send
  inspect?: () => void
  go: (page: Page) => void
  close: (resume?: boolean) => void
}) {
  const dialog = useSheet()
  const confirm = page === 'rollback' || page === 'forget' || page === 'removeBootstrap'
  const available = ['ready', 'countdown', 'rolledBack', 'error'].includes(state.phase)
  const busy = !available && state.phase !== 'running'
  const canRollback = available && state.canRollback
  const canRemove = (available || state.phase === 'setup') && state.installation?.managed && state.installation.kind !== 'busy'
  useEffect(() => {
    dialog.current?.querySelector<HTMLButtonElement>('.icon-button')?.focus()
  }, [page])
  return (
    <dialog
      className={page === 'changes' ? 'sheet wide' : 'sheet'}
      aria-labelledby="panel-heading"
      ref={dialog}
      onCancel={event => {
        event.preventDefault()
        close()
      }}
    >
      <div className="sheet-inner">
        <header>
          <h2 id="panel-heading">{titles[page]}</h2>
          <button className="icon-button" aria-label="关闭" onClick={() => close()}><X aria-hidden="true" /></button>
        </header>
        <div className="sheet-body">
          {page === 'help' ? (
            <ol className="guide">
              <li>请先安装正版 Steam 版《戴森球计划》，登录 Steam 并退出游戏。无需安装 r2modman。</li>
              <li>核对左上角的房主站点，粘贴 ZG1. 开头的激活码。ZGA1. 开头的查询码仅用于网页查进度。启用设备验证时，首次同步会绑定当前 Windows 账号和设备。</li>
              {state.hasProfile ? (
                <li>本机已有独立档案，重新绑定后会继续使用该档案并保留原设置。</li>
              ) : (
                <li>想带入个人模组和汉化，可以选择原模组档案并勾选带入。逐光会使用独立副本。</li>
              )}
              <li>点「仅同步模组」，同步完成后点「开始游戏」。如果缺少联机引导，请确认安装。可在「启动器设置」中撤销逐光安装的引导。</li>
              <li>已有联机昵称会自动沿用。还没取名时，请在启动前设置玩家 ID。之后可在「启动器设置」修改。</li>
              <li>进入「多人游戏 → 加入游戏」，确认房间域名。启用设备验证时密码留空，其他房间按房主说明加入。</li>
              <li>遇到问题可点「入服检查」，复制房间地址或把检查摘要发给房主。检查会取消本次倒计时，不会绑定设备、安装模组或启动游戏。</li>
              <li>自动启动默认关闭。开启后，下次打开逐光会先同步模组，再启动游戏。倒计时期间可以取消。</li>
            </ol>
          ) : page === 'changes' ? (
            <Changes state={state} />
          ) : page === 'settings' ? (
            <>
              {state.hasProfile && <div className="settings-row name-settings">
                <div><h3>玩家 ID</h3><p><bdi>{state.nickname || '首次启动前请设置联机昵称'}</bdi></p></div>
                <button className="button" disabled={!available || state.phase === 'error'}
                  onClick={() => { if (send({ action: 'editNickname' })) close(false) }}>
                  {state.nickname ? '修改玩家 ID' : '设置玩家 ID'}
                </button>
              </div>}
              <label className="check">
                <input
                  type="checkbox"
                  checked={state.autoLaunch}
                  onChange={event => {
                    const autoLaunch = event.target.checked
                    send({ action: 'settings', autoLaunch })
                  }}
                  disabled={busy}
                />
                以后自动同步并启动游戏
              </label>
              <div className="settings-row">
                <div>
                  <label className="check">
                    <input type="checkbox" checked={state.autoUpdate ?? true}
                      disabled={busy}
                      onChange={event => send({ action: 'updatePreference', autoUpdate: event.target.checked })} />
                    自动更新启动器
                  </label>
                  <p>当前版本 {state.version}。{state.autoUpdate === false ? '已关闭自动更新，可手动检查。' : '打开逐光时自动更新，退出游戏后若有新版，下次启动游戏前会询问。'}</p>
                </div>
                <button className="button" disabled={!available}
                  onClick={() => { if (send({ action: 'checkUpdate' })) close(false) }}>
                  <RefreshCw aria-hidden />检查更新
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <h3><label htmlFor="update-channel">启动器更新通道</label></h3>
                  <p>{state.updateChannel === 'stable' ? '保留已安装的版本，等更新的正式版发布再升级。' :
                    '只影响逐光更新，联机模组始终按服务器要求同步。'}</p>
                </div>
                <select id="update-channel" value={state.updateChannel ?? 'follow'} disabled={busy}
                  onChange={event => {
                    const updateChannel = event.target.value
                    if (updateChannel === 'follow' || updateChannel === 'stable' || updateChannel === 'beta')
                      send({ action: 'updateChannel', updateChannel })
                  }}>
                  <option value="follow">跟随服主{state.hostChannel === 'beta' ? '（Beta）' : state.hostChannel === 'stable' ? '（正式版）' : ''}</option>
                  <option value="stable">正式版</option>
                  <option value="beta">Beta</option>
                </select>
              </div>
              <div className="settings-row">
                <div>
                  <h3>联机环境</h3>
                  <p>核对设备、模组和房间地址。检查会取消本次倒计时。</p>
                </div>
                <button className="button" disabled={!inspect} onClick={inspect}>
                  <ClipboardCheck aria-hidden />入服检查
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <h3>独立模组档案</h3>
                  <p>在这里添加个人模组、汉化和配置。</p>
                </div>
                <button className="button" disabled={!state.hasProfile || busy} onClick={() => send({ action: 'openFolder' })}>
                  <FolderOpen aria-hidden="true" />打开档案
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <h3>回滚档案</h3>
                  <p>{state.canRollback ? '恢复上一版联机模组，暂停自动启动。' : '暂无可用备份。'}</p>
                </div>
                <button className="button" disabled={!canRollback} onClick={() => go('rollback')}>
                  <History aria-hidden="true" />回滚档案
                </button>
              </div>
              {state.installation?.managed && (
                <div className="settings-row bootstrap-settings">
                  <div>
                    <h3>联机引导</h3>
                    <p>{state.phase === 'running' || state.installation.kind === 'busy'
                      ? '请先退出游戏再撤销引导。' : '逐光已安装 BepInEx 5.4.17 引导。'}</p>
                  </div>
                  <button className="button" disabled={!canRemove} onClick={() => go('removeBootstrap')}>
                    <Undo2 aria-hidden />撤销引导
                  </button>
                </div>
              )}
              <div className="settings-row">
                <div>
                  <h3>更换邀请</h3>
                  <p>仅移除本机邀请。换电脑时，请房主撤销旧邀请并重新签发。</p>
                </div>
                <button className="button" disabled={!available} onClick={() => go('forget')}>
                  <Unlink aria-hidden="true" />解除绑定
                </button>
              </div>
              {!available && <p className="notice">请先退出游戏并等待同步完成，再更新、回滚或解除绑定。</p>}
            </>
          ) : page === 'rollback' ? (
            <p>独立档案中的联机模组将恢复到上一个版本，自动启动会暂停。个人文件和原档会保留。再次同步会重新应用房主版本。</p>
          ) : page === 'removeBootstrap' ? (
            <div className="bootstrap-details">
              <p>仅移除逐光在 Steam 游戏目录中安装的两个引导文件。</p>
              <BootstrapFiles />
              <p>模组档案和游戏存档会保留，自动启动将暂停。下次通过逐光启动时，若缺少引导，会再次请你确认安装。</p>
            </div>
          ) : (
            <p>解除后需要重新输入邀请才能同步和启动。本机的独立档案和原档都会保留。</p>
          )}
        </div>
        <footer>
          {page === 'help' && inspect &&
            <button className="button" onClick={inspect}><ClipboardCheck aria-hidden />入服检查</button>}
          {page === 'help' && !state.bound && canRemove &&
            <button className="button" onClick={() => go('removeBootstrap')}>撤销引导</button>}
          {state.phase === 'countdown' && <span className="notice">启动倒计时已暂停</span>}
          {confirm ? (
            <>
              <button className="button" onClick={() => go(state.bound ? 'settings' : 'help')}>返回</button>
              <button
                className="button danger"
                disabled={page === 'rollback' ? !canRollback : page === 'removeBootstrap' ? !canRemove : !available}
                onClick={() => {
                  if (send({ action: page })) close(false)
                }}
              >
                {page === 'rollback' ? '确认回滚' : page === 'removeBootstrap' ? '确认撤销' : '确认解除绑定'}
              </button>
            </>
          ) : (
            <button className="button" onClick={() => close()}>
              {state.phase === 'countdown' ? '继续倒计时' : '完成'}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  )
}
