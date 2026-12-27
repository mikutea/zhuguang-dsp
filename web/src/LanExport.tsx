import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Network } from 'lucide-react'
import type { LauncherState } from '../../shared/launcher.js'
import { exportLanPack, issue } from './data.js'
import { Banner, Button, Copy, Sheet } from './ui.js'

export function LanExport({local, mods, disabled}: {
  local: NonNullable<LauncherState['local']>
  mods: string[]
  disabled: boolean
}) {
  const [confirm,ask] = useState(false)
  const [busy,wait] = useState(false)
  const pending=useRef<AbortController | null>(null)
  const [error,warn] = useState('')
  const [file,show]=useState<{hash:string; count:number}>()
  useEffect(()=>()=>pending.current?.abort(),[])
  const close=()=>{pending.current?.abort();ask(false)}
  const save=async()=>{
    if (pending.current) return
    const job = new AbortController()
    pending.current = job
    wait(true)
    warn('')
    show(undefined)
    try {
      const pack=await exportLanPack(local.base,local.revision,job.signal)
      if (!job.signal.aborted){show(pack);ask(false)}
    } catch (e) {
      if (!job.signal.aborted) warn(issue(e))
    } finally {wait(false); pending.current=null}
  }
  return <div className="stack compact">
    <h3><Network/> 局域网联机</h3>
    <p className="small secondary">把模组包私发给同一网络的玩家。玩家用逐光局域网版打开，核对校验值后同步。更换模组后请重新出包。</p>
    <div className="row">
      <Button tone="accent" icon={ArrowDownToLine} disabled={busy || disabled || !mods.length}
        onClick={()=>{warn('');ask(true)}}>导出局域网包</Button>
    </div>
    {file && <div className="stack compact">
      <Banner kind="success">已核验 {file.count} 个包并发起下载。请另用可信渠道告知玩家以下 SHA-256。</Banner>
      <div className="row"><code style={{overflowWrap:'anywhere',minWidth:0,fontSize:'13px'}}>{file.hash}</code>
        <Copy text={file.hash} label="复制完整 SHA-256"/></div>
    </div>}
    {confirm && <Sheet title="核对局域网包" close={close} footer={<>
        <Button onClick={close}>取消</Button>
        <Button tone="accent" onClick={()=>void save()} disabled={busy}>{busy?'正在校验…':'确认并下载'}</Button>
      </>}>
      <p>world.zglan 含本服名称、局域网地址 {local.address} 和以下客户端模组。请确认这些模组允许分享，只交给受邀玩家。</p>
      <ul>{mods.map(m=><li key={m}>{m}</li>)}</ul>
      <p className="small secondary">不含房间密码、存档或管理密钥。导出不会打开后台端口。玩家仍需通过游戏自身的入房检查。</p>
      {error && <Banner kind="warn">{error}</Banner>}
    </Sheet>}
  </div>
}
