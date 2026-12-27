import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Entry, devicePath } from './entry.js'
import { demoConfig } from './config.js'
import { Distribution } from './distribution.js'
import { hashPassword } from './auth.js'
import { buildServer } from './api.js'
import { Control } from './control.js'

const host = 'entry.example.invalid'
const origin = 'https://' + host
const random = (n=32) => randomBytes(n).toString('base64url')
function client() {
  const pair = generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const der = pair.publicKey.export({type:'spki',format:'der'})
  const key = der.toString('base64url')
  const fingerprint = createHash('sha256').update(der).digest('base64url')
  function proof(...parts:string[]) {
    return sign('sha256',Buffer.from(parts.join('\n')),
      {key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
  }
  const bind = (challenge:string) => ({ key,challenge,proof:proof('zhuguang-bind-v1',origin,challenge,key) })
  function joinPlayer(certificate:string, offset=0, site=origin, nonce=random(16)) {
    const time=String(Math.floor(Date.now()/1000)+offset)
    const name='zg2.'+fingerprint+'.'+nonce
    return [name,time+'.'+certificate+'.'+proof('zhuguang-game-v1',site,name,time,certificate)] as const
  }
  return {key,bind,joinPlayer}
}
function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE invites (id TEXT PRIMARY KEY,revokedAt TEXT)')
  const entry = new Entry(origin,()=>db)
  function issue() {
    const id=randomUUID()
    db.prepare('INSERT INTO invites(id) VALUES(?)').run(id)
    return id
  }
  const bind = (id:string, device:ReturnType<typeof client>) => {
    const {challenge}=entry.enroll(id,{key:device.key})
    return entry.enroll(id,device.bind(challenge!))
  }
  return {entry,db,bind,issue}
}

test('only a proved key can win initial use, and a copied invite cannot move the binding', t=>{
  const {entry,db,issue}=fixture()
  t.after(()=>db.close())
  const a=client(), b=client(), id=issue()
  const offer=entry.enroll(id,{key:a.key}).challenge!
  const other=entry.enroll(id,{key:b.key}).challenge!
  assert.throws(()=>entry.enroll(id,{...b.bind(offer),key:a.key}))
  assert.throws(()=>entry.enroll(id,a.bind(offer)))
  assert.equal(entry.bindings().size,0)
  const session = entry.enroll(id,b.bind(other)).session!
  assert.throws(()=>entry.enroll(id,b.bind(other)))
  assert.throws(()=>entry.enroll(id,{key:a.key}))
  assert.throws(()=>entry.enroll(issue(),{key:b.key}))
  entry.requireSession(id,session)
  assert.throws(()=>entry.requireSession(issue(),session))
  assert.throws(()=>entry.requireSession(id,[session]))
  assert.throws(()=>entry.requireSession(id,random()))
  const next=entry.enroll(id,{key:b.key}).challenge!
  entry.enroll(id,b.bind(next))
  assert.throws(()=>entry.requireSession(id,session))
  const fields=Object.keys(entry.bindings().get(id)!).sort()
  assert.deepEqual(fields,['boundAt','lastEntryAt'])
})
test('a proof is scoped to this site, device, time, unique connection and original player certificate',t=>{
  const {entry,db,bind,issue}=fixture()
  t.after(()=>db.close())
  const a=client(),b=client(),x=random(),y=random(),first=issue()
  bind(first,a)
  bind(issue(),b)
  assert.equal(entry.authorize('nebula-player','dummy'),false)
  assert.equal(entry.authorize(...a.joinPlayer(x,0,'https://wrong.invalid')),false)
  assert.equal(entry.authorize(...a.joinPlayer(x,-125)),false)
  assert.equal(entry.authorize(...a.joinPlayer(x,125)),false)
  const packet=a.joinPlayer(x)
  assert.equal(entry.authorize(packet[0],packet[1].replace(x,y)),false)
  assert.equal(entry.authorize(...packet),true)
  assert.equal(entry.authorize(...packet),false)
  const restarted=new Entry(origin,()=>db)
  assert.equal(restarted.authorize(...packet),false)
  assert.equal(restarted.authorize(...a.joinPlayer(x)),true)
  assert.equal(restarted.authorize(...a.joinPlayer(y)),false)
  assert.equal(restarted.authorize(...b.joinPlayer(x)),false)
  assert.equal(restarted.authorize(...b.joinPlayer(y)),true)
  assert.ok(entry.bindings().get(first)?.lastEntryAt)
  db.prepare('UPDATE invites SET revokedAt=? WHERE id=?').run(new Date().toISOString(),first)
  assert.equal(entry.authorize(...a.joinPlayer(x)),false)
  assert.equal(entry.authorize(...b.joinPlayer(y)),true)
})
test('invalid and expired device challenges never leave a registration',t=>{
  const {entry,db,issue}=fixture()
  t.after(()=>db.close())
  const id=issue(), d=client()
  for (const key of [random(91),'',random(23)]) assert.throws(()=>entry.enroll(id,{key}))
  const challenge=entry.enroll(id,{key:d.key}).challenge!
  const now=Date.now()
  t.mock.method(Date,'now',()=>now+121000)
  assert.throws(()=>entry.enroll(id,d.bind(challenge)))
  assert.equal(entry.bindings().size,0)
  assert.equal(entry.authorize(...d.joinPlayer(random())),false)
})
test('device API requires a real invite, excludes browser cookies, reissue is atomic and invalidates downloaded credentials',async t=>{
  const root=await mkdtemp(join(tmpdir(),'zhuguang-entry-'))
  const cfg=demoConfig(root)
  const control=await Control.open(cfg,undefined,false)
  const pass=randomUUID()
  Object.assign(cfg,{mode:'windows',publicOrigin:origin,passwordHash:await hashPassword(pass)})
  const dir=join(root,'game-entry')
  await mkdir(dir,{mode:0o700})
  await writeFile(join(dir,'broker.key'),randomBytes(32),{mode:0o600})
  const release={origin,requiresEntry:true,publicKey:client().key,version:'1.5.0',size:1,sha256:'0'.repeat(64),count:13}
  t.mock.method(Distribution.prototype,'status',async()=>release)
  t.mock.method(Distribution.prototype,'package',async()=>Buffer.from('sample'))
  const app=await buildServer(control)
  t.after(async()=>{
    await app.close()
    assert.equal(dirname(root),tmpdir())
    await rm(root,{recursive:true,force:true,maxRetries:4})
  })
  const login=await app.inject({method:'POST',url:'/api/session',headers:{origin,host,'x-dyson':'console'},
      payload:{username:'admin',password:pass}})
  assert.equal(login.statusCode,200)
  const owner={origin,host,'x-dyson':'console','x-csrf':login.json().data.csrf as string,
    cookie:login.cookies[0].name+'='+login.cookies[0].value}
  const invites='/api/launcher/invites'
  const issue=await app.inject({method:'POST',url:invites,headers:owner,payload:{label:'fixture'}})
  assert.equal(issue.statusCode,201)
  const id=issue.json().data.invite.id, token=issue.json().data.code.split('.')[3]
  const auth={host,authorization:'Bearer '+token,'x-zhuguang':'device-v1'}
  const a=client(),b=client()
  const post=(payload:object,headers:Record<string,string>=auth,url=devicePath)=>
    app.inject({method:'POST',url,headers,payload})
  for (const headers of [{host},{...auth,cookie:owner.cookie},{...auth,origin},{...auth,'x-zhuguang':'wrong'}])
    assert.equal((await post({key:a.key},headers)).statusCode,403)
  assert.equal((await post({key:a.key},auth,devicePath+'?copy=1')).statusCode,403)
  assert.equal((await post({key:a.key},{...auth,authorization:'Bearer '+random()})).statusCode,401)
  const challenge=(await post({key:a.key})).json().challenge
  const result=await post(a.bind(challenge))
  assert.equal(result.statusCode,200)
  assert.match(String(result.headers['cache-control']),/no-store/)
  assert.equal((await post({key:b.key})).statusCode,409)
  const url='/api/player/packages/'+'b'.repeat(64)
  const headers={...auth,'x-zhuguang-session':result.json().session as string}
  assert.equal((await app.inject({url,headers:auth})).statusCode,403)
  assert.equal((await app.inject({url,headers})).statusCode,200)
  const info=await app.inject({url:'/api/launcher',headers:owner})
  assert.ok(info.json().data.invites[0].device.boundAt)
  assert.equal(info.json().data.entry,'waiting')
  for(const secret of [token,result.json().session,result.json().fingerprint,a.key])assert.ok(!info.body.includes(secret))
  const replace=invites+'/'+id+'/replace'
  assert.equal((await post({confirmed:true},auth,replace)).statusCode,403)
  assert.equal((await post({confirmed:false},owner,replace)).statusCode,400)
  assert.equal((await post({confirmed:true},owner,replace)).statusCode,200)
  assert.equal((await post({confirmed:true},owner,replace)).statusCode,404)
  assert.equal((await app.inject({url,headers})).statusCode,401)
  assert.equal((await post({key:a.key})).statusCode,401)
  const list=(await app.inject({url:'/api/launcher',headers:owner})).json().data.invites
  assert.equal(list.filter((i:{revokedAt:string|null})=>!i.revokedAt).length,1)
  assert.equal(list[0].device,undefined)
  const storage=await readFile(join(root,'launcher-access','invites.sqlite'))
  assert.ok(!storage.includes(token) && !storage.includes(result.json().session))
})
