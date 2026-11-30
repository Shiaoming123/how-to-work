#!/usr/bin/env node
/**
 * SubagentStop hook：把独立审计登记到 `.dev-state.d/audits/<页面>.log`。
 *
 * 它不判断审计质量（那需要语义理解），只做一件事：
 * 让"这一页审过了、什么时候审的"有外部记录，而不是靠 agent 记得。
 * 记录只追加：并行派出的多个审计同时结束也不会互相覆盖。
 *
 * 约定：审计子 agent 的最后一行写 `AUDIT: <页面名>`。
 *
 * 宿主差异：
 *   - Claude Code 的 SubagentStop 不给 prompt/description，只给 last_assistant_message
 *     与 agent_transcript_path —— 所以以「最终结论里的标记」为准。
 *   - Codex / 其他宿主若给 description / prompt，也一并识别（兼容旧约定 audit:xxx）。
 */
import fs from 'node:fs'
import { findProjectRoot, enabled, readPayload, appendAudit, appendEvent } from './_shared.mjs'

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
  if (!enabled(root)) return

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

  /* 转录尾部是 JSON 行：标记后面的换行在里面是转义后的字面量 `\n`，
     不截断就会把后半句拼进文件名（实测写出 `Presets_n_nNeed.log`，
     而闸门按 `Presets.log` 查找 —— 审计等于没登记，Stop hook 一直拦）。 */
  const cleanPage = (p) =>
    String(p)
      .split('\\')[0]
      .replace(/["'`]/g, '')
      /* 结论句末的英文句号也会被 MARK 一起捕获（它只按空白/标点停）：
         `AUDIT: CharacterSheet.` 写出 `CharacterSheet..log`，闸门只读
         `CharacterSheet.log`，审计照样等于没登记。 */
      .replace(/\.+$/, '')
      .trim()

  /* 过滤占位符：prompt 模板里的 `AUDIT: <页面名>` 不是结论 */
  pages = pages
    .map(cleanPage)
    .filter((p) => p && !/^[<（(]/.test(p) && !/^(page|页面名|xxx)$/i.test(p))
    /* 页面名只能是文件名安全的短串，防止转义残留写出取不到的审计文件 */
    .filter((p) => /^[\w.\-一-龥]{1,60}$/.test(p))
  for (const page of new Set(pages)) {
    appendAudit(root, page)
    appendEvent(root, { t: 'audit', page })
  }
}

main().catch(() => process.exit(0))
