import test from 'node:test'
import assert from 'node:assert/strict'
import { assess, parseInbox, feedback } from '../scripts/knowledge.mjs'

const key = 'KU-'+'a'.repeat(24)
const doc = '<p>KU-INBOX</p><h3>example</h3><p>original</p><p>证据 report</p><p>'+key+'</p>'
const input = {key,task:'task-A',project:'alpha',use:'test',proof:'report-42',result:'applied',verified:true,sensitive:false}
const a = feedback(input)
const b = feedback({...input,task:'task-B',project:'beta',proof:'report-56'})
const review = (facts={},events=[a,b]) => assess(parseInbox(doc+events.map(v=>v.body).join('')).records[0],facts)
const same = {validity:'current',relation:'extends',scope:'same',target:'page-1',basis:'comparison-1'}
const rule = {portable:true,procedure:'check units',boundary:'only comparable tests',counterexample:'different units',check:'test-units',independentCases:['caseA','caseB'],checkedArtifacts:['report-42','report-56'],verified:true}
test('only unique applied tasks count, even if project or purpose changes',()=>{
  const duplicate=feedback({...input,project:'other',use:'decision'})
  assert.equal(a.key,duplicate.key)
  assert.equal(review({},[a,a,duplicate]).uses,1)
  assert.equal(review({},[a,b]).uses,2)
  assert.throws(()=>feedback({...input,result:'opened'}))
  assert.throws(()=>feedback({...input,verified:false}))
  assert.throws(()=>feedback({...input,sensitive:true}))
  assert.ok(!a.body.includes('alpha') && !a.body.includes('task-A'))
})
test('feedback does not create experience records or leak into their text',()=>{
  const parsed=parseInbox(doc+a.body+b.body)
  assert.equal(parsed.records.length,1)
  assert.equal(parsed.records[0].text,'example original 证据 report')
  assert.equal(parsed.records[0].events.length,2)
  assert.ok(parseInbox(doc.repeat(1800)).truncated)
})
test('merge requires matching scope, a specific target and an actual increment',()=>{
  assert.equal(review(same).action,'merge-candidate')
  assert.equal(review({...same,scope:'different'}).action,'keep-separate')
  assert.equal(review({...same,target:''}).action,'verify')
  assert.equal(review({...same,relation:'duplicate'}).action,'link-only')
})
test('age or lack of observations alone cannot cause expiry or archive',()=>{
  assert.equal(review({ageDays:900},[]).action,'observe')
  assert.equal(review({validity:'superseded'},[]).action,'verify')
  assert.equal(review({...same,validity:'superseded'}).action,'historical-candidate')
  assert.equal(review({...same,validity:'conflict'}).action,'verify')
  assert.equal(review({...same,validity:'superseded',scope:'different'}).action,'keep-separate')
})
test('low-value requires explicit evidence and no unique value or reuse',()=>{
  const low={disposable:true,unique:false,basis:'temporary run-specific output',validity:'current'}
  assert.equal(review(low,[]).action,'archive-candidate')
  assert.notEqual(review(low).action,'archive-candidate')
  assert.notEqual(review({...low,unique:true},[]).action,'archive-candidate')
})
test('multiple uses of one experiment do not justify a rule',()=>{
  assert.equal(review({...same,rule:{...rule,independentCases:['x','x']}}).skill,false)
  assert.equal(review({...same,rule:{...rule,check:''}}).skill,false)
  assert.equal(review({...same,rule},[a]).skill,false)
  assert.equal(review({...same,rule:{...rule,checkedArtifacts:[]}}).skill,false)
  assert.equal(review({...same,rule:{...rule,checkedArtifacts:['report-42','report-99']}}).skill,false)
  assert.equal(review({...same,rule}).skill,true)
  assert.equal(review({...same,validity:'conflict',rule}).skill,false)
})
test('disputed feedback suspends promotion and remains visible',()=>{
  const challenge=feedback({...input,task:'task-C',result:'contradicted'})
  const d=review({...same,rule},[a,b,challenge])
  assert.equal(d.action,'verify')
  assert.equal(d.skill,false)
  assert.equal(d.uses,2)
})

test('counterexamples: costly recovery, self-link, aliases and repeated proof',()=>{
  const expensive={validity:'current',disposable:true,unique:false,basis:'costly run',costlyToRepeat:true}
  assert.equal(review(expensive,[]).action,'retain')
  assert.equal(review({...same,target:key.toLowerCase()}).action,'verify')
  const alias=feedback({...input,task:'task-C',project:'ALPHA',proof:'other-test'})
  assert.equal(review({...same,rule},[a,alias]).projects,1)
  assert.equal(review({...same,rule:{...rule,independentCases:['Case 1','case  1']}}).skill,false)
  const reused=feedback({...input,task:'task-2',project:'gamma'})
  assert.equal(review({...same,rule},[a,reused]).skill,false)
})
test('damaged feedback is visible and missing evidence is explained',()=>{
  assert.ok(parseInbox(doc+a.body.replace(' applied ',' invalid ')).malformed)
  const d=review({...same,rule:{...rule,independentCases:['same','same']}})
  assert.deepEqual(d.missingForRule,['independent-cases'])
})
