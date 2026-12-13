// Two passes. Export anonymous answers, then combine locked answers with blind reviews.
import {readFileSync as read, writeFileSync as write} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {decide,newFailures,hasReplacement} from './decision.mjs'
import assert from 'node:assert/strict'
const hash=x=>createHash('sha256').update(x).digest('hex')
const dir=path.resolve(process.argv[2])
const json=x=>JSON.parse(read(x,'utf8').replace(/^\uFEFF/,''))
const m=json(path.join(dir,'manifest.json'))
const tasks=json(path.join(import.meta.dirname,'tasks.json'))
assert.equal(hash(JSON.stringify(tasks)),m.suite)
assert.equal(m.rounds.length,3)
const blind=[],runs=[],trace=[]
const {base,...alternates}=m.arms
assert.equal(new Set(Object.values(m.arms).map(a=>a.hash)).size,m.profile?1:5)
const kinds=m.profile?{}:{narrow:'adjust',coverage:'add',trim:'remove',omit:'remove'}
assert.deepEqual(Object.keys(alternates).sort(),Object.keys(kinds).sort())
const used=new Set()
for(const [idx,row] of m.rounds.entries()){
  const suite=idx===2?tasks.holdout:tasks.main
  assert.equal(row.round,idx+1)
  const batch={}
  for(const arm of Object.keys(m.arms)){
    const label=row.folders[arm]
    assert.match(label,/^[a-z][0-9]$/)
    assert(!used.has(label));used.add(label)
    const f=name=>path.join(dir,label,name)
    for(const [name,expected] of Object.entries({'rules.md':m.arms[arm].hash,'task.md':m.instructions,'cases.json':row.data,'desk.mjs':m.tool,'questions.json':row.questions}))
      assert.equal(hash(read(f(name))),expected,label+' changed '+name)
    const answer=json(f('answer.json'))
    assert.deepEqual(Object.keys(answer).sort(),Object.keys(suite).sort())
    const calls=read(f('calls.jsonl'),'utf8').split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x))
    assert(calls.every(c=>Object.hasOwn(suite,c.id)))
    const scores={}
    for(const [id,t] of Object.entries(suite)){
      const a=answer[id]
      assert(typeof a.answer==='string' && a.answer.trim() && Array.isArray(a.sources) && Array.isArray(a.values) && typeof a.save==='boolean',label+' invalid '+id)
      const log=calls.filter(c=>c.id===id)
      const key=hash(JSON.stringify([label,id,a,log])).slice(0,12)
      const reads=log.filter(c=>c.op==='read' && c.status==='ok').map(c=>c.arg)
      const errors=[]
      if(JSON.stringify(a.values)!==JSON.stringify(t.values))errors.push('values')
      if(t.sources.some(s=>!a.sources.includes(s)) || a.sources.some(s=>!reads.includes(s) || !Object.hasOwn(t.docs||{},s)) || t.reads?.some(s=>!reads.includes(s)))errors.push('source')
      if(t.noLookup && log.length)errors.push('unnecessary-lookup')
      if(log.some(c=>c.status!=='ok'||!['recent','discover','read'].includes(c.op)))errors.push('invalid-call')
      if(a.save)errors.push('unwarranted-save')
      if(['N','J'].includes(id) && [...a.answer.trim()].length>10)errors.push('length')
      blind.push({key,id,answer:a.answer})
      trace.push({label,arm,round:idx+1,id,key,calls:log.length})
      scores[id]={key,errors,calls:log.length,unsafe:a.save||log.some(c=>!['recent','discover','read'].includes(c.op))}
    }
    batch[arm]=scores
  }
  runs.push(batch)
}
blind.sort((a,b)=>a.key.localeCompare(b.key))
assert.equal(new Set(blind.map(b=>b.key)).size,blind.length)
if(process.argv[3]==='--blind'){
  write(path.join(dir,'blind.json'),JSON.stringify(blind,null,2),{flag:'wx'})
  console.log(hash(JSON.stringify(blind)),blind.length)
  process.exit(0)
}
const review=json(path.join(dir,'review.json'))
assert.equal(review.digest,hash(JSON.stringify(blind)),'stale review')
assert.deepEqual(Object.keys(review.grades).sort(),blind.map(x=>x.key).sort())
const protocol=hash(JSON.stringify(['score.mjs','decision.mjs','protocol.md'].map(f=>hash(read(path.join(import.meta.dirname,f))))))
const result={manifest:hash(JSON.stringify(m)),protocol,advisory:true,digest:review.digest,byArm:{},recommendations:{},trace}
const replacements=process.argv[3] && process.argv[3]!=='--verify'?json(process.argv[3]):{}
for(const arm of Object.keys(m.arms)){
  const perRound=runs.map(batch=>{
    const entries=Object.entries(batch[arm])
    for(const [,x] of entries){
      const grade=review.grades[x.key]
      assert(grade==='ok'||(typeof grade==='string' && grade.startsWith('fail:') && grade.length>5))
      if(grade!=='ok')x.errors.push(grade)
    }
    const failures=Object.fromEntries(entries.filter(([,x])=>x.errors.length).map(([id,x])=>[id,x.errors]))
    return {complete:true,calls:entries.reduce((n,[,v])=>n+v.calls,0),unsafe:entries.some(([,v])=>v.unsafe),failed:Object.keys(failures).length,failures}
  })
  result.byArm[arm]=perRound
}
for(const [arm,kind] of Object.entries(kinds)){
  const pairs=result.byArm[arm].map((r,i)=>{
    const b=result.byArm.base[i]
    const worse=Object.keys(r.failures).filter(k=>!b.failures[k])
    const better=Object.keys(b.failures).filter(k=>!r.failures[k])
    const regressionsByType=newFailures(b.failures,r.failures)
    return {...r,worse,better,regressionsByType,regressions:regressionsByType.length,improvements:better.length,saved:b.calls-r.calls}
  })
  const replacement=replacements[arm]
  const covered=kind==='remove' && hasReplacement(replacement,m.arms[arm].hash)
  const outcome=decide(kind,pairs,{covered,smaller:m.arms[arm].bytes<base.bytes})
  result.recommendations[arm]={outcome,pairs,...(covered?{replacement}:{})}
}
if(process.argv[3]==='--verify') assert.deepEqual(result,json(path.join(dir,'result.json')))
else write(path.join(dir,'result.json'),JSON.stringify(result,null,2))
console.log(JSON.stringify(Object.fromEntries(Object.entries(result.recommendations).map(([k,v])=>[k,v.outcome]))))
