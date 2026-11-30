#!/usr/bin/env node
/**
 * Stop hook：拦住「改完没验证就想收工」。
 *
 * 五个条件任一成立就 block：
 *   1. dirty 非空（改了代码但没跑闸门）
 *   2. gateGreen === false（闸门没过，或改完后又动了代码）
 *   3. 改过的页面里有没被独立审计过的（reviewedPages 缺）
 *   4. 机器资源有遗留（项目提供 inspect-system 则看全景：进程/端口/临时目录/磁盘；
 *      否则退回扫描 tempPrefixes 中超过 1 小时的目录）
 *   5. harness 契约未适配（.workrules/harness.json 缺失/过期/有 todo；
 *      校验交给项目里的 scripts/harness.mjs，hook 只读结果）
 *
 * 第 3 条：规则写着「每次改动必须换一个上下文审计」，只靠自觉等于没写。
 * 第 4 条：实测 layout-audit 每跑一次在 %TEMP% 建一个 Chrome profile 且从不清理，
 *          累积 610 个目录 / 229 GB 把 C 盘撑爆。规范写了"收尾清理"没用，得拦。
 * 第 5 条：换技术栈后 harness 该查什么会变；契约是机器可读的，缺了/过期了必须重识别。
 *
 * 防死循环：Stop hook 连续拦截会消耗轮次。最多拦 3 次，
 * 之后放行并在 reason 里写明未清项（状态仍然保留，下次会话继续拦）。
 *
 * 允许通过：没有 .dev-state.json（项目没接入）、或五条都满足。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  findProjectRoot,
  readState,
  writeState,
  readPayload,
  emit,
  SOURCE,
  MANIFEST,
  SKIP,
  isUiFile,
  sessionId,
  readSessionState,
  gitChangedFiles,
  isSourceChange,
} from './_shared.mjs'

const MAX_BLOCKS = 3
const TEMP_MAX_AGE_MS = 60 * 60 * 1000
const TEMP_IDLE_MS = 15 * 60 * 1000

/** 临时目录前缀：契约是权威，`.dev-state.json` 作为旧项目回退（与 harness.mjs 同序） */
function tempPrefixes(root, state) {
  const fromState = Array.isArray(state.tempPrefixes) ? state.tempPrefixes.filter(Boolean) : []
  let fromHarness = []
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, '.workrules', 'harness.json'), 'utf8'))
    if (Array.isArray(cfg.tempPrefixes)) fromHarness = cfg.tempPrefixes.filter(Boolean)
  } catch {
    /* 没有契约就用状态文件 */
  }
  return [...new Set([...fromHarness, ...fromState])]
}

/** 通用兜底：只认项目登记的前缀，且只报超过 1 小时的（避免误报正在跑的审计） */
function tempLeftovers(root, state) {
  const prefixes = tempPrefixes(root, state)
  if (!prefixes.length) return []
  const tmp = os.tmpdir()
  const now = Date.now()
  const cutoff = now - TEMP_MAX_AGE_MS
  const out = []
  try {
    for (const name of fs.readdirSync(tmp)) {
      if (!prefixes.some((p) => name.startsWith(p))) continue
      const full = path.join(tmp, name)
      try {
        const st = fs.statSync(full)
        /* 按创建时间判年龄；mtime 会被活着的浏览器持续刷新，不能单独当依据 */
        const born = st.birthtimeMs || st.ctimeMs || st.mtimeMs
        if (st.isDirectory() && born < cutoff && now - st.mtimeMs > TEMP_IDLE_MS) out.push(full)
      } catch {
        /* 正在被别的进程使用就跳过 */
      }
    }
  } catch {
    /* tmp 读不了就不拦 */
  }
  return out
}

/**
 * 第 4 条：机器资源。
 * 项目若提供 scripts/inspect-system.mjs（--json 输出 {problems}），用它的全景检查
 * （进程/端口/临时目录/大文件/磁盘/构建时效）；没有或它自己坏了，退回通用 tempPrefixes 扫描。
 * 这样 hook 本身不绑定任何具体项目。
 */
function systemProblems(root, state) {
  const script = path.join(root, 'scripts', 'inspect-system.mjs')
  if (fs.existsSync(script)) {
    try {
      const out = execFileSync(process.execPath, [script, '--json'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      })
      const parsed = JSON.parse(out)
      if (Array.isArray(parsed.problems)) return parsed.problems.map((p) => `  · ${p}`)
    } catch {
      /* 检查脚本自身出错 → 退回通用扫描，不能因此卡死收工 */
    }
  }
  return tempLeftovers(root, state).map((d) => `  · ${path.basename(d)}（超过 1 小时且 15 分钟无写入）`)
}

/**
 * 第 5 条：harness 契约。
 * 项目接入后必须有 .workrules/harness.json，且不缺、不过期、没有 todo。
 * 校验逻辑只有一份（scripts/harness.mjs），hook 不重复实现。
 */
function harnessProblems(root) {
  const script = path.join(root, 'scripts', 'harness.mjs')
  if (!fs.existsSync(script)) {
    return ['项目已接入但缺少 scripts/harness.mjs —— 从 skill 复制，再跑 node scripts/harness.mjs --init']
  }
  const r = spawnSync(process.execPath, [script, '--check', '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  try {
    const parsed = JSON.parse(r.stdout)
    if (parsed.ok) return []
    return Array.isArray(parsed.problems) && parsed.problems.length ? parsed.problems : ['harness 检查未通过（没有返回原因）']
  } catch {
    const firstErr = String(r.stderr || '').trim().split('\n')[0] || '无输出'
    return [`harness 检查脚本执行失败（exit ${r.status}）：${firstErr}`]
  }
}

const pageOf = (file) => path.basename(file).replace(/\.(tsx|jsx|vue|svelte)$/i, '')

/** 第 3 条兜底 A：git 工作区里改过的文件（实现移到 _shared，供 SessionStart 共用）。 */

/** 第 3 条兜底 B：列出各源码目录下的 UI 文件，供「文件 mtime vs 每页审计时间」比对 */
function uiFiles(root) {
  const roots = ['web/src', 'src', 'app', 'components', 'pages']
    .map((p) => path.join(root, p))
    .filter((p) => fs.existsSync(p))
  const skip = /(^|[\\/])(node_modules|dist|\.cache|Temp|library|\.git)([\\/]|$)/i
  const out = []
  const walk = (dir, depth) => {
    if (depth > 6) return
    let ents
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const full = path.join(dir, e.name)
      if (skip.test(full)) continue
      if (e.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      if (!/\.(tsx|jsx|vue|svelte)$/i.test(e.name)) continue
      const rel = path.relative(root, full).split(path.sep).join('/')
      if (!isUiFile(rel)) continue
      try {
        out.push({ file: rel, mtimeMs: fs.statSync(full).mtimeMs })
      } catch {
        /* 读不到就跳过 */
      }
    }
  }
  for (const dir of roots) walk(dir, 0)
  return out
}

const main = async () => {
  const root = findProjectRoot()
  const state = readState(root)
  if (!state) return

  const payload = await readPayload()

  /* 只读快路径：本会话没写过任何源码，工作区里的改动全是开工前/别的会话留下的。
     这种会话不需要跑闸门，也不该被 dirty / gateGreen / 审计记录拦。
     会话状态由 SessionStart 建立、mark-dirty 记录；取不到 session_id 时退回旧行为。 */
  const sid = sessionId(payload)
  const session = sid ? readSessionState(root, sid) : null
  const allChanged = gitChangedFiles(root)
  if (session) {
    const sessionDirty = (Array.isArray(session.dirty) ? session.dirty : []).filter(isSourceChange)
    const startMs = Date.parse(session.startedAt || '')
    const newChanges = allChanged.filter((f) => {
      if (!isSourceChange(f)) return false
      const base = session.baseline?.[f]
      try {
        const mtime = fs.statSync(path.join(root, f)).mtimeMs
        if (!Number.isFinite(startMs)) return base == null
        /* 基线里已有且 mtime 没变 → 不是本会话改的；clean 文件在本会话后被改 → 算。 */
        return base == null ? mtime > startMs - 2000 : mtime > base + 1000
      } catch {
        /* 删除：基线里有说明开工前就没了；没有则视为本会话后的删除。 */
        return base == null
      }
    })
    if (!sessionDirty.length && !newChanges.length) {
      emit({
        decision: 'approve',
        reason: '本会话没有写入任何源码（只读任务），跳过 dirty / 闸门 / 审计检查。',
      })
      return
    }
  }

  const gitChanged = allChanged
  /* 只认全量闸门：--fast / --page / --theme 只推进 lastGate；
     --quick 仍跑全部判定步骤（只是不截全量截图），算全量，所以它也会写 lastFullGate。 */
  const lastFullGateMs = Date.parse(state.lastFullGate || state.lastGate || '')
  const gated = new Set(Array.isArray(state.gateChanges) ? state.gateChanges : [])
  const gitDirty = gitChanged.filter((f) => {
    if (!(SOURCE.test(f) || MANIFEST.test(f)) || SKIP.test(f)) return false
    const abs = path.join(root, f)
    try {
      /* 全量闸门开始之后又改的文件才算 dirty；已经过闸门但还没提交的文件不能一直拦 */
      return !Number.isFinite(lastFullGateMs) || fs.statSync(abs).mtimeMs > lastFullGateMs
    } catch {
      /* 删除的文件没有 mtime：闸门开始时它已经不在了才算已验过；
         闸门之后才删的，不在快照里，必须重新跑闸门。 */
      if (!fs.existsSync(abs)) return Array.isArray(state.gateChanges) ? !gated.has(f) : false
      return true
    }
  })
  const dirty = [...new Set([...(Array.isArray(state.dirty) ? state.dirty : []), ...gitDirty])]
  const green = state.gateGreen === true
  const reviewed = Array.isArray(state.reviewedPages) ? state.reviewedPages : []

  /* 第 3 条：改过的组件/页面必须有独立审计记录。
     页面名取文件名（Gallery.tsx），不依赖中英映射表。
     不能只信 lastDirtyFiles：PostToolUse 漏触发时它不会更新，旧审计也不会失效。
     所以再用 git 工作区 + 每页审计时间兜底。 */
  const reviewedAt = state.reviewedAt && typeof state.reviewedAt === 'object' ? state.reviewedAt : {}
  const lastReviewMs = Date.parse(state.lastReview || '')
  const candidates = new Map()
  /* 记录来源：git 变化是“这次真的改了”，lastDirtyFiles 可能混着上一轮的旧记录，
     uiFiles 只是基线，用来兜住“有 reviewedAt 但已过期”的页面。 */
  const add = (file, mtimeMs, kind) => {
    const page = pageOf(file)
    const prev = candidates.get(page) || { mtimeMs: 0, git: false, dirty: false }
    candidates.set(page, {
      mtimeMs: Math.max(prev.mtimeMs, mtimeMs || 0),
      git: prev.git || kind === 'git',
      dirty: prev.dirty || kind === 'dirty',
    })
  }
  const addPath = (f, kind) => {
    const abs = path.isAbsolute(f) ? f : path.join(root, f)
    try {
      add(f, fs.statSync(abs).mtimeMs, kind)
    } catch {
      add(f, 0, kind)
    }
  }
  for (const f of (Array.isArray(state.lastDirtyFiles) ? state.lastDirtyFiles : []).filter(isUiFile)) {
    addPath(f, 'dirty')
  }
  for (const f of gitChanged.filter(isUiFile)) addPath(f, 'git')
  /* uiFiles 只补“记录过审计时间”的页面：旧页面没有时间戳，不能一次性算成缺失 */
  for (const { file, mtimeMs } of uiFiles(root)) {
    if (Object.prototype.hasOwnProperty.call(reviewedAt, pageOf(file))) add(file, mtimeMs, 'baseline')
  }
  const missing = []
  for (const [page, info] of candidates) {
    const auditedAt = Date.parse(reviewedAt[page] || '')
    if (!reviewed.includes(page)) missing.push(page)
    else if (Number.isFinite(auditedAt)) {
      if (info.mtimeMs > auditedAt) missing.push(page)
    } else if (info.git) {
      /* 工作区里改了、又没有这页的审计时间 → 不能靠旧的 reviewedPages 蒙混过关 */
      missing.push(page)
    } else if (info.dirty && (!Number.isFinite(lastReviewMs) || info.mtimeMs > lastReviewMs)) {
      /* 旧页面没有 reviewedAt：只有改动晚于最近一次审计才要求重审 */
      missing.push(page)
    }
  }

  const problems = []
  if (dirty.length > 0) {
    problems.push(
      `还有 ${dirty.length} 个文件改动没跑闸门：${dirty.slice(0, 6).join(', ')}${dirty.length > 6 ? ' …' : ''}\n` +
        `先跑：node scripts/gate.mjs\n` +
        `全绿后它会自动清空 dirty 并把 gateGreen 置 true。`,
    )
  }
  if (!green) {
    problems.push(
      `闸门还没过（gateGreen=false）。\n` +
        `跑：node scripts/gate.mjs\n` +
        `全绿后它会自动把 gateGreen 置 true。`,
    )
  }
  if (missing.length) {
    problems.push(
      `这些文件改过但没有独立审计记录：${missing.join(', ')}\n` +
        `用子 agent 审一遍（prompt 要自包含，它看不到你的对话），并要求它在结论最后一行写：AUDIT: <页面名>\n` +
        `SubagentStop hook 会据此登记。理由：自己审自己会用实现时的假设去读代码。`,
    )
  }
  /* 第 4 条：机器资源。临时文件只是最显眼的一种，项目若有全景检查就用它。 */
  const sys = systemProblems(root, state)
  if (sys.length) {
    problems.push(
      `机器资源/产物状态有 ${sys.length} 个问题：\n` +
        sys.join('\n') +
        `\n先跑：node scripts/inspect-system.mjs 看全景（项目若提供）\n` +
        `清理：node scripts/clean-temp.mjs（项目若提供）；查是哪个脚本漏了清理——应该用 scripts/lib/temp-guard.mjs 注册清理。`,
    )
  }
  /* 第 5 条：harness 契约。栈变了、契约过期了，后续所有检查都可能测错对象。 */
  const harness = harnessProblems(root)
  if (harness.length) {
    problems.push(
      `harness 契约未适配（${harness.length} 项）：\n` +
        harness.map((p) => `  · ${p}`).join('\n') +
        `\n先跑：node scripts/harness.mjs --init，把 todo 清空后再 node scripts/harness.mjs --check。`,
    )
  }

  if (!problems.length) {
    if (Number(state.stopBlockCount) > 0) {
      state.stopBlockCount = 0
      writeState(root, state)
    }
    emit({ decision: 'approve', reason: 'dirty 清空 / 闸门为绿 / 页面都审过 / 机器资源干净 / harness 已适配' })
    return
  }

  state.stopBlockCount = (Number(state.stopBlockCount) || 0) + 1
  writeState(root, state)

  if (payload.stop_hook_active && state.stopBlockCount > MAX_BLOCKS) {
    emit({
      decision: 'approve',
      reason:
        `已连续拦截 ${MAX_BLOCKS} 次仍未清理，本次放行（状态保留，下次会话继续拦）。\n` +
        problems.map((p) => p.split('\n')[0]).join('\n'),
    })
    return
  }

  emit({ decision: 'block', reason: problems.join('\n\n') })
}

main().catch(() => process.exit(0))
