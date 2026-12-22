import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Item, Row, Section } from '../types'

// ponytail: Tanner's own mod, so his paths are written out ($ has no home-dir call).
const SESSIONS = '/Users/tanner/Library/Application Support/Claude/claude-code-sessions'
const AGENTS = '/Users/tanner/Library/LaunchAgents'
const LOGS = '/Users/tanner/Library/Logs'
const LIFE = '/Users/tanner/Life'
const PLIST_REPOS = [LIFE, '/Users/tanner/install-scripts'] // each keeps its jobs' plists, copied or linked into AGENTS
const JOBS = `${LIFE}/Personal/Job Hunts`
const HEALTH = '/Users/tanner/Library/Caches/job-fit-sweep-events/health.json' // job-fit-sweep-events' events.mjs writes it
const NODE = '/opt/homebrew/bin/node' // absolute: the desktop app's PATH may lack Homebrew
const OK = new Set(['completed', 'review_ready'])
const RECORDS = 80 // newest session records read per refresh
// ponytail: calibration knob; a Mac waking from sleep runs its missed launchd jobs within minutes, not at once.
const STALE_FLOOR_MIN = 60
const ORDER: Section[] = ['life', 'apps', 'tracking', 'sources', 'claude', 'local']
const LABEL: Record<Section, string> = {
  life: 'Life', apps: 'Job Applications', tracking: 'Job Tracking', sources: 'Job Sources', claude: 'Claude Routines',
  local: 'Local Routines',
}

const rows = atom({ plugin: 'life-hud', key: 'rows' } as const, {})

export type Task = { id: string; enabled?: boolean; cronExpression?: string; lastRunAt?: string }
export type Job = { label: string; lastMs?: number; gapMin?: number }

// A Desktop routine id or launchd label, short: `pge-usage-sweep` and `com.twoody.life-pge` are both `pge`.
export const short = (id: string) =>
  id.replace(/^com\.twoody\./, '').replace(/^life-/, '').replace(/-usage-sweep$/, '').replace(/^job-fit-/, 'fit-')

// The widest wait between run times (minutes) on a clock of `period` minutes, wrapping around.
const widestGap = (times: number[], period: number) => {
  const t = [...new Set(times)].sort((x, y) => x - y)
  const first = t[0]
  const last = t[t.length - 1]
  if (first === undefined || last === undefined) return period
  let gap = first + period - last
  for (let i = 1; i < t.length; i++) gap = Math.max(gap, (t[i] ?? 0) - (t[i - 1] ?? 0))
  return gap
}

// The widest gap between a cron's runs, in minutes, from its minute and hour fields.
// ponytail: day-of-month, month and weekday are ignored; a weekday-only cron reads stale on its days off.
export function cronGapMin(cron: string): number {
  const [m = '0', h = '*'] = cron.trim().split(/\s+/)
  const field = (spec: string, hi: number): number[] =>
    spec.split(',').flatMap(part => {
      const [range = '*', s] = part.split('/')
      const step = Number(s ?? 1)
      const [a = 0, b = hi] =
        range === '*' ? [0, hi] : range.includes('-') ? range.split('-').map(Number) : [Number(range), s ? hi : Number(range)]
      const out: number[] = []
      for (let v = a; v <= b && step > 0; v += step) out.push(v)
      return out
    })
  const times = field(h, 23).flatMap(hr => field(m, 59).map(mn => hr * 60 + mn))
  return times.length === 0 || times.some(Number.isNaN) ? 1440 : widestGap(times, 1440)
}

// A launchd job's widest gap in minutes: StartInterval, else StartCalendarInterval's dicts on a week's clock, a missing
// key meaning every value as launchd reads it. Neither: undefined, so no stale check.
// ponytail: a Day or Month key reads as monthly (31 days).
export function plistGapMin(xml: string): number | undefined {
  const every = /<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(xml)?.[1]
  if (every) return Number(every) / 60
  const block = /<key>StartCalendarInterval<\/key>\s*(<array>[\s\S]*?<\/array>|<dict>[\s\S]*?<\/dict>)/.exec(xml)?.[1]
  if (!block) return undefined
  const all = (v: number | undefined, n: number) => (v === undefined ? [...Array(n).keys()] : [v % n])
  const times: number[] = []
  for (const [, body = ''] of block.matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
    const k: Record<string, number> = Object.fromEntries(
      [...body.matchAll(/<key>(\w+)<\/key>\s*<integer>(\d+)<\/integer>/g)].map(m => [m[1], Number(m[2])]),
    )
    if (k.Day !== undefined || k.Month !== undefined) return 31 * 1440
    for (const d of all(k.Weekday, 7)) for (const h of all(k.Hour, 24)) for (const m of all(k.Minute, 60)) times.push(d * 1440 + h * 60 + m)
  }
  return times.length > 0 ? widestGap(times, 7 * 1440) : undefined
}

// `40m`, `9h`, `2d`.
const age = (ms: number) => {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

// One routine or source: `problem` set names what is wrong; `age` adds how long ago it last ran.
type Watched = 'claude' | 'local' | 'sources'
type Check = { name: string; problem?: string; age?: string; tone?: Item['tone'] }

// Problems by name, the rest as one count: `pge stale 2d · debrief exit 1 · 9 OK`, or `all 11 OK`.
// The toasts carry no age, so one problem toasts once a session however often it is read.
function summarize(section: Watched, checks: Check[]) {
  const bad = checks.filter(c => c.problem)
  const ok = checks.length - bad.length
  const items: Item[] = bad.map(c => ({ text: [c.name, c.problem, c.age].filter(Boolean).join(' '), tone: c.tone }))
  if (bad.length === 0) items.push({ text: `all ${ok} OK` })
  else if (ok > 0) items.push({ text: `${ok} OK` })
  return { row: { label: LABEL[section], items }, problems: bad.map(c => `${c.name} ${c.problem}`) }
}

// Desktop routines: off, never ran, stale, or a newest run that didn't complete.
// A disabled one whose short name a launchd job has (`moved`) ran there instead, so it is left out.
export function routineRow(tasks: Task[], status: Record<string, string | undefined>, now: number, moved = new Set<string>()) {
  const checks = tasks.filter(t => t.enabled !== false || !moved.has(short(t.id))).map((t): Check => {
    const name = short(t.id)
    const last = t.lastRunAt ? Date.parse(t.lastRunAt) : NaN
    const s = status[t.id]
    if (t.enabled === false) return { name, problem: 'off', tone: 'warning' }
    if (Number.isNaN(last)) return { name, problem: 'never ran', tone: 'warning' }
    if (now - last > 2 * cronGapMin(t.cronExpression ?? '') * 60_000) return { name, problem: 'stale', age: age(now - last), tone: 'warning' }
    if (s !== undefined && !OK.has(s)) return { name, problem: s, tone: 'error' }
    return { name } // ponytail: a run missing from the newest records counts OK; it ran on time, its status unread
  })
  return summarize('claude', checks)
}

// `launchctl list` (`PID<tab>Status<tab>Label`) by label; a job missing from it isn't loaded.
export function launchctlList(out: string): Record<string, { pid: string; exit: string }> {
  return Object.fromEntries(
    out.split('\n').flatMap(line => {
      const [pid = '', exit = '', label] = line.split('\t')
      return label ? [[label.trim(), { pid, exit }]] : []
    }),
  )
}

// launchd jobs: off (not loaded), exit <code>, or stale: no run (its `.ran` marker, else its log) within twice its
// schedule's gap. A job still running past that reads `running <age>`: hung, and launchd starts no new run meanwhile
// (tymbr-release-trigger sat 4 hours in `git ls-remote` on 2026-12-09; its real runs take minutes).
export function localRow(jobs: Job[], loaded: ReturnType<typeof launchctlList>, now: number) {
  const checks = jobs.map((j): Check => {
    const name = short(j.label)
    const l = loaded[j.label]
    if (!l) return { name, problem: 'off', tone: 'warning' }
    const late = j.gapMin !== undefined && (!j.lastMs || now - j.lastMs > Math.max(2 * j.gapMin, STALE_FLOOR_MIN) * 60_000)
    const ago = j.lastMs ? age(now - j.lastMs) : undefined
    if (l.pid !== '-') return late ? { name, problem: 'running', age: ago, tone: 'warning' } : { name }
    if (l.exit !== '0') return { name, problem: `exit ${l.exit}`, tone: 'error' }
    return late ? { name, problem: 'stale', age: ago ?? 'never', tone: 'warning' } : { name }
  })
  return summarize('local', checks)
}

// Jobs with a plist in a repo but none in LaunchAgents, from `git ls-files`: never loaded, so localRow reads them `off`.
// life-fitness ran on nothing for 11 days from 2026-12-10, its plist merged but never copied, behind an all-OK row.
export function notInstalled(tracked: string, installed: string[]): Job[] {
  const labels = tracked.split('\n').flatMap(p => /(?:^|\/)(com\.twoody\.[^/]+)\.plist$/.exec(p)?.[1] ?? [])
  return [...new Set(labels)].filter(l => !installed.includes(l)).map(label => ({ label }))
}

// ponytail: calibration knob, the days a source read by a model run may go with no new row before it reads quiet:
// LinkedIn, David Careers and Koch Davis alerts and QualityInfo gave rows nearly every day from 2026-11-18; Job Seeker
// News comes twice a month; WorkSource Clackamas is read weekly in Chrome.
const QUIET: Record<string, number> = {
  LinkedIn: 3, 'David Careers': 3, 'Koch Davis': 3, QualityInfo: 3, 'OED Job Seeker News': 21, 'WorkSource Clackamas': 10,
}

// health.json: a list source of events.mjs counts `fails` (runs in a row since its last good read); one --add stamps
// has `ok` only.
export type Health = Record<string, { ok?: string; fails?: number; error?: string }>

// Job Sources: a list source failing two runs in a row (`oen failing 3d (HTTP 500)`, since its last good read), and a
// QUIET source with no row Found (postings.csv, events.csv) or --add stamp within its days (`LinkedIn quiet 4d`). A
// source the gate didn't read (weekly usage paused it) neither fails nor passes, so a pause isn't five breakages.
export function sourceRow(health: Health, csvs: string[], now: number) {
  const newest: Record<string, number> = {}
  const seen = (s: string, ms: number) => {
    if (ms > (newest[s] ?? 0)) newest[s] = ms
  }
  for (const text of csvs) for (const r of records(text)) if (r.Source && r.Found) seen(r.Source, Date.parse(`${r.Found}T23:59:59-08:00`))
  for (const [s, h] of Object.entries(health)) if (h.ok) seen(s, Date.parse(h.ok))
  const listed = Object.entries(health).flatMap(([name, h]): Check[] => {
    if (h.fails === undefined) return []
    if (h.fails < 2) return [{ name }]
    const since = h.ok ? age(now - Date.parse(h.ok)) : 'never'
    // ponytail: a page that lists nothing reads amber, since WorkSource's page can empty out (1 event on 2026-12-09)
    const tone = h.error === 'no events read' ? 'warning' : 'error'
    return [{ name, problem: 'failing', age: `${since} (${(h.error ?? '').slice(0, 30).trim()})`, tone }]
  })
  const quiet = Object.entries(QUIET).map(([name, days]): Check => {
    const last = newest[name]
    if (last && now - last <= days * 86_400_000) return { name }
    return { name, problem: 'quiet', age: last ? age(now - last) : 'never', tone: 'warning' }
  })
  return summarize('sources', [...listed, ...quiet])
}

// `Life: 25 overdue · 13 due today · 6 waiting` from due.mjs's section headers (its items are indented).
// Postponed is left out: on hold on purpose.
export function dueRow(stdout: string): Row | null {
  const items = stdout.split('\n').flatMap((line): Item[] => {
    const m = /^(\S.*) \((\d+)\)$/.exec(line)
    if (!m?.[1] || !m[2]) return []
    const name = m[1].startsWith('Due by') ? 'due today' : m[1].toLowerCase()
    if (name === 'postponed') return []
    const tone = m[2] === '0' ? undefined : name === 'overdue' ? 'error' : name === 'due today' ? 'warning' : undefined
    return [{ text: `${m[2]} ${name}`, tone }]
  })
  return items.length > 0 ? { label: LABEL.life, items } : null
}

// RFC 4180: quoted fields may hold commas, doubled quotes and newlines.
export function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n') { row.push(field); out.push(row); row = []; field = '' }
    else if (c !== '\r') field += c
  }
  if (field !== '' || row.length > 0) { row.push(field); out.push(row) }
  return out
}

const records = (text: string) => {
  const [head = [], ...body] = parseCsv(text)
  return body.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])))
}

// The Job Applications and Job Tracking rows from applications.csv (the tracker) and postings.csv.
// Stages are read as job-fit-sweep/funnel.mjs reads them, but each application counts once: rejected wins.
// `onus alienum` (someone else's burden, per Tanner): applied, the next move the employer's.
export function jobRows(apps: string, posts: string): { apps: Row; tracking: Row } {
  const a = records(apps)
  const p = records(posts)
  const count = (rs: Record<string, string>[], f: (r: Record<string, string>) => boolean) => rs.filter(f).length
  const applied = a.filter(r => r.Status === 'applied')
  const rejected = count(applied, r => /^company rejected/i.test(r.Stage ?? ''))
  const interview = count(applied, r => !/^company rejected/i.test(r.Stage ?? '') && /screen|interview|final round|offer|accepted/i.test(r.Stage ?? ''))
  const waiting = count(applied, r => r.Stage === '' || r.Stage === 'applied')
  const silent = count(applied, r => r.Stage === 'no response')
  const conflicts = count(a, r => r.Status === 'conflict')
  return {
    apps: {
      label: `${LABEL.apps} (total: ${applied.length})`,
      items: [
        { text: `${interview} interview`, tone: interview > 0 ? 'success' : undefined },
        { text: `${waiting} onus alienum` },
        { text: `${rejected} rejected` },
        { text: `${silent} no response` },
      ],
    },
    tracking: {
      label: LABEL.tracking,
      items: [
        { text: `${p.length} tracked` },
        // ponytail: an open job fit PR is a todo or conflict tracker row, so no gh call; gh if they drift
        { text: `${count(a, r => r.Status === 'todo') + conflicts} open PRs` },
        { text: `${conflicts} conflicts`, tone: conflicts > 0 ? 'warning' : undefined },
        { text: `${count(p, r => r.Status === 'screen')} to screen` },
        { text: `${count(p, r => r.Status === 'screened')} screened` },
        { text: `${count(p, r => r.Status === 'pass')} bad fit` },
        { text: `${count(a, r => r.Status?.startsWith('skip') ?? false)} skipped` },
      ],
    },
  }
}

// Each newest-run status by routine id, from grep over the newest session records.
export function runStatus(grepOut: string): Record<string, string | undefined> {
  const byFile = new Map<string, { id?: string; at?: number; status?: string }>()
  for (const line of grepOut.split('\n')) {
    const m = /^(.*?):"(scheduledTaskId|status_category|createdAt)":"?([^"]*)"?$/.exec(line)
    if (!m?.[1]) continue
    const rec = byFile.get(m[1]) ?? {}
    if (m[2] === 'scheduledTaskId') rec.id ??= m[3]
    if (m[2] === 'status_category') rec.status ??= m[3]
    if (m[2] === 'createdAt') rec.at ??= Number(m[3])
    byFile.set(m[1], rec)
  }
  const newest: Record<string, { at: number; status?: string }> = {}
  for (const r of byFile.values()) {
    if (!r.id || r.at === undefined) continue
    const seen = newest[r.id]
    if (!seen || r.at > seen.at) newest[r.id] = { at: r.at, status: r.status }
  }
  return Object.fromEntries(Object.entries(newest).map(([id, r]) => [id, r.status]))
}

// A row whose own check broke: `Local Routines: check failed (launchctl: ...)`, in red, so a broken HUD
// never reads as a quiet one.
export const failedRow = (label: string, err: unknown): Row => ({
  label,
  items: [{ text: `check failed (${(err instanceof Error ? err.message : String(err)).slice(0, 40)})`, tone: 'error' }],
})

const toasted = new Set<string>()

const setRow = ($: EngineInterface, key: Section, row: Row | null) =>
  update($, rows, prev => {
    const next = { ...prev }
    if (row) next[key] = row
    else delete next[key]
    return next
  })

const toastNew = ($: EngineInterface, section: Watched, problems: string[]) => {
  const fresh = problems.filter(p => !toasted.has(`${section} ${p}`))
  fresh.forEach(p => toasted.add(`${section} ${p}`))
  if (fresh.length > 0) $.ui.toast(`${LABEL[section]}: ${fresh.join('; ')}`, { timeoutMs: 8000 })
}

// The child's stdout; a non-zero exit throws its first stderr line.
async function run($: EngineInterface, argv: string[], opts: { cwd?: string; timeoutMs: number }) {
  const r = await $.process.run(argv, opts)
  if (r.exitCode !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `${argv[0]} exited ${r.exitCode}`)
  return r.stdout
}

// Each com.twoody launchd job, its schedule's gap, and when it last ran: the `<label>.ran` marker its script touches
// each run (empty on purpose), else when a log last changed: the plist's StandardOut/ErrorPath, or
// ~/Library/Logs/<name>.log. ponytail: the log fallback reads "last work", not "last run"; drop it once every script
// has the marker line.
async function launchdJobs($: EngineInterface): Promise<Job[]> {
  const plists = (await $.fs.list(AGENTS)).filter(f => /^com\.twoody\..+\.plist$/.test(f.name))
  return Promise.all(
    plists.map(async f => {
      const label = f.name.replace(/\.plist$/, '')
      const xml = await $.fs.read(`${AGENTS}/${f.name}`).catch(() => '')
      const logs = [...xml.matchAll(/<key>Standard(?:Out|Error)Path<\/key>\s*<string>([^<]+)<\/string>/g)].map(m => m[1] ?? '')
      logs.push(`${LOGS}/${label.replace(/^com\.twoody\./, '')}.log`)
      const marker = await $.fs.stat(`${LOGS}/${label}.ran`).catch(() => undefined)
      const stats = await Promise.all(logs.map(p => $.fs.stat(p).catch(() => undefined)))
      const lastMs = Math.max(marker?.mtimeMs ?? 0, ...stats.flatMap(s => (s && s.size > 0 ? [s.mtimeMs] : [])))
      return { label, lastMs: lastMs || undefined, gapMin: plistGapMin(xml) }
    }),
  )
}

async function refreshLocal($: EngineInterface) {
  const installed = await launchdJobs($)
  const tracked = await Promise.all(
    PLIST_REPOS.map(r => run($, ['/usr/bin/git', '-C', r, 'ls-files', '*com.twoody.*.plist'], { timeoutMs: 10_000 })),
  )
  const jobs = [...installed, ...notInstalled(tracked.join('\n'), installed.map(j => j.label))]
  if (jobs.length === 0) return setRow($, 'local', null)
  const local = localRow(jobs, launchctlList(await run($, ['/bin/launchctl', 'list'], { timeoutMs: 10_000 })), await $.clock.now())
  await setRow($, 'local', local.row)
  toastNew($, 'local', local.problems)
}

async function refreshClaude($: EngineInterface) {
  const tasks: Task[] = []
  let grepOut = ''
  for (const account of await $.fs.list(SESSIONS).catch(() => [])) {
    if (account.kind !== 'dir') continue
    for (const org of await $.fs.list(`${SESSIONS}/${account.name}`).catch(() => [])) {
      const dir = `${SESSIONS}/${account.name}/${org.name}`
      if (org.kind !== 'dir' || !(await $.fs.exists(`${dir}/scheduled-tasks.json`))) continue
      tasks.push(...((JSON.parse(await $.fs.read(`${dir}/scheduled-tasks.json`)).scheduledTasks ?? []) as Task[]))
      // ponytail: grep the newest records (~280 KB each) instead of parsing them; a grep error leaves statuses unread
      const files = (await $.fs.list(dir))
        .filter(f => /^local_.*\.json$/.test(f.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, RECORDS)
        .map(f => `${dir}/${f.name}`)
      if (files.length === 0) continue
      const pattern = '"(scheduledTaskId|status_category|createdAt)":("[^"]*"|[0-9]+)'
      grepOut += (await $.process.run(['/usr/bin/grep', '-H', '-o', '-E', pattern, ...files], { timeoutMs: 15_000 })).stdout
    }
  }
  if (tasks.length === 0) return setRow($, 'claude', null)
  const moved = new Set((await $.fs.list(AGENTS).catch(() => [])).map(f => short(f.name.replace(/\.plist$/, ''))))
  const claude = routineRow(tasks, runStatus(grepOut), await $.clock.now(), moved)
  await setRow($, 'claude', claude.row)
  toastNew($, 'claude', claude.problems)
}

async function refreshDue($: EngineInterface) {
  const row = dueRow(await run($, [NODE, 'Status Report/due.mjs', '0'], { cwd: LIFE, timeoutMs: 20_000 }))
  if (!row) throw new Error('due.mjs printed no counts')
  await setRow($, 'life', row)
}

async function refreshSources($: EngineInterface) {
  const health = JSON.parse(await $.fs.read(HEALTH).catch(() => '{}')) as Health
  const csvs = await Promise.all(['postings.csv', 'events.csv'].map(f => $.fs.read(`${JOBS}/${f}`)))
  const r = sourceRow(health, csvs, await $.clock.now())
  await setRow($, 'sources', r.row)
  toastNew($, 'sources', r.problems)
}

async function refreshJobs($: EngineInterface) {
  const r = jobRows(await $.fs.read(`${JOBS}/applications.csv`), await $.fs.read(`${JOBS}/postings.csv`))
  await setRow($, 'apps', r.apps)
  await setRow($, 'tracking', r.tracking)
}

// Runs one refresh; if it throws, its row says so in red. A broken jobs read shows one red row, not two.
const guard = ($: EngineInterface, key: Section, work: Promise<unknown>) =>
  void work.catch(async err => {
    await setRow($, key, failedRow(LABEL[key], err)).catch(() => undefined)
    if (key === 'apps') await setRow($, 'tracking', null).catch(() => undefined)
  })

export const register: Register = on => {
  let warned = 0 // the highest context threshold toasted, in k
  let lifeNow: (() => void) | undefined // set in a session under ~/Life

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (!e.isInteractive) return started
    const routinesNow = () => {
      guard($, 'local', refreshLocal($))
      guard($, 'claude', refreshClaude($))
    }
    routinesNow()
    $.clock.every(10 * 60_000, routinesNow)
    if (e.cwd === LIFE || e.cwd.startsWith(`${LIFE}/`)) {
      lifeNow = () => {
        guard($, 'life', refreshDue($))
        guard($, 'apps', refreshJobs($))
        guard($, 'sources', refreshSources($))
      }
      lifeNow()
      $.clock.every(60 * 60_000, lifeNow) // for an idle session; each turn refreshes too
    }
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    lifeNow?.() // due.mjs takes ~0.2 s, so a to-do finished this turn leaves the count now
    const tokens = (await $.session.usage()).context.tokens
    if (tokens === undefined) return done
    const k = Math.round(tokens / 1000)
    $.ui.status(`ctx ${k}k`)
    const level = tokens >= 500_000 ? 500 : tokens >= 300_000 ? 300 : 0
    if (level > warned) $.ui.toast(`Context ${k}k: /compact or /clear before the next task`, { timeoutMs: 10_000 })
    warned = level // falls after /compact or /clear, so the next climb warns again
    return done
  })

  // Headers in one color (`suggestion`), each detail dim unless its tone colors it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const all = await read($, rows)
    const shown = ORDER.flatMap(k => (all[k] ? [all[k]] : []))
    if (e.props.hasSurvey || shown.length === 0) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {shown.map(r => (
          <Text key={r.label}>
            <Text color="suggestion" weight="bold">{r.label}:</Text>
            {r.items.map((it, i) => (
              <Text key={String(i)}>
                <Text dimColor>{i === 0 ? ' ' : ' · '}</Text>
                {it.tone ? <Text color={it.tone}>{it.text}</Text> : <Text dimColor>{it.text}</Text>}
              </Text>
            ))}
          </Text>
        ))}
      </Box>
    )
  })
}
