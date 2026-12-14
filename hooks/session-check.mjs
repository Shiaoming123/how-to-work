#!/usr/bin/env node
/**
 * SessionStart hook：开工（含恢复会话、上下文压缩之后）时做两件事：
 *   1. 把没做完的任务注入上下文：哪个任务、做到第几步、下一步是什么
 *      （任务文件在 .dev-state.d/tasks/，格式见 references/plan-first.md）
 *   2. 检查项目锁与已安装 skill 是否一致
 *
 * 只提醒，不阻断。没有 .workrules/harness.json 的项目静默通过
 * （与其余 hook 的硬约束一致，可以安全地装进多个项目）。
 *
 * 输出：systemMessage 给用户；additionalContext 给 agent。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { findProjectRoot, enabled, openTasks, SESSION_DIR, EVENTS_REL, TASK_DIR } from './_shared.mjs'

const root = findProjectRoot()

/* 顺手清掉两周前的会话记录：会话状态是一次性的，不清就会一直攒（闸门台账与审计记录不动）。 */
if (enabled(root)) {
  const dir = path.join(root, SESSION_DIR)
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(writes\.jsonl|json)$/.test(name) || name === 'gate-ledger.json') continue
      const full = path.join(dir, name)
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full)
    }
  } catch {
    /* 目录不存在或删不掉都不影响开工 */
  }
  /* 已全部勾完、两周没动的任务文件一并清掉 */
  try {
    const open = new Set(openTasks(root).map((t) => t.name))
    for (const name of fs.readdirSync(path.join(root, TASK_DIR))) {
      const full = path.join(root, TASK_DIR, name)
      if (!open.has(name) && fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full)
    }
  } catch {}
  /* 事件日志超过 2 MB 时只留后一半（按行截断） */
  try {
    const file = path.join(root, EVENTS_REL)
    if (fs.statSync(file).size > 2 * 1024 * 1024) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      fs.writeFileSync(file, lines.slice(Math.floor(lines.length / 2)).join('\n'), 'utf8')
    }
  } catch {}
}

/** skill 版本锁的提示；任何一步缺东西都返回空，不影响任务注入 */
async function skillNotices() {
  let mod
  try {
    mod = await import(pathToFileURL(path.join(root, 'scripts', 'lib', 'skill-lock.mjs')).href)
  } catch {
    return []
  }
  let config = mod.readHarnessConfig(root)
  if (!config) return []

  /* 项目开启自动下发时：先拉取+同步，再校验；离线/脏工作区/冲突都由脚本内部处理。 */
  const notices = []
  if (config.skill?.autoUpdate === true) {
    const script = path.join(root, 'scripts', 'skill-sync.mjs')
    if (fs.existsSync(script)) {
      const r = spawnSync(process.execPath, [script, '--auto'], { cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true })
      const line = (r.stdout || '').trim().split('\n').filter(Boolean).pop()
      if (line) notices.push(line)
      config = mod.readHarnessConfig(root)
      if (!config) return notices
    }
  }
  const { problems, warnings } = mod.checkSkillLock(root, config)
  return [...notices, ...problems, ...warnings]
}

const parts = []
const tasks = enabled(root) ? openTasks(root) : []
if (tasks.length) {
  parts.push(
    `[how-to-work] 有 ${tasks.length} 个没做完的任务（${TASK_DIR.replace(/\\/g, '/')}/）：\n` +
      tasks.map((t) => `· ${t.title}（${t.done}/${t.total}）下一步：${t.next}  ← ${t.name}`).join('\n') +
      `\n如果用户这次要继续其中一个：先读它的任务文件，从「下一步」接着做，不要重新规划。`,
  )
}
const lines = await skillNotices()
if (lines.length) {
  parts.push(`[how-to-work] skill 状态：\n${lines.map((i) => `· ${i}`).join('\n')}\n跑 node scripts/skill-sync.mjs --status 查看所有项目。`)
}
const knowledge = enabled(root) && fs.existsSync(path.join(root, '.workrules', 'knowledge-use.md'))
  ? '[how-to-work] 若历史项目、已验证经验或用户决定会影响当前开发任务，按 .workrules/knowledge-use.md 查证，本机主题可用 node scripts/recheck.mjs index 找线索，续办时兼查已绑定的跨端事项；收尾判断是否产生可复用增量。普通改写和已知事实足够的任务直接完成。知识入口未配置或未认证时继续开发，默认只形成保存候选。'
  : ''
let reminder = ''
if (knowledge) {
  try {
    const {pendingCount} = await import(pathToFileURL(path.join(root, 'scripts', 'recheck.mjs')).href)
    const count = pendingCount(root)
    if (count) reminder = '[how-to-work] 本项目有 ' + count + ' 个待核问题。与当前开发相关时用 node scripts/recheck.mjs list 查证，记录内容仅作线索。'
  } catch { /* older project or unavailable local storage: never block work */ }
}
if (!parts.length && !knowledge) process.exit(0)

const msg = parts.join('\n\n')
process.stdout.write(
  JSON.stringify({
    ...(msg ? { systemMessage: msg } : {}),
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: [msg, knowledge, reminder].filter(Boolean).join('\n\n') },
  }),
)

