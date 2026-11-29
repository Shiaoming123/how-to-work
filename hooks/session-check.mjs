#!/usr/bin/env node
/**
 * SessionStart hook：开工时检查项目锁与已安装 skill 是否一致。
 *
 * 只提醒，不阻断。没有 .workrules/harness.json 的项目静默通过
 * （与其余 hook 的硬约束一致，可以安全地装进多个项目）。
 *
 * 输出：systemMessage 给用户；additionalContext 给 agent。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { findProjectRoot } from './_shared.mjs'

const root = findProjectRoot()

let mod
try {
  mod = await import(pathToFileURL(path.join(root, 'scripts', 'lib', 'skill-lock.mjs')).href)
} catch {
  process.exit(0)
}

const config = mod.readHarnessConfig(root)
if (!config) process.exit(0)

const { problems, warnings } = mod.checkSkillLock(root, config)
const issues = [...problems, ...warnings]
if (!issues.length) process.exit(0)

const msg = `[how-to-work] skill 锁需要处理：\n${issues.map((i) => `· ${i}`).join('\n')}\n跑 node scripts/skill-sync.mjs --status 查看所有项目。`

process.stdout.write(
  JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: msg },
  }),
)
