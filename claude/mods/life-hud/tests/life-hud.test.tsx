import { expect, test } from 'claude-code/testing'

import { cronGapMin, dueLine, routineRow, runStatus } from '../hooks/register'

test('cron gaps: the widest wait between runs, overnight included', () => {
  expect(cronGapMin('0 * * * *')).toBe(60)
  expect(cronGapMin('0 */4 * * *')).toBe(240)
  expect(cronGapMin('00 */3 * * *')).toBe(180)
  expect(cronGapMin('0 10-23 * * *')).toBe(660)
  expect(cronGapMin('22 7,8,10,13,16 * * *')).toBe(900)
  expect(cronGapMin('garbage')).toBe(1440)
})

test("due.mjs's section headers become counts; its items are skipped", () => {
  const out = [
    'Due as of Sat 2026-11-28, next 0 days, from 23 STATUS.md files',
    'Overdue (54)',
    '  hjaw1 | Mon 2026-09-28 | Consulting | Outreach: call (per Tanner) (3)',
    'Due by Sat 2026-11-28 (0)',
    'Waiting (4)',
    'Postponed (7)',
  ].join('\n')
  expect(dueLine(out)).toBe('Life: 54 overdue · 0 due today · 4 waiting · 7 postponed')
  expect(dueLine('')).toBe(null)
})

test('grep output: the newest record of each routine gives its status', () => {
  const out = [
    '/s/local_a.json:"createdAt":1000',
    '/s/local_a.json:"scheduledTaskId":"pge-usage-sweep"',
    '/s/local_a.json:"status_category":"blocked"',
    '/s/local_b.json:"createdAt":2000',
    '/s/local_b.json:"scheduledTaskId":"pge-usage-sweep"',
    '/s/local_b.json:"status_category":"completed"',
    '/s/local_c.json:"createdAt":3000',
    '/s/local_c.json:"scheduledTaskId":"job-fit-sweep"',
  ].join('\n')
  expect(runStatus(out)).toEqual({ 'pge-usage-sweep': 'completed', 'job-fit-sweep': undefined })
})

test('routine marks: OFF, stale, failed, unknown and fine', () => {
  const now = Date.parse('2026-11-29T04:30:00Z') // Sat 2026-11-28 20:30 Pacific
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
  const { row, problems } = routineRow(
    [
      { id: 'life-status', enabled: false, cronExpression: '0 * * * *', lastRunAt: '2026-11-27T15:50:37Z' },
      { id: 'life-fitness', enabled: true, cronExpression: '0 */4 * * *', lastRunAt: ago(9) },
      { id: 'pge-usage-sweep', enabled: true, cronExpression: '0 10-23 * * *', lastRunAt: ago(1) },
      { id: 'job-fit-batch', enabled: true, cronExpression: '22 7,8,10,13,16 * * *', lastRunAt: ago(4) },
      { id: 'job-fit-sweep', enabled: true, cronExpression: '00 */3 * * *', lastRunAt: ago(2) },
    ],
    { 'life-fitness': 'completed', 'pge-usage-sweep': 'completed', 'job-fit-batch': 'blocked' },
    now,
  )
  expect(row.text).toBe(
    'Routines: status OFF 2026-11-27 07:50 · fitness stale 11:30 · pge ✔ 19:30 · fit-batch ✘ 16:30 · fit-sweep ? 18:30',
  )
  expect(row.isBad).toBe(true)
  expect(problems.length).toBe(3)
})
