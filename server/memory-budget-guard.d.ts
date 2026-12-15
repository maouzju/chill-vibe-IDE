export type MemoryBudget = {
  minFreeGb: number
  minCommitGb: number
  /** 整机 CPU 占用上限（%），0 = 不检查。 */
  maxCpuPercent?: number
}

export type CpuProcessSummary = {
  pid: number
  name: string
  /** 占整机的百分比（已按逻辑核数折算）。 */
  cpuPercent: number
  commandLine: string
}

export type MemoryProcessSummary = {
  pid: number
  name: string
  workingSetBytes: number
  commandLine: string
}

export type MemorySnapshot = {
  freeBytes: number | null
  commitAvailableBytes: number | null
  topProcesses: MemoryProcessSummary[]
  cpuPercent?: number | null
  topCpuProcesses?: CpuProcessSummary[]
}

export const memoryBudgetStderrMarker: string
export const defaultMemoryBudget: Readonly<MemoryBudget>
export const heavyProcessMinWorkingSetBytes: number
export const memoryProbeTimeoutMs: number
export const cpuSampleWindowMs: number

export function readCpuTimes(): { idle: number; total: number }
export function computeCpuPercent(
  before: { idle: number; total: number },
  after: { idle: number; total: number },
): number | null

export function isHeavyShellCommand(segments: string[]): boolean
export function readMemoryBudgetFromEnv(env?: NodeJS.ProcessEnv | Record<string, string | undefined>): MemoryBudget | null
export function evaluateMemoryBudget(
  snapshot: MemorySnapshot,
  budget: MemoryBudget,
): { allowed: boolean; reason?: string }
export function probeSystemMemory(options?: {
  budget?: MemoryBudget
  platform?: NodeJS.Platform
  timeoutMs?: number
}): Promise<MemorySnapshot | null>
