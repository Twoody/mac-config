import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Item, Row, Section } from '../types'

// ponytail: Tanner's own mod, so his paths are written out ($ has no home-dir call).
const SESSIONS = '/Users/tanner/Library/Application Support/Claude/claude-code-sessions'
const AGENTS = '/Users/tanner/Library/LaunchAgents'
const LOGS = '/Users/tanner/Library/Logs'
const LIFE = '/Users/tanner/Life'
const JOBS = `${LIFE}/Personal/Job Hunts`
const NODE = '/opt/homebrew/bin/node' // absolute: the desktop app's PATH may lack Homebrew
const OK = new Set(['completed', 'review_ready'])
const RECORDS = 80 // newest session records read per refresh
const ORDER: Section[] = ['claude', 'local', 'life', 'apps', 'tracking']

const rows = atom({ plugin: 'life-hud', key: 'rows' } as const, {})

export type Task = { id: string; enabled?: boolean; cronExpression?: string; lastRunAt?: string }

// A Desktop routine id or launchd label, short: `pge-usage-sweep` and `com.twoody.life-pge` are both `pge`.
export const short = (id: string) =>
  id.replace(/^com\.twoody\./, '').replace(/^life-/, '').replace(/-usage-sweep$/, '').replace(/^job-fit-/, 'fit-')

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
  const times = [...new Set(field(h, 23).flatMap(hr => field(m, 59).map(mn => hr * 60 + mn)))].sort((x, y) => x - y)
  const first = times[0]
  const last = times[times.length - 1]
  if (first === undefined || last === undefined || times.some(Number.isNaN)) return 1440
  let gap = first + 1440 - last
  for (let i = 1; i < times.length; i++) gap = Math.max(gap, (times[i] ?? 0) - (times[i - 1] ?? 0))
  return gap
}

const pacific = (ms: number) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(ms).map(x => [x.type, x.value]),
  )
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

// `19:30` today, else `2026-11-27 07:50`.
const stamp = (ms: number, now: number) => {
  const at = pacific(ms)
  return at.day === pacific(now).day ? at.time : `${at.day} ${at.time}`
}

// Desktop routines, plus the problems to toast: off, stale, or a last run that didn't complete.
// A disabled one whose short name a launchd job has (`moved`) ran there instead, so it is left out.
export function routineRow(tasks: Task[], status: Record<string, string | undefined>, now: number, moved = new Set<string>()) {
  const problems: string[] = []
  const items = tasks.filter(t => t.enabled !== false || !moved.has(short(t.id))).map((t): Item => {
    const last = t.lastRunAt ? Date.parse(t.lastRunAt) : NaN
    const when = Number.isNaN(last) ? 'never' : stamp(last, now)
    const s = status[t.id]
    const mark =
      t.enabled === false ? 'OFF'
      : Number.isNaN(last) || now - last > 2 * cronGapMin(t.cronExpression ?? '') * 60_000 ? 'stale'
      : s === undefined ? '?'
      : OK.has(s) ? '✔' : '✘'
    if (mark === 'OFF' || mark === 'stale' || mark === '✘') problems.push(`${t.id} ${mark === '✘' ? s : mark} (${when})`)
    const tone = mark === '✘' ? 'error' : mark === 'OFF' || mark === 'stale' ? 'warning' : undefined
    return { text: `${short(t.id)} ${mark} ${when}`, tone }
  })
  return { row: { label: 'Claude Routines', items }, problems }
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

// launchd jobs: OFF (not loaded), ▶ (running), ✘<exit code>, ✔; with the time its log last changed.
// ponytail: no stale mark (a calendar schedule isn't parsed); OFF is how these have failed so far.
export function localRow(jobs: { label: string; lastMs?: number }[], loaded: ReturnType<typeof launchctlList>, now: number) {
  const problems: string[] = []
  const items = jobs.map((j): Item => {
    const l = loaded[j.label]
    const mark = !l ? 'OFF' : l.pid !== '-' ? '▶' : l.exit === '0' ? '✔' : `✘${l.exit}`
    const when = j.lastMs ? ` ${stamp(j.lastMs, now)}` : ''
    if (mark === 'OFF' || mark.startsWith('✘')) problems.push(`${j.label} ${mark}${when}`)
    const tone = mark === 'OFF' ? 'warning' : mark.startsWith('✘') ? 'error' : undefined
    return { text: `${short(j.label)} ${mark}${when}`, tone }
  })
  return { row: { label: 'Local Routines', items }, problems }
}

// `Life: 54 overdue · 0 due today · 4 waiting` from due.mjs's section headers (its items are indented).
export function dueRow(stdout: string): Row | null {
  const items = stdout.split('\n').flatMap((line): Item[] => {
    const m = /^(\S.*) \((\d+)\)$/.exec(line)
    if (!m?.[1] || !m[2]) return []
    const name = m[1].startsWith('Due by') ? 'due today' : m[1].toLowerCase()
    return [{ text: `${m[2]} ${name}`, tone: name === 'overdue' && m[2] !== '0' ? 'warning' : undefined }]
  })
  return items.length > 0 ? { label: 'Life', items } : null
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
      label: 'Job Applications',
      items: [
        { text: `${interview} interview`, tone: interview > 0 ? 'success' : undefined },
        { text: `${waiting} applied` },
        { text: `${rejected} rejected` },
        { text: `${silent} no response` },
      ],
    },
    tracking: {
      label: 'Job Tracking',
      items: [
        { text: `${p.length} tracked` },
        // ponytail: an open job fit PR is a todo or conflict tracker row, so no gh call; gh if they drift
        { text: `${count(a, r => r.Status === 'todo') + conflicts} open PRs` },
        { text: `${conflicts} conflicts`, tone: conflicts > 0 ? 'warning' : undefined },
        { text: `${count(p, r => r.Status === 'screened')} screened` },
        { text: `${count(p, r => r.Status === 'pass')} passed` },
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

const toasted = new Set<string>()

const setRow = ($: EngineInterface, key: Section, row: Row | null) =>
  update($, rows, prev => {
    const next = { ...prev }
    if (row) next[key] = row
    else delete next[key]
    return next
  })

// Each com.twoody launchd job and when its log last changed: the plist's StandardOut/ErrorPath, or
// ~/Library/Logs/<name>.log, which the mac-config scripts write themselves. An empty log says nothing.
// ponytail: jobs sharing a log (costco, costco-betsy) show the same time; read the log's last line if that misleads.
async function launchdJobs($: EngineInterface) {
  const plists = (await $.fs.list(AGENTS).catch(() => [])).filter(f => /^com\.twoody\..+\.plist$/.test(f.name))
  return Promise.all(
    plists.map(async f => {
      const label = f.name.replace(/\.plist$/, '')
      const xml = await $.fs.read(`${AGENTS}/${f.name}`).catch(() => '')
      const paths = [...xml.matchAll(/<key>Standard(?:Out|Error)Path<\/key>\s*<string>([^<]+)<\/string>/g)].map(m => m[1] ?? '')
      paths.push(`${LOGS}/${label.replace(/^com\.twoody\./, '')}.log`)
      const stats = await Promise.all(paths.map(p => $.fs.stat(p).catch(() => undefined)))
      const lastMs = Math.max(0, ...stats.flatMap(s => (s && s.size > 0 ? [s.mtimeMs] : [])))
      return { label, lastMs: lastMs || undefined }
    }),
  )
}

async function refreshRoutines($: EngineInterface) {
  const now = await $.clock.now()
  const problems: string[] = []
  const jobs = await launchdJobs($)
  if (jobs.length > 0) {
    const { stdout } = await $.process.run(['/bin/launchctl', 'list'], { timeoutMs: 10_000 })
    const local = localRow(jobs, launchctlList(stdout), now)
    await setRow($, 'local', local.row)
    problems.push(...local.problems)
  }
  const tasks: Task[] = []
  let grepOut = ''
  for (const account of await $.fs.list(SESSIONS).catch(() => [])) {
    if (account.kind !== 'dir') continue
    for (const org of await $.fs.list(`${SESSIONS}/${account.name}`).catch(() => [])) {
      const dir = `${SESSIONS}/${account.name}/${org.name}`
      if (org.kind !== 'dir' || !(await $.fs.exists(`${dir}/scheduled-tasks.json`))) continue
      tasks.push(...((JSON.parse(await $.fs.read(`${dir}/scheduled-tasks.json`)).scheduledTasks ?? []) as Task[]))
      // ponytail: grep the newest records (~280 KB each) instead of parsing them; a routine with no run among them shows '?'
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
  if (tasks.length > 0) {
    const claude = routineRow(tasks, runStatus(grepOut), now, new Set(jobs.map(j => short(j.label))))
    await setRow($, 'claude', claude.row)
    problems.push(...claude.problems)
  }
  const fresh = problems.filter(p => !toasted.has(p))
  fresh.forEach(p => toasted.add(p))
  if (fresh.length > 0) $.ui.toast(`Routines: ${fresh.join('; ')}`, { timeoutMs: 8000 })
}

async function refreshDue($: EngineInterface) {
  const { stdout } = await $.process.run([NODE, 'Status Report/due.mjs', '0'], { cwd: LIFE, timeoutMs: 20_000 })
  await setRow($, 'life', dueRow(stdout))
}

async function refreshJobs($: EngineInterface) {
  const r = jobRows(await $.fs.read(`${JOBS}/applications.csv`), await $.fs.read(`${JOBS}/postings.csv`))
  await setRow($, 'apps', r.apps)
  await setRow($, 'tracking', r.tracking)
}

export const register: Register = on => {
  let warned = 0 // the highest context threshold toasted, in k

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (!e.isInteractive) return started
    const routinesNow = () => void refreshRoutines($).catch(() => undefined)
    routinesNow()
    $.clock.every(10 * 60_000, routinesNow)
    if (e.cwd === LIFE || e.cwd.startsWith(`${LIFE}/`)) {
      const lifeNow = () => {
        void refreshDue($).catch(() => undefined)
        void refreshJobs($).catch(() => undefined)
      }
      lifeNow()
      $.clock.every(60 * 60_000, lifeNow)
    }
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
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
