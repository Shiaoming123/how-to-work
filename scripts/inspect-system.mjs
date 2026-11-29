#!/usr/bin/env node
/**
 * 系统全景：一次看清"这次开发到底占了机器什么"。
 *
 * 为什么需要它：临时文件堆积到 229 GB 那次，问题不是"忘了删"，是
 * **根本没有地方能看到累积**。清理机制只解决"该删的删掉"，
 * 这个脚本解决"现状可知"——两者缺一不可。
 *
 * 检查 7 类（先跑栈自适应探针，再跑通用项）：
 *   1. 进程   本次开发起过的 node / 浏览器（含孤儿）
 *   2. 端口   谁在监听，是不是我们的（保留端口来自 .workrules/harness.json）
 *   3. 临时目录  数量与体量（前缀来自 harness 契约，旧项目回退 .dev-state.json）
 *   4. 大文件  仓库内 >50MB 的（多为误提交的产物）
 *   5. 磁盘   剩余空间
 *   6. 状态文件 .dev-state.json 与实际是否一致
 *   7. 后台服务  产品该跑的 vs 该停的
 *
 * 栈专属检查（node_modules / target / .gradle / 悬空镜像等）由 lib/stack-probes.mjs
 * 按识别到的栈自动接入 —— 换技术栈不需要改这个文件。
 *
 *   node scripts/inspect-system.mjs         人类可读
 *   node scripts/inspect-system.mjs --json  机器可读（供 hook 用）
 *   node scripts/inspect-system.mjs --strict 有问题就退出码 1
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { detectStacks, runStackProbes, runDockerProbe } from './lib/stack-probes.mjs'
import { getTempPrefixes, readHarness } from './harness.mjs'

const ROOT = process.cwd()
const JSON_OUT = process.argv.includes('--json')
const STRICT = process.argv.includes('--strict')
const MB = 1024 * 1024
const GB = 1024 * MB

const report = { stacks: [], stackFindings: [], processes: [], ports: [], tempDirs: [], bigFiles: [], disk: null, state: null, services: [] }
const problems = []

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true })
  } catch {
    return ''
  }
}

const dirSize = (dir) => {
  let sum = 0
  const walk = (d, depth) => {
    if (depth > 4) return
    let ents
    try {
      ents = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const p = path.join(d, e.name)
      try {
        if (e.isDirectory()) walk(p, depth + 1)
        else if (e.isFile()) sum += fs.statSync(p).size
      } catch {}
    }
  }
  walk(dir, 0)
  return sum
}

/* 临时目录前缀：harness 契约是权威，旧项目回退 .dev-state.json；Playwright 的两种总是查 */
const PREFIXES = getTempPrefixes(ROOT)

/* 认领本项目的进程：命令行里带仓库根路径或任一临时目录前缀（不按进程名瞎猜） */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const OWN_RE = [...new Set([ROOT, ...PREFIXES].filter(Boolean))].map(escapeRe).join('|')
const OWN_TEST = new RegExp(OWN_RE, 'i')

/* --------------------------------------------------------- 0. 栈自适应探针 */
/* 先认项目类型，再跑该类型特有的检查。
   Node 的问题在 node_modules、Rust 在 target、Docker 在悬空镜像 —— 
   写死一套，换个项目就全失效。 */
const detected = detectStacks(ROOT)
report.stacks = detected.labels
const stackRun = runStackProbes(ROOT)
report.stackFindings = Object.entries(stackRun.byStack)
problems.push(...stackRun.problems)
/* 容器栈的运行时探针（悬空镜像 / 已退出容器）；没装 docker 会静默跳过 */
if (detected.stacks.some((s) => s.id === 'docker')) problems.push(...runDockerProbe().problems)

/* ---------------------------------------------------------------- 1. 进程 */
const ourProcesses = () => {
  if (process.platform === 'win32') {
    const out = run('powershell', [
      '-NoProfile',
      '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${OWN_RE.replace(/'/g, "''")}' } | Select-Object ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ConvertTo-Json -Compress`,
    ])
    try {
      const arr = JSON.parse(out || '[]')
      return Array.isArray(arr) ? arr : [arr]
    } catch {
      return []
    }
  }
  const out = run('ps', ['-eo', 'pid,ppid,etime,rss,args'])
  return out
    .split('\n')
    .filter((l) => OWN_TEST.test(l) && !l.includes('inspect-system'))
    .map((l) => {
      const [pid, ppid, etime, rss, ...rest] = l.trim().split(/\s+/)
      return { ProcessId: Number(pid), ParentProcessId: Number(ppid), Elapsed: etime, RSSKB: Number(rss), CommandLine: rest.join(' ') }
    })
}

const procs = ourProcesses()
const procCmd = new Map()
for (const p of procs) {
  const cmd = String(p.CommandLine || '')
  procCmd.set(Number(p.ProcessId), cmd)
  const isBrowser = /chrome|msedge/i.test(p.Name || cmd)
  const isOurs = OWN_TEST.test(cmd)
  report.processes.push({
    pid: p.ProcessId,
    ppid: p.ParentProcessId,
    name: p.Name || (cmd.split(' ')[0] && path.basename(cmd.split(' ')[0])) || '?',
    kind: isBrowser ? 'browser' : 'node',
    elapsed: p.Elapsed ?? null,
    ours: isOurs,
  })
}
const orphanish = report.processes.filter((p) => p.kind === 'browser')

/* ---------------------------------------------------------------- 2. 端口 */
const listening = () => {
  if (process.platform === 'win32') {
    /* netstat 与 Get-NetTCPConnection 数据等价，但实测快约 40 倍（30ms vs 1.2s） */
    const rows = []
    const seen = new Set()
    for (const line of run('netstat', ['-ano']).split(/\r?\n/)) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i)
      if (!m) continue
      const key = `${m[1]}:${m[2]}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ port: Number(m[1]), pid: Number(m[2]) })
    }
    return rows
  }
  return run('ss', ['-ltnp'])
    .split('\n')
    .slice(1)
    .map((l) => {
      const m = l.match(/:(\d+)\s.*pid=(\d+)/)
      return m ? { port: Number(m[1]), pid: Number(m[2]) } : null
    })
    .filter(Boolean)
}

/* 产品常驻端口由项目在 harness 契约的 services 里声明，不写死任何项目的端口 */
const OUR_PORTS = Object.fromEntries(
  (readHarness(ROOT)?.services || [])
    .filter((s) => Number(s.port))
    .map((s) => [
      Number(s.port),
      { label: `${s.name || '常驻服务'}${s.keep ? '（产品组件，应常驻）' : ''}`, keep: Boolean(s.keep) },
    ]),
)
const cdpPorts = []
for (const l of listening()) {
  const known = OUR_PORTS[l.port]
  const cmd = procCmd.get(l.pid) || ''
  /* 按进程命令行里的 --remote-debugging-port 认 CDP，不写死端口段：
     9300-9400 里可能坐着 Elasticsearch 之类与浏览器无关的服务。 */
  const isCdp = /--remote-debugging-port(?:=|\s)/.test(cmd)
  if (!known && !isCdp) continue
  report.ports.push({ port: l.port, pid: l.pid, note: known ? known.label : 'CDP 调试端口' })
  if (isCdp) cdpPorts.push(l.port)
}

/* ------------------------------------------------------------ 3. 临时目录 */
const RECENT_MS = 60 * 60 * 1000
/* 浏览器存活时会周期性写 profile（实测约 8.5 分钟一次）；mtime 新也算“在用” */
const IDLE_MS = 15 * 60 * 1000
const tmp = os.tmpdir()
try {
  for (const name of fs.readdirSync(tmp)) {
    if (!PREFIXES.some((p) => name.startsWith(p))) continue
    const full = path.join(tmp, name)
    let st
    try {
      st = fs.statSync(full)
    } catch {
      continue
    }
    if (!st.isDirectory()) continue
    const born = st.birthtimeMs || st.ctimeMs || st.mtimeMs
    const age = Date.now() - born
    const idle = Date.now() - st.mtimeMs
    report.tempDirs.push({
      name,
      bytes: dirSize(full),
      mtime: st.mtime.toISOString(),
      created: new Date(born).toISOString(),
      /* 创建不到 1 小时，或 15 分钟内有写入：仍活着的浏览器会周期性刷新 profile，
         只看创建时间会把长跑审计误报成残留，只看 mtime 又会永远跳过孤儿目录。 */
      active: age < RECENT_MS || idle < IDLE_MS,
    })
  }
} catch {}
const tempBytes = report.tempDirs.reduce((a, d) => a + d.bytes, 0)
const staleTemp = report.tempDirs.filter((d) => !d.active)
if (staleTemp.length) {
  const staleBytes = staleTemp.reduce((a, d) => a + d.bytes, 0)
  problems.push(`临时目录残留 ${staleTemp.length} 个（超过 1 小时）、共 ${(staleBytes / MB).toFixed(0)} MB`)
}

/* 有 1 小时内的临时目录 = 审计很可能正在跑；此时浏览器进程与 CDP 端口属于「在用」，不算问题 */
const auditActive = report.tempDirs.some((d) => d.active)
if (orphanish.length && !auditActive) problems.push(`${orphanish.length} 个浏览器进程仍在跑（审计应该跑完就退）`)
if (cdpPorts.length && !auditActive) problems.push(`CDP 端口 ${cdpPorts.join(', ')} 仍在监听（审计进程没退干净）`)

/* --------------------------------------------------------------- 4. 大文件 */
const BIG = 50 * MB
const walkRepo = (dir, depth = 0, acc = []) => {
  if (depth > 4) return acc
  let ents
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of ents) {
    if (['node_modules', '.git', 'dist', '.cache', 'Temp'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    try {
      if (e.isDirectory()) walkRepo(p, depth + 1, acc)
      else {
        const s = fs.statSync(p).size
        if (s > BIG) acc.push({ path: path.relative(ROOT, p).replace(/\\/g, '/'), bytes: s })
      }
    } catch {}
  }
  return acc
}
report.bigFiles = walkRepo(ROOT)
if (report.bigFiles.length) problems.push(`仓库里有 ${report.bigFiles.length} 个大文件（>50MB）`)

/* ----------------------------------------------------------------- 5. 磁盘 */
/* statfs 读项目所在卷；旧实现读死 C:，项目在 D: 时检查的是错误的卷 */
try {
  const s = fs.statfsSync(ROOT)
  const free = s.bavail * s.bsize
  report.disk = { freeBytes: free, freeGB: +(free / GB).toFixed(1) }
  if (free < 20 * GB) problems.push(`磁盘剩余 ${(free / GB).toFixed(1)} GB（低于 20 GB）`)
} catch {}

/* ------------------------------------------------------------- 6. 状态文件 */
try {
  const st = JSON.parse(fs.readFileSync(path.join(ROOT, '.dev-state.json'), 'utf8'))
  report.state = {
    dirty: Array.isArray(st.dirty) ? st.dirty.length : 0,
    gateGreen: st.gateGreen === true,
    reviewedPages: Array.isArray(st.reviewedPages) ? st.reviewedPages.length : 0,
  }
  if (report.state.dirty) problems.push(`状态文件里还有 ${report.state.dirty} 个未过闸门的改动`)
} catch {}

/* ------------------------------------------------------------- 7. 后台服务 */
for (const p of report.ports) {
  report.services.push({ port: p.port, note: p.note, keep: Boolean(OUR_PORTS[p.port]?.keep) })
}

/* ---------------------------------------------------------------- 输出 */
if (JSON_OUT) {
  console.log(JSON.stringify({ report, problems }, null, 2))
} else {
  const line = (s) => console.log(s)
  line('\n=== 系统全景 ===')
  line(`\n项目类型   ${report.stacks.length ? report.stacks.join(' / ') : '未识别（按通用探针检查）'}`)
  for (const [stackId, list] of Object.entries(report.stackFindings)) {
    for (const f of list) line(`  ✗ [${stackId}] ${f}`)
  }
  line(`\n进程   ${report.processes.length} 个与本次开发相关`)
  for (const p of report.processes.slice(0, 8)) line(`  ${p.ours ? '●' : '○'} ${p.name} pid=${p.pid} ${p.elapsed || ''}`)
  if (report.processes.length > 8) line(`  …还有 ${report.processes.length - 8} 个`)

  line(`\n端口   ${report.ports.length} 个`)
  for (const p of report.ports) line(`  :${p.port}  ${p.note}${p.keep ? '（保留）' : ''}  pid=${p.pid}`)

  line(`\n临时目录   ${report.tempDirs.length} 个 / ${(tempBytes / MB).toFixed(0)} MB`)
  for (const d of report.tempDirs.slice(0, 6)) line(`  ${d.name}  ${(d.bytes / MB).toFixed(0)} MB${d.active ? '（1 小时内，可能在用）' : ''}`)

  line(`\n大文件   ${report.bigFiles.length} 个`)
  for (const f of report.bigFiles.slice(0, 6)) line(`  ${f.path}  ${(f.bytes / MB).toFixed(0)} MB`)

  if (report.disk) line(`\n磁盘   剩余 ${report.disk.freeGB} GB`)
  if (report.state) line(`\n状态   dirty=${report.state.dirty} gateGreen=${report.state.gateGreen} reviewed=${report.state.reviewedPages}`)

  line(`\n${problems.length ? `发现 ${problems.length} 个问题：` : '没有发现异常。'}`)
  for (const p of problems) line(`  ✗ ${p}`)
  line('')
}

if (STRICT && problems.length) process.exit(1)
