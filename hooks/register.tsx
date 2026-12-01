import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Stats } from '../types'

const stats = atom({ plugin: 'pc-monitor', key: 'stats' } as const, null)
const status = atom({ plugin: 'pc-monitor', key: 'status' } as const, '未启动')

// One light PowerShell run per poll, passed via -EncodedCommand. The bug-check lookup reads the
// event log, so it only runs when PCMON_FULL=1 (first poll, then every 10 minutes).
// Network counters come out raw (cumulative bytes per interface); the mod turns two
// polls into a rate.
const SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$o = [ordered]@{}
$o.cpu = [int](Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
$tz = @(Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue)
if ($tz.Count -gt 0) {
  $o.cpuTemp = [int](($tz | Measure-Object HighPrecisionTemperature -Maximum).Maximum / 10 - 273.15)
  $o.throttled = @($tz | Where-Object { $_.PercentPassiveLimit -lt 100 -or $_.ThrottleReasons -ne 0 }).Count -gt 0
}
$os = Get-CimInstance Win32_OperatingSystem
$o.memUsedGB = [math]::Round(($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB, 1)
$o.memTotalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
$o.cFreeGB = [math]::Round(([IO.DriveInfo]::new('C')).AvailableFreeSpace / 1GB)
try {
  $g = (& nvidia-smi --query-gpu=memory.used,memory.total,temperature.gpu,utilization.gpu,power.draw --format=csv,noheader,nounits 2>$null) -split ','
  if ($g.Count -ge 5) {
    $o.vramUsedGB = [math]::Round([double]$g[0] / 1024, 1)
    $o.vramTotalGB = [math]::Round([double]$g[1] / 1024)
    $o.gpuTemp = [int]$g[2]
    $o.gpuUtil = [int]$g[3]
    $p = 0.0
    if ([double]::TryParse($g[4].Trim(), [ref]$p)) { $o.gpuPower = [math]::Round($p) }
  }
} catch {}
$n = @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue)
if ($n.Count -gt 0) {
  $o.netMs = [math]::Floor($n[0].Timestamp_Sys100NS / 10000)
  $o.net = [object[]]@($n | ForEach-Object { [ordered]@{ n = $_.Name; r = $_.BytesReceivedPersec; s = $_.BytesSentPersec } })
}
if ($env:PCMON_FULL -eq '1') {
  $e = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 1001; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting' } -MaxEvents 1 -ErrorAction SilentlyContinue
  if ($e) { $o.lastBsod = $e.TimeCreated.ToUniversalTime().ToString('o') } else { $o.lastBsod = '' }
}
$o | ConvertTo-Json -Compress -Depth 4
`

// -EncodedCommand takes base64 of UTF-16LE text: the whole script in one argument,
// no stdin and no quoting. The script is ASCII, so each char is two bytes.
function encodeForPowerShell(script: string): string {
  let bytes = ''
  for (let i = 0; i < script.length; i += 1) {
    const c = script.charCodeAt(i)
    bytes += String.fromCharCode(c & 0xff, c >> 8)
  }
  return btoa(bytes)
}

const ENCODED = encodeForPowerShell(SCRIPT)

const POLL_MS = 30_000
const FULL_EVERY = 20 // 20 x 30 s = 10 minutes

const LOAD_WARN = 85 // percent, CPU and GPU
const CPU_TEMP_WARN = 85
const CPU_TEMP_HOT = 95
const GPU_TEMP_WARN = 85
const MEM_WARN = 0.85
const VRAM_WARN = 0.9
const DISK_WARN_GB = 50
const BSOD_WARN_MS = 24 * 3600 * 1000
const BAR_CELLS = 6

type NetSample = { n: string; r: number; s: number }
type Raw = Omit<Stats, 'netRx' | 'netTx'> & { netMs?: number; net?: NetSample[] }

// Last raw network sample. A reload starts it over, so the first rate after a reload
// waits one poll.
let lastNet: { ms: number; byName: Map<string, NetSample> } | null = null

// The busiest interface, not the sum: a VPN or virtual adapter carries the same bytes
// as the physical one, and a sum would count them twice.
function netRates(raw: Raw): { rx?: number; tx?: number } {
  if (raw.net === undefined || raw.netMs === undefined) return {}
  const prev = lastNet
  lastNet = { ms: raw.netMs, byName: new Map(raw.net.map(x => [x.n, x])) }
  if (prev === null) return {}
  const secs = (raw.netMs - prev.ms) / 1000
  if (secs <= 0) return {}
  let rx = 0
  let tx = 0
  for (const x of raw.net) {
    const p = prev.byName.get(x.n)
    if (p === undefined) continue
    rx = Math.max(rx, (x.r - p.r) / secs)
    tx = Math.max(tx, (x.s - p.s) / secs)
  }
  return { rx, tx }
}

function age(ms: number): string {
  const h = Math.floor(ms / 3600_000)
  if (h < 1) return `${Math.max(1, Math.floor(ms / 60_000))} 分钟前`
  if (h < 48) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

function rate(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / 1024 / 1024).toFixed(1)}M/s`
  return `${Math.round(bytesPerSec / 1024)}K/s`
}

function cells(frac: number): [string, string] {
  const filled = Math.round(Math.min(1, Math.max(0, frac)) * BAR_CELLS)
  return ['▰'.repeat(filled), '▱'.repeat(BAR_CELLS - filled)]
}

let tick = 0
let busy = false
let started = false
// From userConfig, set by register; a change in /config reloads the module.
let showDisk = false
let showBsod = false

async function poll($: EngineInterface): Promise<void> {
  if (busy) return
  busy = true
  // The event-log read only runs when the bug-check item is shown.
  const full = showBsod && tick % FULL_EVERY === 0
  tick += 1
  try {
    const r = await $.process.run(
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED],
      { env: { PCMON_FULL: full ? '1' : '0' }, timeoutMs: 20_000 },
    )
    const out = r.stdout.trim()
    if (r.exitCode !== 0 || !out.startsWith('{')) {
      const why = (r.stderr.trim() || out || '没有输出').slice(0, 120)
      await update($, status, () => `采集失败 exit=${r.exitCode}：${why}`)
      return
    }
    const raw = JSON.parse(out) as Raw
    const { rx, tx } = netRates(raw)
    const { net: _net, netMs: _netMs, ...fresh } = raw
    await update($, stats, prev => ({
      ...fresh,
      netRx: rx,
      netTx: tx,
      lastBsod: full ? fresh.lastBsod : prev?.lastBsod,
    }))
    await update($, status, () => '')
  } catch (err) {
    // a failed poll keeps the last reading; the next tick tries again
    await update($, status, () => `采集出错：${String(err).slice(0, 160)}`)
  } finally {
    busy = false
  }
}

// Started from session.start, and again from the first prompt or turn end in case
// a hot load arrived after the session had already started.
async function start($: EngineInterface): Promise<void> {
  if (started) return
  started = true
  await update($, status, () => '采集中…')
  void poll($)
  $.clock.every(POLL_MS, () => poll($))
}

export const register: Register = (on, options) => {
  showDisk = options.showDisk === true
  showBsod = options.showBsod === true

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await start($)
    return result
  })

  // A failure here must never hold the person's prompt: the catch passes it on.
  on('prompt.submit', async ($, e, next) => {
    await start($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    await start($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const s = await read($, stats)
    const note = await read($, status)
    const { Box, Text } = $.ui.resolve(e)

    if (s === null) {
      return (
        <Box>
          <Text dimColor>pc-monitor：{note || '等待第一次采集'}</Text>
        </Box>
      )
    }

    const now = await $.clock.now()

    // A bar with its filled part in the level's color and the rest dim.
    const bar = (frac: number, color: 'warning' | 'error' | undefined) => {
      const [filled, empty] = cells(frac)
      return (
        <Text>
          <Text color={color ?? 'success'}>{filled}</Text>
          <Text dimColor>{empty}</Text>
        </Text>
      )
    }
    const level = (v: number, warn: number, hot = Infinity) =>
      v >= hot ? 'error' : v >= warn ? 'warning' : undefined
    const sep = <Text dimColor>  │  </Text>

    const memFrac = s.memUsedGB / s.memTotalGB
    const vramHot =
      s.vramUsedGB !== undefined && s.vramTotalGB ? s.vramUsedGB / s.vramTotalGB >= VRAM_WARN : false

    let bsodText = '蓝屏 …'
    let bsodRecent = false
    if (s.lastBsod === '') {
      bsodText = '无蓝屏记录'
    } else if (s.lastBsod) {
      const since = now - Date.parse(s.lastBsod)
      bsodRecent = since < BSOD_WARN_MS
      bsodText = `蓝屏 ${age(since)}`
    }

    return (
      <Box flexWrap="wrap">
        <Text key="cpu">
          <Text dimColor>CPU </Text>
          {bar(s.cpu / 100, level(s.cpu, LOAD_WARN))}
          <Text> {s.cpu}%</Text>
          {s.cpuTemp !== undefined ? (
            <Text color={level(s.cpuTemp, CPU_TEMP_WARN, CPU_TEMP_HOT)}> {s.cpuTemp}°C</Text>
          ) : null}
          {s.throttled ? <Text color="error"> 降频</Text> : null}
        </Text>
        <Text key="mem">
          {sep}
          <Text dimColor>内存 </Text>
          {bar(memFrac, memFrac >= MEM_WARN ? 'warning' : undefined)}
          <Text> {s.memUsedGB}/{s.memTotalGB}G</Text>
        </Text>
        {s.gpuUtil !== undefined ? (
          <Text key="gpu">
            {sep}
            <Text dimColor>显卡 </Text>
            {bar(s.gpuUtil / 100, level(s.gpuUtil, LOAD_WARN))}
            <Text> {s.gpuUtil}%</Text>
            {s.gpuPower !== undefined ? <Text dimColor> {s.gpuPower}W</Text> : null}
            <Text color={level(s.gpuTemp ?? 0, GPU_TEMP_WARN)}> {s.gpuTemp}°C</Text>
            <Text dimColor>  显存 </Text>
            <Text color={vramHot ? 'warning' : undefined}>
              {s.vramUsedGB}/{s.vramTotalGB}G
            </Text>
          </Text>
        ) : null}
        <Text key="net">
          {sep}
          <Text dimColor>网 </Text>
          {s.netRx !== undefined && s.netTx !== undefined ? (
            <Text>↓{rate(s.netRx)} ↑{rate(s.netTx)}</Text>
          ) : (
            <Text dimColor>…</Text>
          )}
        </Text>
        {showDisk ? (
          <Text key="disk">
            {sep}
            <Text dimColor>C 盘 </Text>
            <Text color={s.cFreeGB < DISK_WARN_GB ? 'warning' : undefined}>{s.cFreeGB}G</Text>
          </Text>
        ) : null}
        {showBsod ? (
          <Text key="bsod">
            {sep}
            <Text color={bsodRecent ? 'error' : 'success'}>{bsodText}</Text>
          </Text>
        ) : null}
        {note.startsWith('采集') && note !== '采集中…' ? (
          <Text key="err" color="error">  （{note}）</Text>
        ) : null}
      </Box>
    )
  })
}
