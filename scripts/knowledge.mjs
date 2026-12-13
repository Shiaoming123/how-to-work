import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
function candidate() {
  const s = fs.readFileSync(0, 'utf8')
  check(s.length <= 3000)
  const c = JSON.parse(s)
  const parts = [c.topic, c.fact, c.scope, c.evidence]
  check(c.verified === true && c.sensitive === false && ['measurement', 'decision'].includes(c.kind))
  check(parts.every(v => typeof v === 'string' && v.trim() && v.length <= 400 && !/[\x00-\x1f<>]|@|(?:token|password|secret|api[_ -]?key)\s*[:=]|(?:ghp_|sk-)[\w-]{10,}|[?&]\w+=|[a-z]:\\|\/Users\/|\/home\//i.test(v)))
  const key = 'KU-' + hash([c.kind,...parts.slice(0,3)].map(v => v.normalize('NFKC').trim().replace(/\s+/g,' ')).join('\n')).slice(0,24)
  return { key, body: '<h3>' + xml(c.topic) + '</h3><p>' + (c.kind === 'decision' ? '决定' : '实测') + ' · ' + xml(c.fact) + '</p><p>适用范围 ' + xml(c.scope) + '</p><p>证据 ' + xml(c.evidence) + '</p><p>' + key + '</p>' }
}
// Fetching the pinned inbox does not depend on Drive indexing or write access.
function recall(p, user, phrase) {
  check(validId(p.inbox))
  const {doc,fetch} = owned(p,user,p.inbox)
  check(doc.name === '开发经验收件箱')
  const body = fetch()
  check(body.includes('KU-INBOX'))
  const truncated = body.length >= 80000 || /<truncated\b/.test(body)
  const records = new Map()
  const norm = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
  const terms = norm(phrase).split(' ').filter(Boolean)
  for (const block of body.slice(-80000).split(/<h3\b[^>]*>/i).slice(1).reverse()) {
    const text = clean(block)
    const key = text.match(/\bKU-[a-f0-9]{24}\b/)?.[0]
    if (!key || records.has(key)) continue
    const value = text.slice(0,text.indexOf(key)).trim()
    const normalized = norm(value)
    if (terms.some(term => !normalized.includes(term))) continue
    records.set(key,{key,text:value.slice(0,1800),truncated:value.length > 1800})
    if (records.size > 5) break
  }
  return {status:'ok',id:doc.token,url:doc.url,truncated,more:records.size>5,matches:[...records.values()].slice(0,5)}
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
  check(['status','discover','recent','read','capture'].includes(op))
  const entry = op === 'capture' && candidate()
  if (!fs.existsSync(file)) return { status: entry ? 'candidate' : 'unconfigured' }
  const p = JSON.parse(fs.readFileSync(file,'utf8'))
  check(Array.isArray(p.folders) && p.folders.length && p.folders.length <= 12 && p.folders.every(validId))
  const append = p.allowAppend === true && validId(p.inbox)
  if (op === 'status') return { status: 'configured', folders: p.folders.length, append }
  if (entry && !append) return { status: 'candidate' }
  const user = account()
  check(p.account === user.fingerprint)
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
        if (out.inbox.truncated) out.status = 'partial'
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
  check(account().fingerprint === p.account)
  sent = true
  api(['docs','+update','--doc',id,'--command','append','--content','-'],entry.body)
  check(fetch().split(entry.key).length === 2)
  return { status:'saved', key:entry.key, url:doc.url }
}
try { console.log(JSON.stringify(main())) }
catch {
  console.log(JSON.stringify({ status:sent ? 'unknown-check-inbox' : 'blocked' }))
  process.exitCode = 1
} finally { if (locked) fs.rmdirSync(lock) }
