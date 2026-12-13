import {test} from 'node:test'
import assert from 'node:assert/strict'
import {event,parse,view,gate,registry} from '../scripts/handoff.mjs'
const open={sensitive:false,need:'device',scope:'release 5',question:'Does it fit?',next:'Measure window'}
const start=event('alpha','open',open,[])
const end={sensitive:false,id:start.id,base:start.key,verified:true,result:'yes',reference:'layout section 2'}
const line=e=>'<p>'+e.line+'</p>'
const doc='<p>HTW-BOARD-1</p>'+line(start)
const proof='a'.repeat(64)
test('same project without local history; duplicate delivery and scope isolation',()=>{
 const rows=parse(doc+line(start))
 assert.equal(rows.length,1)
 assert.equal(view(rows,'beta').length,0)
 const saved=event('alpha','resolve',end,rows,proof)
 assert.equal(view(parse(doc+line(saved)),'alpha')[0].status,'resolved')
 assert.throws(()=>event('beta','resolve',end,rows,proof))
 assert.throws(()=>event('alpha','resolve',end,rows))
 assert.throws(()=>event('alpha','resolve',{...end,base:'wrong'},rows,proof))
})
test('parallel answers stay disputed until explicit reconciliation',()=>{
 const a=event('alpha','resolve',end,[start],proof)
 const b=event('alpha','resolve',{...end,result:'no'},[start],proof)
 const rows=parse(doc+line(a)+line(b))
 const [item]=view(rows,'alpha')
 assert.equal(item.status,'conflict')
 assert.throws(()=>event('alpha','resolve',end,rows,proof))
 const vote=event('alpha','resolve',{...end,base:item.base,result:'rechecked'},rows,proof)
 assert.equal(view([...rows,vote],'alpha')[0].status,'resolved')
})
test('reject damaged board, sensitive values and inappropriate handoff',()=>{
 for(const change of [{need:'debug'},{sensitive:true},{next:'C:\\Users\\me'},{next:'https://example.com'},{scope:'a|b'}])
  assert.throws(()=>event('alpha','open',{...open,...change},[]))
 for(const bad of [doc.replace('fit','bad'),doc+'truncated',doc.replace('BOARD','X'),doc+'<p>HTW1|bad</p>'])assert.throws(()=>parse(bad))
})
test('permission drift and collaborators block access',()=>{
 const p={sharing:'closed',external:'open'}
 const s={link_share_entity:'closed',external_access_entity:'open'}
 const m={items:[{perm:'full_access',member_id:'me'}]}
 gate(p,s,m,'me')
 assert.throws(()=>gate(p,s,m,'other'))
 assert.throws(()=>gate(p,{...s,link_share_entity:'tenant_readable'},m,'me'))
 assert.throws(()=>gate(p,s,{...m,has_more:true},'me'))
})

test('stable project alias across checkouts and reject ambiguous names',()=>{
 const a='<p>HTW-PROJECT|app|App name</p>'
 assert.equal(new Map(registry(a)).get('App name'),'app')
 assert.throws(()=>registry(a+a))
 assert.throws(()=>registry(a+a.replace('App name','other')))
 assert.throws(()=>registry(a+a.replace('app','other')))
})
test('ordinary truncation wording survives delivery and reopen supersedes old next step',()=>{
 const q=event('alpha','open',{...open,question:'Is the response truncated?'},[])
 assert.equal(parse(doc+line(q)).length,2)
 const done=event('alpha','resolve',end,[start],proof)
 const item=view([start,done],'alpha')[0]
 assert.equal(item.next,undefined)
 const again=event('alpha','reopen',{id:start.id,base:item.base,reason:'new version',next:'Check again',sensitive:false},[start,done])
 assert.equal(view([start,done,again],'alpha')[0].next,'Check again')
})
