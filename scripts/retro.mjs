#!/usr/bin/env node
/**
 * 复盘：从 .dev-state.d/events.jsonl 汇总「流程本身」的表现。
 *
 *   node scripts/retro.mjs              最近 14 天
 *   node scripts/retro.mjs --days=30
 *   node scripts/retro.mjs --json       给脚本 / 评测对比用
 *
 * 为什么需要：规则的增删、阈值的调整、闸门的提速，都应该看数据而不是凭印象。
 * 事件由 Stop hook、record-review、gate.mjs 自动写；审计脚本可以用
 * scripts/lib/gate-state.mjs 的 logEvent 追加 { t: 'rule', id, hits }，这里就能列出从没红过的规则。
 *
 * 默认只读。--review 仅追加本地复核标记。
 */
import path from 'node:path'
import { createHash } from 'node:crypto'
import { logEvent, readEvents } from './lib/gate-state.mjs'

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const days = Number(args.find((a) => a.startsWith('--days='))?.split('=')[1]) || 14
const since = Date.now() - days * 24 * 60 * 60 * 1000

const count = (list) => {
  const out = Object.create(null)
  for (const k of list) out[k] = (out[k] || 0) + 1
  return { ...out }
}
const top = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1])

const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 20)
const verdicts = ['confirmed', 'false-positive', 'environment']
const validProof = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export function observe(events) {
  const rows = new Map(), pending = [], reviewed = [], seen = new Set(), reviews = new Map()
  let legacy = 0, invalid = 0, duplicates = 0
  for (const e of events) {
    if (e.t !== 'review' || !verdicts.includes(e.verdict) || !validProof(e.proof)) continue
    if (!reviews.has(e.ref)) reviews.set(e.ref, new Set())
    reviews.get(e.ref).add(e.verdict)
  }
  for (const e of events) {
    if (!['gate','stop','lookup'].includes(e.t)) continue
    if (!e.schema) { legacy++; continue }
    if (e.schema !== 1 || typeof e.run !== 'string' || !/^[a-f0-9-]{36}$/.test(e.run)) { invalid++; continue }
    if (seen.has(e.run)) { duplicates++; continue }
    seen.add(e.run)
    const add = (rule, state, index = 0) => {
      if (!['hit','pass','skip','error'].includes(state)) { invalid++; return }
      const release = typeof e.release === 'string' && /^\d+\.\d+\.\d+$/.test(e.release) ? e.release : 'unknown'
      const key = release + '/' + rule
      if (!rows.has(key)) rows.set(key, { release, rule, pass:0, hit:0, skip:0, error:0,
        confirmed:0, 'false-positive':0, environment:0, conflict:0, unreviewed:0 })
      const row = rows.get(key)
      row[state]++
      if (state !== 'hit') return
      const ref = digest(JSON.stringify([e.run, rule, index]))
      const votes = reviews.get(ref)
      if (votes) reviewed.push({ ref, release, rule, at:e.at, verdicts:[...votes] })
      if (votes?.size === 1) row[[...votes][0]]++
      else if (votes) row.conflict++
      else {
        row.unreviewed++
        pending.push({ ref, release, rule, at:e.at })
      }
    }
    if (e.t === 'stop') {
      for (const id of ['gate','audit','reaudit','test','system','harness','temp']) {
        if (id === 'temp' && !e.checks?.temp) continue
        add('stop.' + id, e.checks?.[id])
      }
    } else if (e.t === 'gate' && Array.isArray(e.steps)) {
      e.steps.forEach((step,i) => {
        if (typeof step?.label !== 'string' || !step.label) { invalid++; return }
        add('step.' + step.label, typeof step.ok === 'boolean' ? step.ok ? 'pass' : 'hit' : 'error', i)
      })
    } else if (e.t === 'lookup' && ['discover','recent'].includes(e.op)) add('lookup.' + e.op, e.state)
    else invalid++
  }
  return { schema:1, legacy, invalid, duplicates, rows:[...rows.values()], pending, reviewed }
}

function review(events, ref, verdict, proof) {
  const { pending, reviewed } = observe(events)
  const target = [...pending, ...reviewed].find(x => x.ref === ref)
  if (!target || target.verdicts?.includes(verdict) || !verdicts.includes(verdict) || !validProof(proof))
    throw Error('Expected real hit ref, new verdict, confirmed|false-positive|environment and evidence SHA256')
  logEvent(ROOT, { t:'review', ref, verdict, proof })
  if (!readEvents(ROOT).some(e => e?.t === 'review' && e.ref === ref && e.verdict === verdict && e.proof === proof))
    throw Error('Review write could not be verified')
}

export function summarize(events) {
  const stops = events.filter((e) => e.t === 'stop')
  const gates = events.filter((e) => e.t === 'gate')
  const audits = events.filter((e) => e.t === 'audit')
  const rules = events.filter((e) => e.t === 'rule')

  const steps = Object.create(null)
  for (const g of gates) {
    for (const s of Array.isArray(g.steps) ? g.steps : []) {
      if (typeof s?.label !== 'string' || typeof s.ok !== 'boolean') continue
      const cur = (steps[s.label] ||= { runs: 0, fails: 0, ms: 0 })
      cur.runs++
      cur.ms += s.ms || 0
      if (!s.ok) cur.fails++
    }
  }
  const ruleHits = Object.create(null)
  for (const r of rules) ruleHits[r.id] = (ruleHits[r.id] || 0) + (Number(r.hits) || 0)

  const blocks = stops.filter((s) => s.decision === 'block')
  const sessions = new Set(stops.map((s) => s.sid))
  const recorded = gates.filter((g) => !g.iter)
  return {
    observations: observe(events),
    stops: {
      sessions: sessions.size,
      approve: stops.filter((s) => s.decision === 'approve').length,
      block: blocks.length,
      /* 拦满上限后放行 = 这个会话带着未清项收工了，最该看 */
      release: stops.filter((s) => s.decision === 'release').length,
      why: count(blocks.flatMap((s) => s.why || [])),
    },
    gates: {
      runs: gates.length,
      iter: gates.length - recorded.length,
      red: gates.filter((g) => !g.green).length,
      full: gates.filter((g) => g.full).length,
      totalMin: +(gates.reduce((n, g) => n + (g.ms || 0), 0) / 60_000).toFixed(1),
      avgSec: gates.length ? +(gates.reduce((n, g) => n + (g.ms || 0), 0) / gates.length / 1000).toFixed(1) : 0,
      steps: Object.fromEntries(
        Object.entries(steps).map(([k, v]) => [k, { runs: v.runs, fails: v.fails, avgSec: +(v.ms / v.runs / 1000).toFixed(1) }]),
      ),
    },
    audits: {
      rounds: audits.length,
      pages: new Set(audits.map((a) => a.page)).size,
      /* 同一页审了两轮及以上：第一轮没过，值得看是实现问题还是审计在凑问题 */
      repeated: top(count(audits.map((a) => a.page))).filter(([, n]) => n > 1).map(([p, n]) => `${p}×${n}`),
    },
    rules: {
      seen: Object.keys(ruleHits).length,
      neverHit: Object.entries(ruleHits).filter(([, n]) => n === 0).map(([id]) => id),
      top: top(ruleHits).slice(0, 5),
    },
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename
if (isMain) {
  const events = readEvents(ROOT).filter((e) => Date.parse(e?.at) >= since && Date.parse(e.at) <= Date.now())
  if (args.includes('--review')) {
    const start = args.indexOf('--review') + 1
    review(events, ...args.slice(start, start + 3))
    process.exit(0)
  }
  const r = summarize(events)
  if (args.includes('--json')) {
    console.log(JSON.stringify({ days, events: events.length, ...r }, null, 2))
  } else if (!events.length) {
    console.log(`最近 ${days} 天没有事件记录（.dev-state.d/events.jsonl）。`)
  } else {
    const line = (s) => console.log(s)
    line(`\n=== 流程复盘（最近 ${days} 天，${events.length} 条事件）===`)
    line(`\n收工   ${r.stops.sessions} 个写入会话 · 放行 ${r.stops.approve} · 拦截 ${r.stops.block} · 拦满后带病放行 ${r.stops.release}`)
    for (const [k, n] of top(r.stops.why)) line(`  拦截原因 ${k}：${n} 次`)
    line(`\n闸门   ${r.gates.runs} 次（其中迭代 ${r.gates.iter}、全量 ${r.gates.full}）· 红 ${r.gates.red} 次 · 合计 ${r.gates.totalMin} 分钟 · 平均 ${r.gates.avgSec}s`)
    for (const [k, v] of Object.entries(r.gates.steps).sort((a, b) => b[1].avgSec - a[1].avgSec)) {
      line(`  ${k}：平均 ${v.avgSec}s，${v.runs} 次里红 ${v.fails} 次`)
    }
    line(`\n审计   ${r.audits.rounds} 轮 / ${r.audits.pages} 个页面${r.audits.repeated.length ? `；多轮：${r.audits.repeated.join('、')}` : ''}`)
    if (r.rules.seen) {
      line(`\n规则   记录到 ${r.rules.seen} 条；从没红过：${r.rules.neverHit.join('、') || '无'}`)
    } else {
      line(`\n规则   没有额外的自定义 rule 记录（审计脚本可用 logEvent 追加 { t: 'rule', id, hits }）`)
    }
    const o = r.observations
    line('逐项观测 v1 · 旧事件 ' + o.legacy + ' · 无效字段 ' + o.invalid + ' · 重复 ' + o.duplicates)
    for (const x of o.rows)
      line('  ' + x.release + ' ' + x.rule + ' 通过/空结果 ' + x.pass + ' 命中 ' + x.hit + ' 跳过 ' + x.skip + ' 异常 ' + x.error +
        ' 确认 ' + x.confirmed + ' 误报 ' + x['false-positive'] + ' 环境 ' + x.environment + ' 冲突 ' + x.conflict)
    line('待复核 ' + o.pending.length + ' 条，最近五条如下。完整编号见 --json。缺记录表示未知。')
    for (const x of o.pending.slice(-5)) line('  ' + x.at + ' ' + x.rule + ' ' + x.ref)
  }
}
