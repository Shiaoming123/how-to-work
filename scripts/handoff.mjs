// One owner-bound Feishu document. Never copy a local queue or execute remote text.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {account,api,owned} from './knowledge.mjs'
import {evidence} from './recheck.mjs'

const file=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),'.config'),'how-to-work/handoff.json')
const title='跨设备待复核'
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,20)
const check=v=>{if(!v)throw Error('blocked')}
function brief(s,n=96){
 check(typeof s==='string' && s===s.trim() && s.length>0 && s.length<=n)
 check(!/[|<>\\/&@\x00-\x1f\x7f\u202a-\u202e]|Bearer |password|secret|token[=:]|sk-|[a-z0-9_-]{36,}/i.test(s))
 return s
}
function make(parts){
 const [project,id,op,base,...fields]=parts
 brief(project,48)
 fields.forEach(v=>brief(v))
 check(/^[a-f0-9]{20}$/.test(id))
 if(op==='open'){
  check(base==='-' && fields.length===4 && ['device','handover','conflict'].includes(fields[0]))
  check(id===hash([project,fields[1],fields[2]].join('|')))
 }else{
  check(/^[a-f0-9]{20}$/.test(base))
  check((op==='resolve' && fields.length===3 && /^[a-f0-9]{20}$/.test(fields[2])) ||
        (op==='reopen' && fields.length===2))
 }
 const raw=parts.join('|'),key=hash(raw)
 return {project,id,key,op,base,fields,line:'HTW1|'+key+'|'+raw}
}
export function parse(body){
 check(body.length<75000 && !body.replace(/<p>HTW1[|][^<]+<[/]p>/g,'').includes('truncated') && body.split('<p>HTW-BOARD-1</p>').length===2)
 const rows=new Map()
 for(const m of body.matchAll(/<p>(HTW1\|[^<]+)<\/p>/g)){
  const row=make(m[1].split('|').slice(2))
  check(row.line===m[1])
  rows.set(row.key,row)
 }
 check([...body.matchAll(/(?:^|>)HTW1\|/g)].length===[...body.matchAll(/<p>HTW1\|[^<]+<\/p>/g)].length)
 return [...rows.values()]
}
export function view(rows,project){
 const groups=new Map()
 for(const r of rows.filter(r=>r.project===project)){
  if(!groups.has(r.id))groups.set(r.id,[])
  groups.get(r.id).push(r)
 }
 return [...groups].map(([id,events])=>{
  const first=events[0]
  check(first.op==='open')
  let base=first.key,status='open'
  const keys=[base]
  for(const e of events.slice(1)){
   status=e.base!==base?'conflict':e.op==='resolve'?'resolved':'open'
   keys.push(e.key)
   base=hash(keys.slice().sort().join('|'))
  }
  const [need,scope,question,original]=first.fields
  const last=events.at(-1)
  const next=status==='conflict'?'核对分歧及适用范围':status==='resolved'?undefined:last.op==='reopen'?last.fields[1]:original
  return {id,base,status,need,scope,question,next,history:events.slice(1).map(e=>[e.op,...e.fields])}
 })
}
export function event(project,op,data,rows,digest){
 check(data.sensitive===false)
 if(op==='open'){
  const id=hash([project,data.scope,data.question].join('|'))
  return make([project,id,op,'-',data.need,data.scope,data.question,data.next])
 }
 const item=view(rows,project).find(r=>r.id===data.id)
 check(item && item.base===data.base)
 const head=[project,item.id,op,item.base]
 if(op==='reopen'){
  check(item.status!=='open')
  return make([...head,data.reason,data.next])
 }
 check(op==='resolve' && item.status!=='resolved' && data.verified===true && /^[a-f0-9]{64}$/.test(digest))
 return make([...head,data.result,data.reference,digest.slice(0,20)])
}
export function gate(p,s,m,user){
 check(['closed','tenant_readable'].includes(p.sharing) && s.link_share_entity===p.sharing &&
  typeof p.external==='string' && s.external_access_entity===p.external)
 check(!m.has_more && m.items.length===1 && m.items[0].perm==='full_access' && m.items[0].member_id===user)
}
function uniqueChild(parent,name,type,user){
 const found=[],seen=new Set()
 let page_token
 do{
  const d=api(['drive','files','list','--params',JSON.stringify({folder_token:parent,page_size:100,page_token})])
  found.push(...d.files.filter(f=>f.type===type && f.name===name && f.owner_id===user && (!parent || f.parent_token===parent)))
  if(!d.has_more)break
  page_token=d.next_page_token
  check(page_token && !seen.has(page_token))
  seen.add(page_token)
 }while(true)
 check(found.length===1)
 return found[0].token
}
function access(p,u,bind=false){
 check(p.account===u.fingerprint)
 const {doc,fetch}=owned({folders:[p.folder]},u,p.doc)
 check(doc.name===title)
 const flags=['--type','docx','--token',p.doc]
 const s=api(['drive','+permission-get-setting',...flags]).permission_public
 if(bind){p.sharing=s.link_share_entity;p.external=s.external_access_entity}
 gate(p,s,api(['drive','+member-list',...flags]),u.id)
 return fetch
}
export function registry(body){
 const entries=[...body.matchAll(/<p>HTW-PROJECT\|([^|<]+)\|([^|<]+)<\/p>/g)]
 check(entries.length && entries.length===body.split('<p>HTW-PROJECT|').length-1)
 const pairs=entries.map(([,alias,name])=>[brief(name,48),brief(alias,48)])
 for(const i of [0,1])check(new Set(pairs.map(pair=>pair[i])).size===pairs.length)
 return pairs
}
function main(){
 const [op='list',...dirs]=process.argv.slice(2)
 if(op==='bind'){
  check(!fs.existsSync(file) && dirs.length && dirs.length<=6)
  const u=account()
  const folder=dirs.reduce((id,name)=>uniqueChild(id,name,'folder',u.id),undefined)
  const p={folder,account:u.fingerprint,doc:uniqueChild(folder,title,'docx',u.id)}
  const fetch=access(p,u,true)
  const body=fetch()
  parse(body)
  p.projects=registry(body)
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
  fs.writeFileSync(file,JSON.stringify(p),{flag:'wx',mode:0o600})
  return {status:'bound'}
 }
 if(!fs.existsSync(file))return {status:'unconfigured'}
 const p=JSON.parse(fs.readFileSync(file,'utf8'))
 if(op==='status')return {status:'configured'}
 check(['list','all','open','resolve','reopen'].includes(op))
 const root=fs.realpathSync.native(process.cwd())
 const name=brief(JSON.parse(fs.readFileSync(path.join(root,'.workrules/harness.json'),'utf8')).project.name,48)
 const project=new Map(p.projects).get(name)
 if(!project)return {status:'unregistered'}
 const u=account(),fetch=access(p,u)
 const body=fetch(),rows=parse(body),items=view(rows,project)
 check(JSON.stringify(registry(body))===JSON.stringify(p.projects))
 if(op==='all'||op==='list')return {status:'ok',items:items.filter(i=>op==='all'||i.status!=='resolved')}
 const data=JSON.parse(fs.readFileSync(0,'utf8'))
 const digest=op==='resolve'?evidence(root,data.proof).sha256:undefined
 const e=event(project,op,data,rows,digest)
 if(op==='open' && items.some(i=>i.id===e.id))return {status:'duplicate',id:e.id}
 check(body.length+e.line.length+256<75000 && account().fingerprint===p.account)
 const content='<p>'+e.line+'</p>'
 parse(body+content)
 registry(body+content)
 try{
  api(['docs','+update','--doc',p.doc,'--command','append','--content','-'],content)
 }catch{ /* Ambiguous result: verify the same event, never resubmit. */ }
 try{
  check(account().fingerprint===p.account)
  const saved=parse(fetch())
  check(saved.some(r=>r.key===e.key))
  return {status:'saved',id:e.id,state:view(saved,project).find(i=>i.id===e.id).status}
 }catch{return {status:'unknown-check-board',id:e.id}}
}
if(process.argv[1] && fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const r=main()
  console.log(JSON.stringify(r))
  if(r.status==='unknown-check-board')process.exitCode=1
 }catch{console.log(JSON.stringify({status:'blocked'}));process.exitCode=1}
}
