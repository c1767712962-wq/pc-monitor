import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'pc-monitor',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
} as const

const STATS = {
  cpu: 50,
  cpuTemp: 61,
  throttled: false,
  memUsedGB: 15.3,
  memTotalGB: 31.7,
  cFreeGB: 362,
  gpuUtil: 14,
  gpuPower: 4,
  vramUsedGB: 1.4,
  vramTotalGB: 8,
  gpuTemp: 50,
  netRx: 1.5 * 1024 * 1024,
  netTx: 80 * 1024,
  lastBsod: '2026-11-29T04:00:00Z',
}

function seed(on: Parameters<Parameters<typeof test>[1]>[1], value: unknown, note = '') {
  on('state.get', (_, e) => ({ value: { value: e.key === 'stats' ? value : note } }))
  on('clock.now', () => ({ value: Date.parse('2026-12-01T12:00:00Z') }))
}

test('the band shows every reading with bars, on every surface', async ($, on) => {
  seed(on, STATS)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /^CPU / }))?.text).toBe('CPU ▰▰▰▱▱▱ 50% 61°C')
    expect((await ui.find({ type: 'Text', text: /内存 / }))?.text).toBe('  │  内存 ▰▰▰▱▱▱ 15.3/31.7G')
    expect((await ui.find({ type: 'Text', text: /显卡 / }))?.text).toBe('  │  显卡 ▰▱▱▱▱▱ 14% 4W 50°C  显存 1.4/8G')
    expect((await ui.find({ type: 'Text', text: /网 / }))?.text).toBe('  │  网 ↓1.5M/s ↑80K/s')
    expect(await ui.find({ type: 'Text', text: /降频/ })).toBeUndefined()
    // off by default
    expect(await ui.find({ type: 'Text', text: /C 盘/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /蓝屏/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('the disk and bug-check items show when turned on', { options: { showDisk: true, showBsod: true } }, async ($, on) => {
  seed(on, STATS)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /C 盘 / }))?.text).toBe('  │  C 盘 362G')
    expect((await ui.find({ type: 'Text', text: /蓝屏/ }))?.text).toBe('  │  蓝屏 2 天前')
    await ui.unmount()
  }
})

test('the bug-check item alone', { options: { showBsod: true } }, async ($, on) => {
  seed(on, { ...STATS, lastBsod: '' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /C 盘/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /蓝屏/ }))?.text).toBe('  │  无蓝屏记录')
  await ui.unmount()
})

test('throttling shows, and the network waits for its second poll', async ($, on) => {
  seed(on, { ...STATS, throttled: true, netRx: undefined, netTx: undefined })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^CPU / }))?.text).toBe('CPU ▰▰▰▱▱▱ 50% 61°C 降频')
  expect((await ui.find({ type: 'Text', text: /网 / }))?.text).toBe('  │  网 …')
  await ui.unmount()
})

test('a failed poll is shown beside the last reading', async ($, on) => {
  seed(on, STATS, '采集失败 exit=1：boom')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /boom/ }))?.text).toBe('  （采集失败 exit=1：boom）')
  await ui.unmount()
})

test('before the first reading the band says where it stands', async ($, on) => {
  seed(on, null, '采集中…')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /pc-monitor/ }))?.text).toBe('pc-monitor：采集中…')
  await ui.unmount()
})
