/** Public alert types never contain a destination, a key or free-form host data. */
export const alertLabels = {
  stopped: '游戏意外停止',
  exhausted: '自动恢复已达上限',
  blocked: '自动恢复已暂停',
  queue: '任务队列暂停',
  backup: '当前进度备份失败',
  overdue: '定时备份逾期',
  cleanup: '旧备份清理未完成',
  disk: '存档盘空间不足',
  systemDisk: '系统盘空间不足',
  backupDisk: '备份盘空间不足',
  ups: '逻辑帧率持续偏低',
  signal: '游戏状态或心跳无法确认'
} as const

export type AlertKind = keyof typeof alertLabels
export type AlertEvent = { id: string; kind: AlertKind; at: string; resolved: boolean }
export interface AlertStatus {
  active: AlertKind[]
  history: AlertEvent[]
}
