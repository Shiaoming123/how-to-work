#!/usr/bin/env node
/**
 * SessionStart hook：开工时检查项目锁与已安装 skill 是否一致。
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
import {
  findProjectRoot,
  readState,
  readPayload,
  sessionId,
  readSessionState,
  writeSessionState,
  buildBaseline,
} from './_shared.mjs'

const root = findProjectRoot()

/* 会话基线：记下开工时工作区里已经存在的源码改动与 mtime。
   Stop hook 用它把「别的会话/开工前就有的 dirty」排除掉，只读会话才能直接放行。 */
const state = readState(root)
const payload = await readPayload()
const sid = sessionId(payload)
if (state && sid && !readSessionState(root, sid)) {
  writeSessionState(root, sid, {
    id: sid,
    startedAt: new Date().toISOString(),
    baseline: buildBaseline(root),
    dirty: [],
    reviewed: [],
  })
}

let mod
try {
  mod = await import(pathToFileURL(path.join(root, 'scripts', 'lib', 'skill-lock.mjs')).href)
} catch {
  process.exit(0)
}

let config = mod.readHarnessConfig(root)
if (!config) process.exit(0)

/* 项目开启自动下发时：先拉取+同步，再校验；离线/脏工作区/冲突都由脚本内部处理。 */
const notices = []
if (config.skill?.autoUpdate === true) {
  const script = path.join(root, 'scripts', 'skill-sync.mjs')
  if (fs.existsSync(script)) {
    const r = spawnSync(process.execPath, [script, '--auto'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    })
    const line = (r.stdout || '').trim().split('\n').filter(Boolean).pop()
    if (line) notices.push(line)
    config = mod.readHarnessConfig(root)
    if (!config) process.exit(0)
  }
}

const { problems, warnings } = mod.checkSkillLock(root, config)
const lines = [...notices, ...problems, ...warnings]
if (!lines.length) process.exit(0)

const msg = `[how-to-work] skill 状态：\n${lines.map((i) => `· ${i}`).join('\n')}\n跑 node scripts/skill-sync.mjs --status 查看所有项目。`

process.stdout.write(
  JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: msg },
  }),
)
