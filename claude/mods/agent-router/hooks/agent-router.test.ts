import { expect, test } from 'claude-code/testing'

const spawn = async ($: any, on: any, subagentType: string, model?: string) => {
  on('agent.spawn', (_: unknown, e: { model?: string }) => ({ model: e.model ?? 'inherit' }))
  return (await $.agent.spawn({ prompt: 'x', description: 'x', subagentType, model })).model
}

test('Explore runs on haiku', async ($, on) => {
  expect(await spawn($, on, 'Explore')).toBe('haiku')
})

test('general-purpose runs on sonnet', async ($, on) => {
  expect(await spawn($, on, 'general-purpose')).toBe('sonnet')
})

test('a model the caller named wins', async ($, on) => {
  expect(await spawn($, on, 'general-purpose', 'opus')).toBe('opus')
})

test('an agent type not in the map keeps its own model', async ($, on) => {
  expect(await spawn($, on, 'job-fit-batch')).toBe('inherit')
})
