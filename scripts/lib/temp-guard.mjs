/**
 * 临时目录守卫：所有会起浏览器的脚本都必须用它。
 *
 * 为什么需要：`layout-audit.mjs` 每跑一次就在 %TEMP% 建一个 Chrome profile，
 * 从来没有清理过 —— 累积到 610 个目录、229 GB，把 C 盘从 30 GB 撑到爆红。
 * 这不是"忘了删"，是**没有机制保证删**。
 *
 * 三条保证：
 *   1. 建目录时就注册清理（退出、异常、SIGINT 都触发）
 *   2. 启动时先扫一遍同类旧目录（超过 1 小时的直接删）—— 兜住上次崩溃留下的
 *   3. 杀进程用进程树（Chrome 会 fork，只杀主进程会留孤儿）
 *
 * 用法：
 *   import { makeProfile, sweepOld, killTree } from './lib/temp-guard.mjs'
 *   sweepOld('nai3-audit')                 // 脚本开头顶部调用
 *   const profile = makeProfile('nai3-audit')
 *   ...
 *   // 不用手动删，进程退出时自动清
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 已注册清理的目录，进程退出时统一删 */
const owned = new Set()
let hooked = false

const rm = (dir) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* 删不掉就算了，下次 sweepOld 会兜住 */
  }
}

const cleanupAll = () => {
  for (const dir of owned) rm(dir)
  owned.clear()
}

const installHooks = () => {
  if (hooked) return
  hooked = true
  process.on('exit', cleanupAll)
  /* 被 Ctrl+C 或超时杀掉时也要清：这两个信号默认会直接终止进程 */
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      cleanupAll()
      process.exit(1)
    })
  }
  process.on('uncaughtException', (e) => {
    cleanupAll()
    console.error('未捕获异常:', e?.message || e)
    process.exit(1)
  })
  process.on('unhandledRejection', (e) => {
    cleanupAll()
    console.error('未处理的 rejection:', e?.message || e)
    process.exit(1)
  })
}

/**
 * 建一个带自动清理的临时目录。
 * @param {string} prefix 目录名前缀，如 'nai3-audit'
 * @returns {string} 完整路径
 */
export const makeProfile = (prefix) => {
  installHooks()
  const dir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
  fs.mkdirSync(dir, { recursive: true })
  owned.add(dir)
  return dir
}

/**
 * 扫掉同类旧目录。脚本一开始就调用，兜住上次崩溃/被杀留下的。
 * @param {string} prefix 目录名前缀
 * @param {number} maxAgeMs 超过这个年龄就删，默认 10 分钟
 * @returns {number} 删了几个
 */
export const sweepOld = (prefix, maxAgeMs = 10 * 60 * 1000) => {
  let n = 0
  try {
    const now = Date.now()
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!name.startsWith(`${prefix}-`)) continue
      const full = path.join(os.tmpdir(), name)
      try {
        const st = fs.statSync(full)
        if (!st.isDirectory()) continue
        if (now - st.mtimeMs < maxAgeMs) continue
        /* 不删自己正在用的 */
        if (owned.has(full)) continue
        rm(full)
        n++
      } catch {}
    }
  } catch {}
  return n
}

/**
 * 杀整个进程树。Chrome 会 fork 多个子进程，只 kill 主进程会留下几十个孤儿
 * （实测漏过 29 个，攒到 150+ 之后下一次启动直接失败）。
 */
export const killTree = (pid) => {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' })
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {}
}

/**
 * 杀掉遗留的浏览器进程（只认本项目前缀，不碰用户的浏览器）。
 *
 * 为什么需要：闸门用 SIGKILL 杀超时的 node 进程时，子进程的 finally 跑不了，
 * 浏览器就留下来了 —— 实测 8 个残留 + CDP 端口被占，下一次审计直接超时。
 * 只靠 finally 不可靠，必须有启动时的兜底。
 *
 * @param {string} match 进程命令行里的识别串，如 'nai3-audit'
 * @returns {number} 杀了几个
 */
export const sweepStaleBrowsers = (match) => {
  let n = 0
  try {
    if (process.platform === 'win32') {
      const out = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -match '${match}' } | Select-Object -ExpandProperty ProcessId`],
        { encoding: 'utf8', timeout: 15000, windowsHide: true },
      ).stdout || ''
      for (const pid of out.split('\n').map((s) => s.trim()).filter(Boolean)) {
        killTree(Number(pid))
        n++
      }
    } else {
      const out = spawnSync('pgrep', ['-f', match], { encoding: 'utf8', timeout: 10000 }).stdout || ''
      for (const pid of out.split('\n').map((s) => s.trim()).filter(Boolean)) {
        killTree(Number(pid))
        n++
      }
    }
  } catch {}
  return n
}

/** 手动清理某个目录（正常路径调一次，不必等退出） */
export const releaseProfile = (dir) => {
  if (!dir) return
  owned.delete(dir)
  rm(dir)
}

/**
 * 收尾：清所有自己建的目录，然后硬退。
 * 不用裸 process.exit —— WebSocket / 子进程句柄会让 node 挂着不退
 * （实测把闸门卡死 10 分钟以上）。
 */
export const exitClean = (code = 0) => {
  cleanupAll()
  setTimeout(() => process.exit(code), 150).unref()
  process.exit(code)
}
