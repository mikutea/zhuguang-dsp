import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Boxes, Network, ShieldCheck, Sparkle } from 'lucide-react'
import type { LauncherState } from '../../shared/launcher.js'
import { exportLanPack, issue } from './data.js'
import { Banner, Button, Copy, Sheet } from './ui.js'
import './lan-export.css'

export function LanExport({ local, name, seed, mods, disabled }: {
  local: NonNullable<LauncherState['local']>
  name: string
  seed: string
  mods: string[]
  disabled: boolean
}) {
  const [confirm, ask] = useState(false)
  const [busy, wait] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const [error, warn] = useState('')
  const [file, show] = useState<{ hash: string; count: number }>()
  const locked = busy || disabled || !local.address || !mods.length
  useEffect(() => () => pending.current?.abort(), [])

  const close = () => {
    pending.current?.abort()
    ask(false)
  }
  const save = async () => {
    if (pending.current || locked) return
    const job = new AbortController()
    pending.current = job
    wait(true)
    warn('')
    show(undefined)
    try {
      const pack = await exportLanPack(local.base, local.revision, job.signal)
      if (!job.signal.aborted) {
        show(pack)
        ask(false)
      }
    } catch (e) {
      if (!job.signal.aborted) warn(issue(e))
    } finally {
      wait(false)
      pending.current = null
    }
  }

  return (
    <section className="lan-export" aria-label="局域网联机">
      <div className="lan-orbit">
        <div className="lan-heading">
          <span><Sparkle aria-hidden="true" />逐光 &nbsp;/&nbsp; ZHUGUANG</span>
          <h3>局域网联机</h3>
        </div>
        <div className="lan-room">
          <strong>{name}</strong>
          {seed && <span>星团 {seed}</span>}
        </div>
        <div className="lan-facts">
          <span>
            <Network aria-hidden="true" />
            {local.address}
            {local.address && <Copy text={local.address} label="复制地址" />}
          </span>
          <span><Boxes aria-hidden="true" />{mods.length} 个客户端模组</span>
        </div>
        <Button tone="accent" icon={ArrowDownToLine} disabled={locked}
          onClick={() => { warn(''); ask(true) }}>导出局域网包</Button>
      </div>
      {!mods.length ? (
        <Banner kind="warn">尚无可分享的模组，请先在「模组」中核对启用状态和适用端。</Banner>
      ) : file && !disabled ? (
        <div className="lan-receipt" role="status">
          <strong><ShieldCheck aria-hidden="true" />已校验 {file.count} 个包，已发起下载</strong>
          <p>私发 world.zglan 给玩家。请另用可信渠道发送以下完整 SHA-256。</p>
          <div><code>{file.hash}</code><Copy text={file.hash} label="复制完整 SHA-256" /></div>
        </div>
      ) : (
        <p className="secondary small lan-note">
          将 world.zglan 私发给同一局域网的玩家，用逐光局域网版打开。地址或模组变化后请重新导出。
        </p>
      )}
      {confirm && (
        <Sheet title="核对局域网包" close={close} footer={<>
          <Button onClick={close}>取消</Button>
          <Button tone="accent" onClick={() => void save()} disabled={locked}>
            {busy ? '正在校验…' : '确认并下载'}
          </Button>
        </>}>
          <div className="lan-manifest">
            <strong>{name}</strong>
            <span><Network aria-hidden="true" />{local.address}</span>
          </div>
          <p>world.zglan 包含服名、内网地址和以下 {mods.length} 个客户端模组。请核对版本和分享许可，只发给受邀玩家。</p>
          <ul className="lan-mods">{mods.map(m => <li key={m}>{m}</li>)}</ul>
          <p className="small secondary">不含房间密码、存档或管理密钥。导出不会开放后台端口。玩家仍需通过游戏自身的入房检查。</p>
          {error && <Banner kind="warn">{error}</Banner>}
        </Sheet>
      )}
    </section>
  )
}
