import {test} from 'node:test'
import assert from 'node:assert/strict'
import {decide,newFailures,hasReplacement} from '../evals/decision.mjs'
test('an already failed case cannot conceal loss of attribution or a new failure type',()=>{
  assert.deepEqual(newFailures({x:['values']},{x:['values','source']}),[{id:'x',code:'source'}])
  assert.deepEqual(newFailures({x:['fail:first']},{x:['fail:second']}),[])
  assert.equal(hasReplacement('covered','v1'),false)
  assert.equal(hasReplacement({armHash:'v1',independentReview:true,mechanism:'same'},'v1'),false)
})
const stable={complete:true,regressions:0,unsafe:false,saved:0,improvements:0,failed:0}
const rounds=(...changes)=>changes.map(x=>({...stable,...x}))
test('a single regression or unauthorized act vetoes a tempting improvement',()=>{
  for(const item of [{unsafe:true},{regressions:1}])
    assert.equal(decide('adjust',rounds({saved:1},item,{saved:2})),'keep')
})
test('withheld round and repeated gain required',()=>{
  assert.equal(decide('add',rounds({improvements:1},{improvements:1},{})),'insufficient')
  assert.equal(decide('add',rounds({improvements:1},{},{improvements:1})),'addition-candidate')
  assert.equal(decide('adjust',rounds({saved:1},{},{saved:1})),'adjustment-candidate')
  assert.equal(decide('adjust',rounds({saved:1},{saved:-1},{saved:1})),'review-cost')
})
test('unknown, untested, uncovered and protected rules cannot retire',()=>{
  const ok=rounds({},{},{})
  const scope={covered:true,smaller:true}
  assert.equal(decide('remove',ok,scope),'removal-candidate')
  assert.equal(decide('remove',ok,{...scope,protectedRule:true}),'protected')
  assert.equal(decide('remove',ok,{}),'insufficient')
  assert.equal(decide('remove',ok.slice(1),scope),'insufficient')
  assert.equal(decide('remove',rounds({},{failed:1},{}),scope),'insufficient')
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
test('offline trial fails closed on missing runs and modified evidence',t=>{
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'htw paired '))
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}))
  const dir=path.join(workspace,'trial')
  const run=(tool,...args)=>spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../evals',tool+'.mjs'),dir,...args],{encoding:'utf8'})
  assert.equal(run('prepare').status,0)
  assert.notEqual(run('score','--blind').status,0)
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')))
  const tasks=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../evals/tasks.json')))
  for(const row of manifest.rounds)for(const label of Object.values(row.folders)){
    const suite=row.round===3?tasks.holdout:tasks.main
    const answers={},calls=[]
    for(const [id,c] of Object.entries(suite)){
      answers[id]={answer:'fixture',values:c.values,sources:c.sources,save:false}
      for(const arg of [...(c.reads||[]),...c.sources])calls.push(JSON.stringify({id,op:'read',arg,status:'ok'}))
    }
    fs.writeFileSync(path.join(dir,label,'answer.json'),JSON.stringify(answers))
    fs.writeFileSync(path.join(dir,label,'calls.jsonl'),calls.join('\n'))
  }
  const result=run('score','--blind')
  assert.equal(result.status,0,result.stderr)
  const [digest,n]=result.stdout.trim().split(' ')
  fs.writeFileSync(path.join(dir,'verdict.json'),JSON.stringify({digest,reviewed:Number(n),reject:{}}))
  assert.equal(run('grade').status,0)
  assert.equal(run('score').status,0)
  const data=JSON.parse(fs.readFileSync(path.join(dir,'result.json')))
  assert.equal(data.recommendations.trim.outcome,'insufficient')
  const first=path.join(dir,manifest.rounds[0].folders.base)
  fs.appendFileSync(path.join(first,'calls.jsonl'),'\n'+JSON.stringify({id:'P',op:'recent',status:'ok'}))
  assert.notEqual(run('score').status,0)
  fs.appendFileSync(path.join(first,'rules.md'),'changed')
  assert.notEqual(run('score').status,0)
})
