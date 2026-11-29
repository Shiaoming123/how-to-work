#!/usr/bin/env node
/**
 * 四个 hook 的公共部分：找项目根、读状态、读 stdin。
 *
 * 宿主差异只在这里处理：
 *   - Claude Code / Codex：stdin 是 JSON；Claude Code 额外给 CLAUDE_PROJECT_DIR
 *   - 命令行手测：没有环境变量，从脚本位置向上找
 *
 * 原则：找不到 .dev-state.json 就什么都不做（不创建、不阻断）。
 * 这样 hook 可以安全地装成全局的，不会污染没接入这套流程的项目。
 */
import fs from 'node:fs'
import path from 'node:path'

export const STATE_NAME = '.dev-state.json'

/* 需要跑闸门的源码。server/ 与 scripts/ 也算：代理和闸门坏了同样是事故。
   这两个正则同时被 mark-dirty 与 stop-gate 使用；只在这里定义，避免两份漂移。 */
export const SOURCE =
  /[\\/](src|app|pages|components|styles|server|scripts|hooks|web|client|checks)[\\/]|\.(tsx?|jsx?|mjs|cjs|css|scss|vue|svelte|html)$/i
/** 依赖/构建清单：改它们会改变构建与闸门的结论，同样要重跑（harness 契约也会因此过期） */
export const MANIFEST =
  /(^|[\\/])(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Dockerfile|compose\.ya?ml|pubspec\.yaml|composer\.json|Gemfile|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|CMakeLists\.txt|platformio\.ini|west\.yml|[^\\/]+\.(sln|csproj|pbxproj))$/i
/** 这些目录里的改动不算（构建产物 / 第三方 / 临时文件） */
export const SKIP = /(^|[\\/])(node_modules|dist|\.cache|Temp|library|\.git)([\\/]|$)/i

/** 界面文件：pages/components 下的组件，以及顶层 App（页面壳，改了同样要审） */
export const isUiFile = (rel) =>
  !SKIP.test(rel) &&
  /\.(tsx|jsx|vue|svelte)$/i.test(rel) &&
  (/(pages|components)[\\/]/i.test(rel) || /(^|[\\/])App\.(tsx|jsx)$/i.test(rel))

/** 从脚本位置向上列出候选根目录（项目内复制安装时最可靠） */
function scriptDirs() {
  const out = []
  let dir = import.meta.dirname
  for (let i = 0; i < 6; i++) {
    out.push(dir)
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return out
}

export function findProjectRoot() {
  const candidates = [
    ...(process.env.CLAUDE_PROJECT_DIR ? [process.env.CLAUDE_PROJECT_DIR] : []),
    ...scriptDirs(),
    process.cwd(),
  ]
  const list = []
  for (const d of candidates) if (d && !list.includes(d)) list.push(d)

  // 有状态文件的项目优先；没有时用 .claude 目录兜底（只为定位，不会创建文件）
  for (const d of list) if (fs.existsSync(path.join(d, STATE_NAME))) return d
  for (const d of list) if (fs.existsSync(path.join(d, '.claude'))) return d
  return list[0] || process.cwd()
}

export function readState(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, STATE_NAME), 'utf8'))
  } catch {
    return null
  }
}

export function writeState(root, state) {
  try {
    fs.writeFileSync(path.join(root, STATE_NAME), JSON.stringify(state, null, 2), 'utf8')
  } catch {
    /* 状态写不了不能把工作流卡死 */
  }
}

export async function readPayload() {
  /* 手动在终端里跑（stdin 是 TTY）时不等输入，否则会挂到超时 */
  if (process.stdin.isTTY) return {}
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) raw += chunk
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

export function emit(obj) {
  process.stdout.write(JSON.stringify(obj))
}
