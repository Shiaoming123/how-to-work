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
 * 只读，不改任何状态。
 */
import path from 'node:path'
import { readEvents } from './lib/gate-state.mjs'

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const days = Number(args.find((a) => a.startsWith('--days='))?.split('=')[1]) || 14
const since = Date.now() - days * 24 * 60 * 60 * 1000

const count = (list) => {
  const out = {}
  for (const k of list) out[k] = (out[k] || 0) + 1
  return out
}
const top = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1])

export function summarize(events) {
  const stops = events.filter((e) => e.t === 'stop')
  const gates = events.filter((e) => e.t === 'gate')
  const audits = events.filter((e) => e.t === 'audit')
  const rules = events.filter((e) => e.t === 'rule')

  const steps = {}
  for (const g of gates) {
    for (const s of g.steps || []) {
      const cur = (steps[s.label] ||= { runs: 0, fails: 0, ms: 0 })
      cur.runs++
      cur.ms += s.ms || 0
      if (!s.ok) cur.fails++
    }
  }
  const ruleHits = {}
  for (const r of rules) ruleHits[r.id] = (ruleHits[r.id] || 0) + (Number(r.hits) || 0)

  const blocks = stops.filter((s) => s.decision === 'block')
  const sessions = new Set(stops.map((s) => s.sid))
  const recorded = gates.filter((g) => !g.iter)
  return {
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
  const events = readEvents(ROOT).filter((e) => Date.parse(e.at) >= since)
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
      line(`\n规则   没有规则命中记录（审计脚本可用 logEvent 追加 { t: 'rule', id, hits }）`)
    }
    line('\n怎么读：拦截原因集中在哪 → 那条流程最费事；哪一步最慢/最常红 → 先提速或先修它；')
    line('        多轮审计的页面、带病放行的会话 → 逐个看是实现问题还是规则问题；从没红过的规则 → 退役候选。\n')
  }
}
