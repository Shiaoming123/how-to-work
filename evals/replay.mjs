// Optional retrospective. Run only against locally verified release tags.
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
const source = path.resolve(process.argv[2] || path.join(import.meta.dirname,'..'))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'htw-ab-'))
try {
  fs.mkdirSync(path.join(tmp,'scripts'))
  fs.mkdirSync(path.join(tmp,'tests'))
  const fixture = fs.readFileSync(path.join(import.meta.dirname,'../tests/recall.test.mjs'),'utf8')
  const run=fixture.slice(0,fixture.indexOf("test('direct evidence"))
  assert(run.includes('function run(') && !run.includes("test('direct evidence"))
  const script=path.join(tmp,'tests/replay.mjs')
  fs.writeFileSync(script,run+`
const cleanups = []
const t = {after:fn=>cleanups.push(fn)}
try {
  const d=run(t,'empty','discover','目标跳转')
  console.log(JSON.stringify({status:d.status,search:d.results.length,hits:d.inbox?.matches?.length || 0}))
} finally { for (const f of cleanups) f() }
`)
  for (const [tag,rev,expected] of [
    ['v3.2.0','35726063267dfaefd2e11b2f22ceb26884eebc92',0],
    ['v3.2.1','071b7b9ee1cf4df4f9af39fc0092d88cf6648d5a',1],
    ['v3.3.0','4bd7fb7a4cdc2dd79a443cca062b3c4e4fd6144d',1]]) {
    const git=(...args)=>execFileSync('git',['-C',source,...args],{encoding:'utf8'})
    assert.equal(git('rev-parse','refs/tags/'+tag+'^{commit}').trim(),rev)
    fs.writeFileSync(path.join(tmp,'scripts/knowledge.mjs'),git('show',rev+':scripts/knowledge.mjs'))
    const rows=Array.from({length:3},()=>JSON.parse(execFileSync(process.execPath,[script],{cwd:tmp,encoding:'utf8'})))
    for(const x of rows) assert.deepEqual(x,{status:'ok',search:0,hits:expected})
    console.log(tag,rows.map(x=>x.hits).join(','))
  }
} finally { fs.rmSync(tmp,{recursive:true,force:true}) }
