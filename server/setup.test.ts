import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile, stat, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, {type TestContext} from 'node:test'
import { readConfig } from './config.js'
import { installedSite } from '../shared/site.js'
import { diagnose } from './doctor.js'
import { setup } from './setup.js'

async function fixture(t:TestContext) {
  const base = await realpath(tmpdir()), root = await mkdtemp(join(base,'dsp-setup-'))
  t.after(async()=>{
    assert.equal(dirname(await realpath(root)),base)
    assert.match(basename(root),/^dsp-setup-\w{6}$/i)
    await rm(root,{recursive:true, maxRetries:4})
  })
  const home = join(root,'state'), game = join(root,'game'), saves = join(root,'world')
  await mkdir(game)
  await mkdir(saves)
  const untouched = join(saves,'_lastexit_.dsv')
  await writeFile(untouched,'fixture')
  const args = ['--home',home,'--game',game,'--saves',saves,
    '--name','Example','--address','play.example.com']
  return {root,home,game,saves,args,untouched,file:join(home,'control.config.json')}
}

test('setup previews, creates console-only defaults once and never changes game or saves',async t=>{
  const {root,args,game,saves,home,file,untouched} = await fixture(t)
  const before = await readdir(root)
  assert.equal((await setup(args)).applied,false)
  assert.deepEqual(await readdir(root),before)
  await assert.rejects(setup([...args,'--apply']),/交互终端/)
  assert.deepEqual(await readdir(root),before)
  const pass = randomUUID()
  const result = await setup([...args,'--apply'],pass)
  assert.ok(result.applied && !result.generated)
  const cfg = readConfig(file)
  const raw = await readFile(file,'utf8')
  assert.ok(cfg.authenticatorKey && cfg.passwordHash && !raw.includes(pass))
  assert.deepEqual(cfg.web,{consolePath:'/',playerPath:null,publicName:'Example'})
  assert.equal(cfg.authorChecks,false)
  assert.equal(cfg.defaults.backupMinutes,0)
  assert.equal(cfg.defaults.keep,20)
  assert.equal(cfg.defaults.restart,false)
  assert.deepEqual(await readdir(cfg.dataDir),[])
  assert.deepEqual(await readdir(home).then(l=>l.sort()),['Backups','Bridge','Data','Logs','Packages','control.config.json'])
  await assert.rejects(setup([...args,'--apply'],pass),/已存在/)
  assert.equal(await readFile(file,'utf8'),raw)
  assert.deepEqual(await readdir(game),[])
  assert.deepEqual(await readdir(saves),['_lastexit_.dsv'])
  assert.equal(await readFile(untouched,'utf8'),'fixture')
  const checks = await diagnose(file)
  assert.equal(checks.find(r=>r.check==='saves')?.level,'todo')
  assert.equal(checks.find(r=>r.check==='gate')?.level,'off')
  assert.equal(checks.find(r=>r.check==='player')?.level,'off')
  assert.deepEqual(await readdir(cfg.dataDir),[])
  for(const sensitive of [pass,cfg.authenticatorKey,cfg.passwordHash,root,'play.example.com'])
    assert.equal(JSON.stringify(checks).includes(sensitive),false)
})

test('omitted web section follows the installed site, not the demo preview', async t => {
  const { args, file } = await fixture(t)
  await setup([...args, '--apply'], randomUUID())
  const explicit = JSON.parse(await readFile(file, 'utf8'))
  delete explicit.web
  await writeFile(file, JSON.stringify(explicit))
  assert.deepEqual(readConfig(file).web, installedSite)
  if (installedSite.consolePath === '/') assert.equal(installedSite.playerPath, null)
})

test('optional device gate is explicit and unfinished installs do not pass',async t=>{
  const {args,file,saves} = await fixture(t)
  const result=await setup([...args,'--origin','https://play.example.com:9443','--console','/manage',
    '--join','/apply','--device-gate','--apply'],undefined,true)
  assert.equal(result.generated?.length,32)
  const cfg=readConfig(file)
  assert.equal(cfg.authorChecks,true)
  assert.equal(cfg.web?.playerPath,'/apply')
  assert.equal(cfg.web?.consolePath,'/manage')
  assert.equal((await stat(join(cfg.dataDir,'game-entry','broker.key'))).size,32)
  await writeFile(join(saves,'_lastexit_.server'),'paired')
  await writeFile(join(saves,'_lastexit_.moddsv'),'')
  const rows=await diagnose(file)
  assert.equal(rows.find(r=>r.check==='saves')?.level,'ok')
  assert.equal(rows.find(r=>r.check==='extra')?.level,'todo')
  assert.equal(rows.find(r=>r.check==='gate')?.level,'error')
  assert.equal(rows.find(r=>r.check==='launcher')?.level,'todo')
  await mkdir(join(cfg.dataDir,'launcher-release'))
  await writeFile(join(cfg.dataDir,'launcher-release','release.json'),'invalid')
  assert.equal((await diagnose(file)).find(r=>r.check==='launcher')?.level,'error')
})

test('setup rejects ambiguous input, nested paths and inconsistent origins before writing',async t=>{
  const {root,args,home,game} = await fixture(t)
  const before=await readdir(root)
  const origin=['--origin','https://play.example.com']
  const alias=join(root,'alias')
  await symlink(game,alias,'junction')
  try {
    for(const candidate of [
      [...args,'--join','/join'],[...args,'--device-gate'],[...args,'--admin','x','--admin','y'],
      [...args,...origin,'--join','/api'],[...args,...origin,'--join','/'],[...args,'--task','a/b'],
      [...args,'--origin','https://other.example.com'],[...args,'--port','1234.5'],[...args,'--seed','7'],
      [...args,'--origin','http://play.example.com'],[...args,'--origin','https://play.example.com/'],
      [...args,'--origin','https://play.example.com:443'],[...args,'--origin','https://play.example.com:0'],
      ...[join(game,'data'),'relative',join(alias,'private'),home+'/../temp',root].map(p=>args.map(x=>x===home?p:x))
    ]) await assert.rejects(setup([...candidate,'--apply'],randomUUID()))
  } finally { await unlink(alias) }
  assert.deepEqual(await readdir(root),before)
  assert.deepEqual(await readdir(game),[])
})
