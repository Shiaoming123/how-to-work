import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [op, arg, word] = process.argv.slice(2)
const file = path.join(os.homedir(), '.config/how-to-work/knowledge.json')
const hash = s => createHash('sha256').update(s).digest('hex')
const validId = s => typeof s === 'string' && /^[a-zA-Z0-9]{10,80}$/.test(s)
const check = v => { if (!v) throw Error('check') }
const clean = s => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const xml = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
let sent = false
let locked = false
const lock = file + '.lock'
function cli(args, input) {
  const win = process.platform === 'win32'
  const bin = win ? process.execPath : 'lark-cli'
  if (win) args = [path.join(process.env.APPDATA, 'npm/node_modules/@larksuite/cli/scripts/run.js'), ...args]
  const r = spawnSync(bin, args, { cwd: os.homedir(), input, encoding: 'utf8', timeout: 30000, maxBuffer: 4e6, windowsHide: true })
  check(r.status === 0)
  return JSON.parse(r.stdout)
}
function api(args, input) {
  const r = cli([...args, '--as', 'user'], input)
  check(r.ok === true && r.identity === 'user')
  return r.data
}
function account() {
  const d = cli(['auth', 'status', '--json'])
  const u = d.identities.user
  check(u.available && u.openId && d.appId)
  return { id: u.openId, fingerprint: hash(d.appId + '/' + u.openId) }
}
const canonical = value => value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()
const id = value => createHash('sha256').update(canonical(value)).digest('hex').slice(0,24)
const present = x => typeof x === 'string' && !!x.trim()
const opaque = x => present(x) && x.length <= 200 && !/[\x00-\x1f]/.test(x)
const unique = list => new Set(list).size

// No free text from a task is published. A digest alone cannot verify a deliverable.
// The same deliverable can be challenged later, but may only contribute one use.
export function feedback(c) {
  if (typeof c.key !== 'string' || !/^KU-[a-f0-9]{24}$/.test(c.key) || !opaque(c.project) || !opaque(c.task) ||
      !['test','design','decision','fix'].includes(c.use) ||
      !['applied','contradicted'].includes(c.result) ||
      c.verified !== true || c.sensitive !== false || !opaque(c.proof))
    throw Error('invalid reuse')
  const ref = c.key.slice(3)
  const task = id(c.task)
  const key = 'KR-' + id([ref,task,c.result].join('/'))
  const body = '<p>复用 ' + [ref,task,id(c.project),c.use,c.result,id(c.proof),key].join(' ') + '</p>'
  return {key,body,parent:c.key,project:id(c.project),result:c.result,proof:id(c.proof)}
}

export function parseInbox(body) {
  const truncated = body.length >= 80000 || /<truncated\b/.test(body)
  const tail = body.slice(-80000)
  const activity = new Map()
  const entry = /<p\b[^>]*>复用 ([a-f0-9]{24}) ([a-f0-9]{24}) ([a-f0-9]{24}) (test|design|decision|fix) (applied|contradicted) ([a-f0-9]{24}) (KR-[a-f0-9]{24})<\/p>/g
  for (const [,ref,task,project,use,result,proof,key] of tail.matchAll(entry)) {
    if (key === 'KR-'+id([ref,task,result].join('/')))
      activity.set(key,{ref,task,project,use,result,proof})
  }
  const records = new Map()
  for (const block of tail.split(/<h3\b[^>]*>/i).slice(1).reverse()) {
    const marker = block.match(/<p\b[^>]*>(KU-[a-f0-9]{24})<\/p>/)
    if (!marker || records.has(marker[1])) continue
    const key = marker[1]
    const text = block.slice(0,marker.index).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim()
    const events = [...activity.values()].filter(e=>e.ref===key.slice(3))
    records.set(key,{key,text,events})
  }
  const malformed = (tail.match(/<p\b[^>]*>复用 [a-f0-9]{24} /g) || []).length > activity.size ||
    [...activity.values()].some(e=>!records.has('KU-'+e.ref))
  return {records:[...records.values()],truncated,malformed}
}

// Semantic assertions are supplied by the reviewer. This function makes no writes.
export function assess(record, facts = {}) {
  const {validity='unknown',relation='none',scope='unknown',basis,target,rule} = facts
  const used = record.events.filter(e=>e.result==='applied')
  const uses = unique(used.map(e=>e.task))
  const projects = unique(used.map(e=>e.project))
  const disputed = record.events.some(e=>e.result==='contradicted')
  const supported = present(basis) && present(target) && canonical(target) !== canonical(record.key)
  let action = uses ? 'retain' : 'observe'
  if (disputed || validity==='conflict') action='verify'
  else if (scope==='different') action='keep-separate'
  else if (validity==='superseded') action=scope==='same' && supported ? 'historical-candidate' : 'verify'
  else if (validity!=='current') action=validity==='unknown' && !uses && relation==='none' ? 'observe' : 'verify'
  else if (relation!=='none') {
    action='verify'
    if (scope==='same' && supported) {
      if (relation==='extends') action='merge-candidate'
      if (relation==='duplicate') action='link-only'
    }
  } else if (facts.costlyToRepeat===true && present(basis)) action='retain'
  else if (!uses && facts.disposable===true && facts.unique===false && present(basis)) {
    action='archive-candidate'
  }
  const independent = Array.isArray(rule?.independentCases)
    ? unique(rule.independentCases.filter(present).map(canonical)) : 0
  const checked = new Set(Array.isArray(rule?.checkedArtifacts) ?
    rule.checkedArtifacts.filter(opaque).map(id) : [])
  const corroborated = used.filter(e=>checked.has(e.proof))
  const checkedArtifacts = unique(corroborated.map(e=>e.proof))
  const gaps = []
  if (!['retain','merge-candidate'].includes(action) || !present(basis)) gaps.push('current-evidence')
  if (uses<2) gaps.push('distinct-tasks')
  if (projects<2) gaps.push('distinct-projects')
  if (checkedArtifacts<2 || unique(corroborated.map(e=>e.project))<2 ||
      unique(corroborated.map(e=>e.task))<2) gaps.push('distinct-verified-artifacts')
  if (independent<2) gaps.push('independent-cases')
  if (rule?.verified!==true || rule?.portable!==true) gaps.push('verified-portability')
  for (const field of ['procedure','boundary','counterexample','check']) {
    if (!present(rule?.[field])) gaps.push(field)
  }
  const skill = gaps.length===0
  return {key:record.key,action,uses,projects,disputed,independent,checkedArtifacts,skill,
    ruleCandidate:skill ? rule : undefined,missingForRule:rule ? gaps : undefined,
    target,basis,advisory:true}
}

function readInput() {
  const s = fs.readFileSync(0, 'utf8')
  check(s.length <= 3000)
  return JSON.parse(s)
}
function candidate() {
  const c = readInput()
  const parts = [c.topic, c.fact, c.scope, c.evidence]
  check(c.verified === true && c.sensitive === false && ['measurement', 'decision'].includes(c.kind))
  check(parts.every(v => typeof v === 'string' && v.trim() && v.length <= 400 && !/[\x00-\x1f<>]|@|(?:token|password|secret|api[_ -]?key)\s*[:=]|(?:ghp_|sk-)[\w-]{10,}|[?&]\w+=|[a-z]:\\|\/Users\/|\/home\//i.test(v)))
  const key = 'KU-' + hash([c.kind,...parts.slice(0,3)].map(v => v.normalize('NFKC').trim().replace(/\s+/g,' ')).join('\n')).slice(0,24)
  return { key, body: '<h3>' + xml(c.topic) + '</h3><p>' + (c.kind === 'decision' ? '决定' : '实测') + ' · ' + xml(c.fact) + '</p><p>适用范围 ' + xml(c.scope) + '</p><p>证据 ' + xml(c.evidence) + '</p><p>' + key + '</p>' }
}
// Fetching the pinned inbox does not depend on Drive indexing or write access.
function inboxData(p,user) {
  check(validId(p.inbox))
  const {doc,fetch} = owned(p,user,p.inbox)
  check(doc.name === '开发经验收件箱')
  const body = fetch()
  check(body.includes('KU-INBOX'))
  return {doc,...parseInbox(body)}
}
function recall(p,user,phrase) {
  const {doc,records:all,truncated,malformed} = inboxData(p,user)
  const records = new Map()
  const norm = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
  const terms = norm(phrase).split(' ').filter(Boolean)
  for (const record of all) {
    const {key,text:value} = record
    const normalized = norm(value)
    if (terms.some(term => !normalized.includes(term))) continue
    const {uses,disputed} = assess(record)
    records.set(key,{key,text:value.slice(0,1800),truncated:value.length > 1800,uses,disputed})
    if (records.size > 5) break
  }
  return {status:'ok',id:doc.token,url:doc.url,truncated,malformed,more:records.size>5,matches:[...records.values()].slice(0,5)}
}
function main() {
  if (op === 'bind') {
    const folders = [...new Set(process.argv.slice(3))]
    check(!fs.existsSync(file) && folders.length && folders.length <= 12 && folders.every(validId))
    const user = account()
    for (const folder_token of folders) {
      const d = api(['drive','files','list','--params',JSON.stringify({folder_token,page_size:100})])
      check(d.files.some(f => f.type === 'docx' && f.owner_id === user.id && f.parent_token === folder_token))
    }
    fs.mkdirSync(path.dirname(file), { recursive:true, mode:0o700 })
    fs.writeFileSync(file, JSON.stringify({account:user.fingerprint,folders,allowAppend:false},null,2), {flag:'wx',mode:0o600})
    return { status:'configured', folders:folders.length, append:false }
  }
  check(['status','discover','recent','read','capture','reuse','review'].includes(op))
  const entry = op === 'reuse' ? feedback(readInput()) : op === 'capture' && candidate()
  if (!fs.existsSync(file)) return { status: entry ? 'candidate' : 'unconfigured' }
  const p = JSON.parse(fs.readFileSync(file,'utf8'))
  check(Array.isArray(p.folders) && p.folders.length && p.folders.length <= 12 && p.folders.every(validId))
  const append = p.allowAppend === true && validId(p.inbox)
  const reuse = append && p.allowReuse === true
  if (op === 'status') return { status: 'configured', folders: p.folders.length, append, reuse }
  if (op === 'reuse' && !reuse) return {status:'candidate'}
  if (entry && !append) return { status: 'candidate' }
  const user = account()
  check(p.account === user.fingerprint)
  if (op === 'review') {
    const {doc,records,truncated,malformed} = inboxData(p,user)
    const coverage = {url:doc.url,records:records.length,truncated,malformed}
    if (!arg) return {status:truncated||malformed?'partial':'ok',coverage,items:records.map(r=>({
      key:r.key,summary:r.text.slice(0,90),events:r.events,...assess(r)
    }))}
    const record = records.find(r=>r.key===arg)
    if (truncated || malformed || !record) return {status:truncated||malformed?'partial':'not-found',coverage}
    return {status:'ok',coverage,...assess(record,readInput()),text:record.text}
  }
  const query = s => { check(typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._+-]{0,29}$/u.test(s)); return s }
  if (op === 'discover' || op === 'recent') {
    const phrase = query(arg ?? '我的知识库')
    const out = {status:'ok',results:[],inbox:{status:'unconfigured',matches:[]}}
    if (op === 'discover') {
      try {
        const d = api(['drive','+search','--mine','--doc-types','docx','--folder-tokens',p.folders.join(','),'--query',phrase,'--page-size','10'])
        out.results = d.results.map(r => ({ title:clean(r.title_highlighted), id:r.result_meta.token, url:r.result_meta.url }))
        out.more = d.has_more
        out.search = 'ok'
      } catch { out.search = 'unavailable'; out.status = 'partial' }
    }
    if (p.inbox) {
      try {
        out.inbox = recall(p,user,op === 'recent' ? '' : phrase)
        if (out.inbox.truncated || out.inbox.malformed) out.status = 'partial'
      } catch { out.inbox.status = 'unavailable'; out.status = 'partial' }
    }
    if (out.search !== 'ok' && out.inbox.status !== 'ok') out.status = out.inbox.status === 'unconfigured' && op === 'recent' ? 'unconfigured' : 'blocked'
    return out
  }
  const id = entry ? p.inbox : arg
  const {doc,fetch} = owned(p,user,id)
  if (entry) return appendEntry(p,user,id,doc,fetch,entry)
  return read(doc,fetch,query(word))
}
function owned(p,user,id) {
  check(validId(id))
  // Recheck direct membership and ownership even for a link found inside another document.
  let doc
  for (const folder_token of p.folders) {
    let page_token
    const seen = new Set()
    do {
      const d = api(['drive','files','list','--params',JSON.stringify({folder_token,page_size:100,page_token})])
      doc = d.files.find(f => f.token === id && f.type === 'docx' && f.owner_id === user.id && f.parent_token === folder_token)
      if (doc || !d.has_more) break
      page_token = d.next_page_token
      check(page_token && !seen.has(page_token))
      seen.add(page_token)
    } while (true)
    if (doc) break
  }
  check(doc)
  const fetch = (...args) => {
    const d = api(['docs','+fetch','--doc',id,...args]).document
    check(d.document_id === id && typeof d.content === 'string')
    return d.content
  }
  return {doc,fetch}
}
function read(doc,fetch,keyword) {
  const fragment = fetch('--scope','keyword','--keyword',keyword,'--context-after','1')
  const links = [...fragment.matchAll(/<a href="https:\/\/[\w.-]+\/docx\/([A-Za-z0-9]+)[^"]*"[^>]*>(.*?)<\/a>/gs)]
    .slice(0,20).map(m => ({ id:m[1], label:clean(m[2]) }))
  const text = clean(fragment)
  return { status:'ok', url:doc.url, text:text.slice(0,4000), truncated:text.length > 4000, links }
}
function appendEntry(p,user,id,doc,fetch,entry) {
  fs.mkdirSync(lock)
  locked = true
  check(doc.name === '开发经验收件箱')
  const flags = ['--type','docx','--token',id]
  const sharing = api(['drive','+permission-get-setting',...flags]).permission_public
  check(['closed','tenant_readable'].includes(sharing.link_share_entity) && sharing.link_share_entity === p.sharing)
  check(typeof p.external === 'string' && p.external === sharing.external_access_entity)
  const members = api(['drive','+member-list',...flags]).items
  check(members.length === 1 && members[0].perm === 'full_access' && members[0].member_id === user.id)
  const old = fetch()
  check(old.includes('KU-INBOX') && old.length < 80000 && !old.includes('truncated'))
  if (old.includes(entry.key)) return { status:'duplicate', key:entry.key }
  if (entry.parent) {
    const parsed = parseInbox(old)
    check(!parsed.malformed)
    const record = parsed.records.find(r=>r.key===entry.parent)
    check(record)
    const prior = record.events.filter(e=>e.result===entry.result)
    if (prior.some(e=>e.project===entry.project && e.proof===entry.proof))
      return {status:'duplicate'}
    if (entry.result==='applied' && (prior.length>=6 || prior.filter(e=>e.project===entry.project).length>=2))
      return {status:'enough-evidence'}
  }
  check(old.length + entry.body.length + 256 < 80000)
  check(account().fingerprint === p.account)
  sent = true
  api(['docs','+update','--doc',id,'--command','append','--content','-'],entry.body)
  const saved = fetch()
  check(saved.split(entry.key).length === 2)
  if (entry.parent) check(parseInbox(saved).records.some(r=>r.key===entry.parent &&
    r.events.some(e=>e.proof===entry.proof && e.project===entry.project && e.result===entry.result)))
  return { status:'saved', key:entry.key, url:doc.url }
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
let result
try { result = main(); console.log(JSON.stringify(result)) }
catch {
  console.log(JSON.stringify({ status:sent ? 'unknown-check-inbox' : 'blocked' }))
  process.exitCode = 1
} finally { if (locked) fs.rmdirSync(lock) }
// Project copies only. Never log the query, documents, account or CLI output.
if (['recent','discover'].includes(op) && process.env.HTW_OBSERVE !== '0') {
  try {
    const root = path.resolve(import.meta.dirname, '..')
    if (fs.existsSync(path.join(root,'.workrules','harness.json'))) {
      const {logEvent} = await import('./lib/gate-state.mjs')
      const state = result?.status === 'ok'
        ? (result.results.length || result.inbox.matches.length ? 'hit' : 'pass')
        : result?.status === 'unconfigured' ? 'skip' : 'error'
      logEvent(root,{t:'lookup',op,state})
    }
  } catch { /* observation must not change the answer */ }
}
}
export {account,api,owned}
