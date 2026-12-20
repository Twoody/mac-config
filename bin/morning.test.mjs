// Tests of the morning reports' retry gate (tymbr-morning.sh, cards-morning.sh): node --test bin/morning.test.mjs
// Each case runs the script with a scratch HOME and stubs, through STUB_BIN, for claude, curl, osascript and the hour.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const offline = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
const stubs = {
  claude: 'echo x >>"$STUB_LOG/claude"; printf "%s\\n" "report body" "${CLAUDE_LAST:-SENT 1a2b}"',
  curl: 'exit "${CURL_EXIT:-0}"',
  osascript: 'echo "$*" >>"$STUB_LOG/notify"',
  date: 'case "$*" in +%H) echo "${FAKE_HOUR:-07}" ;; +%u) echo "${FAKE_WEEKDAY:-3}" ;; *) exec /bin/date "$@" ;; esac',
}

function run(name, { curl = 0, hour = '07', weekday = '3', prior, last, digest = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'morning-'))
  const bin = join(home, 'stubs'), log = join(home, 'stub-log'), out = join(home, 'Library/Logs', `${name}-morning`)
  const repo = join(home, 'workspace/personal', name)
  for (const d of [bin, log, out, repo]) mkdirSync(d, { recursive: true })
  for (const [cmd, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, cmd), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, cmd), 0o755)
  }
  const day = execFileSync('/bin/date', ['+%F']).toString().trim()
  if (prior) writeFileSync(join(out, `${day}.md`), `report body\n${prior}\n`)
  if (digest) {
    const path = join(repo, name === 'tymbr' ? 'docs/analytics/digests' : 'docs/analytics-digests')
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, `${day}.md`), 'digest\n')
  }
  const env = { HOME: home, STUB_BIN: bin, STUB_LOG: log, CURL_EXIT: String(curl), FAKE_HOUR: hour, FAKE_WEEKDAY: weekday }
  if (last) env.CLAUDE_LAST = last
  execFileSync('/bin/sh', [join(here, `${name}-morning.sh`)], { env })
  const read = f => (existsSync(f) ? readFileSync(f, 'utf8') : '')
  return {
    claude: read(join(log, 'claude')).split('\n').filter(Boolean).length,
    notify: read(join(log, 'notify')),
    copy: read(join(out, `${day}.md`)),
    log: read(join(home, 'Library/Logs', `${name}-morning.log`)),
  }
}

for (const name of ['tymbr', 'cards']) {
  test(`${name}: offline, it starts no model run and leaves today's copy for the next hour`, () => {
    const r = run(name, { curl: 6 })
    assert.equal(r.claude, 0)
    assert.equal(r.copy, '')
    assert.equal(r.notify, '')
    assert.match(r.log, /offline: api\.anthropic\.com unreachable/)
  })

  test(`${name}: offline at the last try, it notifies`, () => {
    const r = run(name, { curl: 6, hour: '12' })
    assert.equal(r.claude, 0)
    assert.match(r.notify, /not sent today: offline through the last try/)
  })

  test(`${name}: a copy that ended in an API error is run again`, () => {
    const r = run(name, { prior: offline })
    assert.equal(r.claude, 1)
    assert.match(r.copy, /SENT 1a2b\n$/)
    assert.equal(r.notify, '')
  })

  test(`${name}: a sent copy stops the later tries`, () => {
    assert.equal(run(name, { prior: 'SENT 1a2b' }).claude, 0)
  })

  test(`${name}: a failure a retry won't fix is not run again`, () => {
    assert.equal(run(name, { prior: 'NOT SENT: Gmail refused the send' }).claude, 0)
  })

  test(`${name}: an API error before the last try waits for the next hour; at the last try it notifies`, () => {
    const early = run(name, { last: offline })
    assert.equal(early.notify, '')
    assert.match(early.log, /API error, so the next hourly run retries/)
    assert.match(run(name, { last: offline, hour: '12' }).notify, /email not sent: API Error/)
  })

  test(`${name}: a Monday retry keeps the digest an earlier try wrote`, () => {
    assert.equal(run(name, { weekday: '1', prior: offline, digest: true }).claude, 1)
    assert.equal(run(name, { weekday: '1' }).claude, 2)
  })

  test(`${name}: the plist tries hourly from 06 to 12 at one minute`, () => {
    const plist = join(here, '..', 'launchd', `com.twoody.${name}-morning.plist`)
    const ticks = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist]).toString()).StartCalendarInterval
    assert.deepEqual(ticks.map(t => t.Hour), [6, 7, 8, 9, 10, 11, 12])
    assert.equal(new Set(ticks.map(t => t.Minute)).size, 1)
  })
}
