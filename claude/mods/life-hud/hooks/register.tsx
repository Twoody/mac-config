import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Row } from '../types'

// ponytail: Tanner's own mod, so his paths are written out ($ has no home-dir call).
const SESSIONS = '/Users/tanner/Library/Application Support/Claude/claude-code-sessions'
const LIFE = '/Users/tanner/Life'
const NODE = '/opt/homebrew/bin/node' // absolute: the desktop app's PATH may lack Homebrew
const OK = new Set(['completed', 'review_ready'])
const RECORDS = 80 // newest session records read per refresh

const routines = atom({ plugin: 'life-hud', key: 'routines' } as const, null)
const due = atom({ plugin: 'life-hud', key: 'due' } as const, null)

export type Task = { id: string; enabled?: boolean; cronExpression?: string; lastRunAt?: string }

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

// One row for every routine, plus the problems to toast: off, stale, or a last run that didn't complete.
export function routineRow(tasks: Task[], status: Record<string, string | undefined>, now: number) {
  const today = pacific(now).day
  const problems: string[] = []
  const parts = tasks.map(t => {
    const name = t.id.replace(/^life-/, '').replace(/-usage-sweep$/, '').replace(/^job-fit-/, 'fit-')
    const last = t.lastRunAt ? Date.parse(t.lastRunAt) : NaN
    const at = Number.isNaN(last) ? undefined : pacific(last)
    const when = at === undefined ? 'never' : at.day === today ? at.time : `${at.day} ${at.time}`
    const s = status[t.id]
    const mark =
      t.enabled === false ? 'OFF'
      : at === undefined || now - last > 2 * cronGapMin(t.cronExpression ?? '') * 60_000 ? 'stale'
      : s === undefined ? '?'
      : OK.has(s) ? '✔' : '✘'
    if (mark === 'OFF' || mark === 'stale' || mark === '✘') problems.push(`${t.id} ${mark === '✘' ? s : mark} (${when})`)
    return `${name} ${mark} ${when}`
  })
  const row: Row = { text: `Routines: ${parts.join(' · ')}`, isBad: problems.length > 0 }
  return { row, problems }
}

// `Life: 54 overdue · 0 due today · 4 waiting` from due.mjs's section headers (its items are indented).
export function dueLine(stdout: string): string | null {
  const parts = stdout.split('\n').flatMap(line => {
    const m = /^(\S.*) \((\d+)\)$/.exec(line)
    return m?.[1] && m[2] ? [`${m[2]} ${m[1].startsWith('Due by') ? 'due today' : m[1].toLowerCase()}`] : []
  })
  return parts.length > 0 ? `Life: ${parts.join(' · ')}` : null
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

async function refreshRoutines($: EngineInterface) {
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
  if (tasks.length === 0) return
  const { row, problems } = routineRow(tasks, runStatus(grepOut), await $.clock.now())
  await update($, routines, () => row)
  const fresh = problems.filter(p => !toasted.has(p))
  fresh.forEach(p => toasted.add(p))
  if (fresh.length > 0) $.ui.toast(`Routines: ${fresh.join('; ')}`, { timeoutMs: 8000 })
}

async function refreshDue($: EngineInterface) {
  const { stdout } = await $.process.run([NODE, 'Status Report/due.mjs', '0'], { cwd: LIFE, timeoutMs: 20_000 })
  await update($, due, () => dueLine(stdout))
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
      const dueNow = () => void refreshDue($).catch(() => undefined)
      dueNow()
      $.clock.every(60 * 60_000, dueNow)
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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const r = await read($, routines)
    const d = await read($, due)
    if (e.props.hasSurvey || (r === null && d === null)) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {r && (r.isBad ? <Text color="warning">{r.text}</Text> : <Text dimColor>{r.text}</Text>)}
        {d && <Text dimColor>{d}</Text>}
      </Box>
    )
  })
}
