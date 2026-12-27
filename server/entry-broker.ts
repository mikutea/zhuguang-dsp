import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import type { Config } from './config.js'
import type { Entry } from './entry.js'

// This local, authenticated IPC channel is intentionally separate from the HTTP
// router. The game process never receives a player's invitation or the sqlite file.
export class EntryBroker {
  private server?: Server
  private peers = new Set<Socket>()
  private pulse = 0
  private key?: Buffer
  private failed = false
  private endpoint?: { path:string; contents:string }
  constructor(private readonly config: Config, private readonly entry: Pick<Entry,'authorize'>) {}
  get enabled() { return this.server?.listening === true && !this.failed }
  status(): 'ready' | 'waiting' | 'unavailable' | 'absent' {
    if (this.failed) return 'unavailable'
    if (!this.enabled) return 'absent'
    return this.pulse && Date.now() - this.pulse < 50_000 ? 'ready' : 'waiting'
  }

  async open() {
    if (this.config.mode !== 'windows' || !this.config.publicOrigin) return
    const dir = join(this.config.dataDir,'game-entry')
    try {
      const folder = await lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (!folder) return
      if (!folder.isDirectory() || folder.isSymbolicLink()) throw Error()
      const secret = join(dir,'broker.key')
      const info = await lstat(secret)
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== 32) throw Error()
      if (process.platform !== 'win32' && ((folder.mode | info.mode) & 0o077) !== 0) throw Error()
      this.key = await readFile(secret)
      if (this.key.length !== 32) throw Error()
      const server = this.server = createServer(socket => this.serve(socket))
      server.maxConnections = 32
      server.unref()
      await new Promise<void>((resolve,reject) => {
        server.once('error',reject)
        server.listen({ host:'127.0.0.1', port:0, exclusive:true }, () => {
          server.off('error',reject)
          server.on('error', () => {this.failed = true})
          resolve()
        })
      })
      const addr = server.address()
      if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1') throw Error()
      const path = join(dir,'broker.port')
      const target = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (target && (!target.isFile() || target.isSymbolicLink() || target.nlink !== 1)) throw Error()
      const temp = path + '.' + randomBytes(8).toString('hex')
      const contents = String(addr.port)
      await writeFile(temp,contents,{flag:'wx',mode:0o600})
      await rename(temp,path)
      this.endpoint = { path, contents }
    } catch {
      this.failed = true
      await this.close()
    }
  }
  private serve(socket: Socket) {
    this.peers.add(socket)
    socket.once('close', () => this.peers.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(2500,() => socket.destroy())
    let input = '', done = false
    socket.on('data',chunk => {
      if (done || input.length + chunk.length > 512 || chunk.some(x => x > 126 || x < 32 && x !== 10)) {
        socket.destroy()
        return
      }
      input += chunk.toString('ascii')
      if (!input.includes('\n')) return
      done = true
      socket.pause()
      const result = this.reply(input)
      if (result) socket.end(result)
      else socket.destroy()
    })
  }
  private reply(input: string) {
    if (!this.key || !this.enabled) return
    const parsed = /^([A-F0-9]{32}) (ping|entry ([\w.-]{70}) ([\w.-]{141})) ([A-Za-z0-9+/]{43}=)\n$/.exec(input)
    if (!parsed) return
    const message = parsed[1]+' '+parsed[2]
    const mac = (text:string) => createHmac('sha256',this.key!).update(text,'ascii').digest('base64')
    if (!timingSafeEqual(Buffer.from(parsed[5]),Buffer.from(mac('request:'+message)))) return
    const heartbeat = parsed[2] === 'ping'
    if (heartbeat) {
      if (!this.pulse && this.endpoint) {
        const stamp = this.endpoint
        const path = join(this.config.dataDir, 'game-entry', 'broker.ready')
        const tmp = path + '.' + randomBytes(8).toString('hex')
        // Diagnostic only. Never use this receipt for authorization or live status.
        void writeFile(tmp, JSON.stringify({ pid:process.pid, port:Number(stamp.contents), at:Date.now() }),
          { mode:0o600, flag:'wx' }).then(() => rename(tmp,path)).catch(()=>{})
      }
      this.pulse = Date.now()
    }
    const accepted = heartbeat || this.entry.authorize(parsed[3],parsed[4])
    const result = parsed[1] + (accepted ? ' ok' : ' denied')
    return result+' '+mac('response:'+message+' '+result)+'\n'
  }
  async close() {
    const server = this.server
    this.server = undefined
    for (const socket of this.peers) socket.destroy()
    if (server?.listening) await new Promise<void>(resolve => server.close(()=>resolve()))
    this.key?.fill(0)
    this.key = undefined
    const endpoint = this.endpoint
    this.endpoint = undefined
    if (endpoint && await readFile(endpoint.path,'ascii').catch(()=>null) === endpoint.contents)
      await unlink(endpoint.path).catch(()=>{})
  }
}
