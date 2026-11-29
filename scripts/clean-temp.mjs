#!/usr/bin/env node
/**
 * 清掉审计脚本留下的临时目录。
 *
 * 背景：`layout-audit.mjs` 原来每跑一次就在 %TEMP% 建一个 Chrome profile 且从不清理，
 * 累积到 610 个目录、229 GB，把 C 盘撑到爆红。现在脚本已经用
 * `scripts/lib/temp-guard.mjs` 自动清理，这个命令是兜底（历史遗留 + 手工清理）。
 * 前缀从 `.workrules/harness.json` 的 tempPrefixes 读取（旧项目回退 `.dev-state.json`）。
 *
 *   node scripts/clean-temp.mjs            清超过 1 小时的残留（默认，安全）
 *   node scripts/clean-temp.mjs --all      连 1 小时内的也清（确认没有审计在跑）
 *   node scripts/clean-temp.mjs --dry      只看不删
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getTempPrefixes } from './harness.mjs'

const DRY = process.argv.includes('--dry')
const ALL = process.argv.includes('--all')
const RECENT_MS = 60 * 60 * 1000
/* 浏览器存活时会周期性写 profile（实测约 8.5 分钟一次），mtime 新不代表可以删 */
const IDLE_MS = 15 * 60 * 1000
/* 前缀由项目在 .workrules/harness.json 登记（旧项目回退 .dev-state.json 的 tempPrefixes）；
   Playwright 的两种总是清 */
const ROOT = process.cwd()
const PREFIXES = getTempPrefixes(ROOT)

const tmp = os.tmpdir()
const dirSize = (dir) => {
  try {
    return execFileSync('du', ['-sk', dir], { encoding: 'utf8' }).split('\t')[0] * 1024
  } catch {
    /* Windows 没有 du，退化成浅层估算：只算目录里第一层文件 */
    let sum = 0
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile()) sum += fs.statSync(path.join(dir, e.name)).size
      }
    } catch {}
    return sum
  }
}

const targets = []
let skipped = 0
try {
  for (const name of fs.readdirSync(tmp)) {
    if (!PREFIXES.some((p) => name.startsWith(p))) continue
    const full = path.join(tmp, name)
    try {
      const st = fs.statSync(full)
      if (!st.isDirectory()) continue
      /* 按创建时间判年龄：活着的浏览器会持续刷新 mtime，只看 mtime 会永远跳过孤儿目录 */
      const born = st.birthtimeMs || st.ctimeMs || st.mtimeMs
      /* 1 小时内的目录可能在用（审计正跑到一半），默认不动 */
      if (!ALL && Date.now() - born < RECENT_MS) {
        skipped++
        continue
      }
      /* 15 分钟内有写入 = 浏览器可能还活着；先确认没有审计在跑，默认不碰 */
      if (!ALL && Date.now() - st.mtimeMs < IDLE_MS) {
        skipped++
        continue
      }
      targets.push(full)
    } catch {}
  }
} catch {}

if (!targets.length) {
  console.log(
    skipped
      ? `没有超过 1 小时且 15 分钟无写入的残留（跳过 ${skipped} 个可能在用的；确认没审计在跑后加 --all 强清）。`
      : '临时目录干净，没有要清的。',
  )
  process.exit(0)
}

let freed = 0
for (const dir of targets) {
  const size = dirSize(dir)
  if (DRY) {
    console.log(`  [dry] ${path.basename(dir)}  ${Math.round(size / 1024 / 1024)} MB`)
  } else {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      freed += size
    } catch (e) {
      console.log(`  删除失败 ${path.basename(dir)}：${e.message}`)
    }
  }
}

if (DRY) {
  console.log(`\n${targets.length} 个目录，约 ${Math.round(targets.reduce((a, d) => a + dirSize(d), 0) / 1024 / 1024)} MB 可释放`)
} else {
  console.log(`已清 ${targets.length} 个目录，释放约 ${Math.round(freed / 1024 / 1024)} MB`)
}
if (skipped) console.log(`跳过 ${skipped} 个 1 小时内或 15 分钟内有写入的目录（可能在用；确认没审计在跑后加 --all 强清）`)
