import type { Register } from 'claude-code'

// Lookups and fetches on Haiku, multi-step work on Sonnet. Types not named here
// (job-fit-*, claude, plugin agents) keep their own model or the parent's.
export const ROUTE: Record<string, string> = {
  Explore: 'haiku',
  'web-fetch': 'haiku',
  'claude-code-guide': 'haiku',
  'statusline-setup': 'haiku',
  'general-purpose': 'sonnet',
  Plan: 'sonnet',
}

export const register: Register = on => {
  on('agent.spawn', async ($, e, next) => {
    // A model the caller named wins; workflow agents keep the script's choice; a resume keeps its model.
    const pick = e.model === undefined && !e.workflow && !e.resume ? ROUTE[e.subagentType] : undefined
    const r = await next(pick ? { ...e, model: pick } : e)
    if (r.deny === undefined && e.tool_use_id)
      await $.ui.notice(e.tool_use_id, `${e.subagentType} on ${r.model}${pick ? ' (routed)' : ''}`)
    return r
  }).catch(($, e, next) => next(e)) // replays a spawn already made, else spawns unrouted
}
