#!/usr/bin/env node
/**
 * Stop hook：拦住「本会话改完没验证就想收工」。
 *
 * 只为**本会话的写入**负责（mark-dirty 记下的文件，且当前内容仍是本会话写下的那版）：
 *   - 本会话没有写入 → 直接放行，不起任何子进程（只读任务、调研、问答）。
 *   - 文件后来被别的会话改了 → 归它管，本会话不拦。
 *
 * 写入会话四道检查，任一成立就 block：
 *   1. 有文件没过闸门：闸门台账里没有「这份内容」的通过记录
 *      （台账按内容哈希记，改坏再改回、别的会话替你跑过，都算过）
 *   2. 界面文件缺独立审计（按档位，见下）
 *   3. 改了逻辑代码却没动任何测试（仅当项目有测试命令；见下）
 *   4. 机器资源有遗留（项目提供 inspect-system 则看全景，否则扫登记前缀里超过 1 小时的目录）
 *   5. harness 契约未适配（校验交给项目里的 scripts/harness.mjs，hook 只读结果）
 *
 * 审计档位（由脚本判，不靠模型自觉，也不会无限循环）：
 *   - 小改（已跟踪文件、相对 HEAD 增删 ≤ audit.trivialLines 行，默认 8）→ 免审，闸门兜底
 *   - 其余 → 本会话第一次改它之后至少一轮
 *   - 审计之后又改了（修审计发现）→ 复审一次；达到 audit.maxRounds（默认 2）后不再要求
 *
 * 逻辑改动要有测试：项目的 harness 契约里有 commands.test、本会话改了非界面的逻辑文件
 * 且改动不小（增删 > verify.logicLines 行，默认 20），而本会话一个测试文件都没碰 → 拦。
 * 审计只对界面生效，逻辑改动靠这条兜底。项目可设 verify.testWithLogic: false 关掉。
 *
 * 每次判定追加一条事件到 .dev-state.d/events.jsonl，供 scripts/retro.mjs 复盘。
 *
 * 防死循环：最多拦 3 次，之后放行并在 reason 里写明未清项。
 */
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  findProjectRoot,
  enabled,
  readState,
  readLedger,
  readHarness,
  readPayload,
  emit,
  isUiFile,
  isLogicFile,
  isTestFile,
  appendEvent,
  pageOf,
  sessionId,
  readWrites,
  readSessionMeta,
  writeSessionMeta,
  readAudits,
  fileHash,
  DELETED,
} from './_shared.mjs'

const MAX_BLOCKS = 3
const TEMP_MAX_AGE_MS = 60 * 60 * 1000
const TEMP_IDLE_MS = 15 * 60 * 1000

/** 临时目录前缀：契约是权威，`.dev-state.json` 作为旧项目回退（与 harness.mjs 同序） */
function tempPrefixes(root, state) {
  const fromState = Array.isArray(state.tempPrefixes) ? state.tempPrefixes.filter(Boolean) : []
  let fromHarness = []
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, '.workrules', 'harness.json'), 'utf8'))
    if (Array.isArray(cfg.tempPrefixes)) fromHarness = cfg.tempPrefixes.filter(Boolean)
  } catch {
    /* 没有契约就用状态文件 */
  }
  return [...new Set([...fromHarness, ...fromState])]
}

/** 通用兜底：只认项目登记的前缀，且只报超过 1 小时的（避免误报正在跑的审计） */
function tempLeftovers(root, state) {
  const prefixes = tempPrefixes(root, state)
  if (!prefixes.length) return []
  const tmp = os.tmpdir()
  const now = Date.now()
  const cutoff = now - TEMP_MAX_AGE_MS
  const out = []
  try {
    for (const name of fs.readdirSync(tmp)) {
      if (!prefixes.some((p) => name.startsWith(p))) continue
      const full = path.join(tmp, name)
      try {
        const st = fs.statSync(full)
        /* 按创建时间判年龄；mtime 会被活着的浏览器持续刷新，不能单独当依据 */
        const born = st.birthtimeMs || st.ctimeMs || st.mtimeMs
        if (st.isDirectory() && born < cutoff && now - st.mtimeMs > TEMP_IDLE_MS) out.push(full)
      } catch {
        /* 正在被别的进程使用就跳过 */
      }
    }
  } catch {
    /* tmp 读不了就不拦 */
  }
  return out
}

/**
 * 机器资源检查。
 * 项目若提供 scripts/inspect-system.mjs（--json 输出 {problems}），用它的全景检查
 * （进程/端口/临时目录/大文件/磁盘/构建时效）；没有或它自己坏了，退回通用 tempPrefixes 扫描。
 * 这样 hook 本身不绑定任何具体项目。
 */
function systemProblems(root, state, checks) {
  const script = path.join(root, 'scripts', 'inspect-system.mjs')
  if (fs.existsSync(script)) {
    try {
      const out = execFileSync(process.execPath, [script, '--json'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      })
      const parsed = JSON.parse(out)
      if (Array.isArray(parsed.problems)) return parsed.problems.map((p) => `  · ${p}`)
    } catch {
      /* 检查脚本自身出错 → 退回通用扫描，不能因此卡死收工 */
    }
  }
  checks.system = fs.existsSync(script) ? 'error' : 'skip'
  return tempLeftovers(root, state).map((d) => `  · ${path.basename(d)}（超过 1 小时且 15 分钟无写入）`)
}

/**
 * harness 契约检查。
 * 项目接入后必须有 .workrules/harness.json，且不缺、不过期、没有 todo。
 * 校验逻辑只有一份（scripts/harness.mjs），hook 不重复实现。
 */
function harnessProblems(root, checks) {
  const script = path.join(root, 'scripts', 'harness.mjs')
  if (!fs.existsSync(script)) {
    return ['项目已接入但缺少 scripts/harness.mjs —— 从 skill 复制，再跑 node scripts/harness.mjs --init']
  }
  const r = spawnSync(process.execPath, [script, '--check', '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  try {
    const parsed = JSON.parse(r.stdout)
    if (parsed.ok) return []
    if (typeof parsed.ok !== 'boolean') checks.harness = 'error'
    return Array.isArray(parsed.problems) && parsed.problems.length ? parsed.problems : ['harness 检查未通过（没有返回原因）']
  } catch {
    checks.harness = 'error'
    const firstErr = String(r.stderr || '').trim().split('\n')[0] || '无输出'
    return [`harness 检查脚本执行失败（exit ${r.status}）：${firstErr}`]
  }
}

/** 小改：已跟踪文件，相对 HEAD 的增删行数不超过阈值。新文件、二进制一律不算小改。 */
function isTrivial(root, file, limit) {
  try {
    const out = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--numstat', 'HEAD', '--', file], {
      cwd: root,
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    }).trim()
    if (!out) return false
    const [add, del] = out.split('\t').map(Number)
    return Number.isFinite(add) && Number.isFinite(del) && add + del <= limit
  } catch {
    return false
  }
}

const main = async () => {
  const root = findProjectRoot()
  if (!enabled(root)) return

  const payload = await readPayload()
  const sid = sessionId(payload)

  /* 本会话写过、且当前内容仍是本会话写下那版的文件。
     内容变了说明之后有别的会话改过它 —— 归那个会话管。 */
  const mine = Object.entries(readWrites(root, sid)).filter(([f, w]) => fileHash(root, f) === w.hash)
  if (!mine.length) {
    emit({ decision: 'approve', reason: '本会话没有待验证的写入，跳过闸门 / 审计检查。' })
    return
  }

  /* 第 1 条：闸门。台账存在就只认台账；不存在说明项目闸门还没迁移，退回旧判据
     （gateGreen 且文件不晚于上次全量闸门）。 */
  const ledger = readLedger(root)
  const legacy = ledger ? null : readState(root)
  const legacyAt = Date.parse(legacy?.lastFullGate || legacy?.lastGate || '')
  const gated = (f, hash) => {
    if (ledger) return ledger.covered?.[f] === hash
    if (legacy?.gateGreen !== true || !Number.isFinite(legacyAt)) return false
    try {
      return fs.statSync(path.join(root, f)).mtimeMs <= legacyAt
    } catch {
      return true
    }
  }
  const ungated = mine.filter(([f, w]) => !gated(f, w.hash)).map(([f]) => f)

  /* 第 2 条：审计档位。 */
  const cfg = (readHarness(root) || {}).audit || {}
  const trivialLines = Number.isFinite(cfg.trivialLines) ? cfg.trivialLines : 8
  const maxRounds = Number.isFinite(cfg.maxRounds) ? cfg.maxRounds : 2
  const checks = { gate: 'pass', audit: 'skip', reaudit: 'skip', test: 'skip', system: 'pass', harness: 'pass' }
  const first = new Set()
  const again = new Set()
  for (const [f, w] of mine) {
    if (w.hash === DELETED || !isUiFile(f) || isTrivial(root, f, trivialLines)) continue
    checks.audit = 'pass'
    const page = pageOf(f)
    const since = Date.parse(w.firstAt || '') || 0
    const rounds = readAudits(root, page).filter((t) => t >= since)
    if (!rounds.length) {
      first.add(page)
      continue
    }
    if (rounds.length >= maxRounds) continue
    checks.reaudit = 'pass'
    let mtime = 0
    try {
      mtime = fs.statSync(path.join(root, f)).mtimeMs
    } catch { checks.reaudit = 'error' }
    if (mtime > rounds[rounds.length - 1]) again.add(page)
  }

  /* 第 3 条：逻辑改动要有测试。 */
  const harnessCfg = readHarness(root) || {}
  const verify = harnessCfg.verify || {}
  const logicLines = Number.isFinite(verify.logicLines) ? verify.logicLines : 20
  let untested = []
  if (harnessCfg.commands?.test && verify.testWithLogic !== false && !mine.some(([f]) => isTestFile(f))) {
    checks.test = 'pass'
    untested = mine
      .filter(([f, w]) => w.hash !== DELETED && isLogicFile(f) && !isTrivial(root, f, logicLines))
      .map(([f]) => f)
  }

  const problems = []
  const codes = []
  if (ungated.length) codes.push('gate')
  if (first.size) codes.push('audit')
  if (again.size) codes.push('reaudit')
  if (untested.length) codes.push('test')
  if (ungated.length) {
    problems.push(
      `本会话有 ${ungated.length} 个文件没过闸门：${ungated.slice(0, 6).join(', ')}${ungated.length > 6 ? ' …' : ''}\n` +
        `跑：node scripts/gate.mjs\n` +
        `它只跑这些改动需要的步骤、默认不截图；不用加 --full（全量在 git push 前自动跑）。`,
    )
  }
  if (first.size) {
    problems.push(
      `这些页面改过但还没有独立审计：${[...first].join(', ')}\n` +
        `派一个子 agent 审一轮（prompt 自包含，模板见 references/audit-subagent.md），` +
        `要求它在结论最后一行写：AUDIT: <页面名>\n` +
        `只有 P0/P1 需要修；P2 记进 .workrules/backlog.md，不修也不重审。`,
    )
  }
  if (again.size) {
    problems.push(
      `这些页面在审计之后又改过，需要复审一次（这是最后一轮）：${[...again].join(', ')}\n` +
        `复审只给子 agent「上一轮的发现 + 修复 diff」，让它逐条核对原问题是否消失，不要重新全审。\n` +
        `同样以 AUDIT: <页面名> 结尾。复审仍有 P0/P1 就停下来向用户说明，不再循环。`,
    )
  }
  if (untested.length) {
    problems.push(
      `改了逻辑代码但本会话没有新增或修改任何测试：${untested.slice(0, 6).join(', ')}${untested.length > 6 ? ' …' : ''}\n` +
        `补一条针对这次改动的用例（修 bug 就写一条修之前会失败的），然后再跑 node scripts/gate.mjs。\n` +
        `确实测不了（纯重命名、外部依赖）：在汇报里写明原因；这条最多拦 ${MAX_BLOCKS} 次。`,
    )
  }
  /* 第 4 条：机器资源。 */
  const sys = systemProblems(root, readState(root) || {}, checks)
  if (checks.system !== 'pass') checks.temp = sys.length ? 'hit' : 'pass'
  if (sys.length) codes.push('system')
  if (sys.length) {
    problems.push(
      `机器资源/产物状态有 ${sys.length} 个问题：\n` +
        sys.join('\n') +
        `\n先跑：node scripts/inspect-system.mjs 看全景（项目若提供）\n` +
        `清理：node scripts/clean-temp.mjs（项目若提供）；查是哪个脚本漏了清理——应该用 scripts/lib/temp-guard.mjs 注册清理。`,
    )
  }
  /* 第 5 条：harness 契约。栈变了、契约过期了，后续所有检查都可能测错对象。 */
  const harness = harnessProblems(root, checks)
  if (harness.length) codes.push('harness')
  if (harness.length) {
    problems.push(
      `harness 契约未适配（${harness.length} 项）：\n` +
        harness.map((p) => `  · ${p}`).join('\n') +
        `\n先跑：node scripts/harness.mjs --init，把 todo 清空后再 node scripts/harness.mjs --check。`,
    )
  }

  for (const code of codes) if (checks[code] === 'pass') checks[code] = 'hit'
  const version = harnessCfg.skill?.version
  const release = typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : 'unknown'
  const observation = process.env.HTW_OBSERVE === '0' ? {} : { run: randomUUID(), schema: 1, release, checks }
  if (observation.run && sid !== 'default') {
    const tag = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 20)
    const files = mine.map(([f,w]) => [f,w.hash]).sort(([a],[b]) => a.localeCompare(b))
    observation.session = tag(sid)
    observation.context = tag([harnessCfg, files.map(([f]) => f)])
    if (ledger) observation.input = tag(files)
  }
  const meta = readSessionMeta(root, sid)
  if (!problems.length) {
    if (meta.stopBlockCount) writeSessionMeta(root, sid, { ...meta, stopBlockCount: 0 })
    appendEvent(root, { t: 'stop', sid, ...observation, decision: 'approve', files: mine.length })
    emit({ decision: 'approve', reason: '本会话的写入都过了闸门 / 审计到位 / 机器资源干净 / harness 已适配' })
    return
  }

  const count = (Number(meta.stopBlockCount) || 0) + 1
  writeSessionMeta(root, sid, { ...meta, stopBlockCount: count })

  if (payload.stop_hook_active && count > MAX_BLOCKS) {
    appendEvent(root, { t: 'stop', sid, ...observation, decision: 'release', why: codes, files: mine.length })
    emit({
      decision: 'approve',
      reason:
        `已连续拦截 ${MAX_BLOCKS} 次仍未清理，本次放行（记录保留，下次收工继续拦）。\n` +
        problems.map((p) => p.split('\n')[0]).join('\n'),
    })
    return
  }

  appendEvent(root, { t: 'stop', sid, ...observation, decision: 'block', why: codes, files: mine.length })
  emit({ decision: 'block', reason: problems.join('\n\n') })
}

main().catch(() => process.exit(0))
