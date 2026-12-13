import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Intercept only the child process in the isolated CLI fixture. No live account.
function run(t, scenario, ...args) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'htw-recall-'))
  t.after(() => fs.rmSync(root,{force:true,recursive:true}))
  const dir = path.join(root,'.config/how-to-work')
  fs.mkdirSync(dir,{recursive:true})
  const account = createHash('sha256').update('app/user').digest('hex')
  fs.writeFileSync(path.join(dir,'knowledge.json'),JSON.stringify({
    account, folders:['folder123456'], inbox:'inbox123456', allowAppend:scenario.startsWith('write'),
    allowReuse:scenario.startsWith('write-'), sharing:'closed', external:'closed',
  }))
  const stub = path.join(root,'mock.cjs')
  fs.writeFileSync(stub,`
    const scenario = process.env.SCENARIO
    const record = '<h3>Parser</h3><p>实测 · 目标跳转必须保留。</p><p>适用范围 CLI</p><p>证据 report42</p><p>KU-0123456789abcdef01234567</p>'
    const doc = {token:'inbox123456',owner_id:'user',parent_token:'folder123456',name:'开发经验收件箱',type:'docx',url:'https://example.invalid/docx/inbox123456'}
    let appended=''
    require('node:child_process').spawnSync = (_,a,options) => {
      const ok = data => ({status:0,stdout:JSON.stringify({identity:'user',ok:true,data})})
      if(a.includes('auth')) return {status:0,stdout:JSON.stringify({appId:'app',identities:{user:{available:true,openId:scenario==='switch'?'other':'user'}}})}
      if(a.includes('+search')) return scenario==='offline'?{status:1}:ok({results:[],has_more:false})
      if(a.includes('list')) return ok({files:scenario==='moved'?[]:[doc]})
      if(a.includes('+fetch') && scenario==='links') return ok({document:{document_id:doc.token,
        content:'<p>核对<a href="https://example.invalid/docx/alpha123456">样本</a>与<a href="https://example.invalid/docx/beta123456#anchor">报告</a></p>'}})
      if(a.includes('+fetch')) return ok({document:{document_id:doc.token,content:'<p>KU-INBOX</p>'+record.repeat(scenario==='long'?900:2)+appended}})
      if(a.includes('+permission-get-setting')) return ok({permission_public:{link_share_entity:scenario==='write-drift'?'tenant_readable':'closed',external_access_entity:'closed'}})
      if(a.includes('+member-list')) return ok({items:[{perm:'full_access',member_id:'user'}]})
      if(a.includes('+update') && a.includes('append') && !appended) {
        if(scenario==='write-ok') appended=options.input
        return ok({})
      }
      process.exit(91)
    }
    require('node:module').syncBuiltinESMExports()
  `)
  const input=JSON.stringify({key:scenario==='write-orphan'?'KU-'+'a'.repeat(24):'KU-0123456789abcdef01234567',
    task:'fixture',project:'project',proof:'test-result',use:'test',result:'applied',verified:true,sensitive:false})
  const r = spawnSync(process.execPath,['--require',stub,path.resolve(import.meta.dirname,'../scripts/knowledge.mjs'),...args],
    {input,cwd:root,encoding:'utf8',env:{HOME:root,USERPROFILE:root,APPDATA:root,PATH:root,SCENARIO:scenario,SystemRoot:process.env.SystemRoot || ''}})
  return JSON.parse(r.stdout)
}
test('direct evidence survives empty index, duplicate fragments and read-only scope',t=>{
  const d=run(t,'empty','discover','目标跳转')
  assert.equal(d.inbox.status,'ok')
  assert.equal(d.inbox.matches.length,1)
  assert.match(d.inbox.matches[0].text,/report42/)
  assert.equal(run(t,'empty','discover','unrelated').inbox.matches.length,0)
})
test('a moved inbox or wrong account cannot supply records',t=>{
  assert.equal(run(t,'switch','discover','Parser').status,'blocked')
  const d=run(t,'moved','discover','Parser')
  assert.equal(d.status,'partial')
  assert.equal(d.inbox.matches.length,0)
})
test('search outage still reports direct evidence, long documents fail visibly',t=>{
  const d=run(t,'offline','discover','Parser')
  assert.equal(d.status,'partial')
  assert.equal(d.inbox.matches.length,1)
  assert.equal(run(t,'long','recent').inbox.truncated,true)
  assert.equal(run(t,'empty','recent').inbox.matches.length,1)
})
test('reuse needs separate consent, a known parent, stable permissions and a readable receipt',t=>{
  assert.equal(run(t,'write','reuse').status,'candidate')
  assert.equal(run(t,'write-orphan','reuse').status,'blocked')
  assert.equal(run(t,'write-drift','reuse').status,'blocked')
  assert.equal(run(t,'write-unknown','reuse').status,'unknown-check-inbox')
  assert.equal(run(t,'write-ok','reuse').status,'saved')
})
test('review reports partial coverage instead of recommending action from a tail',t=>{
  const d=run(t,'long','review','KU-0123456789abcdef01234567')
  assert.equal(d.status,'partial')
  assert.equal(d.action,undefined)
  assert.equal(run(t,'empty','review').coverage.records,1)
})
test('evidence traversal preserves both link labels and their distinct document IDs',t=>{
  const d=run(t,'links','read','inbox123456','核对')
  assert.deepEqual(d.links,[{label:'样本',id:'alpha123456'},{label:'报告',id:'beta123456'}])
})
