/**
 * 端到端测试：在临时 git 仓库里按「项目内安装」的布局摆好 hooks 与 scripts，
 * 用真实的 hook 输入驱动，验证会话隔离、内容哈希台账、审计收敛与范围判定。
 *
 *   node --test tests/
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileHash } from '../hooks/_shared.mjs'
import {
  classify,
  hashFile,
  logEvent,
  readEvents,
  recordGate,
  snapshotChanges,
  stuckStep,
  uncovered,
  worktreeTree,
} from '../scripts/lib/gate-state.mjs'
import { summarize } from '../scripts/retro.mjs'

const SKILL = path.resolve(import.meta.dirname, '..')
const git = (root, ...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8' })

function makeProject() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'htw-test-')))
  fs.cpSync(path.join(SKILL, 'hooks'), path.join(root, '.claude', 'hooks'), { recursive: true })
  fs.cpSync(path.join(SKILL, 'scripts'), path.join(root, 'scripts'), { recursive: true })
  fs.rmSync(path.join(root, 'scripts', 'inspect-system.mjs'))
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), text)
  }
  write('.gitignore', '.dev-state.d/\n')
  write('src/pages/Gallery.tsx', Array.from({ length: 40 }, (_, i) => `// line ${i}`).join('\n') + '\n')
  write('src/pages/Create.tsx', '// create\n')
  write('src/lib/util.ts', 'export const a = 1\n')
  write('README.md', '# demo\n')
  write(
    '.workrules/harness.json',
    JSON.stringify({
      $schema: 'how-to-work/harness@1',
      project: { name: 'demo', kind: ['static'] },
      commands: { gate: 'node scripts/gate.mjs' },
      services: [],
      tempPrefixes: [],
      detected: { at: new Date(Date.now() + 60_000).toISOString(), manifests: [] },
      todo: [],
    }),
  )
  git(root, 'init', '-q')
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A')
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init')
  return { root, write }
}

function hook(root, name, payload) {
  const r = spawnSync(process.execPath, [path.join(root, '.claude', 'hooks', name)], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout ? JSON.parse(r.stdout) : null
}

const edit = (p, sid, rel, text) => {
  p.write(rel, text)
  return hook(p.root, 'mark-dirty.mjs', {
    session_id: sid,
    hook_event_name: 'PostToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: path.join(p.root, rel) },
  })
}
const stop = (p, sid) => hook(p.root, 'stop-gate.mjs', { session_id: sid, hook_event_name: 'Stop' })
/** 相当于跑了一次覆盖当前全部改动的绿闸门 */
const greenGate = (p) => recordGate(p.root, { green: true, snapshot: snapshotChanges(p.root) })
const audit = (p, page) => hook(p.root, 'record-review.mjs', { last_assistant_message: `没有阻断项。\nAUDIT: ${page}` })
const bigChange = (tag) => Array.from({ length: 40 }, (_, i) => `// ${tag} ${i}`).join('\n') + '\n'
const tick = () => new Promise((r) => setTimeout(r, 15))

test('hook 与闸门库的内容哈希一致', () => {
  const p = makeProject()
  assert.equal(fileHash(p.root, 'src/lib/util.ts'), hashFile(p.root, 'src/lib/util.ts'))
  assert.equal(fileHash(p.root, 'nope.ts'), hashFile(p.root, 'nope.ts'))
})

test('只读会话直接放行，即使别的会话留着没过闸门的改动', () => {
  const p = makeProject()
  edit(p, 'writer', 'src/lib/util.ts', 'export const a = 2\n')
  assert.equal(stop(p, 'reader').decision, 'approve')
  assert.equal(stop(p, 'writer').decision, 'block')
})

test('写入会话：没过闸门拦，过了放行；第一次改动才提醒', () => {
  const p = makeProject()
  const first = edit(p, 's1', 'src/lib/util.ts', 'export const a = 2\n')
  assert.match(first.hookSpecificOutput.additionalContext, /src\/lib\/util\.ts/)
  assert.equal(edit(p, 's1', 'src/lib/util.ts', 'export const a = 3\n'), null)
  const blocked = stop(p, 's1')
  assert.equal(blocked.decision, 'block')
  assert.match(blocked.reason, /node scripts\/gate\.mjs/)
  greenGate(p)
  assert.equal(stop(p, 's1').decision, 'approve')
})

test('两个写入会话互不作废：A 过闸门后 B 再改别的文件，A 仍放行', () => {
  const p = makeProject()
  edit(p, 'A', 'src/lib/util.ts', 'export const a = 2\n')
  greenGate(p)
  edit(p, 'B', 'src/pages/Create.tsx', '// b\n')
  assert.equal(stop(p, 'A').decision, 'approve')
  assert.equal(stop(p, 'B').decision, 'block')
})

test('文件被别的会话接着改了，就归那个会话管', () => {
  const p = makeProject()
  edit(p, 'A', 'src/lib/util.ts', 'export const a = 2\n')
  edit(p, 'B', 'src/lib/util.ts', 'export const a = 99\n')
  assert.equal(stop(p, 'A').decision, 'approve')
  assert.equal(stop(p, 'B').decision, 'block')
})

test('改坏再改回（变异验证）不让闸门失效', () => {
  const p = makeProject()
  edit(p, 's1', 'src/lib/util.ts', 'export const a = 2\n')
  greenGate(p)
  edit(p, 's1', 'src/lib/util.ts', 'export const a = BROKEN\n')
  assert.equal(stop(p, 's1').decision, 'block')
  edit(p, 's1', 'src/lib/util.ts', 'export const a = 2\n')
  assert.equal(stop(p, 's1').decision, 'approve')
})

test('Bash 改的源码归到跑它的会话，前后快照之外的改动不算', () => {
  const p = makeProject()
  p.write('src/pages/Create.tsx', '// someone else\n')
  const bash = (event) => hook(p.root, 'mark-dirty.mjs', { session_id: 's1', hook_event_name: event, tool_name: 'Bash' })
  bash('PreToolUse')
  p.write('src/lib/util.ts', 'export const a = 7\n')
  bash('PostToolUse')
  const r = stop(p, 's1')
  assert.equal(r.decision, 'block')
  assert.match(r.reason, /util\.ts/)
  assert.doesNotMatch(r.reason, /Create\.tsx/)
})

test('审计收敛：大改要一轮，审后再改要复审一次，两轮后不再要求', async () => {
  const p = makeProject()
  edit(p, 's1', 'src/pages/Gallery.tsx', bigChange('v1'))
  greenGate(p)
  let r = stop(p, 's1')
  assert.equal(r.decision, 'block')
  assert.match(r.reason, /还没有独立审计：Gallery/)

  await tick()
  audit(p, 'Gallery')
  assert.equal(stop(p, 's1').decision, 'approve')

  await tick()
  edit(p, 's1', 'src/pages/Gallery.tsx', bigChange('v2'))
  greenGate(p)
  r = stop(p, 's1')
  assert.equal(r.decision, 'block')
  assert.match(r.reason, /复审一次/)

  await tick()
  audit(p, 'Gallery')
  await tick()
  edit(p, 's1', 'src/pages/Gallery.tsx', bigChange('v3'))
  greenGate(p)
  assert.equal(stop(p, 's1').decision, 'approve')
})

test('审计标记结尾的英文句号不能写出带点的审计文件名', () => {
  const p = makeProject()
  hook(p.root, 'record-review.mjs', { last_assistant_message: '没有阻断项。\nAUDIT: Gallery.' })
  const dir = path.join(p.root, '.dev-state.d', 'audits')
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('Gallery')), ['Gallery.log'])
})

test('界面小改免审，只要过闸门', () => {
  const p = makeProject()
  const text = fs.readFileSync(path.join(p.root, 'src/pages/Gallery.tsx'), 'utf8').replace('// line 3', '// tweaked')
  edit(p, 's1', 'src/pages/Gallery.tsx', text)
  greenGate(p)
  assert.equal(stop(p, 's1').decision, 'approve')
})

test('连续拦 3 次后放行', () => {
  const p = makeProject()
  edit(p, 's1', 'src/lib/util.ts', 'export const a = 2\n')
  const again = () => hook(p.root, 'stop-gate.mjs', { session_id: 's1', stop_hook_active: true })
  assert.deepEqual([again(), again(), again(), again()].map((r) => r.decision), ['block', 'block', 'block', 'approve'])
})

test('范围判定：文档/工具不跑页面，单页只跑该页，其余全部页面', () => {
  assert.deepEqual(classify(['README.md', 'docs/a.md']), { code: false, pages: null, why: [] })
  assert.equal(classify(['scripts/clean-temp.mjs']).code, false)
  assert.deepEqual(classify(['src/pages/Gallery.tsx']).pages, ['Gallery'])
  assert.deepEqual(classify(['src/pages/settings/index.tsx']).pages, ['settings'])
  assert.equal(classify(['src/pages/Gallery.tsx', 'src/components/Button.tsx']).pages, 'all')
  assert.equal(classify(['src/styles/tokens.css']).pages, 'all')
  assert.equal(classify(['scripts/audit-rules.js']).pages, 'all')
  assert.equal(classify(['package.json']).pages, 'all')
})

test('闸门记账：开始后才改的文件不算过；全量树等于提交后的 HEAD 树', () => {
  const p = makeProject()
  p.write('src/lib/util.ts', 'export const a = 2\n')
  const snapshot = snapshotChanges(p.root)
  const startTree = worktreeTree(p.root)
  p.write('src/pages/Create.tsx', '// changed mid-gate\n')
  recordGate(p.root, { green: true, snapshot, full: true, startTree })
  assert.deepEqual(uncovered(p.root, snapshotChanges(p.root)), ['src/pages/Create.tsx'])

  const tree = worktreeTree(p.root)
  recordGate(p.root, { green: true, snapshot: snapshotChanges(p.root), full: true, startTree: tree })
  git(p.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A')
  git(p.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x')
  assert.equal(git(p.root, 'rev-parse', 'HEAD^{tree}').trim(), tree)
})

test('闸门脚本：按范围跑、记账、无改动时直接通过', () => {
  const p = makeProject()
  const gatePath = path.join(p.root, 'scripts', 'gate.mjs')
  p.write('scripts/static-fixture.mjs', 'console.log("static ran")\n')
  p.write('scripts/layout-fixture.mjs', 'console.log("layout " + process.argv[2])\n')
  /* 把模板里的项目命令换成能在空项目里跑的占位步骤，保留 needs / after 结构 */
  const src = fs.readFileSync(gatePath, 'utf8')
  const a = src.indexOf('const STEPS = [')
  const b = src.indexOf('\n]\n', a) + 3
  const steps = `const STEPS = [
  { label: 'harness', needs: 'always', cmd: 'node', argv: ['scripts/harness.mjs', '--check'] },
  { label: 'static', needs: 'code', cmd: 'node', argv: ['scripts/static-fixture.mjs'] },
  { label: 'layout', needs: 'ui', after: true, cmd: 'node', argv: ({ pages }) => ['scripts/layout-fixture.mjs', String(pages)] },
]
`
  fs.writeFileSync(gatePath, src.slice(0, a) + steps + src.slice(b))
  git(p.root, 'add', '--', 'scripts/static-fixture.mjs', 'scripts/layout-fixture.mjs')
  git(p.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'gate')
  const gate = (...argv) =>
    spawnSync(process.execPath, [gatePath, ...argv], { encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: p.root } })

  assert.match(gate().stdout, /没有未过闸门的改动/)

  edit(p, 's1', 'README.md', '# changed\n')
  p.write('scripts/clean-temp.mjs', '// tool\n')
  let r = gate()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /✓ harness/)
  assert.doesNotMatch(r.stdout, /static|layout/)

  edit(p, 's1', 'src/pages/Gallery.tsx', bigChange('v1'))
  r = gate()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /✓ static/)
  assert.match(r.stdout, /代码 \+ Gallery/)
  assert.match(stop(p, 's1').reason, /还没有独立审计/)
  assert.doesNotMatch(stop(p, 's1').reason, /没过闸门/)

  r = gate('--full')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(gate('--full', '--if-needed').stdout, /跳过/)
})

/* ------------------------------------------------------------ 事件、复盘、测试要求、任务进度 */

const setHarness = (p, patch) => {
  const file = path.join(p.root, '.workrules', 'harness.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }))
}
const logic = (tag) => Array.from({ length: 30 }, (_, i) => `export const ${tag}${i} = ${i}`).join('\n') + '\n'

test('逻辑改动要有测试：有测试命令时，改了逻辑没动测试就拦；补了测试放行', () => {
  const p = makeProject()
  setHarness(p, { commands: { gate: 'node scripts/gate.mjs', test: 'node --test' } })
  edit(p, 's1', 'src/lib/util.ts', logic('a'))
  greenGate(p)
  const r = stop(p, 's1')
  assert.equal(r.decision, 'block')
  assert.match(r.reason, /没有新增或修改任何测试/)

  edit(p, 's1', 'src/lib/util.test.ts', '// covers util\n')
  greenGate(p)
  assert.equal(stop(p, 's1').decision, 'approve')
})

test('逻辑改动要有测试：小改、没有测试命令、或显式关闭时不拦', () => {
  const p = makeProject()
  edit(p, 's1', 'src/lib/util.ts', logic('a'))
  greenGate(p)
  assert.equal(stop(p, 's1').decision, 'approve', '没有 commands.test 时不拦')

  setHarness(p, { commands: { gate: 'node scripts/gate.mjs', test: 'node --test' }, verify: { testWithLogic: false } })
  assert.equal(stop(p, 's1').decision, 'approve', '显式关闭时不拦')

  const q = makeProject()
  setHarness(q, { commands: { gate: 'node scripts/gate.mjs', test: 'node --test' } })
  edit(q, 's1', 'src/lib/util.ts', 'export const a = 2\n')
  greenGate(q)
  assert.equal(stop(q, 's1').decision, 'approve', '小改不拦')
})

test('事件日志与复盘：拦截原因、审计轮数、步骤耗时都能汇总', async () => {
  const p = makeProject()
  setHarness(p, {skill:{version:fs.readFileSync(path.join(SKILL,'VERSION'),'utf8').trim()}})
  greenGate(p)
  edit(p, 's1', 'src/pages/Gallery.tsx', bigChange('v1'))
  stop(p, 's1')
  greenGate(p)
  stop(p, 's1')
  await tick()
  audit(p, 'Gallery')
  stop(p, 's1')
  logEvent(p.root, { t: 'gate', green: false, ms: 4000, steps: [{ label: '构建', ok: false, ms: 3000 }, { label: '类型检查', ok: true, ms: 1000 }] })
  logEvent(p.root, { t: 'rule', id: 'narrow-control', hits: 0 })
  logEvent(p.root, { t: 'rule', id: 'low-contrast', hits: 3 })

  const r = summarize(readEvents(p.root))
  const row = id => r.observations.rows.find(x => x.rule === id)
  assert.equal(row('stop.gate').hit, 1)
  assert.equal(row('stop.gate').pass, 2)
  assert.equal(row('stop.audit').hit, 2)
  assert.equal(row('stop.test').skip, 3)
  assert.equal(row('step.构建').hit, 1)
  assert.equal(r.observations.pending.length, 4)
  const chains = r.observations.effects.chains
  assert.equal(chains.find(x => x.rule === 'stop.gate').status, 'coverage-restored')
  assert.deepEqual(chains.filter(x => x.rule === 'stop.audit').map(x=>x.status), ['retry','rechecked'])
  assert.equal(r.stops.block, 2)
  assert.equal(r.stops.approve, 1)
  assert.deepEqual(r.stops.why, { gate: 1, audit: 2 })
  assert.equal(r.audits.rounds, 1)
  assert.equal(r.gates.red, 1)
  assert.deepEqual(r.gates.steps['构建'], { runs: 1, fails: 1, avgSec: 3 })
  assert.deepEqual(r.rules.neverHit, ['narrow-control'])
})

test('卡死检测：连续 3 次红在同一步才报，中间绿过就不算', () => {
  const p = makeProject()
  const red = (label) => logEvent(p.root, { t: 'gate', green: false, steps: [{ label, ok: false }, { label: '其他', ok: true }] })
  red('构建')
  red('构建')
  assert.equal(stuckStep(p.root), null)
  red('构建')
  assert.equal(stuckStep(p.root), '构建')
  red('类型检查')
  assert.equal(stuckStep(p.root), null)
  logEvent(p.root, { t: 'gate', green: true, steps: [] })
  red('构建')
  red('构建')
  assert.equal(stuckStep(p.root), null)
})

test('开工注入未完成任务：给出进度与下一步；全部勾完就不提', () => {
  const p = makeProject()
  /* 夹具项目没有 skill 锁，开工总会带一条版本提示；这里只看任务那一段 */
  const start = () =>
    hook(p.root, 'session-check.mjs', { session_id: 's1', hook_event_name: 'SessionStart', source: 'compact' })?.hookSpecificOutput
      .additionalContext || ''
  assert.doesNotMatch(start(), /没做完的任务/)

  p.write('.dev-state.d/tasks/gallery-filter.md', '# 图库筛选改成多选\n\n验收：选两个标签时结果数 = 交集\n\n- [x] 改数据结构\n- [ ] 改渲染\n- [ ] 加场景断言\n')
  const text = start()
  assert.match(text, /图库筛选改成多选（1\/3）下一步：改渲染/)
  assert.match(text, /gallery-filter\.md/)

  p.write('.dev-state.d/tasks/gallery-filter.md', '# 图库筛选改成多选\n- [x] 改数据结构\n- [x] 改渲染\n')
  assert.doesNotMatch(start(), /没做完的任务/)
})
