#!/usr/bin/env node
/**
 * harness 契约：让这套规范在任意技术栈 / 任意项目里自动补全、自动校验。
 *
 * 为什么需要：固定脚本只能检查"我想到的那些事"，换个技术栈检查项就落空。
 * 解法不是把每个栈都写进 skill，而是让每个项目留下一份机器可读的契约
 * （.workrules/harness.json），并由脚本持续校验它：
 *
 *   node scripts/harness.mjs --init     识别栈，生成/合并契约草稿
 *   node scripts/harness.mjs --check    校验契约（默认命令），有问题 exit 1
 *   node scripts/harness.mjs --check --json   供 hook 读取
 *
 * 契约校验四件事（都是确定性判断，不靠 agent 自觉）：
 *   1. 存在且版本正确
 *   2. 没有 todo（未知栈 / 缺闸门会写进 todo）
 *   3. 特征文件没变（新增/消失/比 detected.at 新 → 契约过期）
 *   4. 关键字段齐全（project.kind / commands.gate / tempPrefixes）
 *
 * 闸门第一步与 Stop hook 都调用 --check，所以"忘了适配"会直接红。
 * 未知技术栈不阻断开发：--init 把它列成 todo，agent 按规则补 kind 与命令。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectStacks, listManifests } from './lib/stack-probes.mjs'
import { checkSkillLock } from './lib/skill-lock.mjs'

export const SCHEMA = 'how-to-work/harness@1'
export const CONFIG_REL = '.workrules/harness.json'
const ROOT = (() => {
  /* CLAUDE_PROJECT_DIR 是「会话根」，不一定等于「项目根」：桌面版会话常常以项目
     的父目录启动，靠一份转发 shim 调子目录里的 hook。此时 env 指向父目录，
     直接拿它当项目根会把 `harness.json 不存在` 误报成红（父目录转发场景实测）。
     只有 env 指向的目录确实带着契约时才采信，否则以脚本所在的上一级为准。 */
  const env = process.env.CLAUDE_PROJECT_DIR
  if (env && fs.existsSync(path.join(env, CONFIG_REL))) return env
  return path.resolve(import.meta.dirname, '..')
})()

/** 锁文件天天变，不该用它判断"栈变了"（命令不会因为依赖升级而失效） */
const IGNORE_STALE =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/i

export function readHarness(root = ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, CONFIG_REL), 'utf8'))
  } catch {
    return null
  }
}

/** 临时目录前缀：契约是权威，`.dev-state.json` 作为旧项目兼容回退 */
export function getTempPrefixes(root = ROOT) {
  let fromState = []
  try {
    const st = JSON.parse(fs.readFileSync(path.join(root, '.dev-state.json'), 'utf8'))
    if (Array.isArray(st.tempPrefixes)) fromState = st.tempPrefixes
  } catch {}
  const cfg = readHarness(root)
  const own = [...(Array.isArray(cfg?.tempPrefixes) ? cfg.tempPrefixes : []), ...fromState]
  return [...new Set([...own, 'playwright_chromiumdev_profile-', 'playwright-artifacts-'].filter(Boolean))]
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * 校验契约。返回 { ok, problems, warnings, todos }。
 * problems 会让闸门和 Stop hook 变红；warnings 只提示。
 */
export function checkHarness(root = ROOT) {
  const problems = []
  const warnings = []
  const config = readHarness(root)
  if (!config) {
    return {
      ok: false,
      problems: [`${CONFIG_REL} 不存在 → 先跑 node scripts/harness.mjs --init，再把 todo 清空`],
      warnings,
      todos: [],
    }
  }

  if (config.$schema !== SCHEMA) problems.push(`$schema 必须是 ${SCHEMA}（当前：${config.$schema || '缺失'}）`)
  if (!Array.isArray(config.project?.kind) || !config.project.kind.length) {
    problems.push('project.kind 缺失：写清技术栈（如 ["node","docker"]；识别不出就写实际的栈名）')
  }
  const todos = Array.isArray(config.todo) ? config.todo : []
  const gatePending = todos.some((t) => t.includes('commands.gate'))
  if (!isNonEmptyString(config.commands?.gate) && !gatePending) {
    problems.push('commands.gate 缺失：项目必须有质量闸门（复制 scripts/gate.mjs 并填命令）')
  }
  if (!Array.isArray(config.tempPrefixes)) problems.push('tempPrefixes 缺失：没有临时目录就写空数组 []')
  if (todos.length) {
    problems.push(`还有 ${todos.length} 项未决：\n${todos.map((t) => `  · ${t}`).join('\n')}`)
  }

  const manifests = listManifests(root)
  const listed = Array.isArray(config.detected?.manifests) ? config.detected.manifests : null
  if (!listed || !config.detected?.at) {
    problems.push('detected 缺失（识别时间与特征文件清单）→ 跑 node scripts/harness.mjs --init')
  } else {
    const added = manifests.filter((m) => !listed.includes(m))
    const gone = listed.filter((m) => !manifests.includes(m))
    if (added.length || gone.length) {
      problems.push(
        `栈特征文件已变化（${added.length ? `新增：${added.join(', ')}` : ''}${added.length && gone.length ? '；' : ''}${gone.length ? `消失：${gone.join(', ')}` : ''}）→ 跑 node scripts/harness.mjs --init`,
      )
    }
    const at = Date.parse(config.detected.at)
    if (Number.isNaN(at)) problems.push('detected.at 不是合法时间 → 跑 node scripts/harness.mjs --init')
    else {
      const stale = manifests.filter((m) => {
        if (IGNORE_STALE.test(m)) return false
        try {
          return fs.statSync(path.join(root, m)).mtimeMs > at + 2000
        } catch {
          return false
        }
      })
      if (stale.length) problems.push(`识别之后又改过特征文件：${stale.join(', ')} → 跑 node scripts/harness.mjs --init`)
    }
  }

  /* hook 是否接线：非确定性环境（有的宿主全局装 hook），只提示不阻断 */
  {
    const wired = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json'].some((f) => {
      try {
        return fs.readFileSync(path.join(root, f), 'utf8').includes('stop-gate')
      } catch {
        return false
      }
    })
    if (!wired) warnings.push('没有找到 Stop hook 接线（.claude/settings.json / .codex/hooks.json）——只能靠自查，收工拦截不生效')
  }

  /* 全量闸门挪到了 git push 前：没装 pre-push 就没人跑全量，只提示不阻断 */
  try {
    const hook = path.resolve(
      root,
      execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-push'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(),
    )
    if (!fs.readFileSync(hook, 'utf8').includes('gate.mjs')) throw new Error('not ours')
  } catch {
    if (fs.existsSync(path.join(root, '.git'))) {
      warnings.push('没有装 pre-push 全量闸门 → f="$(git rev-parse --git-path hooks/pre-push)"; cp .claude/hooks/git/pre-push "$f"; chmod +x "$f"')
    }
  }

  /* skill 版本锁：缺锁只提示；major 不一致才阻断（升级必须显式） */
  try {
    const lock = checkSkillLock(root, config)
    problems.push(...lock.problems)
    warnings.push(...lock.warnings)
  } catch (e) {
    warnings.push(`skill 锁校验失败：${e.message}`)
  }

  return { ok: problems.length === 0, problems, warnings, todos: Array.isArray(config.todo) ? config.todo : [] }
}

/** 从项目名/目录名推一个临时目录前缀；agent 可改，但不该为空 */
const seedPrefix = (root) => {
  const base = path.basename(path.resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return base ? `${base}-` : ''
}

/**
 * 识别并写入/合并契约。已有值一律不覆盖（agent 的判断优先），只补缺失项。
 * 未知栈、缺闸门会写进 todo；重复执行是安全的。
 */
export function initHarness(root = ROOT, { write = true } = {}) {
  const prev = readHarness(root) || {}
  const stacks = detectStacks(root).stacks.filter((s) => s.id !== 'git')
  const manifests = listManifests(root)
  const commands = { ...(prev.commands || {}) }

  /* 只补缺失的键：显式 null 表示"确认不适用"，不能被重新填上 */
  for (const s of stacks) {
    let inferred = {}
    try {
      inferred = (s.commands && s.commands(root)) || {}
    } catch {
      inferred = {}
    }
    for (const [k, v] of Object.entries(inferred)) {
      if (v == null) continue
      if (!(k in commands)) commands[k] = v
    }
  }
  if (!('gate' in commands) && fs.existsSync(path.join(root, 'scripts', 'gate.mjs'))) commands.gate = 'node scripts/gate.mjs'

  const prevKind = Array.isArray(prev.project?.kind) ? prev.project.kind.filter((k) => k !== 'unknown') : []
  const kind = [...new Set([...prevKind, ...stacks.map((s) => s.id)])]
  if (!kind.length) kind.push('unknown')

  const pkg = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    } catch {
      return null
    }
  })()
  const name = prev.project?.name || pkg?.name || path.basename(path.resolve(root))
  const seeded = [seedPrefix(root), 'playwright_chromiumdev_profile-', 'playwright-artifacts-'].filter(Boolean)
  const tempPrefixes = Array.isArray(prev.tempPrefixes) && prev.tempPrefixes.length ? prev.tempPrefixes : seeded

  const todo = []
  if (kind.includes('unknown')) {
    todo.push('未识别技术栈：在 project.kind 写清（如 ["static"]）；出现资源类问题时再给 scripts/lib/stack-probes.mjs 加一条 STACKS')
  }
  if (!isNonEmptyString(commands.gate)) {
    todo.push('commands.gate 未填写：项目必须有质量闸门（没有 scripts/gate.mjs 就先从 skill 复制）')
  }
  for (const s of stacks) {
    if (s.noCommands) continue
    let inferred = {}
    try {
      inferred = (s.commands && s.commands(root)) || {}
    } catch {}
    const hasCore = ['build', 'test', 'typecheck', 'lint'].some((k) => isNonEmptyString(commands[k]))
    if (!hasCore && !Object.keys(inferred).length) {
      todo.push(`${s.label}：commands 里没有可推断的构建/测试命令，补上适用项（不适用就显式写 null）`)
    }
  }

  const next = {
    ...prev,
    $schema: SCHEMA,
    project: { ...(prev.project || {}), name, kind },
    commands,
    services: Array.isArray(prev.services) ? prev.services : [],
    tempPrefixes,
    detected: { at: new Date().toISOString(), manifests },
    todo,
  }

  if (write) {
    try {
      fs.mkdirSync(path.join(root, '.workrules'), { recursive: true })
      fs.writeFileSync(path.join(root, CONFIG_REL), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    } catch (e) {
      return { config: next, wrote: false, error: e.message, todos: todo }
    }
  }
  return { config: next, wrote: write, todos: todo }
}

/* ------------------------------------------------------------------- CLI */
const isMain = (() => {
  if (!process.argv[1]) return false
  // realpath：入口通过符号链接调用（macOS /var -> /private/var、链接的项目目录）时也要认出自己
  const real = (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
  const a = real(process.argv[1])
  const b = real(fileURLToPath(import.meta.url))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
})()

if (isMain) {
  const args = process.argv.slice(2)
  const json = args.includes('--json')

  if (args.includes('--init')) {
    const dry = args.includes('--dry')
    const r = initHarness(ROOT, { write: !dry })
    if (json) {
      console.log(JSON.stringify({ wrote: r.wrote, error: r.error || null, todos: r.todos, config: r.config }, null, 2))
    } else {
      console.log(`\nharness ${r.wrote ? '已写入' : '未写入（--dry）'}  ${CONFIG_REL}`)
      console.log(`栈      ${r.config.project.kind.join(' / ')}`)
      console.log(`命令    ${Object.keys(r.config.commands).join(' / ') || '（无）'}`)
      console.log(`待办    ${r.todos.length ? `${r.todos.length} 项` : '无'}`)
      for (const t of r.todos) console.log(`  · ${t}`)
      if (r.error) console.log(`写入失败：${r.error}`)
      console.log(`\n下一步  node scripts/harness.mjs --check`)
    }
    process.exit(0)
  }

  const r = checkHarness(ROOT)
  if (json) {
    console.log(JSON.stringify(r, null, 2))
  } else {
    const cfg = readHarness(ROOT)
    console.log(`\nharness 检查  ${CONFIG_REL}`)
    if (cfg) console.log(`栈      ${(cfg.project?.kind || []).join(' / ') || '未填写'}`)
    for (const w of r.warnings) console.log(`  ! ${w}`)
    if (r.ok) console.log('通过。')
    else {
      console.log(`\n${r.problems.length} 个问题：`)
      for (const p of r.problems) console.log(`  ✗ ${p}`)
    }
    console.log('')
  }
  process.exit(r.ok ? 0 : 1)
}
