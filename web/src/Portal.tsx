import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Download, Orbit, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { Admission } from './Admission.js'
import { useRelease } from './playerDownload.js'
import { watchPortalBuild } from './portalLifecycle.js'
import { publicName } from './site.js'
import './join.css'

function PlayerDesk() {
  const {release,busy,progressText,download,refresh,message} = useRelease()
  const [update,setUpdate] = useState('')
  useEffect(()=>watchPortalBuild(setUpdate),[])
  const [dialog,open] = useState<'apply'|'lookup'|undefined>(()=> location.hash==='#apply'?'apply':undefined)
  useEffect(()=>{
    document.title = publicName + ' · 玩家入口'
    const start=()=>{ if(location.hash==='#apply') open(d=>d ?? 'apply') }
    addEventListener('hashchange',start)
    return ()=>removeEventListener('hashchange',start)
  },[])
  function close() {
    open(undefined)
    if (location.hash==='#apply') history.replaceState(null,'',location.pathname)
  }
  return <main className="portal">
    <section className="join" aria-labelledby="world">
      <div className="join-kicker"><Orbit size={24}/>戴森球计划<span/>多人联机</div>
      <h1 id="world">{publicName}</h1>
      <p>提交申请后请保存查询码。房主通过后，用查询码领取个人邀请，再到游戏电脑上同步模组。</p>
      <div className="join-actions">
        <button className="start" onClick={()=>open('apply')}>申请入服 <ArrowRight/></button>
        <button onClick={()=>open('lookup')}><Search/> 查询进度</button>
      </div>
      <div className="join-download">
        {release ? <>
          <button onClick={()=>void download()}><Download/>
            {busy ? progressText : '下载 Windows 启动器'}</button>
          <span>x64 · v{release.version} · {(release.size / 1048576).toFixed(1)} MB</span>
          <details><summary><ShieldCheck/> 文件校验</summary><code>SHA-256 {release.sha256}</code></details>
        </> : release === undefined ? <span>正在查询启动器版本…</span> :
          <><span>房主尚未发布可用的启动器。</span>
            <button onClick={()=>void refresh()}><RefreshCw/>重新检查</button></>}
        <p role="status">{message}</p>
        {update && !dialog && !busy && <button onClick={()=>location.reload()}><RefreshCw/> 有新版本，刷新页面</button>}
      </div>
    </section>
    {dialog && <Admission start={dialog} close={close}/>}
  </main>
}
createRoot(document.getElementById('root')!).render(<PlayerDesk/>)
