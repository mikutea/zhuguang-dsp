import {randomUUID,randomBytes,generateKeyPairSync,sign} from 'node:crypto'
import {spawn} from 'node:child_process'
import {join,resolve} from 'node:path'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {copyFile,readFile,writeFile,mkdir,readdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {Control} from '../../server/control.ts'
import {buildServer} from '../../server/api.ts'
import {demoConfig} from '../../server/config.ts'
import {hashPassword} from '../../server/auth.ts'
import {catalog} from '../../server/addons/catalog.ts'
import {zip} from '../../server/addons/archive.ts'
import {sha} from '../../server/addons/files.ts'

// Run against an isolated package fixture with the approved, real launch catalog.
// The production signing key, accounts, configuration and game are never used.
const [root,source,approved,program,peer,managed,plugins]=process.argv.slice(2).map(v=>resolve(v))
await mkdir(root)
const cfg=demoConfig(root)
const control=await Control.open(cfg,undefined,false)
const pass=randomUUID()
const host='example.invalid'
const origin='https://'+host
Object.assign(cfg,{publicOrigin:origin,mode:'windows',passwordHash:await hashPassword(pass),packagesDir:join(source,'packages')})
const dir=join(root,'launcher-release')
const gate=join(root,'game-entry')
await mkdir(dir)
await mkdir(gate,{mode:0o700})
await writeFile(join(gate,'broker.key'),randomBytes(32),{mode:0o600})
const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
await writeFile(join(dir,'signing.key'),privateKey.export({type:'pkcs8',format:'der'}),{mode:0o600})
for(const file of await readdir(approved)) {
  if (/^(?:catalog\.json|[a-f0-9]{64}\.dll)$/.test(file)) await copyFile(join(approved,file),join(dir,file))
}
const cat=await readFile(join(dir,'catalog.json'))
const inert=randomBytes(128)
const {version}=JSON.parse(await readFile(new URL('../../package.json', import.meta.url),'utf8'))
await writeFile(join(dir,'launcher.zip'),inert)
const preview=version.includes('-beta.')
await writeFile(join(dir,'release.json'),JSON.stringify({version:preview?'1.6.3':version,size:inert.length,sha256:sha(inert),catalog:sha(cat)}))
if(preview){
  const file=randomBytes(128)
  await writeFile(join(dir,'program-'+sha(file)+'.zip'),file)
  const payload=Buffer.from(JSON.stringify({kind:'zhuguang-local-program-v1',version:'1.6.5',
    displayVersion:version,origin,sha256:sha(file),size:file.length}))
  await writeFile(join(dir,'beta-program.json'),JSON.stringify({payload:payload.toString('base64url'),
    signature:sign('sha256',payload,{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')}))
  await control.distribution.setDefaultChannel('beta','stable',()=>{})
  assert.equal((await control.distribution.publicLauncher()).info.version,version)
}
const fixed='BepInEx/plugins/ZhuguangDirect/ZhuguangDirect.dll'
const bytes=await zip({[fixed]:await readFile(join(source,'client-packages/Dyson-Zhuguang',fixed))})
const selected=await catalog(join(source,'config/mod-lock.json'))
assert.equal(selected.length,13)
control.addons.clientSources=async()=>({generation:1,selected})
control.addons.distributionRevision=()=>1
control.addons.download=async()=>({bytes})
const server=await buildServer(control)
const home=join(root,'player')
const base=await server.listen({host:'127.0.0.1',port:0})
let child, exited
try {
  const web={host,origin,'x-dyson':'console'}
  const login=await server.inject({method:'POST',url:'/api/session',headers:web,payload:{username:'admin',password:pass}})
  assert.equal(login.statusCode,200)
  const headers={...web,'x-csrf':login.json().data.csrf,cookie:login.cookies[0].name+'='+login.cookies[0].value}
  const created=await server.inject({method:'POST',url:'/api/launcher/invites',headers,payload:{label:'fixture'}})
  assert.equal(created.statusCode,201)
  const {code,invite}=created.json().data
  const raw=await control.distribution.manifest()
  const list=JSON.parse(Buffer.from(JSON.parse(raw).payload,'base64url')).packages
  assert.equal(list.length,15)
  const entry=list.find(p=>p.id==='Zhuguang-Entry')
  assert.equal(entry.files.length,1)
  assert.equal(entry.files[0].sha256,sha(await readFile(join(plugins,'ZhuguangEntry.dll'))))
  const known=selected.find(p=>p.id==='appuns-DSPStarMapMemo')
  await control.distribution.review(known,cfg.packagesDir,selected,bytes)
  await assert.rejects(control.distribution.review(known,cfg.packagesDir,selected,inert))
  await assert.rejects(control.distribution.review({...known,sha256:'0'.repeat(64)},cfg.packagesDir,selected,bytes))
  const denied=await server.inject({headers:{host,authorization:'Bearer '+code.split('.')[3]},
    url:'/api/player/packages/'+entry.sha256})
  assert.equal(denied.statusCode,403)
  console.log('PASS real 13-package compilation, two restricted components, preview does not publish, invite alone cannot fetch')
  child=spawn(program,['--entry',base,home],{windowsHide:true,stdio:['pipe','pipe','inherit']})
  exited=once(child,'exit')
  child.stdin.on('error',()=>{})
  child.stdin.write(code+'\n')
  const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const event=await reader.next()
  if(!event.value?.startsWith('PASS'))throw Error('Windows binding failed')
  console.log(event.value)
  const account=async()=> (await server.inject({url:'/api/launcher',headers})).json().data
  assert.ok((await account()).invites[0].device.boundAt)
  const run=async mode=>{
    const test=spawn(peer,[managed,join(plugins,'ZhuguangAccess.dll'),join(plugins,'ZhuguangEntry.dll'),gate,home,mode],
      {windowsHide:true,stdio:['ignore','inherit','inherit'],timeout:55000})
    const [result]=await once(test,'exit')
    assert.equal(result,0)
  }
  await run('approved')
  const info=await account()
  assert.ok(info.invites[0].device.lastEntryAt)
  assert.equal(info.entry,'ready')
  const revoked=await server.inject({method:'DELETE',url:'/api/launcher/invites/'+invite.id,headers,payload:{confirmed:true}})
  assert.equal(revoked.statusCode,200)
  await run('revoked')
  child.stdin.end('finish\n')
  const end=await reader.next()
  assert.match(end.value??'',/^PASS/)
  console.log(end.value)
  assert.equal((await exited)[0],0)
  console.log('PASS native checks, '+version+' feed, signed add-ons, device and server-side admission')
} finally {
  if(child&&!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.end('cancel\n')
  if(exited) await exited
  await server.close()
}
