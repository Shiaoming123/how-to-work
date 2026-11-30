#!/usr/bin/env node
/**
 * skill-sync：共享 skill 的版本锁与可执行资产同步。
 *
 *   node scripts/skill-sync.mjs --status [--roots D:\Project] [--json] [--strict]
 *   node scripts/skill-sync.mjs --update [--project <path>] [--dry] [--force] [--accept a,b] [--resolve a,b]
 *   node scripts/skill-sync.mjs --auto [--project <path>]   SessionStart 自动下发（需 skill.autoUpdate）
 *   node scripts/skill-sync.mjs --hash
 *
 * 同步规则（三方判断，不静默覆盖）：
 *   - 项目文件 hash == 上次同步的 base      → 可以安全覆盖
 *   - 项目文件 hash != base（本地改过）      → 保留，写 <file>.upstream，退出码 1
 *   - 项目文件不存在                        → 复制
 *   - 可选资产（inspect-system 等）项目没有   → 不添加
 *
 * 闸门与 SessionStart hook 读取的是 .workrules/harness.json 的 skill 锁；
 * 这个脚本负责建立和推进它。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  CHANGELOG_FILE,
  CORE_ASSETS,
  HARNESS_REL,
  OPTIONAL_ASSETS,
  PIN_KEY,
  assetDest,
  compareVersions,
  computeTreeHash,
  hashFile,
  majorOf,
  readHarnessConfig,
  readVersion,
  resolveSkillRoot,
} from './lib/skill-lock.mjs'

const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const val = (f) => {
  const i = args.indexOf(f)
  return i >= 0 ? args[i + 1] : null
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.claude',
  '.cache',
  'Temp',
  '.playwright-mcp',
  '.local',
  'dist',
  'build',
  '.next',
  'target',
  'obj',
  'bin',
])

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

function findProjects(root, depth = 0, out = []) {
  if (depth > 4) return out
  /* 先看 root 自己：默认 roots 是 cwd，而在项目里直接运行是最常见的用法。
     只扫子目录会让 `cd app && node scripts/skill-sync.mjs` 永远报「没有找到接入项目」。 */
  if (fs.existsSync(path.join(root, HARNESS_REL))) {
    out.push(root)
    return out
  }
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue
    const dir = path.join(root, e.name)
    if (fs.existsSync(path.join(dir, HARNESS_REL))) {
      out.push(dir)
      continue
    }
    findProjects(dir, depth + 1, out)
  }
  return out
}

function writeLf(dest, src) {
  const buf = fs.readFileSync(src)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  if (buf.includes(0)) fs.writeFileSync(dest, buf)
  else fs.writeFileSync(dest, buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
}

function changelogSince(root, from, to) {
  let text
  try {
    text = fs.readFileSync(path.join(root, CHANGELOG_FILE), 'utf8')
  } catch {
    return ''
  }
  return text
    .split(/^## /m)
    .slice(1)
    .filter((part) => {
      const v = part.match(/^\[([^\]]+)\]/)?.[1]
      return v && compareVersions(v, from) > 0 && compareVersions(v, to) <= 0
    })
    .map((part) => '## ' + part.trimEnd())
    .join('\n\n')
}

function inspectProject(project, installed, tree) {
  const config = readHarnessConfig(project)
  const pin = config?.[PIN_KEY] || null
  const row = { project, pinned: pin?.version || '-', text: '—', hooks: '—', details: [] }
  if (!pin) {
    row.text = 'unpinned'
    row.details.push('跑 --update 建立锁')
    return row
  }
  row.text = pin.treeHash && pin.treeHash === tree ? 'ok' : 'drift'
  if (pin.version !== installed) row.details.push(`锁 ${pin.version}，已安装 ${installed}`)

  let missing = 0
  const changed = new Set(Object.keys(pin.patches || {}))
  const conflictSet = new Set(pin.conflicts || [])
  for (const rel of CORE_ASSETS) {
    const dest = path.join(project, assetDest(rel))
    if (!fs.existsSync(dest)) {
      missing++
      continue
    }
    const base = pin.assets?.[rel]
    if (base && hashFile(dest) !== base) changed.add(rel)
  }
  for (const rel of changed) row.details.push(`本地改动 ${assetDest(rel)}`)
  for (const rel of conflictSet) row.details.push(`未解决冲突 ${assetDest(rel)}`)
  row.hooks = missing ? `missing(${missing})` : conflictSet.size ? `conflict(${conflictSet.size})` : changed.size ? `patch(${changed.size})` : 'ok'
  return row
}

function resolveProject() {
  const explicit = val('--project')
  if (explicit) return path.resolve(explicit)
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, HARNESS_REL))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}

/* ------------------------------------------------------------------- CLI */
const skillRoot = resolveSkillRoot()
if (!skillRoot) fail('找不到已安装的 how-to-work skill（可用 HOW_TO_WORK_SKILL 指定路径）')

const installed = readVersion(skillRoot)
const tree = computeTreeHash(skillRoot)

if (has('--hash')) {
  console.log(`${installed || 'unknown'} ${tree}`)
  process.exit(0)
}

/* --------------------------------------------- --auto（SessionStart 自动下发） */
if (has('--auto')) {
  const project = resolveProject()
  const config = project ? readHarnessConfig(project) : null
  if (!project || !config?.skill?.autoUpdate) process.exit(0)

  const pin = config[PIN_KEY]
  const allowMajor = pin?.allowMajor === true
  const notes = []
  let skillDirty = false

  const git = (gitArgs, timeout = 8000) =>
    spawnSync('git', gitArgs, {
      cwd: skillRoot,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })

  try {
    if (!fs.existsSync(path.join(skillRoot, '.git'))) {
      notes.push('skill 不是 git 检出，跳过自动拉取')
    } else if (git(['status', '--porcelain']).stdout?.trim()) {
      skillDirty = true
      notes.push('skill 工作区有本地改动，跳过自动拉取')
    } else {
      const fetched = git(['fetch', '--quiet', '--prune', 'origin'])
      if (fetched.status === 0) {
        const local = git(['rev-parse', 'HEAD']).stdout?.trim()
        const remote = git(['rev-parse', 'origin/master']).stdout?.trim()
        if (local && remote && local !== remote) {
          const ancestor = git(['merge-base', '--is-ancestor', local, remote])
          if (ancestor.status !== 0) {
            notes.push('本地与远端已分叉，跳过自动拉取')
          } else {
            const remoteVersion = git(['show', 'origin/master:VERSION']).stdout?.trim()
            const current = readVersion(skillRoot)
            if (
              remoteVersion &&
              compareVersions(remoteVersion, current) > 0 &&
              majorOf(remoteVersion) !== majorOf(current) &&
              !allowMajor
            ) {
              notes.push(`远端 ${remoteVersion} 是 major，未允许自动升级`)
            } else {
              const merged = git(['merge', '--ff-only', '--quiet', 'origin/master'], 10000)
              if (merged.status === 0) notes.push(`已拉取 ${current} → ${remoteVersion || '新版本'}`)
              else notes.push('自动合并失败，保留本地')
            }
          }
        }
      }
    }
  } catch {
    /* 离线 / 超时 / 无凭据：静默 */
  }

  const nowVersion = readVersion(skillRoot)
  const nowTree = computeTreeHash(skillRoot)
  let need = pin?.version !== nowVersion || pin?.treeHash !== nowTree
  if (!need) {
    for (const rel of CORE_ASSETS) {
      const dest = path.join(project, assetDest(rel))
      if (!fs.existsSync(dest) || (pin.assets?.[rel] && hashFile(dest) !== pin.assets[rel])) {
        need = true
        break
      }
    }
  }

  if (skillDirty) {
    /* 工作区有未提交内容时，树哈希反映的不是已发布版本，不能拿去改写项目锁 */
  } else if (pin?.conflicts?.length) {
    notes.push('存在未解决冲突，跳过自动同步')
  } else if (pin && compareVersions(nowVersion, pin.version) < 0) {
    /* 本地装的是旧版（例如手动切了旧 tag），不能把项目锁降级 */
    notes.push(`已安装 ${nowVersion} 低于项目锁 ${pin.version}，跳过自动同步`)
  } else if (need) {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--update', '--project', project], {
      cwd: project,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
    })
    const out = `${child.stdout || ''}\n${child.stderr || ''}`
    const conflict = out.split('\n').find((line) => /^\s{2}conflict\s/i.test(line))
    if (conflict) notes.push(conflict.trim())
    else if (child.status === 0) notes.push(`已同步到 ${nowVersion || '新版本'}`)
    else notes.push('自动同步未完成')
  }

  if (notes.length) console.log(`skill 自动下发：${notes.join('；')}`)
  process.exit(0)
}

if (has('--update')) {
  const project = resolveProject()
  if (!project) fail(`找不到项目根（需要有 ${HARNESS_REL}；或用 --project 指定）`)
  const config = readHarnessConfig(project)
  if (!config) fail(`${project} 没有 ${HARNESS_REL}`)

  const oldPin = config[PIN_KEY] || null
  const dry = has('--dry')
  const force = has('--force')
  const accept = new Set(
    (val('--accept') || '')
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
  /* 人工合并完成后，用 --resolve 把当前本地版本登记为新的补丁基线（不复制上游） */
  const resolve = new Set(
    (val('--resolve') || '')
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
  const results = []

  for (const rel of [...CORE_ASSETS, ...OPTIONAL_ASSETS]) {
    const src = path.join(skillRoot, rel)
    if (!fs.existsSync(src)) continue
    const dest = path.join(project, assetDest(rel))
    const optional = OPTIONAL_ASSETS.includes(rel)
    if (optional && !fs.existsSync(dest)) continue

    const srcHash = hashFile(src)
    const destHash = fs.existsSync(dest) ? hashFile(dest) : null
    const base = oldPin?.assets?.[rel]
    const knownPatch = oldPin?.patches?.[rel]
    const hasPatchBook = Boolean(oldPin && Object.prototype.hasOwnProperty.call(oldPin, 'patches'))
    const takeUpstream = force || accept.has(rel) || accept.has(assetDest(rel))

    let action
    if (destHash === srcHash) action = 'ok'
    else if (destHash == null) action = 'copy'
    else if (resolve.has(rel) || resolve.has(assetDest(rel))) action = 'resolve'
    else if (takeUpstream) action = 'force'
    else if (base && destHash !== base) action = knownPatch && srcHash !== knownPatch ? 'conflict' : 'patch'
    else if (knownPatch) action = srcHash === knownPatch ? 'keep' : 'conflict'
    else if (base && destHash === base && hasPatchBook) action = 'update' // 未打补丁，上游更新
    else action = 'patch' // 首次接入 / 旧锁无法判断，保守保留

    results.push({ rel, dest, src, action })
    if (dry) continue

    if (action === 'copy' || action === 'update' || action === 'force') {
      if (action === 'force') fs.copyFileSync(dest, `${dest}.bak-${Date.now()}`)
      writeLf(dest, src)
    } else if (action === 'patch' || action === 'conflict') {
      writeLf(`${dest}.upstream`, src)
    }
  }

  const assets = {}
  const patches = {}
  const conflictRels = []
  for (const r of results) {
    if (r.action === 'conflict') {
      /* 冲突没解决前不推进基线，否则下次会被误判成"已知补丁"而不再报警 */
      conflictRels.push(r.rel)
      if (oldPin?.assets?.[r.rel]) assets[r.rel] = oldPin.assets[r.rel]
      if (oldPin?.patches?.[r.rel]) patches[r.rel] = oldPin.patches[r.rel]
      continue
    }
    if (!fs.existsSync(r.dest)) continue
    const local = hashFile(r.dest)
    const upstream = hashFile(r.src)
    assets[r.rel] = local
    if (local !== upstream) patches[r.rel] = upstream
  }
  if (!dry) {
    config[PIN_KEY] = {
      ...(oldPin || {}),
      name: 'how-to-work',
      version: installed,
      treeHash: tree,
      assets,
      patches,
      conflicts: conflictRels,
      syncedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(project, HARNESS_REL), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  }

  console.log(`${dry ? '（dry）' : ''}skill  how-to-work ${installed || 'unknown'}  ${tree}`)
  console.log(`project ${project}`)
  for (const r of results) {
    const dest = assetDest(r.rel)
    if (r.action === 'ok' || r.action === 'keep') continue
    if (r.action === 'patch') console.log(`  patch    ${dest}（保留本地，不覆盖）`)
    else if (r.action === 'resolve') console.log(`  resolve  ${dest}（本地版本登记为补丁基线）`)
    else if (r.action === 'conflict') console.log(`  conflict ${dest}（上游也变了，见 ${dest}.upstream）`)
    else console.log(`  ${r.action.padEnd(8)} ${dest}`)
  }
  if (!results.some((r) => !['ok', 'keep'].includes(r.action))) console.log('  全部已是最新')

  if (oldPin?.version && oldPin.version !== installed) {
    const log = changelogSince(skillRoot, oldPin.version, installed)
    if (log) console.log(`\n变更记录（${oldPin.version} → ${installed}）\n${log}`)
  }

  const conflictRows = results.filter((r) => r.action === 'conflict')
  const patchedRows = results.filter((r) => r.action === 'patch')
  if (conflictRows.length) {
    console.log(`\n${conflictRows.length} 个文件上游与本地补丁冲突：合并 .upstream 后再跑一次 --update --resolve <路径>。`)
    process.exit(1)
  }
  if (patchedRows.length) console.log(`\n${patchedRows.length} 个文件保留本地补丁（已记录，不会自动覆盖）。`)
  process.exit(0)
}

/* 默认 action：--status */
const roots = (val('--roots') || '')
  .split(/[;,]/)
  .map((s) => s.trim())
  .filter(Boolean)
if (!roots.length) roots.push(process.env.HOW_TO_WORK_ROOTS || (fs.existsSync('D:\\Project') ? 'D:\\Project' : process.cwd()))

const projects = [...new Set(roots.flatMap((r) => findProjects(path.resolve(r))))]
const rows = projects.map((p) => inspectProject(p, installed, tree))

if (has('--json')) {
  console.log(JSON.stringify({ skill: { name: 'how-to-work', version: installed, treeHash: tree, root: skillRoot }, projects: rows }, null, 2))
} else {
  console.log(`skill  how-to-work ${installed || 'unknown'}  ${tree}`)
  console.log(`root   ${skillRoot}`)
  console.log('')
  const width = Math.max(12, ...rows.map((r) => r.project.length))
  console.log(`${'项目'.padEnd(width)}  ${'锁版本'.padEnd(8)} ${'内容'.padEnd(8)} hooks`)
  for (const r of rows) {
    const detail = r.details.length ? `  ${r.details.join('；')}` : ''
    console.log(`${r.project.padEnd(width)}  ${r.pinned.padEnd(8)} ${r.text.padEnd(8)} ${r.hooks}${detail}`)
  }
  if (!rows.length) console.log('（没有找到接入项目）')
  console.log('')
}

if (has('--strict')) {
  /* 已登记的本地补丁是预期状态；只有未建锁、内容漂移、缺文件或未解决冲突才算失败 */
  const bad = rows.some((r) => r.pinned === '-' || r.text !== 'ok' || /^(missing|conflict)/.test(r.hooks))
  process.exit(bad ? 1 : 0)
}
