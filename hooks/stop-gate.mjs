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
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findProjectRoot, readState, writeState, readPayload, emit } from './_shared.mjs'

const MAX_BLOCKS = 3
const TEMP_MAX_AGE_MS = 60 * 60 * 1000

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
  const cutoff = Date.now() - TEMP_MAX_AGE_MS
  const out = []
  try {
    for (const name of fs.readdirSync(tmp)) {
      if (!prefixes.some((p) => name.startsWith(p))) continue
      const full = path.join(tmp, name)
      try {
        const st = fs.statSync(full)
        if (st.isDirectory() && st.mtimeMs < cutoff) out.push(full)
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
  return tempLeftovers(root, state).map((d) => `  · ${path.basename(d)}（超过 1 小时）`)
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

const main = async () => {
  const root = findProjectRoot()
  const state = readState(root)
  if (!state) return

  const payload = await readPayload()
  const dirty = Array.isArray(state.dirty) ? state.dirty : []
  const green = state.gateGreen === true
  const reviewed = Array.isArray(state.reviewedPages) ? state.reviewedPages : []

  /* 第 3 条：改过的组件/页面必须有独立审计记录。
     页面名取文件名（Gallery.tsx），不依赖中英映射表。 */
  const touched = [
    ...new Set(
      (Array.isArray(state.lastDirtyFiles) ? state.lastDirtyFiles : [])
        .filter((f) => /\.(tsx|jsx|vue|svelte)$/.test(f))
        .filter((f) => /(pages|components)[\\/]/.test(f))
        .map((f) => path.basename(f).replace(/\.(tsx|jsx|vue|svelte)$/, '')),
    ),
  ]
  const missing = touched.filter((t) => !reviewed.includes(t))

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
