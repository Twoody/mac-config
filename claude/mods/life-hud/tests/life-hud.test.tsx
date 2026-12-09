import { expect, test } from 'claude-code/testing'

import { cronGapMin, dueRow, jobRows, launchctlList, localRow, routineRow, runStatus } from '../hooks/register'
import type { Row } from '../types'

const text = (r: Row | null) => (r ? `${r.label}: ${r.items.map(i => i.text).join(' · ')}` : null)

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
  const row = dueRow(out)
  expect(text(row)).toBe('Life: 54 overdue · 0 due today · 4 waiting · 7 postponed')
  expect(row?.items[0]?.tone).toBe('warning')
  expect(dueRow('')).toBe(null)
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

test('Claude routines: OFF, stale, failed, unknown and fine; a routine moved to launchd is left out', () => {
  const now = Date.parse('2026-11-29T04:30:00Z') // Sat 2026-11-28 20:30 Pacific
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
  const { row, problems } = routineRow(
    [
      { id: 'life-status', enabled: false, cronExpression: '0 * * * *', lastRunAt: '2026-11-27T15:50:37Z' },
      { id: 'life-fitness', enabled: true, cronExpression: '0 */4 * * *', lastRunAt: ago(9) },
      { id: 'pge-usage-sweep', enabled: false, cronExpression: '0 10-23 * * *', lastRunAt: ago(1) },
      { id: 'job-fit-batch', enabled: true, cronExpression: '22 7,8,10,13,16 * * *', lastRunAt: ago(4) },
      { id: 'job-fit-sweep', enabled: true, cronExpression: '00 */3 * * *', lastRunAt: ago(2) },
    ],
    { 'life-fitness': 'completed', 'job-fit-batch': 'blocked' },
    now,
    new Set(['pge', 'costco']),
  )
  expect(text(row)).toBe(
    'Claude Routines: status OFF 2026-11-27 07:50 · fitness stale 11:30 · fit-batch ✘ 16:30 · fit-sweep ? 18:30',
  )
  expect(row.items.map(i => i.tone)).toEqual(['warning', 'warning', 'error', undefined])
  expect(problems.length).toBe(3)
})

test('local routines: not loaded is OFF, a non-zero exit fails, a running job and the log time show', () => {
  const now = Date.parse('2026-12-09T05:00:00Z') // Tue 2026-12-08 21:00 Pacific
  const list = launchctlList(
    ['PID\tStatus\tLabel', '-\t0\tcom.twoody.life-costco', '123\t0\tcom.twoody.diskguard', '-\t1\tcom.twoody.life-debrief', '-\t0\tcom.apple.x'].join('\n'),
  )
  const { row, problems } = localRow(
    [
      { label: 'com.twoody.life-costco', lastMs: Date.parse('2026-12-09T02:00:58Z') },
      { label: 'com.twoody.diskguard' },
      { label: 'com.twoody.life-debrief' },
      { label: 'com.twoody.life-pge', lastMs: Date.parse('2026-12-07T18:10:47Z') },
    ],
    list,
    now,
  )
  expect(text(row)).toBe('Local Routines: costco ✔ 18:00 · diskguard ▶ · debrief ✘1 · pge OFF 2026-12-07 10:10')
  expect(row.items.map(i => i.tone)).toEqual([undefined, undefined, 'error', 'warning'])
  expect(problems).toEqual(['com.twoody.life-debrief ✘1', 'com.twoody.life-pge OFF 2026-12-07 10:10'])
})

test('job rows: stages bucketed once each, statuses counted, quoted CSV fields kept whole', () => {
  const apps = [
    'ID,Company,Status,Stage,Conflict',
    'a1,"Acme, Inc.",applied,interview,',
    'a2,B,applied,company rejected after phone screen,',
    'a3,C,applied,company rejected,',
    'a4,D,applied,applied,',
    'a5,E,applied,,',
    'a6,F,applied,no response,',
    'a7,G,todo,,',
    'a8,H,conflict,,"Vacatia PIIA: ""Section 5(b)"",\nnon-solicit"',
    'a9,I,skip-auto,,',
    'a10,J,skip-manual,,',
    'a11,K,closed,,',
  ].join('\r\n')
  const posts = ['Status,Company,Note', 'pass,X,"legal, not software"', 'pass,Y,aged out', 'screened,Z,', 'screen,W,', 'duplicate,V,'].join('\n')
  const r = jobRows(apps, posts)
  expect(text(r.apps)).toBe('Job Applications: 1 interview · 2 applied · 2 rejected · 1 no response')
  expect(text(r.tracking)).toBe('Job Tracking: 5 tracked · 2 open PRs · 1 conflicts · 1 screened · 2 passed · 2 skipped')
  expect(r.tracking.items[2]?.tone).toBe('warning')
})
