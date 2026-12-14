// Per-checkout local questions. No network, command execution, or edits to project files.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const hash=s=>createHash('sha256').update(s).digest('hex')
const requireValue=(v,msg='invalid')=>{if(!v)throw Error(msg)}
function field(s,limit=320){
 requireValue(typeof s==='string'&&s.trim()&&s.length<=limit&&!/[\x00-\x1f]/.test(s))
 return s.trim()
}
function store(root,home){
 const config=JSON.parse(fs.readFileSync(path.join(root,'.workrules/harness.json'),'utf8'))
 const identity=JSON.stringify([fs.realpathSync.native(root),field(config.project.name)])
 return path.join(home,'.local','state','how-to-work','recheck',hash(identity))
}
function evidence(root,p){
 const file=field(p.file),contains=field(p.contains)
 requireValue(!file.includes('\\')&&!file.includes(':')&&!file.split('/').some(n=>!n||n==='.'||n==='..'))
 const abs=path.join(root,file)
 requireValue(fs.realpathSync.native(abs)===abs,'outside-or-link')
 const stat=fs.statSync(abs)
 requireValue(stat.isFile()&&stat.size<=2*1024*1024,'file-limit')
 const bytes=fs.readFileSync(abs)
 requireValue(!bytes.includes(0)&&bytes.toString('utf8').includes(contains),'unconfirmed')
 return {file,contains,sha256:hash(bytes)}
}
function current(root,row){
 if(row.status!=='resolved')return row
 try{
  if(row.proof.every(p=>evidence(root,p).sha256===p.sha256))return row
 }catch{ /* deleted, moved or unverifiable */ }
 return {...row,status:'stale'}
}
function revisions(dir){
 const map=new Map()
 if(!fs.existsSync(dir))return map
 for(const f of fs.readdirSync(dir)){
  const m=/^([a-f0-9]{24})\.(\d+)\.json$/.exec(f)
  if(m)map.set(m[1],Math.max(map.get(m[1])||0,Number(m[2])))
 }
 return map
}
function load(dir,id,rev){
 const row=JSON.parse(fs.readFileSync(path.join(dir,id+'.'+rev+'.json'),'utf8'))
 requireValue(row.id===id&&row.rev===rev&&['open','resolved'].includes(row.status),'unreadable')
 return row
}
// Fast SessionStart hint: never return free text or read evidence in a hook.
export function pendingCount(root,home=os.homedir()){
 const dir=store(root,home)
 let count=0
 for(const [id,rev] of revisions(dir))if(load(dir,id,rev).status==='open')count++
 return count
}
export function review(project,op,data={},home=os.homedir()){
 const root=fs.realpathSync.native(project),dir=store(root,home),heads=revisions(dir)
 if(op==='index'){
  // Only inspect latest local records. Never read evidence or expose an unverified answer.
  const fold=s=>s.normalize('NFC').toLowerCase()
  const query=data.query===undefined?'':fold(field(data.query,120))
  const hits=[]
  for(const [id,rev] of heads){
   const row=load(dir,id,rev)
   const topic=field(row.topic,90),scope=field(row.scope,120)
   if(query && ![topic,scope].some(s=>fold(s).includes(query)))continue
   hits.push({id,topic,status:row.status==='open'?'open':'unchecked',at:field(row.at)})
  }
  hits.sort((a,b)=>Number(b.status==='open')-Number(a.status==='open') ||
   b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
  const items=hits.slice(0,5).map(({id,topic,status})=>({id,topic,status}))
  return {status:'ok',items,more:hits.length>items.length}
 }
 if(op==='list'||op==='all'){
  const items=[]
  for(const [id,rev] of heads){
   const row=current(root,load(dir,id,rev))
   if(op==='all'||row.status!=='resolved'){
    const {status,topic,scope,question,next}=row
    items.push({id,rev,status,topic,scope,question,next,result:status==='resolved'?row.result:undefined})
   }
  }
  return {status:'ok',items}
 }
 let row
 if(op==='open'){
  const topic=field(data.topic,90),scope=field(data.scope,120),question=field(data.question)
  const id=hash(JSON.stringify([topic,scope,question].map(s=>s.normalize('NFC')))).slice(0,24)
  if(heads.has(id))return {status:'duplicate',id,rev:heads.get(id),state:current(root,load(dir,id,heads.get(id))).status}
  row={id,rev:1,status:'open',topic,scope,question,basis:field(data.basis),next:field(data.next)}
 }else{
  const {id}=data
  requireValue(typeof id==='string'&&heads.has(id),'not-found')
  const rev=heads.get(id)
  const prior=current(root,load(dir,id,rev))
  if(op==='show')return {status:prior.status,history:Array.from({length:rev},(_,i)=>load(dir,id,i+1))}
  requireValue(data.rev===rev,'revision-conflict')
  const {topic,scope,question}=prior
  row={id,rev:rev+1,topic,scope,question}
  if(op==='reopen'){
   requireValue(prior.status!=='open')
   Object.assign(row,{status:'open',basis:field(data.basis),next:field(data.next)})
  }else{
   requireValue(op==='resolve'&&prior.status!=='resolved')
   requireValue(Array.isArray(data.proof)&&data.proof.length>0&&data.proof.length<=4)
   Object.assign(row,{status:'resolved',check:field(data.check),result:field(data.result),proof:data.proof.map(p=>evidence(root,p))})
  }
 }
 row.at=new Date().toISOString()
 fs.mkdirSync(dir,{recursive:true,mode:0o700})
 // Publish a complete revision without replacing a concurrent writer's version.
 const tmp=path.join(dir,randomUUID()+'.tmp')
 fs.writeFileSync(tmp,JSON.stringify(row),{flag:'wx',mode:0o600})
 try{fs.linkSync(tmp,path.join(dir,row.id+'.'+row.rev+'.json'))}
 catch(e){throw Error(e.code==='EEXIST'?'revision-conflict':'storage-unavailable')}
 finally{fs.unlinkSync(tmp)}
 return {status:row.status,id:row.id,rev:row.rev}
}
// A symlinked entry path (macOS /var -> /private/var, linked project dirs) must still count as main.
const isMain=()=>{
 try{return !!process.argv[1]&&fs.realpathSync(process.argv[1])===fs.realpathSync(fileURLToPath(import.meta.url))}
 catch{return false}
}
if(isMain()){
 try{
  const [op='list',id,...extra]=process.argv.slice(2)
  if(op==='index')requireValue(!extra.length,'quote-query')
  requireValue(['index','list','all','show','open','resolve','reopen'].includes(op))
  const input=op==='index'?{query:id}:op==='list'||op==='all'?{}:op==='show'?{id}:JSON.parse(fs.readFileSync(0,'utf8'))
  console.log(JSON.stringify(review(path.resolve(import.meta.dirname,'..'),op,input)))
 }catch(e){
  const reason=/^[a-z-]+$/.test(e.message)?e.message:'unavailable'
  console.log(JSON.stringify({status:'blocked',reason}))
  process.exitCode=1
 }
}
export {evidence}
