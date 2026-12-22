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
  function run(outcome, days, events = []) {
    const checked_at = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
    writeFileSync(join(root, 'source-health.json'), JSON.stringify({ sources: { example: { outcome, checked_at } } }))
    writeFileSync(join(root, 'events/example.json'), JSON.stringify({ id: 'example', events }))
    return spawnSync(process.execPath, [script], { env: {}, encoding: 'utf8' })
  }
  assert.equal(run('skipped', 0).status, 0)
  assert.equal(run('skipped', 1).status, 0)
  assert.equal(run('skipped', 2).status, 1)
  assert.equal(run('failed', 0).status, 1)
  assert.equal(run('skipped', 0, [{ date: '2020-01-01', status: 'active' }]).status, 1)
})
