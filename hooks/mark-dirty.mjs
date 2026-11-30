#!/usr/bin/env node
/**
 * PreToolUse(Bash) + PostToolUse(Edit/Write/Bash) hook：记下「本会话写了哪些源码、写完时内容是什么」。
 *
 * 为什么按会话记：Stop hook 只该为本会话的写入负责。全局 dirty 会让只读会话、
 * 并行会话替别人的改动跑闸门。
 *
 * 三条路径：
 *   - Edit / Write：tool_input 里有路径，直接记。
 *   - Bash 前：拍一张工作区快照。
 *   - Bash 后：与快照比，mtime 变了或新出现的源码改动记到本会话（sed / 格式化 / 生成器都算）。
 *
 * 只在文件**第一次**进入本会话时提醒一次——每次编辑都提醒会把模型推去反复派审计。
 * 没接入本流程的项目：静默通过，绝不创建文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  findProjectRoot,
  enabled,
  readPayload,
  emit,
  MANIFEST,
  isUiFile,
  isSourceChange,
  sessionId,
  readWrites,
  appendWrite,
  readSessionMeta,
  writeSessionMeta,
  snapshot,
  fileHash,
} from './_shared.mjs'

const main = async () => {
  const root = findProjectRoot()
  if (!enabled(root)) return

  const payload = await readPayload()
  const sid = sessionId(payload)
  const event = payload?.hook_event_name || 'PostToolUse'
  const isBash = /^(bash|shell|exec)/i.test(String(payload?.tool_name || ''))

  if (isBash && event === 'PreToolUse') {
    writeSessionMeta(root, sid, { ...readSessionMeta(root, sid), snap: snapshot(root) })
    return
  }

  let touched = []
  if (isBash) {
    const meta = readSessionMeta(root, sid)
    const now = snapshot(root)
    /* 没有前快照（宿主没接 PreToolUse）就不归属：宁可漏记，不把别人的改动算给本会话 */
    if (meta.snap) touched = Object.keys(now).filter((f) => now[f] !== meta.snap[f])
    writeSessionMeta(root, sid, { ...meta, snap: now })
  } else {
    const file = payload?.tool_input?.file_path || payload?.tool_input?.path || payload?.tool_input?.notebook_path || ''
    if (!file) return
    const abs = path.isAbsolute(file) ? file : path.resolve(root, file)
    const rel = path.relative(root, abs).replace(/\\/g, '/')
    /* 项目外的文件（例如直接编辑共享 skill 仓库）不属于本项目 */
    if (rel.startsWith('..') || path.isAbsolute(rel) || !isSourceChange(rel)) return
    touched = [rel]
  }
  if (!touched.length) return

  const known = readWrites(root, sid)
  const fresh = touched.filter((f) => !known[f])
  for (const f of touched) appendWrite(root, sid, f, fileHash(root, f))
  if (!fresh.length) return

  const hints = []
  if (fresh.some((f) => isUiFile(f) && fs.existsSync(path.join(root, f)))) {
    hints.push('含界面文件：全部改完后派一次独立审计子 agent（小改免审，Stop hook 会判定），不用每改一次审一次。')
  }
  if (fresh.some((f) => MANIFEST.test(f))) {
    hints.push('含栈特征文件：先跑 node scripts/harness.mjs --init 更新契约（--check 绿）。')
  }
  emit({
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext:
        `本会话新改动：${fresh.slice(0, 6).join(', ')}${fresh.length > 6 ? ' …' : ''}。` +
        `迭代中只跑受影响页（node scripts/gate.mjs --pages=<页面>）；收工前跑一次 node scripts/gate.mjs（按改动范围，不截图）。` +
        hints.join(''),
    },
  })
}

main().catch(() => process.exit(0))
