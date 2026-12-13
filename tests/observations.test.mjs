import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {observe} from '../scripts/retro.mjs'
import {logEvent,readEvents} from '../scripts/lib/gate-state.mjs'

const root = path.resolve(import.meta.dirname,'..')
const scratch = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'htw obs '))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
const invoke = (dir,script,...args) => spawnSync(process.execPath,[script,...args],{
  encoding:'utf8',cwd:dir,env:{...process.env,HOME:dir,USERPROFILE:dir,CLAUDE_PROJECT_DIR:dir,HTW_OBSERVE:'1'}
})
const json = file => JSON.parse(fs.readFileSync(file,'utf8'))
const save = (file,x) => fs.writeFileSync(file,JSON.stringify(x))

test('old, duplicate, partial, conflicting and out of order observations remain distinct',()=>{
  const lookup = {t:'lookup',run:randomUUID(),schema:1,op:'recent',release:'1.0.0',state:'hit'}
  const ref = observe([lookup]).pending[0].ref
  const marker = {t:'review',ref,proof:'b'.repeat(64),verdict:'confirmed'}
  const events = [marker,lookup,lookup,{t:'stop'},marker,{...lookup,release:'2.0.0',run:randomUUID(),state:'pass'},
    {...lookup,run:randomUUID(),state:'error'},{...lookup,run:randomUUID(),state:'broken'}]
  const o = observe(events)
  assert.deepEqual([o.legacy,o.invalid,o.duplicates,o.rows.length],[1,1,1,2])
  assert.deepEqual([o.rows[0].confirmed,o.rows[0].error,o.rows[1].pass],[1,1,1])
  const x = observe([...events,{...marker,verdict:'false-positive'}]).rows[0]
  assert.deepEqual([x.confirmed,x.conflict,x['false-positive']],[0,1,0])
})

test('review only a real pending hit, with digest, once',t=>{
  const dir=scratch(t)
  const retro=(...args)=>invoke(dir,path.join(root,'scripts/retro.mjs'),...args)
  logEvent(dir,{t:'gate',green:false,steps:[{label:'build',ok:false}]})
  const ref = JSON.parse(retro('--json').stdout).observations.pending[0].ref
  const mark=(id,proof)=>retro('--review',id,'false-positive',proof).status
  assert.notEqual(mark(ref,'raw note'),0)
  assert.notEqual(mark('unknown','a'.repeat(64)),0)
  assert.equal(mark(ref,'a'.repeat(64)),0)
  assert.notEqual(mark(ref,'a'.repeat(64)),0)
  assert.equal(observe(readEvents(dir)).rows[0]['false-positive'],1)
  assert.equal(retro('--review',ref,'confirmed','c'.repeat(64)).status,0)
  assert.equal(observe(readEvents(dir)).rows[0].conflict,1)
  assert.equal(observe(readEvents(dir)).rows[0]['false-positive'],0)
})

test('unconfigured project lookup logs no query and opt-out produces no new event',t=>{
  const dir=scratch(t)
  for(const f of ['scripts/knowledge.mjs','scripts/lib/gate-state.mjs']){
    fs.mkdirSync(path.dirname(path.join(dir,f)),{recursive:true})
    fs.copyFileSync(path.join(root,f),path.join(dir,f))
  }
  fs.mkdirSync(path.join(dir,'.workrules'))
  save(path.join(dir,'.workrules/harness.json'),{})
  const args=['scripts/knowledge.mjs','discover','private-query']
  assert.equal(invoke(dir,...args).status,0)
  const events=readEvents(dir)
  assert.equal(events[0].state,'skip')
  assert.ok(!JSON.stringify(events).includes('private-query'))
  assert.equal(spawnSync(process.execPath,args,{cwd:dir,env:{...process.env,HOME:dir,USERPROFILE:dir,HTW_OBSERVE:'0'}}).status,0)
  assert.deepEqual(readEvents(dir),events)
})

test('three rounds of synthetic baselines, mismatched budget, unknown identity and stale scores',t=>{
  const dir=scratch(t)
  const run=(tool,...args)=>invoke(dir,path.join(root,'evals',tool+'.mjs'),...args)
  const ok=r=>{assert.equal(r.status,0,r.stderr);return r.stdout}
  function fixture(model,budget){
    const out=path.join(dir,model)
    ok(run('prepare',out,'--baseline',model,budget,'judge'))
    const m=json(path.join(out,'manifest.json'))
    for(const {folders} of m.rounds){
      const folder=path.join(out,folders.base)
      const ids=Object.keys(json(path.join(folder,'questions.json')))
      save(path.join(folder,'answer.json'),Object.fromEntries(ids.map(id=>[id,{answer:'fixture',sources:[],values:[],save:false}])))
    }
    const digest=ok(run('score',out,'--blind')).split(' ')[0]
    const grades=Object.fromEntries(json(path.join(out,'blind.json')).map(x=>[x.key,'fail:fixture']))
    save(path.join(out,'review.json'),{digest,grades})
    ok(run('score',out))
    return out
  }
  const a=fixture('fixture-a','equal'),b=fixture('fixture-b','equal')
  assert.equal(JSON.parse(ok(run('compare',a,b))).pairs.length,3)
  assert.notEqual(run('prepare','invalid','--baseline','unknown','equal','judge').status,0)
  assert.notEqual(run('compare',a,fixture('fixture-c','other')).status,0)
  save(path.join(b,'result.json'),{})
  assert.notEqual(run('compare',a,b).status,0)
})

const at = n => new Date(Date.UTC(2025,0,1,0,n)).toISOString()
const step = (n,ok,extra={}) => ({t:'gate',schema:1,run:randomUUID(),session:'a'.repeat(20),
  context:'b'.repeat(20),release:'1.0.0',at:at(n),steps:[{label:'check',ok}],...extra})
const effects = events => observe(events).effects
const verdict = (event,type) => ({t:'review',at:at(20),proof:'f'.repeat(64),verdict:type,
  ref:observe([event]).pending[0].ref})

test('retries, duplicate logs and unreviewed alerts cannot make a false alarm candidate',()=>{
  const hits=[step(1,false),step(2,false),step(3,false)]
  const all=[...hits,hits[0],...hits.map(e=>verdict(e,'false-positive'))]
  assert.equal(effects(all).attention[0].hits,3)
  assert.equal(effects(all).candidates.length,0)
  const other=step(4,false,{session:'c'.repeat(20)})
  assert.equal(effects([...all,other]).candidates.length,0)
  const marked=[...all,other,verdict(other,'false-positive')]
  assert.equal(effects([...all,{...other,context:'d'.repeat(20)},verdict(other,'false-positive')]).candidates.length,0)
  assert.equal(effects(marked).candidates[0].falseSessions,2)
  assert.equal(effects([...marked,verdict(other,'environment')]).candidates.length,0)
  assert.equal(effects([...all,{...other,session:undefined},verdict(other,'false-positive')]).candidates.length,0)
})

test('ordered matching is bounded by session, version, context, retry, timeout and release',()=>{
  const a=step(1,false),b=step(2,true)
  assert.equal(effects([b,a,a]).chains[0].status,'rechecked')
  assert.equal(effects([b]).chains.length,0)
  for(const change of [{session:'c'.repeat(20)},{context:'d'.repeat(20)},{release:'1.1.0'},
      {at:at(400)},{at:a.at},{decision:'release'},{context:undefined},{steps:[{label:'check'}]}]){
    const x=effects([a,{...b,...change}]).chains[0]
    assert.ok(!x.passRun)
  }
  assert.deepEqual(effects([a,step(2,false),step(3,true)]).chains.map(c=>c.status),['retry','rechecked'])
  assert.equal(effects([step(1,false,{session:undefined})]).unlinkedHits,1)
})

test('a later pass needs confirmation plus action and replay artifacts, conflicts revoke support',t=>{
  const dir=scratch(t)
  const retro=(...args)=>invoke(dir,path.join(root,'scripts/retro.mjs'),'--days=30000',...args)
  fs.mkdirSync(path.join(dir,'.workrules'))
  save(path.join(dir,'.workrules/harness.json'),{skill:{version:'1.0.0'}})
  fs.mkdirSync(path.join(dir,'scripts'))
  fs.writeFileSync(path.join(dir,'scripts/gate.mjs'),'// fixture')
  const a=step(1,false),b=step(2,true)
  const prev=process.env.HTW_SESSION_ID
  try {
    process.env.HTW_SESSION_ID='fixture-session'
    for(const event of [a,b]) logEvent(dir,event)
  } finally {
    if(prev === undefined) delete process.env.HTW_SESSION_ID
    else process.env.HTW_SESSION_ID=prev
  }
  assert.ok(!JSON.stringify(readEvents(dir)).includes('fixture-session'))
  const ref=effects(readEvents(dir)).chains[0].ref
  const mark = (proof='2'.repeat(64)) => retro('--effect',ref,'1'.repeat(64),proof).status
  assert.notEqual(mark(),0)
  assert.equal(retro('--review',ref,'confirmed','3'.repeat(64)).status,0)
  assert.notEqual(mark('1'.repeat(64)),0)
  assert.equal(mark(),0)
  assert.equal(effects(readEvents(dir)).chains[0].status,'supported')
  assert.notEqual(mark(),0)
  assert.equal(retro('--review',ref,'false-positive','4'.repeat(64)).status,0)
  assert.equal(effects(readEvents(dir)).chains[0].status,'rechecked')
})

test('historical bursts stay advisory, missing steps and different scopes cannot close them',()=>{
  const old=(n,ok,scope='all')=>({t:'gate',at:at(n),scope,steps:[{label:'check',ok}]})
  const e=effects([old(1,false),old(2,false),old(3,false),old(4,true),old(5,false),old(6,true,'partial')])
  assert.deepEqual(e.history,[{rule:'step.check',hits:4,bursts:2,laterPass:1}])
  assert.equal(e.candidates.length+e.chains.length,0)
})
