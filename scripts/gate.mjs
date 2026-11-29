#!/usr/bin/env node
/**
 * 闸门骨架：复制到项目 scripts/gate.mjs，按实际命令改 STEPS。
 *
 * 设计要点：
 *   - 顺序执行，任一失败立即返回非零（不攒一堆错误一起喷）
 *   - 每步打印耗时，方便发现变慢的那一步
 *   - 无论成败都回写 .dev-state.json：
 *       成功 → dirty 清空、gateGreen=true、lastGate=now
 *       失败 → gateGreen=false、lastGate=now
 *     这是 Stop hook 能放行的唯一依据 —— 缺了这段，"跑完闸门自动变绿"就是假的。
 *   - 支持 --quick（跳过截图）与 --pages= 限定范围
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(import.meta.dirname, '..')
const STATE = path.join(ROOT, '.dev-state.json')
const args = process.argv.slice(2)
const quick = args.includes('--quick')

const run = (cmd, argv, label) =>
  new Promise((resolve) => {
    const t0 = Date.now()
    const p = spawn(cmd, argv, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' })
    p.on('close', (code) => {
      const ms = Date.now() - t0
      console.log(`${code === 0 ? '✓' : '✗'} ${label} ${(ms / 1000).toFixed(1)}s`)
      resolve(code === 0)
    })
    p.on('error', () => resolve(false))
  })

/** 各项目按实际情况改这里。第 0 步不要删：它保证 harness 契约（栈/命令/临时前缀）没过期。 */
const STEPS = [
  ['node', ['scripts/harness.mjs', '--check'], 'harness 自适配（栈/命令/契约）'],
  ['npx', ['tsc', '--noEmit'], '类型检查'],
  ['npx', ['vite', 'build'], '构建'],
  ['node', ['scripts/consistency.mjs'], '一致性（常量只有一处定义）'],
  ['node', ['scripts/health.mjs'], '数据体检'],
  ...(quick
    ? [['node', ['scripts/audit-parallel.mjs', '--shots=no'], '布局体检（快速）']]
    : [['node', ['scripts/audit-parallel.mjs', '--shots=all'], '布局体检（全量）']]),
]

const main = async () => {
  console.log('闸门开始\n' + '─'.repeat(56))
  for (const [cmd, argv, label] of STEPS) {
    if (!(await run(cmd, argv, label))) {
      console.log('─'.repeat(56))
      console.log(`闸门失败：${label}`)
      mark(false)
      process.exit(1)
    }
  }

  console.log('─'.repeat(56))
  console.log('全部通过')
  mark(true)
}

/** 更新状态文件，让 Stop hook 放行 */
function mark(green) {
  let s = {}
  try {
    s = JSON.parse(fs.readFileSync(STATE, 'utf8'))
  } catch {
    /* 没有就新建 */
  }
  s.gateGreen = green
  s.lastGate = new Date().toISOString()
  if (green) {
    s.dirty = []
    s.stopBlockCount = 0
    s.lastAudit = s.lastGate
  }
  try {
    fs.writeFileSync(STATE, JSON.stringify(s, null, 2), 'utf8')
  } catch {
    /* 忽略 */
  }
}

main()
