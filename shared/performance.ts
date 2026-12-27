export type Workload = 'idle' | 'solo' | 'multi'
export interface WorkloadSummary {
  kind: Workload
  observations: number
  measured: number
  achieved: number
  lowUps: number | null
  medianUps: number | null
  highCpu: number | null
  peakMemory: number | null
}
export interface PerformanceReport {
  until: number
  from: number
  intervalSeconds: number
  expected: number
  received: number
  stopped: number
  unknown: number
  peakPlayers: number | null
  groups: WorkloadSummary[]
}
