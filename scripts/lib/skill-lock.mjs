#!/usr/bin/env node
/**
 * 共享 skill 的锁：版本、内容哈希、项目侧 pin 的读写与比较。
 *
 * 被 harness.mjs / skill-sync.mjs / session-check.mjs 共用。
 *
 * 设计约束：
 *   - 不依赖第三方包（本机没有 jq，也不假设有 npm 网络）。
 *   - 哈希按 LF 归一化：同一份内容在 CRLF checkout 上不应判成 drift。
 *   - 找不到已安装 skill 时只 warning，不阻断项目。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PIN_KEY = 'skill'
export const HARNESS_REL = '.workrules/harness.json'
export const VERSION_FILE = 'VERSION'
export const CHANGELOG_FILE = 'CHANGELOG.md'
/**
 * 不参与树哈希的根级文档：版本由 VERSION 比较负责，
 * README / License 是说明材料，改动不该让所有项目误以为可执行资产变了。
 */
export const TREE_HASH_EXCLUDE = new Set([VERSION_FILE, CHANGELOG_FILE, 'README.md', 'LICENSE.md'])

/** 每个接入项目都应该有的可执行资产（skill 相对路径） */
export const CORE_ASSETS = [
  'hooks/_shared.mjs',
  'hooks/mark-dirty.mjs',
  'hooks/record-review.mjs',
  'hooks/stop-gate.mjs',
  'hooks/session-check.mjs',
  'scripts/harness.mjs',
  'scripts/skill-sync.mjs',
  'scripts/lib/skill-lock.mjs',
  'scripts/lib/stack-probes.mjs',
  'scripts/lib/gate-lock.mjs',
  'scripts/lib/gate-state.mjs',
  'scripts/retro.mjs',
  'scripts/knowledge.mjs',
  'scripts/recheck.mjs',
  'scripts/handoff.mjs',
  'skills/knowledge-use/SKILL.md',
  'hooks/git/pre-push',
]

/** 项目有才同步的可选资产：不主动往项目里加新工具 */
export const OPTIONAL_ASSETS = [
  'scripts/inspect-system.mjs',
  'scripts/clean-temp.mjs',
  'scripts/lib/temp-guard.mjs',
]

/** skill 相对路径 → 项目相对路径。hooks 放 .claude/hooks，scripts 放 scripts/ */
export function assetDest(rel) {
  const parts = rel.split('/')
  if (rel === 'skills/knowledge-use/SKILL.md') return path.join('.workrules', 'knowledge-use.md')
  return parts[0] === 'hooks' ? path.join('.claude', 'hooks', ...parts.slice(1)) : path.join(...parts)
}

export function readHarnessConfig(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, HARNESS_REL), 'utf8'))
  } catch {
    return null
  }
}

/**
 * 找到已安装的 skill。优先显式 hint / 环境变量，再找三个宿主目录。
 * `~/.claude/skills/how-to-work` 通常是链接，这里只判断 SKILL.md 是否可达。
 */
export function resolveSkillRoot(hint = '') {
  const home = os.homedir()
  const candidates = [
    hint,
    process.env.HOW_TO_WORK_SKILL,
    path.join(home, '.claude', 'skills', 'how-to-work'),
    path.join(home, '.codex', 'skills', 'how-to-work'),
    path.join(home, '.agents', 'skills', 'how-to-work'),
  ].filter(Boolean)

  for (const c of candidates) {
    try {
      const abs = path.resolve(c)
      if (fs.existsSync(path.join(abs, 'SKILL.md'))) return abs
    } catch {}
  }
  return null
}

export function readVersion(root) {
  try {
    const v = fs.readFileSync(path.join(root, VERSION_FILE), 'utf8').trim()
    if (v) return v
  } catch {}
  try {
    const text = fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8')
    const meta = text.match(/^metadata:[ \t]*\n((?:[ \t]+.*\n?)*)/m)
    return meta?.[1]?.match(/^[ \t]+version:[ \t]*["']?([^"'\s#]+)/m)?.[1] || null
  } catch {
    return null
  }
}

export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''))
  return m ? m.slice(1).map(Number) : null
}

/** -1 / 0 / 1；任一方不是 x.y.z 时按 0 处理（不制造假红） */
export function compareVersions(a, b) {
  const A = parseVersion(a)
  const B = parseVersion(b)
  if (!A || !B) return 0
  for (let i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] - B[i]
  return 0
}

export function majorOf(v) {
  return parseVersion(v)?.[0] ?? null
}

/** 文本按 LF 归一化；二进制（含 NUL）保持原样 */
export function hashContent(buf) {
  const data = Buffer.isBuffer(buf) && !buf.includes(0) ? Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : buf
  return 'sha256:' + crypto.createHash('sha256').update(data).digest('hex')
}

export function hashFile(p) {
  return hashContent(fs.readFileSync(p))
}

const SKIP_NAMES = new Set(['.git', 'node_modules', '.DS_Store'])

function walk(root, dir, out) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (SKIP_NAMES.has(e.name) || e.name.endsWith('.upstream')) continue
    const abs = path.join(dir, e.name)
    let isDir = e.isDirectory()
    let isFile = e.isFile()
    if (e.isSymbolicLink()) {
      try {
        const st = fs.statSync(abs)
        isDir = st.isDirectory()
        isFile = st.isFile()
      } catch {
        continue
      }
    }
    if (isDir) walk(root, abs, out)
    else if (isFile) out.push(path.relative(root, abs).split(path.sep).join('/'))
  }
}

/** 文件清单（排序后保证跨平台一致） */
export function listFiles(root) {
  const out = []
  walk(root, root, out)
  return out.sort()
}

/**
 * 树哈希：路径 + 内容。排除 TREE_HASH_EXCLUDE 里的根级文档——
 * 它们的变化由版本比较负责，避免"只改说明"也触发 drift。
 */
export function computeTreeHash(root) {
  const outer = crypto.createHash('sha256')
  for (const rel of listFiles(root)) {
    if (TREE_HASH_EXCLUDE.has(rel)) continue
    outer.update(rel)
    outer.update('\0')
    outer.update(hashFile(path.join(root, rel)))
    outer.update('\0')
  }
  return 'sha256:' + outer.digest('hex')
}

/**
 * 校验项目锁。只返回结论，不写文件。
 * problem 会让闸门变红；warning 只提示。
 */
export function checkSkillLock(root, config) {
  const problems = []
  const warnings = []
  const pin = config?.[PIN_KEY]

  if (!pin) {
    warnings.push(`没有记录 skill 版本（${HARNESS_REL} 缺 ${PIN_KEY} 段）→ 跑 node scripts/skill-sync.mjs --update`)
    return { problems, warnings }
  }

  const skillRoot = resolveSkillRoot()
  if (!skillRoot) {
    warnings.push('找不到已安装的 how-to-work skill，暂时无法校验版本锁')
    return { problems, warnings }
  }

  const installed = readVersion(skillRoot)
  const tree = computeTreeHash(skillRoot)

  if (!pin.version) {
    warnings.push('skill.version 缺失 → 跑 node scripts/skill-sync.mjs --update')
  } else if (installed && pin.version !== installed) {
    const a = majorOf(pin.version)
    const b = majorOf(installed)
    if (a != null && b != null && a !== b) {
      problems.push(
        `skill 主版本不一致：项目锁 ${pin.version}，已安装 ${installed} → 先读 ${CHANGELOG_FILE}，再跑 node scripts/skill-sync.mjs --update`,
      )
    } else {
      warnings.push(
        `skill 版本落后：项目锁 ${pin.version}，已安装 ${installed} → 跑 node scripts/skill-sync.mjs --status 查看差异`,
      )
    }
  } else if (pin.treeHash && tree !== pin.treeHash) {
    warnings.push(
      `skill 内容已变化但版本号未变（锁 ${pin.treeHash.slice(7, 19)}…，当前 ${tree.slice(7, 19)}…）→ 确认后跑 node scripts/skill-sync.mjs --update`,
    )
  }

  if (Array.isArray(pin.conflicts) && pin.conflicts.length) {
    warnings.push(`未解决的同步冲突：${pin.conflicts.join('、')} → 合并 .upstream 后用 --resolve 登记`)
  }

  for (const rel of CORE_ASSETS) {
    const dest = path.join(root, assetDest(rel))
    if (!fs.existsSync(dest)) {
      warnings.push(`${assetDest(rel)} 缺失 → 跑 node scripts/skill-sync.mjs --update`)
      continue
    }
    const base = pin.assets?.[rel]
    if (base && hashFile(dest) !== base) warnings.push(`${assetDest(rel)} 有本地改动（相对上次同步）`)
  }

  return { problems, warnings }
}
