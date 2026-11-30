#!/usr/bin/env node
/**
 * PostToolUse hook：把被改动的源码文件记进 .dev-state.json 的 dirty 列表。
 *
 * 为什么需要它：长上下文里 agent 会忘"我到底改了什么、审没审"。
 * 状态文件是外部记忆，不依赖上下文。
 *
 * 宿主兼容：
 *   - Claude Code：tool_input.file_path / .notebook_path
 *   - Codex：同样的 stdin JSON 结构
 *   - 没接入本流程的项目（没有 .dev-state.json）：静默通过，绝不创建文件
 */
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
  updateSessionState,
} from './_shared.mjs'

const main = async () => {
  const root = findProjectRoot()
  const state = readState(root)
  if (!state) return

  const payload = await readPayload()
  const file =
    payload?.tool_input?.file_path ||
    payload?.tool_input?.path ||
    payload?.tool_input?.notebook_path ||
    ''
  if (!file) return

  const abs = path.isAbsolute(file) ? file : path.resolve(root, file)
  if (SKIP.test(abs) || !(SOURCE.test(abs) || MANIFEST.test(abs))) return

  const rel = path.relative(root, abs).replace(/\\/g, '/')
  /* 编辑项目外的文件（例如共享 skill 仓库）不属于本项目的 dirty：
     path.relative 会得到 ../ 或盘符路径，必须直接忽略。 */
  if (rel.startsWith('..') || path.isAbsolute(rel)) return
  state.dirty = Array.isArray(state.dirty) ? state.dirty : []
  if (!state.dirty.includes(rel)) state.dirty.push(rel)

  /* 单独留一份本轮的改动清单：dirty 会被闸门清空，但「哪些页面改过」要留着给审计把关 */
  state.lastDirtyFiles = Array.isArray(state.lastDirtyFiles) ? state.lastDirtyFiles : []
  if (!state.lastDirtyFiles.includes(rel)) state.lastDirtyFiles.push(rel)

  /* 改了源码就等于闸门失效，直到重新跑一次 */
  state.gateGreen = false

  /* 改了界面文件 → 之前那条审计记录失效（审的是旧代码）。 */
  const isUi = isUiFile(rel)
  const base = path.basename(abs).replace(/\.(tsx?|jsx?|vue|svelte)$/, '')
  if (isUi && Array.isArray(state.reviewedPages)) {
    state.reviewedPages = state.reviewedPages.filter((p) => p !== base)
    /* 同一页面改过之后，旧审计的时间戳也必须失效：
       Stop hook 用它判断「审计是否发生在这版代码之后」。 */
    if (state.reviewedAt && typeof state.reviewedAt === 'object') delete state.reviewedAt[base]
  }

  writeState(root, state)

  /* 会话级 dirty：Stop hook 用它区分「本会话写过」与「工作区本来就有」。 */
  const sid = sessionId(payload)
  if (sid) {
    const prev = readSessionState(root, sid) || {
      id: sid,
      startedAt: new Date().toISOString(),
      baseline: {},
      dirty: [],
      reviewed: [],
    }
    updateSessionState(root, sid, { dirty: [...new Set([...(prev.dirty || []), rel])] })
  }

  /* 这句会进模型的上下文，用最短的话提醒一次。
     Stop hook 只能事后拦；等收工才想起来等于这一轮没审，
     所以提醒要发生在改动的当下。 */
  const isManifest = MANIFEST.test(abs)
  const extra = isUi
    ? '这是界面文件：改完立刻派独立审计子 agent（它看不到对话），别等收尾。'
    : isManifest
      ? '这是栈特征文件：先跑 node scripts/harness.mjs --init 更新契约（--check 绿），再跑闸门。'
      : ''
  emit({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: `已改动 ${rel}（dirty 共 ${state.dirty.length} 个）。收工前必须跑闸门。${extra}`,
    },
  })
}

main().catch(() => process.exit(0))
