#!/usr/bin/env node
/**
 * hook 的公共部分：找项目根、读写会话状态、内容哈希、读 stdin。
 *
 * 状态分三处，全部在 `.dev-state.d/`（本地运行时数据，必须 gitignore）：
 *   <会话>.writes.jsonl   本会话写过的文件与写完时的内容哈希（只追加，并行工具调用不丢记录）
 *   <会话>.json           本会话的 Bash 前快照与拦截次数
 *   audits/<页面>.log     独立审计记录（只追加，并行审计不丢记录）
 *   gate-ledger.json      闸门台账：文件 → 通过闸门时的内容哈希（由 scripts/lib/gate-state.mjs 写）
 *   events.jsonl          事件日志：每次拦截/闸门/审计一行，给 scripts/retro.mjs 复盘用
 *   tasks/<任务>.md       任务进度（需求复述 + 验收 + 勾选步骤），开工时注入「做到哪了」
 *
 * 判定全部按「内容哈希」而不是 mtime / 全局布尔：
 *   - 只读会话没有写入记录，直接放行；
 *   - 别的会话改的文件不会算到本会话头上；
 *   - 改坏再改回（变异验证）不会让已过的闸门失效。
 *
 * 原则：项目没接入（既没有 .dev-state.json 也没有 .workrules/harness.json）就什么都不做。
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 接入标记（旧）：hook 不再往里写运行时状态，只当「项目已接入」的标记与旧闸门的回退 */
export const STATE_NAME = '.dev-state.json'
/** 接入标记（新）：契约随仓库提交，所以 worktree 里也能生效 */
export const HARNESS_REL = path.join('.workrules', 'harness.json')
export const SESSION_DIR = '.dev-state.d'
export const LEDGER_REL = path.join(SESSION_DIR, 'gate-ledger.json')
export const AUDIT_DIR = path.join(SESSION_DIR, 'audits')
export const EVENTS_REL = path.join(SESSION_DIR, 'events.jsonl')
export const TASK_DIR = path.join(SESSION_DIR, 'tasks')
export const DELETED = 'deleted'

/* 需要跑闸门的源码。server/ 与 scripts/ 也算：代理和闸门坏了同样是事故。 */
export const SOURCE =
  /[\\/](src|app|pages|components|styles|server|scripts|hooks|web|client|checks)[\\/]|\.(tsx?|jsx?|mjs|cjs|css|scss|vue|svelte|html)$/i
/** 依赖/构建清单：改它们会改变构建与闸门的结论，同样要重跑（harness 契约也会因此过期） */
export const MANIFEST =
  /(^|[\\/])(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Dockerfile|compose\.ya?ml|pubspec\.yaml|composer\.json|Gemfile|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|CMakeLists\.txt|platformio\.ini|west\.yml|[^\\/]+\.(sln|csproj|pbxproj))$/i
/** 这些目录里的改动不算（构建产物 / 第三方 / 临时文件 / 本地状态） */
export const SKIP = /(^|[\\/])(node_modules|dist|\.cache|Temp|library|\.git|\.dev-state\.d)([\\/]|$)/i

/** 界面文件：pages/components 下的组件，以及顶层 App（页面壳，改了同样要审） */
export const isUiFile = (rel) =>
  !SKIP.test(rel) &&
  /\.(tsx|jsx|vue|svelte)$/i.test(rel) &&
  (/(pages|components)[\\/]/i.test(rel) || /(^|[\\/])App\.(tsx|jsx)$/i.test(rel))

/** 测试文件：*.test.* / *.spec.* / *_test.*，或 tests、__tests__、e2e 目录下的文件 */
export const isTestFile = (rel) =>
  /(\.|_)(test|spec)\.[a-z]+$/i.test(rel) || /(^|[\\/])(tests?|__tests__|e2e|spec)[\\/]/i.test(rel)

/** 逻辑文件：会改变产品行为的代码——不是界面组件、样式、测试，也不是流程脚本 */
export const isLogicFile = (rel) =>
  /\.(tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|cs|rb|php|dart|swift)$/i.test(rel) &&
  !isUiFile(rel) &&
  !isTestFile(rel) &&
  !/(^|[\\/])(scripts|hooks|\.claude|\.codex|\.workrules|docs)[\\/]/i.test(rel) &&
  !/\.(config|d)\.[a-z]+$/i.test(rel)

/** 源码/清单改动才在闸门范围内。前面补一个 `/`，让相对路径与绝对路径同一口径。 */
export const isSourceChange = (rel) => {
  const p = `/${String(rel).replace(/\\/g, '/')}`
  return (SOURCE.test(p) || MANIFEST.test(p)) && !SKIP.test(p)
}

/** 页面名：取文件名；`index.tsx` 这类同名文件取所在目录名，避免互相顶替 */
export const pageOf = (file) => {
  const parts = String(file).replace(/\\/g, '/').split('/')
  const base = parts.pop().replace(/\.(tsx|jsx|vue|svelte)$/i, '')
  return /^index$/i.test(base) && parts.length ? parts.pop() : base
}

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

export const enabled = (root) =>
  fs.existsSync(path.join(root, STATE_NAME)) || fs.existsSync(path.join(root, HARNESS_REL))

export function findProjectRoot() {
  const candidates = [
    ...(process.env.CLAUDE_PROJECT_DIR ? [process.env.CLAUDE_PROJECT_DIR] : []),
    ...scriptDirs(),
    process.cwd(),
  ]
  const list = []
  for (const d of candidates) if (d && !list.includes(d)) list.push(d)

  // 已接入的项目优先；没有时用 .claude 目录兜底（只为定位，不会创建文件）
  for (const d of list) if (enabled(d)) return d
  for (const d of list) if (fs.existsSync(path.join(d, '.claude'))) return d
  return list[0] || process.cwd()
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 原子写：tmp + rename，并发读不会读到半截 JSON。写不了不能把工作流卡死。 */
export function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

/** 旧状态文件：只给「项目闸门还没迁到台账」的回退用 */
export const readState = (root) => readJson(path.join(root, STATE_NAME))
export const readLedger = (root) => readJson(path.join(root, LEDGER_REL))
export const readHarness = (root) => readJson(path.join(root, HARNESS_REL))

/** 内容哈希。算法必须与 scripts/lib/gate-state.mjs 的 hashFile 一致（测试守着）。 */
export function fileHash(root, rel) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(path.join(root, rel))).digest('hex')
  } catch {
    return DELETED
  }
}

/* ------------------------------------------------------------ 会话状态 */

/** 宿主不给 session_id 时所有会话共用 `default`：退化成单会话，但判定逻辑不变。 */
export function sessionId(payload) {
  const raw = payload?.session_id || payload?.sessionId || 'default'
  return String(raw).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
}

const sessionFile = (root, id, ext) => path.join(root, SESSION_DIR, `${id}.${ext}`)

/** 记一次写入：只追加，一行一条。 */
export function appendWrite(root, id, rel, hash) {
  try {
    fs.mkdirSync(path.join(root, SESSION_DIR), { recursive: true })
    fs.appendFileSync(
      sessionFile(root, id, 'writes.jsonl'),
      `${JSON.stringify({ f: rel, h: hash, at: new Date().toISOString() })}\n`,
      'utf8',
    )
  } catch {
    /* 记不了就不记，不能卡住工具调用 */
  }
}

/** 折叠写入日志 → { 文件: { hash: 最后一次写完的内容, firstAt: 本会话第一次写它的时间 } } */
export function readWrites(root, id) {
  const out = {}
  let text = ''
  try {
    text = fs.readFileSync(sessionFile(root, id, 'writes.jsonl'), 'utf8')
  } catch {
    return out
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const { f, h, at } = JSON.parse(line)
      if (!f) continue
      out[f] = { hash: h, firstAt: out[f]?.firstAt || at }
    } catch {
      /* 半截行跳过 */
    }
  }
  return out
}

export const readSessionMeta = (root, id) => readJson(sessionFile(root, id, 'json')) || {}
export const writeSessionMeta = (root, id, meta) => writeJsonAtomic(sessionFile(root, id, 'json'), meta)

/* ------------------------------------------------------------ git 与快照 */

/** git 工作区里改过的文件（含未跟踪、已删除）。 */
export function gitChangedFiles(root) {
  try {
    /* -z + core.quotePath=false：中文/空格路径原样返回；--no-renames 避免一行两个路径。 */
    const out = execFileSync(
      'git',
      ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      { cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
    )
    return out
      .split('\0')
      .filter(Boolean)
      .map((s) => s.slice(3))
  } catch {
    return []
  }
}

/** 工作区里源码改动的 mtime 快照（已删除记 0）。Bash 前后各拍一张，差集就是这条命令改的。 */
export function snapshot(root) {
  const out = {}
  for (const f of gitChangedFiles(root)) {
    if (!isSourceChange(f)) continue
    try {
      out[f] = fs.statSync(path.join(root, f)).mtimeMs
    } catch {
      out[f] = 0
    }
  }
  return out
}

/* ------------------------------------------------------------ 审计记录 */

const auditFile = (root, page) => path.join(root, AUDIT_DIR, `${String(page).replace(/[^\w.\-一-龥]/g, '_')}.log`)

export function appendAudit(root, page) {
  try {
    fs.mkdirSync(path.join(root, AUDIT_DIR), { recursive: true })
    fs.appendFileSync(auditFile(root, page), `${new Date().toISOString()}\n`, 'utf8')
  } catch {
    /* 同上 */
  }
}

/** 某页的审计时间（毫秒，升序） */
export function readAudits(root, page) {
  try {
    return fs
      .readFileSync(auditFile(root, page), 'utf8')
      .split('\n')
      .map((s) => Date.parse(s.trim()))
      .filter(Number.isFinite)
  } catch {
    return []
  }
}

/* ------------------------------------------------------------ 事件日志 */

/** 追加一条事件。与 scripts/lib/gate-state.mjs 的 logEvent 写同一个文件、同一种格式。 */
export function appendEvent(root, ev) {
  try {
    fs.mkdirSync(path.join(root, SESSION_DIR), { recursive: true })
    fs.appendFileSync(path.join(root, EVENTS_REL), `${JSON.stringify({ at: new Date().toISOString(), ...ev })}\n`, 'utf8')
  } catch {
    /* 日志写不了不影响判定 */
  }
}

/* ------------------------------------------------------------ 任务进度 */

/** 还有未勾选步骤的任务文件 → [{ name, title, done, total, next }] */
export function openTasks(root) {
  const out = []
  let names = []
  try {
    names = fs.readdirSync(path.join(root, TASK_DIR)).filter((n) => n.endsWith('.md'))
  } catch {
    return out
  }
  for (const name of names) {
    let text = ''
    try {
      text = fs.readFileSync(path.join(root, TASK_DIR, name), 'utf8')
    } catch {
      continue
    }
    const boxes = [...text.matchAll(/^\s*[-*] \[([ xX])\] (.+)$/gm)]
    const todo = boxes.filter((m) => m[1] === ' ')
    if (!todo.length) continue
    out.push({
      name,
      title: text.match(/^#\s+(.+)$/m)?.[1]?.trim() || name,
      done: boxes.length - todo.length,
      total: boxes.length,
      next: todo[0][2].trim(),
    })
  }
  return out
}

/* ------------------------------------------------------------ stdin / stdout */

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
