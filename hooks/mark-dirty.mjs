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
import { findProjectRoot, readState, writeState, readPayload, emit } from './_shared.mjs'

/** 需要跑闸门的源码。server/ 与 scripts/ 也算：代理和闸门坏了同样是事故。 */
const SOURCE =
  /[\\/](src|app|pages|components|styles|server|scripts|hooks|web|client|checks)[\\/]|\.(tsx?|jsx?|mjs|cjs|css|scss|vue|svelte|html)$/i
/** 依赖/构建清单：改它们会改变构建与闸门的结论，同样要重跑（harness 契约也会因此过期） */
const MANIFEST =
  /(^|[\\/])(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Dockerfile|compose\.ya?ml|pubspec\.yaml|composer\.json|Gemfile|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|CMakeLists\.txt|platformio\.ini|west\.yml|[^\\/]+\.(sln|csproj|pbxproj))$/i
/** 这些目录里的改动不算（构建产物 / 第三方 / 临时文件） */
const SKIP = /(^|[\\/])(node_modules|dist|\.cache|Temp|library|\.git)([\\/]|$)/i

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
  state.dirty = Array.isArray(state.dirty) ? state.dirty : []
  if (!state.dirty.includes(rel)) state.dirty.push(rel)

  /* 单独留一份本轮的改动清单：dirty 会被闸门清空，但「哪些页面改过」要留着给审计把关 */
  state.lastDirtyFiles = Array.isArray(state.lastDirtyFiles) ? state.lastDirtyFiles : []
  if (!state.lastDirtyFiles.includes(rel)) state.lastDirtyFiles.push(rel)

  /* 改了源码就等于闸门失效，直到重新跑一次 */
  state.gateGreen = false

  /* 改了界面文件 → 之前那条审计记录失效（审的是旧代码）。 */
  const isUi = /[\\/](pages|components)[\\/]/.test(rel)
  const base = path.basename(abs).replace(/\.(tsx?|jsx?|vue|svelte)$/, '')
  if (isUi && Array.isArray(state.reviewedPages)) {
    state.reviewedPages = state.reviewedPages.filter((p) => p !== base)
  }

  writeState(root, state)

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
