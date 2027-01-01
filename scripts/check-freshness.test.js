import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('only recent transient skips receive grace, without suppressing lifecycle checks', t => {
  const root = mkdtempSync(join(tmpdir(), 'koyomi-freshness-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'events'))
  mkdirSync(join(root, 'scripts'))
  const script = join(root, 'scripts/check-freshness.mjs')
  copyFileSync(new URL('check-freshness.js', import.meta.url), script)
  function run(outcome, days, events = [], extra = {}, at) {
    const checked_at = new Date((at ? Date.parse(at) : Date.now()) - days * 86400000).toISOString().slice(0, 10)
    writeFileSync(join(root, 'source-health.json'), JSON.stringify({ sources: { example: { outcome, checked_at, ...extra } } }))
    writeFileSync(join(root, 'events/example.json'), JSON.stringify({ id: 'example', events }))
    const clock = join(root, 'clock.mjs')
    if (at) writeFileSync(clock, `const Original = Date
      globalThis.Date = class extends Original { constructor(...args) { super(...(args.length ? args : ['${at}'])) } }`)
    return spawnSync(process.execPath, at ? ['--import', clock, script] : [script], { env: {}, encoding: 'utf8' })
  }
  assert.equal(run('skipped', 0).status, 0)
  assert.equal(run('skipped', 1).status, 0)
  assert.equal(run('skipped', 2).status, 1)
  assert.equal(run('failed', 0).status, 1)
  assert.equal(run('skipped', 0, [{ date: '2020-01-01', status: 'active' }]).status, 1)
  const at = '2027-01-01T22:47:00Z'
  const pending = { checked_at: '2026-10-01', polled_at: '2027-01-01', review_month: 4 }
  const history = [{ date: '2026-01-01', year: 2026, status: 'completed' }]
  assert.equal(run('pending', 0, history, pending, at).status, 0)
  assert.equal(run('pending', 0, history, pending, '2027-01-03T22:47:00Z').status, 1)
  assert.equal(run('pending', 0, history, { ...pending, review_month: 1 }, at).status, 1)
  const game = { date: '2027-01-02', timezone: 'Asia/Shanghai', status: 'completed' }
  assert.equal(run('unchanged', 0, [game], {}, at).status, 0)
  assert.equal(run('unchanged', 0, [{ ...game, date: '2027-01-03' }], {}, at).status, 1)
  const deadline = { date: '2027-01-01', timezone: 'America/Los_Angeles', status: 'active' }
  assert.equal(run('unchanged', 0, [deadline], {}, '2027-01-02T05:00:00Z').status, 0)
  assert.equal(run('unchanged', 0, [deadline], {}, '2027-01-02T10:00:00Z').status, 1)
})
