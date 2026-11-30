#!/usr/bin/env node
/**
 * 闸门骨架：复制到项目 scripts/gate.mjs，按实际命令改 STEPS。
 *
 *   node scripts/gate.mjs                 按改动范围跑（默认）：只跑没过闸门的改动需要的步骤，不截图
 *   node scripts/gate.mjs --pages=A,B     迭代用（L0）：只跑这几页，**不记账**，不能用来放行收工
 *   node scripts/gate.mjs --full          全量：全部步骤 × 全部页面。交付 / git push 前跑
 *   node scripts/gate.mjs --full --if-needed   工作区与上次全量绿一致就直接通过（pre-push 用）
 *   node scripts/gate.mjs --shots=all     要全量截图时显式加（截图只给设计审查看，不影响判定）
 *   node scripts/gate.mjs --status        看哪些改动还没过闸门
 *
 * 设计要点：
 *   - 范围由脚本判（scripts/lib/gate-state.mjs 的 classify），不靠 agent 选档位。
 *   - 静态步骤并行跑、一次报全：不会「红一条修一条再从头跑」。
 *   - 结果按内容哈希记进台账：Stop hook 只认台账；改坏再改回不用重跑。
 *   - 同一工作区同一时间只跑一个闸门（gate-lock），避免抢浏览器调试端口 / 预览服务。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { acquireGateLock, gateLockHolder } from './lib/gate-lock.mjs'
import {
  classify,
  headTreeIfClean,
  logEvent,
  readLedger,
  recordGate,
  snapshotChanges,
  stuckStep,
  uncovered,
  worktreeTree,
} from './lib/gate-state.mjs'
import { readHarness } from './harness.mjs'

const ROOT = process.env.CLAUDE_PROJECT_DIR || path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
const full = args.includes('--full')
const shots = opt('shots') || 'no'
const onlyPages = opt('pages')?.split(',').filter(Boolean)
const harness = readHarness(ROOT) || {}
/* 测试命令取自 harness 契约（--init 按栈推断，可手改）；没有就不跑这一步 */
const testCmd = typeof harness.commands?.test === 'string' ? harness.commands.test.trim() : ''

/**
 * 各项目按实际情况改这里。
 *   needs  always = 任何改动都跑；code = 有代码改动才跑；ui = 需要浏览器审计才跑
 *   argv   可以是函数，拿到 { pages, shots }；pages 为 'all' 或页面名数组
 *   shell  整条命令字符串（代替 cmd + argv），交给 shell 执行
 * 第一步不要删：它保证 harness 契约（栈/命令/临时前缀）没过期。
 * 同一 needs 且不带 after 的步骤并行跑；带 after: true 的等前面全绿再跑（浏览器审计要用构建产物）。
 */
const STEPS = [
  { label: 'harness 自适配', needs: 'always', cmd: 'node', argv: ['scripts/harness.mjs', '--check'] },
  { label: '类型检查', needs: 'code', cmd: 'npx', argv: ['tsc', '--noEmit'] },
  { label: '构建', needs: 'code', cmd: 'npx', argv: ['vite', 'build'] },
  { label: '一致性（常量只有一处定义）', needs: 'code', cmd: 'node', argv: ['scripts/consistency.mjs'] },
  { label: '数据体检', needs: 'code', cmd: 'node', argv: ['scripts/health.mjs'] },
  ...(testCmd ? [{ label: '测试', needs: 'code', shell: testCmd }] : []),
  {
    label: '布局体检',
    needs: 'ui',
    after: true,
    cmd: 'node',
    argv: ({ pages, shots }) => [
      'scripts/audit-parallel.mjs',
      `--shots=${shots}`,
      ...(pages === 'all' ? [] : [`--pages=${pages.join(',')}`]),
    ],
  },
]

/** 跑一步，输出先攒着，结束后整块打印（并行时不会互相穿插） */
const run = (step, ctx) =>
  new Promise((resolve) => {
    const t0 = Date.now()
    const argv = typeof step.argv === 'function' ? step.argv(ctx) : step.argv
    let out = ''
    const done = (ok) => {
      const ms = Date.now() - t0
      const mark = `${ok ? '✓' : '✗'} ${step.label} ${(ms / 1000).toFixed(1)}s`
      console.log(ok ? mark : `${mark}\n${out.trimEnd()}`)
      ctx.results.push({ label: step.label, ok, ms })
      resolve(ok)
    }
    const p = step.shell
      ? spawn(step.shell, { cwd: ROOT, shell: true })
      : spawn(step.cmd, argv, { cwd: ROOT, shell: process.platform === 'win32' })
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (out += d))
    p.on('close', (code) => done(code === 0))
    p.on('error', (e) => {
      out += String(e.message)
      done(false)
    })
  })

const main = async () => {
  if (args.includes('--status')) {
    const pending = uncovered(ROOT, snapshotChanges(ROOT))
    const last = readLedger(ROOT)?.last
    console.log(last ? `上次闸门：${last.green ? '绿' : '红'}  ${last.at}  ${last.scope}` : '还没有闸门记录')
    console.log(pending.length ? `未过闸门的改动（${pending.length}）：\n  ${pending.join('\n  ')}` : '没有未过闸门的改动')
    return
  }

  /* pre-push：要推的这份（工作区干净时的 HEAD）就是上次全量绿验过的，直接过 */
  if (full && args.includes('--if-needed')) {
    const tree = headTreeIfClean(ROOT) || worktreeTree(ROOT)
    if (tree && readLedger(ROOT)?.full?.tree === tree) {
      console.log('全量闸门已覆盖当前内容，跳过')
      return
    }
  }

  let release = () => {}
  if (process.env.NAI_GATE_LOCK_HELD !== '1') {
    release = await acquireGateLock(ROOT, { timeoutMs: 20 * 60_000, session: process.env.CLAUDE_SESSION_ID || '' })
    if (!release) {
      const h = gateLockHolder(ROOT)
      console.error(`另一个闸门还在跑（pid ${h?.pid ?? '?'}，${h?.at ?? '?'} 开始），等了 20 分钟仍未结束`)
      process.exit(2)
    }
    process.on('exit', release)
    process.env.NAI_GATE_LOCK_HELD = '1'
  }

  const snapshot = snapshotChanges(ROOT)
  const startTree = full ? worktreeTree(ROOT) : null
  let scope
  if (full) scope = { code: true, pages: 'all', why: ['--full'] }
  else if (onlyPages) scope = { code: true, pages: onlyPages, why: ['--pages'] }
  else {
    const pending = uncovered(ROOT, snapshot)
    if (!pending.length) {
      console.log('没有未过闸门的改动')
      return
    }
    scope = classify(pending, harness.gate)
  }

  const want = (s) => s.needs === 'always' || (s.needs === 'code' && scope.code) || (s.needs === 'ui' && scope.pages)
  const steps = STEPS.filter(want)
  const label = full
    ? '全量'
    : `${scope.code ? '代码' : '仅流程文件'}${scope.pages ? ` + ${scope.pages === 'all' ? '全部页面' : scope.pages.join(',')}` : ''}`
  console.log(`闸门开始（${label}${scope.pages === 'all' && scope.why.length && !full ? `；全部页面是因为改了 ${scope.why.join(', ')}` : ''}）`)
  console.log('─'.repeat(56))

  const ctx = { pages: scope.pages, shots, results: [] }
  const t0 = Date.now()
  const first = await Promise.all(steps.filter((s) => !s.after).map((s) => run(s, ctx)))
  let green = first.every(Boolean)
  if (green) for (const s of steps.filter((s) => s.after)) green = (await run(s, ctx)) && green

  console.log('─'.repeat(56))
  console.log(green ? '全部通过' : '闸门失败（上面每个 ✗ 都要修，修完再跑一次）')
  logEvent(ROOT, { t: 'gate', green, scope: label, full, iter: Boolean(onlyPages), ms: Date.now() - t0, steps: ctx.results })
  const stuck = green ? null : stuckStep(ROOT)
  if (stuck) {
    console.log(
      `\n「${stuck}」已经连续 3 次红在同一步。停止小改重试：\n` +
        `  1. 读完整报错，写下你认为的根因和依据；\n` +
        `  2. 用最便宜的办法验证这个根因（打印实测值 / 最小复现），验证不了就换假设；\n` +
        `  3. 两个假设都不成立 → 退回上一个绿的检查点提交，换方案，或向用户说明卡在哪。`,
    )
  }
  /* --pages 是迭代用的局部检查，不记账：它没覆盖这批改动可能影响的其他页面 */
  if (!onlyPages) recordGate(ROOT, { green, snapshot, full, startTree, scope: label })
  release()
  process.exit(green ? 0 : 1)
}

main()
