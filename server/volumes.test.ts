import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { demoConfig } from './config.js'
import { demoHistory } from './host/index.js'
import { Alerts } from './alerts.js'
import type { Journal, Policy } from './journal.js'
import { groupVolumes, VolumeMonitor, probeVolume } from './volumes.js'

const gib = 1024 ** 3
const hour = 3600_000
const now = Date.UTC(2026, 4, 2)
const point = (id: string, free: number) => ({ id, totalBytes: 200 * gib, freeBytes: free * gib })
const rows = (system: number, save = 50, backup = save) =>
  groupVolumes({
    system: point('private-sys', system),
    save: point('private-data', save),
    backup: point('private-data', backup)
  })
function fixture() {
  const store = new Map<string, unknown>()
  const cfg = { ...demoConfig(tmpdir()), mode: 'windows' as const }
  const db = {
    get: <T>(key: string) => store.get(key) as T | undefined,
    put: (key: string, v: unknown) => {
      store.set(key, v)
    }
  }
  return { cfg, db, store, monitor: new VolumeMonitor(cfg, db) }
}

test('volume monitor coalesces shared roles, distinguishes independent backups and preserves unknowns', async () => {
  const { cfg, db } = fixture()
  const volume = await probeVolume(tmpdir())
  assert.ok(volume && volume.totalBytes > 0 && volume.freeBytes >= 0)
  const all = groupVolumes({ system: volume, save: volume, backup: volume })
  assert.equal(all.length, 1)
  assert.deepEqual(all[0].roles, ['system', 'save', 'backup'])
  const different = groupVolumes({
    system: point('one', 1),
    save: point('two', 2),
    backup: point('three', 3)
  })
  assert.equal(different.length, 3)
  assert.equal(rows(6, 32, 26)[1].freeBytes, 26 * gib)
  let calls = 0
  const fault = new VolumeMonitor(
    cfg,
    db,
    async path => {
      if (path === cfg.backupDir) {
        calls++
        return await new Promise<undefined>(() => {})
      }
      if (path === cfg.host.saveDirectory) throw Error('offline')
      return point('private-sys', 10)
    },
    30
  )
  for (let n = 0; n < 2; n++) {
    const reading = await fault.poll()
    assert.equal(reading.find(row => row.roles.includes('backup'))?.freeBytes, null)
    assert.equal(reading.find(row => row.roles.includes('save'))?.freeBytes, null)
  }
  assert.equal(calls, 1)
})

test('alarms include the system disk, are edge-triggered and hold through failed reads and restart', () => {
  const { cfg, db } = fixture()
  let alerts = new Alerts(db as unknown as Journal, () => {})
  const sample = demoHistory(Date.now(), 1)[0]!
  const observe = (values: ReturnType<typeof rows>) =>
    alerts.observe(sample, { lowSince: null } as Policy, cfg.defaults, true, false, values)
  observe(rows(1))
  observe(rows(1))
  assert.deepEqual(alerts.active, ['systemDisk'])
  assert.equal(alerts.status().history.length, 1)
  alerts = new Alerts(db as unknown as Journal, () => {})
  observe(groupVolumes({ save: point('data', 80), backup: point('data', 80) }))
  assert.deepEqual(alerts.active, ['systemDisk'])
  observe(rows(40))
  assert.deepEqual(alerts.active, [])
  assert.deepEqual(
    alerts.status().history.map(e => e.resolved),
    [true, false]
  )
  observe(rows(40, 1))
  assert.deepEqual(alerts.active, ['disk'])
  observe(groupVolumes({ system: point('sys', 40), save: point('data', 60), backup: point('archive', 1) }))
  assert.deepEqual(alerts.active, ['backupDisk'])
  observe(groupVolumes({ system: point('sys', 1), save: point('data', 1), backup: point('archive', 1) }))
  assert.deepEqual(alerts.active.sort(), ['backupDisk', 'disk', 'systemDisk'])
})

test('rejoining a shared path does not dismiss or replay an unresolved low-space alert', () => {
  const { cfg, db } = fixture()
  const alerts = new Alerts(db as unknown as Journal, () => {})
  const sample = demoHistory(Date.now(), 1)[0]!
  const observe = (r: ReturnType<typeof rows>) =>
    alerts.observe(sample, { lowSince: null } as Policy, cfg.defaults, true, false, r)
  observe(groupVolumes({ system: point('sys', 80), backup: point('data', 1) }))
  assert.deepEqual(alerts.active, ['backupDisk'])
  observe(rows(80, 1))
  observe(rows(80, 1))
  assert.deepEqual(alerts.active, ['backupDisk'])
  assert.equal(alerts.status().history.length, 1)
  observe(rows(80, 50))
  assert.deepEqual(
    alerts.status().history.map(e => e.resolved),
    [true, false]
  )
})

test('capacity forecasts need three days, never bridge a gap, and do not reveal local volume identities', () => {
  const { monitor, cfg, db, store } = fixture()
  for (let d = 0; d <= 7; d++) {
    const [system, archive] = monitor.observe(rows(30 - d, 180), 180 * gib, now + d * 24 * hour)
    assert.equal(system.daysLeft, d < 3 ? null : 30 - d)
    assert.equal(system.change24h, d === 0 ? null : -gib)
    assert.equal(system.change7d, d === 7 ? -7 * gib : null)
    assert.equal(archive.daysLeft, null)
    assert.equal(JSON.stringify(monitor.status(false)).includes('private-'), false)
  }
  const restored = new VolumeMonitor(cfg, db)
  assert.equal(restored.observe(rows(23), null, now + 7 * 24 * hour)[0].daysLeft, 23)
  const [gap] = restored.observe(rows(21), null, now + 9 * 24 * hour)
  assert.equal(gap.change24h, null)
  assert.equal(gap.daysLeft, null)
  assert.equal(restored.status(true)[0].freeBytes, null)
  assert.equal(restored.status(true)[0].daysLeft, null)
  for (let h = 0; h < 400; h++) restored.observe(rows(12), null, now + 10 * 24 * hour + h * hour)
  assert.equal((store.get('volume-hours-v1') as unknown[]).length, 169)
  const [moved] = restored.observe(
    groupVolumes({ system: point('other', 11) }),
    null,
    now + 10 * 24 * hour + 400 * hour
  )
  assert.equal(moved.change7d, null)
  assert.equal(moved.change24h, null)
})

test('demo storage is synthetic and never probes the host filesystem', async () => {
  const { db, store } = fixture()
  let called = false
  const m = new VolumeMonitor(demoConfig(tmpdir()), db, async () => {
    called = true
    return undefined
  })
  const volumes = m.observe(await m.poll(), 168 * gib, now)
  assert.equal(volumes.length, 2)
  assert.equal(volumes[1].week.length, 43)
  assert.equal(volumes[1].week.at(-1), 168 * gib)
  assert.equal(called, false)
  assert.equal(store.size, 0)
})
