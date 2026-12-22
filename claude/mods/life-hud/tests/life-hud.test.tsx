import { expect, test } from 'claude-code/testing'

import { cronGapMin, dueRow, failedRow, jobRows, launchctlList, localRow, notInstalled, plistGapMin, routineRow, runStatus, sourceRow } from '../hooks/register'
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

test('plist gaps: StartInterval, StartCalendarInterval dicts on a week, none', () => {
  const cal = (inner: string) => `<dict>\n\t<key>Label</key>\n\t<string>x</string>\n\t<key>StartCalendarInterval</key>\n\t${inner}\n</dict>`
  const at = (h: number, m: number, extra = '') => `<dict>${extra}<key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m}</integer></dict>`
  expect(plistGapMin('<key>StartInterval</key>\n\t<integer>3600</integer>')).toBe(60)
  expect(plistGapMin(cal('<dict>\n\t\t<key>Hour</key>\n\t\t<integer>6</integer>\n\t\t<key>Minute</key>\n\t\t<integer>45</integer>\n\t</dict>'))).toBe(1440)
  expect(plistGapMin(cal(`<array>${at(6, 0)}${at(18, 0)}</array>`))).toBe(720)
  expect(plistGapMin(cal(`<array>${[10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23].map(h => at(h, 6)).join('')}</array>`))).toBe(660)
  expect(plistGapMin(cal(at(10, 0, '<key>Weekday</key><integer>1</integer>')))).toBe(7 * 1440)
  expect(plistGapMin(cal(at(6, 30, '<key>Weekday</key><integer>7</integer>')))).toBe(7 * 1440) // 7 is Sunday, as 0 is
  expect(plistGapMin(cal(at(9, 0, '<key>Day</key><integer>1</integer>')))).toBe(31 * 1440)
  expect(plistGapMin('<key>RunAtLoad</key><true/>')).toBe(undefined)
})

test("due.mjs's section headers become counts; postponed and the items are skipped; overdue red, due today amber", () => {
  const out = [
    'Due as of Sat 2026-11-28, next 0 days, from 23 STATUS.md files',
    'Overdue (54)',
    '  hjaw1 | Mon 2026-09-28 | Consulting | Outreach: call (per Tanner) (3)',
    'Due by Sat 2026-11-28 (13)',
    'Waiting (4)',
    'Postponed (7)',
  ].join('\n')
  const row = dueRow(out)
  expect(text(row)).toBe('Life: 54 overdue · 13 due today · 4 waiting')
  expect(row?.items.map(i => i.tone)).toEqual(['error', 'warning', undefined])
  expect(dueRow('Overdue (0)\nDue by Sat 2026-11-28 (0)')?.items.map(i => i.tone)).toEqual([undefined, undefined])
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

test('Claude routines: problems by name, the rest counted; a routine moved to launchd is left out', () => {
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
  expect(text(row)).toBe('Claude Routines: status off · fitness stale 9h · fit-batch blocked · 1 OK')
  expect(row.items.map(i => i.tone)).toEqual(['warning', 'warning', 'error', undefined])
  expect(problems).toEqual(['status off', 'fitness stale', 'fit-batch blocked']) // no age, so a toast fires once
  const healthy = routineRow([{ id: 'job-fit-sweep', cronExpression: '0 * * * *', lastRunAt: ago(0.5) }], {}, now)
  expect(text(healthy.row)).toBe('Claude Routines: all 1 OK')
  expect(healthy.problems).toEqual([])
})

test('local routines: off, a failed exit, and a loaded exit-0 job that stopped running reads stale, not OK', () => {
  const now = Date.parse('2026-12-09T05:00:00Z') // Tue 2026-12-08 21:00 Pacific
  const list = launchctlList(
    [
      'PID\tStatus\tLabel',
      '-\t0\tcom.twoody.life-costco',
      '123\t0\tcom.twoody.diskguard',
      '-\t1\tcom.twoody.life-debrief',
      '-\t0\tcom.twoody.life-job-fit-batch',
      '-\t0\tcom.twoody.life-debrief-x',
      '-\t0\tcom.apple.x',
    ].join('\n'),
  )
  const { row, problems } = localRow(
    [
      { label: 'com.twoody.life-costco', lastMs: Date.parse('2026-12-09T02:00:58Z'), gapMin: 720 },
      { label: 'com.twoody.diskguard', lastMs: now - 20 * 60_000, gapMin: 60 },
      { label: 'com.twoody.life-debrief', gapMin: 1440 },
      { label: 'com.twoody.life-pge', lastMs: Date.parse('2026-12-07T18:10:47Z'), gapMin: 660 },
      // loaded, last exit 0, hourly 07:22 to 16:22, last ran 2026-12-07 10:22: the ✔ that hid a dead job
      { label: 'com.twoody.life-job-fit-batch', lastMs: Date.parse('2026-12-07T18:22:00Z'), gapMin: 900 },
      { label: 'com.twoody.life-debrief-x', gapMin: 1440 },
    ],
    list,
    now,
  )
  expect(text(row)).toBe('Local Routines: debrief exit 1 · pge off · fit-batch stale 35h · debrief-x stale never · 2 OK')
  expect(row.items.map(i => i.tone)).toEqual(['error', 'warning', 'warning', 'warning', undefined])
  expect(problems).toEqual(['debrief exit 1', 'pge off', 'fit-batch stale', 'debrief-x stale'])
  // the floor: a 10-minute job 30 minutes late (a Mac just awake) is not stale yet
  const woke = localRow([{ label: 'com.twoody.x', lastMs: now - 30 * 60_000, gapMin: 10 }], launchctlList('-\t0\tcom.twoody.x'), now)
  expect(text(woke.row)).toBe('Local Routines: all 1 OK')
  // a running job is OK within the floor (a 7-minute release run), and hung past it: launchd starts no new run meanwhile
  const busy = localRow([{ label: 'com.twoody.x', lastMs: now - 20 * 60_000, gapMin: 10 }], launchctlList('77\t0\tcom.twoody.x'), now)
  expect(text(busy.row)).toBe('Local Routines: all 1 OK')
  const hung = localRow([{ label: 'com.twoody.x', lastMs: now - 4 * 3_600_000, gapMin: 10 }], launchctlList('77\t0\tcom.twoody.x'), now)
  expect(text(hung.row)).toBe('Local Routines: x running 4h')
  expect(hung.problems).toEqual(['x running'])
})

test('a job whose plist is in a repo but not in LaunchAgents reads off', () => {
  const tracked = [
    '.claude/skills/fitness-check/com.twoody.life-fitness.plist',
    'Status Report/com.twoody.life-status.plist',
    'launchd/com.twoody.diskguard.plist',
    'launchd/com.twoody.diskguard.plist',
    'docs/com.twoody.notes.md',
    '',
  ].join('\n')
  const missing = notInstalled(tracked, ['com.twoody.life-status', 'com.twoody.diskguard'])
  expect(missing).toEqual([{ label: 'com.twoody.life-fitness' }])
  const now = Date.parse('2026-12-21T20:00:00Z')
  const { row, problems } = localRow(
    [{ label: 'com.twoody.life-status', lastMs: now, gapMin: 660 }, ...missing],
    launchctlList('-\t0\tcom.twoody.life-status'),
    now,
  )
  expect(text(row)).toBe('Local Routines: fitness off · 1 OK')
  expect(problems).toEqual(['fitness off'])
  expect(notInstalled('', ['com.twoody.life-status'])).toEqual([])
})

test('a row whose check broke says so in red, its reason cut to 40 characters', () => {
  const row = failedRow('Local Routines', new Error('launchctl: Could not find service in domain for user gui: 501'))
  expect(text(row)).toBe('Local Routines: check failed (launchctl: Could not find service in dom)')
  expect(row.items[0]?.tone).toBe('error')
  expect(text(failedRow('Life', 'timeout'))).toBe('Life: check failed (timeout)')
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
  expect(text(r.apps)).toBe('Job Applications (total: 6): 1 interview · 2 onus alienum · 2 rejected · 1 no response')
  expect(text(r.tracking)).toBe('Job Tracking: 5 tracked · 2 open PRs · 1 conflicts · 1 to screen · 1 screened · 2 bad fit · 2 skipped')
  expect(r.tracking.items[2]?.tone).toBe('warning')
})

test('job sources: a list source failing two runs reads failing; a source with no new row past its days reads quiet', () => {
  const now = Date.parse('2026-12-14T05:00:00Z') // Sun 2026-12-13 21:00 Pacific
  const health = {
    meetup: { ok: '2026-12-13T19:00:00Z', fails: 0 },
    eventbrite: { ok: '2026-12-13T19:00:00Z', fails: 1, error: 'HTTP 404' }, // one bad run: not yet
    oen: { ok: '2026-12-10T19:00:00Z', fails: 2, error: 'The operation was aborted due to timeout' },
    worksource: { fails: 3, error: 'no events read' },
    'WorkSource Clackamas': { ok: '2026-12-08T19:00:00Z' }, // --add's stamp, all repeats
  }
  const posts = ['Status,Found,Company,Source', 'new,2026-12-13,A,LinkedIn', 'new,2026-12-09,"B, Inc.",David Careers',
    'new,2026-12-12,C,Koch Davis', 'new,2026-12-11,D,QualityInfo', 'new,2026-11-19,E,OED Job Seeker News'].join('\n')
  const events = ['Status,Source,Found', 'new,OED Job Seeker News,2026-12-08', 'new,WorkSource Clackamas,2026-12-01'].join('\n')
  const { row, problems } = sourceRow(health, [posts, events], now)
  expect(text(row)).toBe('Job Sources: oen failing 3d (The operation was aborted due) · worksource failing never (no events read) · David Careers quiet 4d · 7 OK')
  expect(row.items.map(i => i.tone)).toEqual(['error', 'warning', 'warning', undefined]) // an empty page reads amber
  expect(problems).toEqual(['oen failing', 'worksource failing', 'David Careers quiet'])
  expect(text(sourceRow({}, ['Status,Source,Found'], now).row)).toBe(
    'Job Sources: LinkedIn quiet never · David Careers quiet never · Koch Davis quiet never · QualityInfo quiet never · OED Job Seeker News quiet never · WorkSource Clackamas quiet never',
  )
})
