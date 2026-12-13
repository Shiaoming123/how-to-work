import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

const script = path.resolve(import.meta.dirname, '../scripts/knowledge.mjs')
const entry = {
  kind:'measurement', topic:'parser', fact:'Two records survived the round trip.',
  scope:'fixture', evidence:'test report #42', sensitive:false, verified:true,
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge test '))
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  const file = path.join(dir, '.config/how-to-work/knowledge.json')
  const run = (op, data = {}, ...args) => {
    const r = spawnSync(process.execPath, [script, op, ...args], {
      input:JSON.stringify(data), encoding:'utf8', cwd:dir,
      env:{ HOME:dir, USERPROFILE:dir, APPDATA:dir, PATH:dir, SystemRoot:process.env.SystemRoot || '' },
    })
    const result = JSON.parse(r.stdout)
    assert.equal(r.status, result.status === 'blocked' ? 1 : 0)
    return result.status
  }
  return {file, run}
}
test('no home configuration means no clockwork network or project-side opt in', t => {
  const {run,file} = fixture(t)
  fs.writeFileSync(path.join(path.dirname(path.dirname(path.dirname(file))), 'knowledge.json'), '{"allowAppend":true}')
  assert.equal(run('status'), 'unconfigured')
  assert.equal(run('discover'), 'unconfigured')
  assert.equal(run('capture',entry), 'candidate')
  assert.equal(fs.existsSync(file), false)
})
test('read-only binding never upgrades itself or overwrites the existing file', t => {
  const {run,file} = fixture(t)
  fs.mkdirSync(path.dirname(file), {recursive:true})
  const config = JSON.stringify({folders:['folder123456'],allowAppend:false})
  fs.writeFileSync(file,config)
  assert.equal(run('capture',entry),'candidate')
  assert.equal(run('bind',{},'folder654321'),'blocked')
  assert.equal(fs.readFileSync(file,'utf8'),config)
  assert.equal(run('discover'),'blocked')
})
test('invalid claims and sensitive text fail before any configuration lookup', t => {
  const {run} = fixture(t)
  for (const override of [{kind:'guess'},{verified:false},{sensitive:true},{scope:' '},{evidence:''},{fact:'name@example.invalid'},{topic:'<p>markup</p>'},{fact:'a'.repeat(401)}]) {
    assert.equal(run('capture',{...entry,...override}),'blocked')
  }
})
