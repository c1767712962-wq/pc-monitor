export type Stats = {
  cpu: number
  /** Hottest ACPI thermal zone (the embedded controller's reading near the CPU, not the core sensor), °C. */
  cpuTemp?: number
  /** A thermal zone is holding the CPU below full speed. */
  throttled?: boolean
  memUsedGB: number
  memTotalGB: number
  cFreeGB: number
  gpuUtil?: number
  gpuPower?: number
  vramUsedGB?: number
  vramTotalGB?: number
  gpuTemp?: number
  /** Bytes per second on the busiest interface since the last poll; undefined until two polls. */
  netRx?: number
  netTx?: number
  /** ISO time of the last bug check (WER 1001), '' when none, undefined before the first full read. */
  lastBsod?: string
}

declare module 'claude-code' {
  interface PluginState {
    'pc-monitor': { stats: Stats | null; status: string }
  }
}
