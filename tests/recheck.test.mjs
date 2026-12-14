import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {review} from '../scripts/recheck.mjs'
function setup(t) {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'project review '))
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
 return (name='alpha')=>{
  const root=path.join(home,name)
  fs.mkdirSync(path.join(root,'.workrules'),{recursive:true})
  fs.writeFileSync(path.join(root,'.workrules/harness.json'),JSON.stringify({project:{name:'same'}}))
  const set=s=>fs.writeFileSync(path.join(root,'policy.md'),s)
  set('current size 24')
  return {root,set,run:(op,data)=>review(root,op,data,home)}
 }
}
const issue={topic:'Card gap',scope:'TV 1',question:'Which value?',basis:'Old note says 12, current spec unknown',next:'Read policy'}
const end={result:'24',check:'read policy.md',proof:[{file:'policy.md',contains:'size 24'}]}
test('local, scoped, idempotent, closed only with current evidence',t=>{
 const project=setup(t),{run,set}=project()
 const {id,rev}=run('open',issue)
 assert.equal(run('open',{...issue,topic:'  Card gap '}).status,'duplicate')
 assert.deepEqual(project('beta').run('list').items,[])
 const row={id,rev,...end}
 for(const proof of [[],[{file:'../policy.md',contains:'size'}],[{file:'policy.md',contains:'different'}]])assert.throws(()=>run('resolve',{...row,proof}))
 assert.equal(run('resolve',row).status,'resolved')
 assert.throws(()=>run('resolve',row))
 assert.equal(run('list').items.length,0)
 set('current size 32')
 assert.equal(run('list').items[0].status,'stale')
 assert.throws(()=>run('resolve',{...row,rev:2}))
 assert.equal(run('reopen',{id,rev:2,basis:'32 appeared',next:'Recheck'}).rev,3)
 assert.equal(run('show',{id}).history.length,3)
})
test('fresh decisions may be challenged and foreign evidence is rejected',t=>{
 const project=setup(t),{root,run}=project()
 const {id,rev}=run('open',issue)
 const other=project('other')
 fs.symlinkSync(other.root,path.join(root,'alias'),'junction')
 assert.throws(()=>run('resolve',{id,rev,...end,proof:[{file:'alias/policy.md',contains:'size'}]}))
 assert.throws(()=>run('resolve',{id,rev,...end,proof:[{file:'policy.md',contains:' '}]}))
 assert.throws(()=>run('show',{id:'../x'}))
 assert.equal(run('resolve',{...end,id,rev}).status,'resolved')
 assert.equal(run('reopen',{id,rev:2,basis:'Second report disagrees',next:'Check version'}).status,'open')
 assert.equal(run('list').items.length,1)
})
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
test('concurrent writers cannot overwrite a revision or cross checkout boundaries',async t=>{
 const {root}=setup(t)()
 const tool=path.join(root,'scripts/recheck.mjs')
 fs.mkdirSync(path.dirname(tool))
 fs.copyFileSync(fileURLToPath(new URL('../scripts/recheck.mjs',import.meta.url)),tool)
 const cli=(op,data)=>new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[tool,op],{env:{...process.env,HOME:root,USERPROFILE:root}})
  let out=''
  p.on('error',reject)
  p.stdout.on('data',b=>out+=b)
  p.on('close',()=>resolve(JSON.parse(out)))
  p.stdin.end(JSON.stringify(data))
 })
 const {id,rev}=await cli('open',issue)
 const result=await Promise.all([1,2,3].map(i=>cli('resolve',{...end,id,rev,result:'observation '+i})))
 assert.equal(result.filter(r=>r.status==='resolved').length,1)
 assert.equal(result.filter(r=>r.reason==='revision-conflict').length,2)
 assert.equal((await cli('list',{})).items.length,0)
})

test('discover resolved answers without ids and preserve case-sensitive identifiers',t=>{
 const project=setup(t),{run,set}=project()
 const {id,rev}=run('open',{...issue,question:'apiKey'})
 run('resolve',{id,rev,...end})
 assert.notEqual(run('open',{...issue,question:'apikey'}).id,id)
 const lookup=()=>run('all').items.find(i=>i.question==='apiKey')
 assert.equal(lookup().result,'24')
 assert.equal(run('show',{id:lookup().id}).history[1].proof[0].file,'policy.md')
 set('changed')
 assert.equal(lookup().status,'stale')
 assert.equal(lookup().result,undefined)
})

test('index returns bounded leads without opening proof files or leaking answers',t=>{
 const project=setup(t),{run,set}=project()
 const {id,rev}=run('open',{...issue,scope:'Living room',topic:'TV card'})
 run('resolve',{id,rev,...end})
 set('new value')
 for(let i=0;i<6;i++)run('open',{...issue,topic:'Other '+i})
 const original=fs.readFileSync
 let reads=0
 t.mock.method(fs,'readFileSync',function(file,...args){
  if(String(file).endsWith('policy.md')) reads++
  return original.call(this,file,...args)
 })
 const page=run('index')
 assert.equal(page.items.length,5)
 assert.equal(page.more,true)
 assert.ok(page.items.every(r=>r.status==='open'))
 const hit=run('index',{query:'ROOM'})
 assert.deepEqual(hit.items,[{id,topic:'TV card',status:'unchecked'}])
 assert.equal(run('index',{query:'TV card'}).more,false)
 assert.deepEqual(run('index',{query:'size 24'}).items,[])
 assert.deepEqual(project('another').run('index').items,[])
 assert.equal(reads,0)
 assert.equal(run('show',{id}).status,'stale')
 assert.ok(reads>0)
})
