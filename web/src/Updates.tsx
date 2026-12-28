import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpFromLine,
  CloudDownload,
  Globe,
  History,
  LoaderCircle,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2
} from 'lucide-react'
import type { UpdateAction, UpdatePolicy, UpdatesView } from '../../shared/updates.js'
import { ApiIssue, issue, request } from './data.js'
import { bytes, stamp } from './format.js'
import { Banner, Button, Fault, Loading, Sheet, type PageProps } from './ui.js'
import './updates.css'

const endpoint = 'system/update'
const channels = { portable: '便携版', managed: '托管安装', source: '源码或定制版', demo: '演示环境' }
const modes = { manual: '手动', notify: '仅提醒', idle: '空服自动更新' }
const confirmations = {
  install: '安装更新',
  rollback: '回退版本',
  publish: '发布站点',
  discard: '清除更新包'
}
type ConfirmAction = keyof typeof confirmations
type Upload = { action: 'import'; release: File; archive: File }
type Operation = UpdateAction | Upload
type Dialog = { action: ConfirmAction; basis: UpdatesView } | { action: 'import' }

function inProgress({ status }: UpdatesView) {
  return status === 'checking' || status === 'downloading' || status === 'restarting'
}

async function send(operation: Operation, signal: AbortSignal) {
  const options = { method: 'POST', redirect: 'error', signal } as const
  if (operation.action !== 'import')
    return request<UpdatesView>(endpoint, {
      ...options,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation)
    })

  // The signature covers the exact release file. Never reserialize its JSON.
  const raw = new Uint8Array(await operation.release.arrayBuffer())
  const encoded = btoa(String.fromCharCode(...raw))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
  return request<UpdatesView>(endpoint + '/import', {
    ...options,
    headers: { 'Content-Type': 'application/octet-stream', 'x-zhuguang-release': encoded },
    body: operation.archive
  })
}

function useUpdates(revision: number) {
  const [view, setView] = useState<UpdatesView>()
  const [readError, setReadError] = useState('')
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState<Operation['action']>()
  const [retry, setRetry] = useState(0)
  const mutation = useRef<AbortController | null>(null)
  const original = useRef<string | null>(null)
  const refresh = () => setRetry(n => n + 1)
  useEffect(() => () => mutation.current?.abort(), [])
  useEffect(() => {
    if (pending) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    // Only poll local status. Never replay a check, upload or installation.
    const read = async () => {
      let delay = 3000
      try {
        const result = await request<UpdatesView>(endpoint, {
          cache: 'no-store',
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
        })
        if (signal.aborted || mutation.current) return
        original.current ??= result.current
        setView(result)
        setReadError('')
        delay = inProgress(result) ? 1500 : 12000
      } catch (error) {
        if (!signal.aborted && !mutation.current) setReadError(issue(error))
      }
      if (!signal.aborted) timer = window.setTimeout(read, delay)
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [pending, revision, retry])
  const submit = async (op: Operation) => {
    if (!view || mutation.current || inProgress(view) || readError || view.channel === 'demo') return false
    const controller = new AbortController()
    mutation.current = controller
    setPending(op.action)
    setProblem('')
    try {
      const response = await send(op, AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]))
      if (controller.signal.aborted) return false
      setView(response)
      return true
    } catch (error) {
      if (!controller.signal.aborted)
        setProblem(
          error instanceof ApiIssue && error.code !== 'FORMAT'
            ? issue(error)
            : '未收到操作结果，正在重新连接。请核对当前版本和更新记录，避免重复操作。'
        )
      return false
    } finally {
      mutation.current = null
      if (!controller.signal.aborted) setPending(undefined)
    }
  }
  const changed = !!view && original.current !== view.current
  return { view, pending, readError, refresh, problem, setProblem, submit, changed }
}

function FileChoice({
  label,
  note,
  file,
  accept,
  disabled,
  change
}: {
  label: string
  note: string
  file?: File
  accept: string
  disabled: boolean
  change: (file?: File) => void
}) {
  return (
    <label className="update-file">
      <strong>{label}</strong>
      <span>{note}</span>
      <span className="update-picker">
        <input
          type="file"
          aria-label={label}
          accept={accept}
          disabled={disabled}
          onChange={event => change(event.currentTarget.files?.[0])}
        />
        <span>选择文件</span>
        <span>{file ? file.name + ' · ' + bytes(file.size) : '未选择文件'}</span>
      </span>
    </label>
  )
}

function OfflineFiles({
  siteOnly,
  disabled,
  pending,
  error,
  close,
  submit
}: {
  siteOnly: boolean
  disabled: boolean
  pending: boolean
  error: string
  close: () => void
  submit: (op: Upload) => void
}) {
  const [release, setRelease] = useState<File>()
  const [archive, setArchive] = useState<File>()
  const invalid =
    release && (!release.size || release.size > 16 * 1024)
      ? '签名清单不能为空，且不能超过 16 KiB。'
      : archive && (!archive.size || archive.size > 192 * 1024 ** 2)
        ? '更新包不能为空，且不能超过 192 MiB。'
        : ''
  return (
    <Sheet
      title="导入离线包"
      close={close}
      footer={
        <>
          <Button onClick={close}>{pending ? '收起' : '取消'}</Button>
          <Button
            tone="accent"
            disabled={disabled || !release || !archive || !!invalid}
            onClick={() => release && archive && submit({ action: 'import', release, archive })}
          >
            {pending ? '正在导入并校验…' : '导入并校验'}
          </Button>
        </>
      }
    >
      <p>选择同一版本的签名清单和一个原始 ZIP 包，无需解压。导入后仍需手动安装或发布。</p>
      <FileChoice
        label="签名清单"
        note="zhuguang-stable.json · 最大 16 KiB"
        accept=".json,application/json"
        file={release}
        disabled={pending}
        change={setRelease}
      />
      <FileChoice
        label="更新包"
        note={(siteOnly ? '仅玩家站点 Site' : '控制台 Host 或玩家站点 Site') + ' · 最大 192 MiB'}
        accept=".zip,application/zip"
        file={archive}
        disabled={pending}
        change={setArchive}
      />
      {(invalid || error) && <Banner kind="error">{invalid || error}</Banner>}
    </Sheet>
  )
}

function Policy({
  view,
  disabled,
  draft,
  edit,
  save
}: {
  view: UpdatesView
  disabled: boolean
  draft?: UpdatePolicy
  edit: (next?: UpdatePolicy) => void
  save: (next: UpdatePolicy) => void
}) {
  const policy = draft ?? view.policy
  const { mode, locked, syncSite } = policy
  const hostAuto = view.channel === 'portable' || view.channel === 'managed'
  const hints = {
    manual: '仅在你主动检查或下载时访问 GitHub。',
    notify: '定期访问 GitHub 检查新版本，由你决定何时安装。',
    idle: hostAuto
      ? '定期检查 GitHub。空服且没有运行任务时自动下载安装，控制台会短暂重启。'
      : '定期检查 GitHub，空服时仅自动发布玩家站点。控制台仍需手动升级。'
  }
  return (
    <section className="update-policy">
      <h3>
        <Settings2 />
        更新策略
      </h3>
      <div
        className="update-modes"
        role="radiogroup"
        aria-label="更新策略"
        aria-describedby="update-mode-hint"
      >
        {(Object.keys(modes) as UpdatePolicy['mode'][]).map(option => (
          <label key={option}>
            <input
              type="radio"
              name="update-mode"
              value={option}
              disabled={disabled || (option === 'idle' && !hostAuto && !view.siteConfigured)}
              checked={mode === option}
              onChange={() =>
                edit({
                  ...policy,
                  mode: option,
                  syncSite: option === 'idle' && view.siteConfigured && (!hostAuto || syncSite)
                })
              }
            />
            {modes[option]}
          </label>
        ))}
      </div>
      <p className="secondary small" id="update-mode-hint">
        {view.channel === 'demo' ? '正式安装后可选择手动检查、仅提醒或空服自动更新。' : hints[mode]}
      </p>
      {mode === 'idle' && hostAuto && view.siteConfigured && (
        <label className="update-toggle">
          同时自动发布玩家站点
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={syncSite}
            disabled={disabled}
            onChange={e => edit({ ...policy, syncSite: e.currentTarget.checked })}
          />
        </label>
      )}
      <label className="update-toggle">
        <span>
          锁定当前版本<small>保留检查，暂停安装与站点发布。</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={locked}
          disabled={disabled}
          onChange={e => edit({ ...policy, locked: e.currentTarget.checked })}
        />
      </label>
      <div className="row right">
        {draft && (
          <Button tone="plain" disabled={disabled} onClick={() => edit()}>
            撤销
          </Button>
        )}
        <Button
          icon={Save}
          disabled={disabled || !draft}
          tone={draft ? 'accent' : 'normal'}
          onClick={() => save(policy)}
        >
          保存策略
        </Button>
      </div>
    </section>
  )
}

function allowed(action: ConfirmAction, view: UpdatesView) {
  if (action === 'install') return !!view.latest && view.installable
  if (action === 'publish') return !!view.latest && view.publishable
  if (action === 'rollback') return !!view.previous && view.rollbackable
  return !!view.source
}

function Confirmation({
  dialog: { action, basis },
  view,
  disabled,
  pending,
  error,
  close,
  submit
}: {
  dialog: Exclude<Dialog, { action: 'import' }>
  view: UpdatesView
  disabled: boolean
  pending: boolean
  error: string
  close: () => void
  submit: (op: UpdateAction) => void
}) {
  const rollback = action === 'rollback'
  const publish = action === 'publish'
  const discard = action === 'discard'
  const target = (rollback ? basis.previous : basis.latest) ?? ''
  const from = publish ? basis.siteVersion : basis.current
  const invalid =
    !allowed(action, view) ||
    basis.current !== view.current ||
    (rollback
      ? target !== view.previous
      : basis.latest !== view.latest ||
        basis.source !== view.source ||
        basis.offlineKind !== view.offlineKind ||
        basis.checkedAt !== view.checkedAt ||
        (publish && from !== view.siteVersion))
  return (
    <Sheet
      title={confirmations[action] + '？'}
      close={close}
      footer={
        <>
          <Button onClick={close}>{pending ? '收起' : '取消'}</Button>
          <Button
            tone="accent"
            disabled={disabled || invalid}
            onClick={() => submit(discard ? { action } : { action, version: target })}
          >
            {pending ? '正在提交…' : '确认' + confirmations[action]}
          </Button>
        </>
      }
    >
      <strong className="row">
        {discard ? '待用版本' : publish ? '玩家站点' : '逐光控制台'}
        {!discard && (
          <>
            {from ?? '尚未发布'}
            <ArrowRight aria-label="切换至" />
          </>
        )}
        {target}
      </strong>
      <Banner kind="warn">
        {discard
          ? '将清除本次检查结果和待用更新包。已安装的版本和回退副本会保留。'
          : publish
            ? '玩家站点将切换到新版本。此操作不会重启控制台或游戏。'
            : '控制台会短暂重启，页面将自动重新连接，可能需要重新登录。不会重启游戏或改动存档。'}
      </Banner>
      {(error || invalid) && (
        <Banner kind="error">{error || '版本或可用状态已变化，请关闭后重新确认。'}</Banner>
      )}
    </Sheet>
  )
}

export default function Updates({ revision, notify }: PageProps) {
  const { view, pending, readError, refresh, problem, setProblem, submit, changed } = useUpdates(revision)
  const [draft, edit] = useState<UpdatePolicy>()
  const [dialog, setDialog] = useState<Dialog>()
  const reconnect = view?.status === 'restarting' || (view?.status === 'downloading' && !!readError)
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    if (!reconnect) return setWaiting(false)
    const timer = window.setTimeout(() => setWaiting(true), 45000)
    return () => window.clearTimeout(timer)
  }, [reconnect])
  // Reload the new assets only after observing the version change. A policy
  // draft or file selection must survive a background upgrade.
  useEffect(() => {
    if (!changed || draft || dialog || pending || reconnect) return
    const timer = window.setTimeout(() => location.reload(), 2500)
    return () => window.clearTimeout(timer)
  }, [changed, draft, dialog, pending, reconnect])
  if (!view) return readError ? <Fault error={readError} retry={refresh} /> : <Loading />
  const { current, latest, previous, source, offlineKind, policy, siteVersion, siteConfigured } = view
  const demo = view.channel === 'demo'
  const active = !!pending || inProgress(view)
  const pause = demo || active || !!readError
  const disabled = pause || changed
  const showInstall = !!latest && offlineKind !== 'site' && (view.installable || latest !== current)
  const origin = source === 'offline' ? '离线包' : source === 'github' ? 'GitHub' : ''
  const open = (action: ConfirmAction | 'import') => {
    setProblem('')
    setDialog(action === 'import' ? { action } : { action, basis: view })
  }
  const close = () => {
    setProblem('')
    setDialog(undefined)
  }
  const execute = async (op: Operation) => {
    if (pause || (changed && op.action !== 'policy') || !(await submit(op))) return
    setDialog(undefined)
    if (op.action === 'policy') {
      edit(undefined)
      notify('已保存更新策略')
    }
  }
  const dialogProps = {
    close,
    disabled,
    pending: !!pending,
    error: changed ? '控制台版本已变化，请关闭后重新载入。' : readError || problem,
    submit: execute
  }
  let status = view.message
  if (demo) status = '演示环境仅供查看，不会联网检查或安装更新。'
  else if (pending === 'import') status = '正在导入并校验离线包，请保留此页面。'
  else if (reconnect) status = '正在等待控制台重新连接。游戏进程不受影响，请勿重复操作。'
  else if (changed)
    status =
      '控制台已切换到 ' +
      current +
      '。' +
      (draft ? '策略草稿已保留，保存或撤销后会自动刷新页面。' : '正在重新载入页面…')
  return (
    <div className="updates">
      <div className="update-release">
        <div>
          <h2>
            逐光控制台 <strong>{current}</strong>
            {policy.locked && (
              <span>
                <Lock />
                已锁定
              </span>
            )}
          </h2>
          <p className="secondary small">
            {channels[view.channel]} · {view.checkedAt ? '上次检查 ' + stamp(view.checkedAt) : '尚未检查'}
          </p>
        </div>
        <div className="row">
          {showInstall && (
            <Button
              icon={CloudDownload}
              tone="accent"
              disabled={disabled || !allowed('install', view)}
              onClick={() => open('install')}
            >
              安装更新
            </Button>
          )}
          <Button
            icon={RefreshCw}
            tone={showInstall ? 'normal' : 'accent'}
            disabled={disabled}
            onClick={() => execute({ action: 'check' })}
          >
            {pending === 'check' || view.status === 'checking' ? '正在检查…' : '检查更新'}
          </Button>
          <Button icon={ArrowUpFromLine} disabled={disabled} onClick={() => open('import')}>
            导入离线包
          </Button>
        </div>
      </div>
      <div className="update-feedback">
        {latest && (
          <div className="between">
            <strong>
              {offlineKind === 'site' ? '玩家站点' : offlineKind === 'host' ? '控制台' : '发布版本'} {latest}
              {origin && <span className="secondary"> · {origin}</span>}
            </strong>
            <button
              className="text-link small"
              disabled={disabled || !source}
              onClick={() => open('discard')}
            >
              {source === 'offline' ? '移除离线包' : '清除检查结果'}
            </button>
          </div>
        )}
        <div role="status" className="update-message" data-status={view.status}>
          {active && <LoaderCircle className="spin" />}
          <p>{status}</p>
        </div>
        {(waiting || (changed && !draft)) && (
          <button className="text-link" onClick={() => location.reload()}>
            重新载入控制台
          </button>
        )}
        {!demo && !reconnect && view.blocked && view.blocked !== view.message && (
          <p className="update-blocked">{view.blocked}</p>
        )}
        {!dialog && readError && !reconnect && <Fault error={readError} retry={refresh} />}
        {!dialog && problem && <Banner kind="error">{problem}</Banner>}
      </div>
      <div className="update-columns">
        <Policy
          view={view}
          disabled={pause || (changed && !draft)}
          draft={draft}
          edit={next =>
            edit(
              next &&
                (next.mode !== policy.mode ||
                  next.locked !== policy.locked ||
                  next.syncSite !== policy.syncSite)
                ? next
                : undefined
            )
          }
          save={policy => execute({ action: 'policy', policy })}
        />
        <div className="update-tools">
          <section>
            <h3>
              <Globe />
              玩家站点
            </h3>
            <div className="between">
              <div>
                <strong>{siteConfigured ? (siteVersion ?? '尚未发布') : '未配置站点'}</strong>
                <p className="secondary small">
                  {siteConfigured ? '可单独发布，不重启控制台。' : '配置玩家站点后可单独发布。'}
                </p>
              </div>
              <Button disabled={disabled || !allowed('publish', view)} onClick={() => open('publish')}>
                发布站点
              </Button>
            </div>
          </section>
          <section>
            <h3>
              <RotateCcw />
              版本回退
            </h3>
            <div className="between">
              <div>
                <strong>{previous ? '上一版本 ' + previous : '暂无回退副本'}</strong>
                <p className="secondary small">只回退控制台，不改动游戏存档。</p>
              </div>
              <Button disabled={disabled || !allowed('rollback', view)} onClick={() => open('rollback')}>
                回退版本
              </Button>
            </div>
          </section>
        </div>
      </div>
      <details className="update-history">
        <summary>
          <History />
          更新记录 <span>（{view.history.length}）</span>
        </summary>
        {view.history.length ? (
          <ol>
            {view.history.map(({ at, message }, i) => (
              <li key={at + '-' + i}>
                <time dateTime={at}>{stamp(at, true)}</time>
                <span>{message}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="secondary small">暂无更新记录</p>
        )}
      </details>
      {dialog &&
        (dialog.action === 'import' ? (
          <OfflineFiles {...dialogProps} siteOnly={view.channel === 'source'} />
        ) : (
          <Confirmation {...dialogProps} dialog={dialog} view={view} />
        ))}
    </div>
  )
}
