import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync,realpathSync} from 'node:fs'
import path from 'node:path'
import {newFailures} from './decision.mjs'

// Re-score each baseline against its raw answers, tool calls and blind review.
function load(dir) {
  const json = file => JSON.parse(readFileSync(path.join(dir,file),'utf8'))
  const {profile,...fixture} = json('manifest.json')
  assert(profile && [profile.model,profile.budget,profile.judge].every(x =>
    typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(x) &&
    !/^(unknown|none|null|default|unspecified|auto)$/i.test(x)), 'missing runner profile')
  execFileSync(process.execPath,[path.join(import.meta.dirname,'score.mjs'),dir,'--verify'])
  const {byArm,protocol} = json('result.json')
  return {model:profile.model, control:{fixture,protocol,budget:profile.budget,judge:profile.judge}, rounds:byArm.base}
}

const dirs = process.argv.slice(2).map(d=>realpathSync(d))
assert(dirs.length===2 && dirs[0]!==dirs[1],'supply two independent baseline directories')
const [a,b] = dirs.map(load)
assert.notEqual(a.model,b.model,'same model')
assert.deepEqual(a.control,b.control,'unmatched baseline conditions')
const pairs = a.rounds.map((left,i)=>{
  const right=b.rounds[i]
  return {round:i+1,holdout:i===2,failed:[left.failed,right.failed],unsafe:[left.unsafe,right.unsafe],
    calls:[left.calls,right.calls],addedErrors:newFailures(left.failures,right.failures),
    removedErrors:newFailures(right.failures,left.failures)}
})
console.log(JSON.stringify({advisory:true,identity:'runner-declared',models:[a.model,b.model],pairs},null,2))
