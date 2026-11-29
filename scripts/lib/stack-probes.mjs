/**
 * 栈探测与命令推断：自动认出项目类型，给 harness 契约提供草稿。
 *
 * 为什么需要：不同技术栈的"失控点"完全不同 ——
 *   Node 的问题在 node_modules 和浏览器 profile；
 *   Rust 的问题在 target/ 动辄几十 GB；
 *   Docker 的问题在悬空镜像和停止的容器；
 *   Android 的问题在 Gradle daemon 和 AVD 镜像。
 * 写死一套检查项，换项目就失效。
 *
 * 探测方式：只看特征文件，不看用户声明 —— 声明会撒谎，文件不会。
 * 识别不出来的栈不阻断流程：harness.mjs --init 会把它写进 todo，
 * agent 在 .workrules/harness.json 里补 kind 与命令即可。只有同类探针
 * 在 ≥2 个项目复现，才需要往 STACKS 里加一条。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const exists = (root, ...names) => names.some((n) => fs.existsSync(path.join(root, n)))
const readJSON = (root, name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'))
  } catch {
    return null
  }
}

/** 扫描时跳过的目录：依赖/产物/缓存不是栈特征 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', 'Temp', 'target', 'vendor', '.venv', 'venv', '.gradle', 'bin', 'obj'])

/** 根目录下一层子目录（monorepo 的 web/、app/ 等） */
const childDirs = (root) => {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name))
      .map((e) => e.name)
  } catch {
    return []
  }
}

/** 在 root 下按名字找条目（xcodeproj / AndroidManifest 这类不在固定位置的） */
const findEntries = (root, match, maxDepth = 1) => {
  const out = []
  const walk = (rel, depth) => {
    let ents
    try {
      ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      if (SKIP_DIRS.has(e.name)) continue
      const p = rel === '.' ? e.name : `${rel}/${e.name}`
      if (match(e.name)) out.push(p)
      if (e.isDirectory() && depth < maxDepth) walk(p, depth + 1)
    }
  }
  walk('.', 0)
  return out
}

/** 一个栈实际命中的特征文件（root 与一层子目录都看） */
const stackFiles = (root, stack) => {
  const out = []
  for (const name of stack.manifests || []) {
    if (name === '.git') {
      if (fs.existsSync(path.join(root, '.git'))) out.push('.git')
      continue
    }
    if (fs.existsSync(path.join(root, name))) out.push(name)
    for (const d of childDirs(root)) if (fs.existsSync(path.join(root, d, name))) out.push(`${d}/${name}`)
  }
  if (stack.scan) out.push(...stack.scan(root))
  return [...new Set(out)]
}

/* ------------------------------------------------------------------ 探针 */
/* 每个探针返回 { problems: string[], detail?: any } */

/** 目录体量（超过阈值就报） */
export const dirWeight = (root, rel, limitBytes, label) => {
  const full = path.join(root, rel)
  if (!fs.existsSync(full)) return { problems: [] }
  let sum = 0
  const walk = (d, depth) => {
    if (depth > 3) return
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
  walk(full, 0)
  if (sum > limitBytes) {
    return { problems: [`${label || rel} 占 ${(sum / 1024 / 1024 / 1024).toFixed(1)} GB（超过 ${(limitBytes / 1024 / 1024 / 1024).toFixed(0)} GB 阈值）`], detail: { [rel]: sum } }
  }
  return { problems: [], detail: { [rel]: sum } }
}

/** 是否存在过期的备份/中间文件 */
export const staleFiles = (root, pattern, maxAgeDays, label) => {
  const cutoff = Date.now() - maxAgeDays * 86400000
  const found = []
  const walk = (d, depth) => {
    if (depth > 3) return
    let ents
    try {
      ents = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      if (SKIP_DIRS.has(e.name)) continue
      const p = path.join(d, e.name)
      try {
        if (e.isDirectory()) walk(p, depth + 1)
        else if (pattern.test(e.name) && fs.statSync(p).mtimeMs < cutoff) found.push(path.relative(root, p))
      } catch {}
    }
  }
  walk(root, 0)
  return found.length ? { problems: [`${found.length} 个 ${label || '过期中间文件'}：${found.slice(0, 3).join(', ')}`] } : { problems: [] }
}

/* --------------------------------------------------------- 命令推断（草稿） */
/* 只推断有把握的约定命令；拿不准就留空，由 agent 在 harness.json 里补。 */

const LOCKFILES = ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lockb']
const pmOf = (f) => (f === 'pnpm-lock.yaml' ? 'pnpm' : f === 'yarn.lock' ? 'yarn' : f === 'bun.lockb' ? 'bun' : 'npm')

const nodeCommands = (root) => {
  const own = readJSON(root, 'package.json') || {}
  const dirs = childDirs(root)
  const pkgs = [{ dir: '', pkg: own }, ...dirs.map((d) => ({ dir: d, pkg: readJSON(root, `${d}/package.json`) })).filter((x) => x.pkg)]
  const out = {}

  const lock = LOCKFILES.find((f) => fs.existsSync(path.join(root, f)))
  if (lock) out.install = `${pmOf(lock)} install`
  else {
    for (const d of dirs) {
      const hit = LOCKFILES.find((f) => fs.existsSync(path.join(root, d, f)))
      if (hit) {
        out.install = `${pmOf(hit)} --dir ${d} install`
        break
      }
    }
  }

  for (const key of ['build', 'test', 'lint']) {
    const hit = pkgs.find((x) => x.pkg.scripts?.[key])
    if (hit) out[key] = hit.dir ? `npm --prefix ${hit.dir} run ${key}` : `npm run ${key}`
  }
  if (own.scripts?.typecheck) out.typecheck = 'npm run typecheck'
  else {
    const hit = pkgs.find((x) => fs.existsSync(path.join(root, x.dir, 'tsconfig.json')))
    if (hit) out.typecheck = hit.dir ? `npx tsc --noEmit -p ${hit.dir}/tsconfig.json` : 'npx tsc --noEmit'
  }
  return out
}

const pythonCommands = (root) => {
  const out = {}
  if (exists(root, 'requirements.txt')) out.install = 'pip install -r requirements.txt'
  else if (exists(root, 'pyproject.toml')) out.install = 'pip install -e .'
  if (exists(root, 'tests', 'test')) out.test = 'pytest'
  return out
}

const gradleCommands = (root, task) => (exists(root, 'gradlew', 'gradlew.bat') ? { build: `./gradlew ${task}` } : {})

/* ------------------------------------------------------------- 栈定义表 */
export const STACKS = [
  {
    id: 'node',
    label: 'Node / Web 前端',
    manifests: ['package.json', ...LOCKFILES],
    commands: nodeCommands,
    probes: (root) => {
      const out = []
      const pkg = readJSON(root, 'package.json')
      /* node_modules：超过 2 GB 通常是装了好几份或没清 */
      out.push(dirWeight(root, 'node_modules', 2 * 1024 ** 3, 'node_modules'))
      /* 构建产物：dist/build 超过 500 MB 说明塞了不该进的东西 */
      out.push(dirWeight(root, 'dist', 500 * 1024 ** 2, 'dist'))
      out.push(dirWeight(root, 'build', 500 * 1024 ** 2, 'build'))
      /* 前端项目特有的坑：改了源码没 build，审计测的是旧产物 */
      if (pkg) {
        const srcDirs = ['src', 'web/src', 'app'].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d))
        const distDir = ['dist', 'web/dist', 'build'].map((d) => path.join(root, d)).find((d) => fs.existsSync(d))
        if (srcDirs.length && distDir) {
          const newest = (dir) => {
            let t = 0
            const walk = (d, depth) => {
              if (depth > 5) return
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
                  else t = Math.max(t, fs.statSync(p).mtimeMs)
                } catch {}
              }
            }
            walk(dir, 0)
            return t
          }
          const srcT = Math.max(...srcDirs.map(newest))
          const distT = newest(distDir)
          if (srcT > distT + 2000) {
            out.push({ problems: ['构建产物比源码旧（改了没 build，所有基于产物的检查都在测旧代码）'] })
          }
        }
      }
      return out
    },
  },
  {
    id: 'python',
    label: 'Python',
    manifests: ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile', 'poetry.lock', 'uv.lock'],
    commands: pythonCommands,
    probes: (root) => [
      dirWeight(root, '.venv', 3 * 1024 ** 3, '.venv'),
      dirWeight(root, 'venv', 3 * 1024 ** 3, 'venv'),
      staleFiles(root, /\.pyc$/, 30, '陈旧的 .pyc'),
    ],
  },
  {
    id: 'rust',
    label: 'Rust',
    manifests: ['Cargo.toml', 'Cargo.lock'],
    commands: () => ({ build: 'cargo build', test: 'cargo test', lint: 'cargo clippy' }),
    probes: (root) => [dirWeight(root, 'target', 20 * 1024 ** 3, 'target（增量编译缓存，几 GB 很正常，20 GB 以上要清）')],
  },
  {
    id: 'go',
    label: 'Go',
    manifests: ['go.mod', 'go.sum'],
    commands: () => ({ build: 'go build ./...', test: 'go test ./...', lint: 'go vet ./...' }),
    probes: (root) => [dirWeight(root, 'vendor', 2 * 1024 ** 3, 'vendor')],
  },
  {
    id: 'docker',
    label: 'Docker / 容器',
    manifests: ['Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml'],
    noCommands: true,
    probes: () => [], // 由运行时探针处理（见 runDockerProbe）
    runtime: true,
  },
  {
    id: 'java',
    label: 'Java / JVM（Maven 或 Gradle）',
    manifests: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'],
    commands: (root) => (exists(root, 'pom.xml') ? { build: 'mvn -q package', test: 'mvn -q test' } : gradleCommands(root, 'build')),
    probes: (root) => [dirWeight(root, 'target', 5 * 1024 ** 3, 'target'), dirWeight(root, '.gradle', 5 * 1024 ** 3, '.gradle')],
  },
  {
    id: 'android',
    label: 'Android',
    manifests: [],
    scan: (root) => findEntries(root, (n) => n === 'AndroidManifest.xml', 4),
    commands: (root) => gradleCommands(root, 'assembleDebug'),
    probes: (root) => [
      dirWeight(root, '.gradle', 5 * 1024 ** 3, '.gradle'),
      dirWeight(root, 'app/build', 5 * 1024 ** 3, 'app/build'),
      staleFiles(root, /\.apk$|\.aab$/, 14, '陈旧的构建包'),
    ],
  },
  {
    id: 'apple',
    label: 'Apple（iOS / macOS）',
    manifests: ['Package.swift', 'Podfile'],
    scan: (root) => [...findEntries(root, (n) => n.endsWith('.xcodeproj') || n.endsWith('.xcworkspace'), 1), ...findEntries(root, (n) => n === 'project.pbxproj', 4)],
    commands: () => ({}),
    probes: (root) => [
      dirWeight(root, 'build', 5 * 1024 ** 3, 'build'),
      staleFiles(root, /\.(dSYM|xcarchive)$/, 30, '陈旧的归档产物'),
    ],
  },
  {
    id: 'dotnet',
    label: '.NET',
    manifests: [],
    scan: (root) => findEntries(root, (n) => n.endsWith('.sln') || n.endsWith('.csproj'), 2),
    commands: () => ({ build: 'dotnet build' }),
    probes: (root) => [dirWeight(root, 'bin', 2 * 1024 ** 3, 'bin'), dirWeight(root, 'obj', 2 * 1024 ** 3, 'obj')],
  },
  {
    id: 'flutter',
    label: 'Flutter / Dart',
    manifests: ['pubspec.yaml'],
    commands: () => ({ test: 'flutter test' }),
    probes: (root) => [dirWeight(root, '.dart_tool', 5 * 1024 ** 3, '.dart_tool'), dirWeight(root, 'build', 10 * 1024 ** 3, 'build')],
  },
  {
    id: 'php',
    label: 'PHP',
    manifests: ['composer.json', 'composer.lock'],
    commands: (root) => {
      const pkg = readJSON(root, 'composer.json')
      const out = { install: 'composer install' }
      if (pkg?.scripts?.test) out.test = 'composer run test'
      return out
    },
    probes: (root) => [dirWeight(root, 'vendor', 2 * 1024 ** 3, 'vendor')],
  },
  {
    id: 'ruby',
    label: 'Ruby',
    manifests: ['Gemfile', 'Gemfile.lock'],
    commands: (root) => (exists(root, 'Rakefile') ? { install: 'bundle install', test: 'bundle exec rake test' } : { install: 'bundle install' }),
    probes: (root) => [dirWeight(root, 'vendor', 2 * 1024 ** 3, 'vendor')],
  },
  {
    id: 'cpp',
    label: 'C / C++',
    manifests: ['CMakeLists.txt', 'meson.build'],
    commands: () => ({ build: 'cmake --build build' }),
    probes: (root) => [dirWeight(root, 'build', 10 * 1024 ** 3, 'build')],
  },
  {
    id: 'embedded',
    label: '嵌入式 / 固件',
    manifests: ['platformio.ini', 'west.yml'],
    commands: (root) => (exists(root, 'platformio.ini') ? { build: 'pio run' } : {}),
    probes: (root) => [dirWeight(root, '.pio', 5 * 1024 ** 3, '.pio'), staleFiles(root, /\.(bin|hex|elf|uf2)$/, 7, '陈旧的固件产物')],
  },
  {
    id: 'git',
    label: 'Git 仓库',
    manifests: ['.git'],
    track: false, // .git 的 mtime 一直在变，不能拿来判断 harness 是否过期
    noCommands: true,
    probes: (root) => [dirWeight(root, '.git', 2 * 1024 ** 3, '.git（超过 2 GB 说明有历史大文件）')],
  },
]

/**
 * 探测项目属于哪些栈。一个项目可能同时命中多个（比如 Web + Docker）。
 * @returns {{ stacks: object[], labels: string[] }}
 */
export const detectStacks = (root) => {
  const stacks = []
  for (const s of STACKS) {
    try {
      if (stackFiles(root, s).length) stacks.push(s)
    } catch {
      /* 单个栈探测失败不影响其它栈 */
    }
  }
  return { stacks, labels: stacks.map((s) => s.label) }
}

/**
 * 当前项目实际存在的特征文件（相对路径）。
 * harness 用它判断契约是否过期：清单变了或文件比 detected.at 新 → 重跑 --init。
 */
export const listManifests = (root) => {
  const out = []
  for (const s of STACKS) {
    if (s.track === false) continue
    try {
      out.push(...stackFiles(root, s))
    } catch {
      /* 忽略 */
    }
  }
  return [...new Set(out)]
}

/**
 * 跑所有命中栈的静态探针。
 * @returns {{ problems: string[], byStack: Record<string, string[]> }}
 */
export const runStackProbes = (root) => {
  const { stacks } = detectStacks(root)
  const byStack = {}
  const problems = []
  for (const s of stacks) {
    if (s.runtime) continue
    let results = []
    try {
      results = s.probes(root) || []
    } catch {}
    const found = results.flatMap((r) => r.problems || [])
    if (found.length) {
      byStack[s.id] = found
      problems.push(...found.map((p) => `[${s.label}] ${p}`))
    }
  }
  return { problems, byStack }
}

/**
 * 容器类项目的运行时探针：悬空镜像、停止的容器。
 * 只在 detect 命中 docker 且本机有 docker 时跑 —— 没有 docker 就静默跳过。
 */
export const runDockerProbe = () => {
  const run = (args) => {
    try {
      return execFileSync('docker', args, { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim()
    } catch {
      return ''
    }
  }
  if (!run(['--version'])) return { problems: [] }
  const problems = []
  const dangling = run(['images', '-f', 'dangling=true', '-q']).split('\n').filter(Boolean)
  if (dangling.length > 5) problems.push(`[Docker] ${dangling.length} 个悬空镜像（docker image prune 可清）`)
  const stopped = run(['ps', '-aq', '-f', 'status=exited']).split('\n').filter(Boolean)
  if (stopped.length > 3) problems.push(`[Docker] ${stopped.length} 个已退出的容器（docker container prune 可清）`)
  return { problems }
}
