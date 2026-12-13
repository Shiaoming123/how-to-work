#!/usr/bin/env node
/**
 * 闸门台账：记录「哪份内容过了闸门」，并决定「这批改动需要跑哪些步骤」。
 *
 * 被 scripts/gate.mjs 调用；Stop hook 只读它写出的 `.dev-state.d/gate-ledger.json`。
 *
 * 为什么按内容哈希记，而不是「gateGreen + 时间戳」：
 *   - 全局布尔一改就失效，逼着每次都跑全量；按文件记，改哪块验哪块。
 *   - mtime 会被「改坏再改回」（变异验证）、空保存、格式化刷新；内容没变就不该重跑。
 *   - 哈希与会话无关：谁跑的闸门都算，并行会话不会互相作废。
 *
 * 台账结构：
 *   covered  { 文件: 通过闸门时的内容哈希 }      ← Stop hook 按它放行
 *   full     { tree, at }                        ← 最近一次全量绿时的工作区树；pre-push 用它判断要不要重跑
 *   last     { at, green, scope }                ← 最近一次结果，给人看
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const STATE_DIR = '.dev-state.d'
export const LEDGER_REL = path.join(STATE_DIR, 'gate-ledger.json')
export const EVENTS_REL = path.join(STATE_DIR, 'events.jsonl')
export const DELETED = 'deleted'

const git = (root, argv, env) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...argv], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env,
  })

/** 内容哈希。算法必须与 hooks/_shared.mjs 的 fileHash 一致（tests 守着）。 */
export function hashFile(root, rel) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(path.join(root, rel))).digest('hex')
  } catch {
    return DELETED
  }
}

/** 工作区里所有改动（含未跟踪、已删除）→ { 文件: 哈希 }。闸门开始时拍一张。 */
export function snapshotChanges(root) {
  let files = []
  try {
    files = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])
      .split('\0')
      .filter(Boolean)
      .map((s) => s.slice(3))
  } catch {
    /* 不是 git 仓库：没有改动清单，只能跑全量 */
  }
  const out = {}
  for (const f of files) if (!f.startsWith(`${STATE_DIR}/`)) out[f] = hashFile(root, f)
  return out
}

export function readLedger(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, LEDGER_REL), 'utf8'))
  } catch {
    return null
  }
}

function writeLedger(root, ledger) {
  const dest = path.join(root, LEDGER_REL)
  const tmp = `${dest}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
  fs.renameSync(tmp, dest)
}

/** 快照里还没有「这份内容」通过记录的文件 */
export function uncovered(root, snapshot) {
  const covered = readLedger(root)?.covered || {}
  return Object.keys(snapshot).filter((f) => covered[f] !== snapshot[f])
}

/**
 * 工作区的 git tree id（含未跟踪、尊重 .gitignore），不动真实索引。
 * 把这份工作区原样提交后，`git rev-parse HEAD^{tree}` 会得到同一个值——
 * 所以 pre-push 能判断「要推的就是全量闸门验过的那份」。
 */
export function worktreeTree(root) {
  const tmp = path.join(root, STATE_DIR, `index-${process.pid}.tmp`)
  try {
    fs.mkdirSync(path.dirname(tmp), { recursive: true })
    /* 复制真实索引以复用 stat 缓存；没有索引（空仓库）就从空索引开始 */
    try {
      fs.copyFileSync(path.resolve(root, git(root, ['rev-parse', '--git-path', 'index']).trim()), tmp)
    } catch {}
    git(root, ['add', '-A'], { GIT_INDEX_FILE: tmp })
    return git(root, ['write-tree'], { GIT_INDEX_FILE: tmp }).trim()
  } catch {
    return null
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

/** 当前 HEAD 的 tree（pre-push 比对用）；工作区不干净时返回 null */
export function headTreeIfClean(root) {
  try {
    if (git(root, ['status', '--porcelain=v1', '--untracked-files=all']).trim()) return null
    return git(root, ['rev-parse', 'HEAD^{tree}']).trim()
  } catch {
    return null
  }
}

/* ------------------------------------------------------------ 事件日志 */

/** 追加一条事件（与 hooks/_shared.mjs 的 appendEvent 同文件同格式）。审计脚本也可以用它记规则命中：
 *  logEvent(root, { t: 'rule', id: 'narrow-control', hits: 2 }) —— 复盘时就能看出哪条规则从没红过。 */
export function logEvent(root, ev) {
  try {
    fs.mkdirSync(path.join(root, STATE_DIR), { recursive: true })
    if (['gate', 'lookup'].includes(ev.t) && process.env.HTW_OBSERVE !== '0') {
      let release = 'unknown'
      try {
        const version = JSON.parse(fs.readFileSync(path.join(root, '.workrules', 'harness.json'), 'utf8')).skill?.version
        if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) release = version
      } catch { /* older harness */ }
      ev = { ...ev, schema: 1, release, run: crypto.randomUUID() }
      const sid = process.env.HTW_SESSION_ID || process.env.CLAUDE_SESSION_ID || process.env.CODEX_THREAD_ID
      if (ev.t === 'gate' && sid && sid !== 'default') {
        const tag = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 20)
        ev.session = tag(sid)
        try {
          const config = fs.readFileSync(path.join(root, '.workrules', 'harness.json'), 'utf8')
          const gate = fs.readFileSync(path.join(root, 'scripts', 'gate.mjs'), 'utf8')
          ev.context = tag([config, gate, ev.full, ev.iter, ev.scope])
        } catch { /* no reliable scope, leave unpaired */ }
      }
    }
    fs.appendFileSync(path.join(root, EVENTS_REL), `${JSON.stringify({ at: new Date().toISOString(), ...ev })}\n`, 'utf8')
  } catch {
    /* 日志写不了不影响闸门结论 */
  }
}

export function readEvents(root) {
  try {
    return fs
      .readFileSync(path.join(root, EVENTS_REL), 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line)]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** 最近连续 n 次闸门都红在同一步 → 返回那一步的名字。小改重试救不了这种情况。 */
export function stuckStep(root, n = 3) {
  const gates = readEvents(root).filter((e) => e.t === 'gate').slice(-n)
  if (gates.length < n || gates.some((g) => g.green)) return null
  const failed = (g) => (g.steps || []).filter((s) => !s.ok).map((s) => s.label)
  return failed(gates[0]).find((label) => gates.every((g) => failed(g).includes(label))) || null
}

/* ------------------------------------------------------------ 范围判定 */

const DOCS = /\.(md|mdx|txt)$/i
/* 工具与流程文件：改它们不影响产品页面。但名字里带 audit/rule/check/gate 的是闸门自己的
   判定逻辑，改了必须拿全部页面重跑，所以不算工具。 */
const TOOLING = /^(scripts|hooks|\.claude|\.codex|\.workrules|tests?|e2e|docs)\//i
const JUDGES = /(audit|rule|check|gate)/i
const PAGE = /(^|\/)(pages|views|routes)\/.+\.(tsx|jsx|vue|svelte)$/i

const pageOf = (file) => {
  const parts = file.split('/')
  const base = parts.pop().replace(/\.(tsx|jsx|vue|svelte)$/i, '')
  return /^index$/i.test(base) && parts.length ? parts.pop() : base
}

const toRegex = (list, fallback) => {
  if (!Array.isArray(list) || !list.length) return fallback
  try {
    return new RegExp(list.map((s) => `(?:${s})`).join('|'), 'i')
  } catch {
    return fallback
  }
}

/**
 * 这批改动需要跑什么。返回 { code, pages, why }：
 *   code   是否跑静态步骤（类型/构建/一致性/数据）
 *   pages  null = 不跑浏览器审计；'all' = 全部页面；[...] = 只跑这些页
 *
 * 保守原则：只有「确定不影响页面」的才缩小范围。
 *   文档                         → 什么都不用跑（只有 always 步骤）
 *   工具/流程文件                → 只跑 always 步骤
 *   pages|views|routes 下的页面  → 静态步骤 + 这一页
 *   其余一切（组件、样式、工具函数、清单、闸门判定逻辑）→ 静态步骤 + 全部页面
 *
 * 项目可在 .workrules/harness.json 的 gate.toolingPaths / gate.pagePaths 写正则覆盖默认值。
 */
export function classify(files, cfg = {}) {
  const tooling = toRegex(cfg.toolingPaths, TOOLING)
  const page = toRegex(cfg.pagePaths, PAGE)
  const pages = new Set()
  let code = false
  let all = false
  const why = []
  for (const raw of files) {
    const f = raw.replace(/\\/g, '/')
    if (DOCS.test(f)) continue
    if (tooling.test(f) && !JUDGES.test(f)) continue
    code = true
    if (page.test(f)) pages.add(pageOf(f))
    else {
      all = true
      if (why.length < 3) why.push(f)
    }
  }
  return { code, pages: all ? 'all' : pages.size ? [...pages] : null, why }
}

/* ------------------------------------------------------------ 记账 */

/**
 * 闸门跑完后记账。
 *   green     是否全绿
 *   snapshot  闸门**开始时**的 snapshotChanges() —— 只有开始时就在、且到结束时内容没变的文件才算过
 *   full      这次是否全量；全量绿且期间工作区没变，才记 full.tree
 *   startTree 全量时闸门开始前的 worktreeTree()
 */
export function recordGate(root, { green, snapshot = {}, full = false, startTree = null, scope = '' }) {
  const ledger = readLedger(root) || {}
  ledger.covered = ledger.covered || {}
  const at = new Date().toISOString()
  if (green) {
    for (const [f, h] of Object.entries(snapshot)) if (hashFile(root, f) === h) ledger.covered[f] = h
    if (full && startTree && worktreeTree(root) === startTree) ledger.full = { tree: startTree, at }
  }
  ledger.last = { at, green, scope }
  writeLedger(root, ledger)
  return ledger
}
