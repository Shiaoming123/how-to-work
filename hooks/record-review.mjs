#!/usr/bin/env node
/**
 * SubagentStop hook：把独立审计的结论记进 .dev-state.json。
 *
 * 它不判断审计质量（那需要语义理解），只做一件事：
 * 让"这一页审过了"有外部记录，而不是靠 agent 记得。
 *
 * 约定：审计子 agent 的最后一行写 `AUDIT: <页面名>`。
 *
 * 宿主差异：
 *   - Claude Code 的 SubagentStop 不给 prompt/description，只给 last_assistant_message
 *     与 agent_transcript_path —— 所以以「最终结论里的标记」为准。
 *   - Codex / 其他宿主若给 description / prompt，也一并识别（兼容旧约定 audit:xxx）。
 */
import fs from 'node:fs'
import { findProjectRoot, readState, writeState, readPayload } from './_shared.mjs'

const MARK = /(?:^|[\s\n])AUDIT\s*[:：]\s*([^\s,，。;；、]+)/gi

/** 收集可能含标记的文本；按可信度排序，命中即停 */
function sources(payload) {
  const list = []
  if (payload.last_assistant_message) list.push(String(payload.last_assistant_message))
  if (payload.agent_description) list.push(String(payload.agent_description))
  if (payload.description) list.push(String(payload.description))
  if (payload.prompt) list.push(String(payload.prompt))
  return list
}

/** 最后手段：读子 agent 转录的尾部（结论在末尾，读开头会漏） */
function fromTranscript(p) {
  if (!p) return ''
  try {
    const st = fs.statSync(p)
    const len = Math.min(200_000, st.size)
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(p, 'r')
    fs.readSync(fd, buf, 0, len, Math.max(0, st.size - len))
    fs.closeSync(fd)
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

const main = async () => {
  const root = findProjectRoot()
  const state = readState(root)
  if (!state) return

  const payload = await readPayload()
  let pages = []
  for (const text of sources(payload)) {
    const found = [...text.matchAll(MARK)].map((m) => m[1])
    if (found.length) {
      pages = found
      break
    }
  }
  if (!pages.length) {
    const text = fromTranscript(payload.agent_transcript_path)
    pages = [...text.matchAll(MARK)].map((m) => m[1])
  }

  /* 过滤占位符：prompt 模板里的 `AUDIT: <页面名>` 不是结论 */
  pages = pages.filter((p) => p && !/^[<（(]/.test(p) && !/^(page|页面名|xxx)$/i.test(p))
  if (!pages.length) return

  const now = new Date().toISOString()
  state.reviewedPages = Array.isArray(state.reviewedPages) ? state.reviewedPages : []
  state.reviewedAt = state.reviewedAt && typeof state.reviewedAt === 'object' ? state.reviewedAt : {}
  for (const page of pages) {
    if (!state.reviewedPages.includes(page)) state.reviewedPages.push(page)
    /* 每页单独记时间：同一次审计可能只覆盖其中一页，不能只靠全局 lastReview */
    state.reviewedAt[page] = now
  }
  state.lastReview = now
  state.stopBlockCount = 0
  writeState(root, state)
}

main().catch(() => process.exit(0))
