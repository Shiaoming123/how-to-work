import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const script = path.resolve(import.meta.dirname, '../scripts/skill-session.mjs')
function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'htw-session-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, '.codex', 'skills', 'how-to-work')
  const light = path.join(home, '工作 目录')
  const full = path.join(light, 'nested')
  const map = path.join(home, 'projects.json')
  for (const p of [full, path.join(root, '.git'), path.join(root, 'scripts')]) fs.mkdirSync(p, { recursive: true })
  fs.writeFileSync(map, JSON.stringify({light: [light], full: {[full]: ['claude']}}))
  const run = (cwd, flag, host = 'codex') => {
    const r = spawnSync(process.execPath, [script, host, map, ...(flag ? [flag] : [])],
      { cwd, env: {...process.env, HOME: home, USERPROFILE: home}, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  return {root, home, light, full, map, run}
}

test('session routing is opt-in, nearest root wins, native host skips', t => {
  const {home, light, full, run} = fixture(t)
  assert.equal(run(home, '--plan'), 'off')
  assert.equal(run(light, '--plan'), 'light')
  assert.equal(run(full, '--plan'), 'full')
  assert.equal(run(full, '--plan', 'claude'), 'native')
  assert.equal(run(full, '--check', 'claude'), 'skip')
  assert.deepEqual(fs.readdirSync(full), [])
})

test('light cache leaves project untouched and does not invoke the project synchronizer', t => {
  const {root, light, run} = fixture(t)
  fs.writeFileSync(path.join(root, '.git', 'htw-last-check'), 'cached')
  assert.equal(run(light, '--check'), 'cached')
  assert.equal(run(light), '')
  assert.deepEqual(fs.readdirSync(light), ['nested'])
  assert.deepEqual(fs.readdirSync(path.join(root,'.git')), ['htw-last-check'])
})

test('full respects opt-out and invokes only the installed synchronizer', t => {
  const {root, full, run} = fixture(t)
  fs.mkdirSync(path.join(full, '.workrules'))
  const config = path.join(full, '.workrules', 'harness.json')
  fs.writeFileSync(config, '{"skill":{"autoUpdate":false}}')
  assert.equal(run(full, '--check'), 'disabled')
  fs.writeFileSync(config, '{"skill":{"autoUpdate":true}}')
  fs.writeFileSync(path.join(root, 'scripts', 'skill-sync.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('args.json',JSON.stringify(process.argv.slice(2)))")
  assert.equal(run(full, '--check'), 'full')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'args.json'))), ['--auto','--project',full])
})

test('unconfigured or invalid sessions fail quietly', t => {
  const {light, map, run} = fixture(t)
  fs.writeFileSync(map, '{"light":["."],"full":{}}')
  assert.equal(run(light), '')
  fs.unlinkSync(map)
  assert.equal(run(light), '')
})
