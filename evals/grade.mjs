// An independent reviewer records rejected items only after reading the full blind packet.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const root=path.resolve(process.argv[2])
const read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8').replace(/^\uFEFF/,''))
const blind=read('blind.json')
const digest=createHash('sha256').update(JSON.stringify(blind)).digest('hex')
const review=read('verdict.json')
assert.equal(review.digest,digest)
assert.equal(review.reviewed,blind.length)
assert(review.reject && typeof review.reject==='object' && !Array.isArray(review.reject))
const grades=Object.fromEntries(blind.map(x=>[x.key,'ok']))
for(const [key,reason] of Object.entries(review.reject)){
  assert(Object.hasOwn(grades,key)&&typeof reason==='string'&&reason.trim())
  grades[key]='fail:'+reason
}
fs.writeFileSync(path.join(root,'review.json'),JSON.stringify({digest,grades},null,2),{flag:'wx'})
