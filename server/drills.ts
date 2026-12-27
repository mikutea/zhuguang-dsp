import { createHash } from 'node:crypto'
import type { Backup, Rehearsal } from '../shared/contracts.js'
import { safeMessage } from './config.js'
import type { Journal } from './journal.js'
import type { Progress } from './queue.js'
import type { Vault } from './vault/index.js'

type Receipt = Omit<Rehearsal, 'matches'> & { key: string; manifest: string }
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** History is evidence about a particular copy at a particular time. It never grants permission to restore. */
export class Drills {
  constructor(
    private readonly db: Journal,
    private readonly vault: Vault
  ) {}
  private list() {
    return this.db.get<Receipt[]>('rehearsals') ?? []
  }
  annotate(backups: Backup[]): Backup[] {
    const byKey = new Map(this.list().map(value => [value.key, value]))
    return backups.map(backup => {
      const receipt = byKey.get(digest(backup.id))
      if (!receipt) return backup
      const { at, elapsedMs, passed, files, bytes, issue } = receipt
      const stamp = this.vault.fingerprintOf(backup)
      return {
        ...backup,
        rehearsal: {
          at,
          elapsedMs,
          passed,
          files,
          bytes,
          issue,
          matches: passed && backup.status !== 'invalid' && !!stamp && receipt.manifest === digest(stamp)
        }
      }
    })
  }
  async run(id: string, signal: AbortSignal, note: Progress) {
    const key = digest(id)
    const reserve = this.db.settings.value.lowDiskGB
    const start = performance.now()
    let backup: Backup | undefined
    let issue: string | null = null
    note('检查副本清单与备份卷空间，保留至少 ' + reserve + ' GiB')
    try {
      note('在独立临时目录重建存档并逐件回读核对，当前世界保持原样')
      backup = await this.vault.rehearse(id, signal, reserve * 1024 ** 3)
    } catch (error) {
      issue = safeMessage(error)
      throw error
    } finally {
      const stamp = backup && this.vault.fingerprintOf(backup)
      const record: Receipt = {
        key,
        at: new Date().toISOString(),
        elapsedMs: Math.max(1, Math.round(performance.now() - start)),
        passed: !!backup,
        files: backup?.members.length ?? 0,
        bytes: backup?.bytes ?? 0,
        issue,
        manifest: stamp ? digest(stamp) : ''
      }
      this.db.put('rehearsals', [record, ...this.list().filter(r => r.key !== key)].slice(0, 500))
    }
    note('已回读核对 ' + backup.members.length + ' 个文件的长度与 SHA-256，临时文件已清除')
    return '文件级恢复演练通过。未启动游戏载入测试，未替换现有存档。'
  }
}
