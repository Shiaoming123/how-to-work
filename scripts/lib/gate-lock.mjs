#!/usr/bin/env node
/**
 * 仓库级闸门锁：同一时间只允许一个会话跑闸门 / 浏览器审计。
 *
 * 用法（ESM）：
 *   import { acquireGateLock } from './lib/gate-lock.mjs'
 *   const release = await acquireGateLock(ROOT, { session: process.env.CLAUDE_SESSION_ID })
 *   if (!release) { console.error('另一个会话正在跑闸门'); process.exit(2) }
 *   process.on('exit', release)
 *   process.env.NAI_GATE_LOCK_HELD = '1'   // 让闸门派生的子进程跳过二次抢锁
 *
 * 锁文件：<项目>/.dev-state.d/gate.lock（会话状态目录，已被 .gitignore 忽略）。
 * 约定：
 *   - 锁不存在 / 持有进程已退出 / 超过 2 小时 → 视为过期，直接接管。
 *   - 抢不到时按 pollMs 等待，超过 timeoutMs 返回 null，由调用方给出明确提示。
 *   - 子进程通过 `NAI_GATE_LOCK_HELD=1` 表示「父进程已持锁」，不再抢锁。
 */
import fs from 'node:fs'
import path from 'node:path'

export const GATE_LOCK_REL = path.join('.dev-state.d', 'gate.lock')
const STALE_MS = 2 * 60 * 60 * 1000

function lockPath(root) {
  return path.join(root, GATE_LOCK_REL)
}

function readLock(root) {
  try {
    return JSON.parse(fs.readFileSync(lockPath(root), 'utf8'))
  } catch {
    return null
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    /* Windows 上跨用户/受保护进程可能 EPERM：能确定进程存在就当活着。 */
    return e?.code === 'EPERM'
  }
}

function stale(cur) {
  if (!cur) return true
  if (!alive(cur.pid)) return true
  const at = Date.parse(cur.at || '')
  return Number.isFinite(at) && Date.now() - at > STALE_MS
}

export async function acquireGateLock(root, { timeoutMs = 300_000, pollMs = 2000, session = '' } = {}) {
  const file = lockPath(root)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const fd = fs.openSync(file, 'wx')
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, session, at: new Date().toISOString() }, null, 2))
      } finally {
        fs.closeSync(fd)
      }
      let released = false
      return () => {
        if (released) return
        released = true
        const cur = readLock(root)
        if (cur?.pid === process.pid) {
          try {
            fs.unlinkSync(file)
          } catch {
            /* 已被别的进程接管 */
          }
        }
      }
    } catch (e) {
      if (e?.code !== 'EEXIST') {
        if (Date.now() >= deadline) return null
        await new Promise((r) => setTimeout(r, pollMs))
        continue
      }
      const cur = readLock(root)
      if (stale(cur)) {
        try {
          fs.unlinkSync(file)
        } catch {
          /* 竞争失败就让下一轮重试 */
        }
        continue
      }
      if (Date.now() >= deadline) return null
      await new Promise((r) => setTimeout(r, pollMs))
    }
  }
}

/** 只读查询：谁在持有锁（给报错文案用）。 */
export function gateLockHolder(root) {
  return readLock(root)
}
