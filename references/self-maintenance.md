# 自维稳：让 harness 跟着项目类型自己长

## 问题

一套固定脚本只能检查"我想到的那些事"。换一个技术栈，检查项全落空：

```
Node 项目的问题在 node_modules 和浏览器 profile
Rust 项目的问题在 target/ 动辄几十 GB
Docker 项目的问题在悬空镜像和停止的容器
Android 的问题在 Gradle daemon 和 AVD 镜像
```

所以 harness 必须是**按项目类型自适应**的。但"把所有栈都列进 skill"是错的解法——
永远不全，而且会让 skill 膨胀成工具包。正确的解法是**契约 + 检测 + 校验**。

## 三层机制

```
探针  inspect-system    看清现状（有什么、占多少、是谁的）
拦截  Stop hook         收工前不许留残留
清理  clean-temp        清掉已经积累的
```

三层缺一不可：探针管"知道"，拦截管"不再发生"，清理管"已经发生"。
**只做清理不做探针 = 永远在还债，不知道债从哪来。**

## 栈自适配：契约，不是枚举

每个接入项目在 `.workrules/harness.json` 留一份机器可读的契约，回答四个问题：
**这是什么栈、命令怎么跑、哪些端口要常驻、临时目录前缀是什么。**
契约由脚本生成草稿、由脚本校验，不靠 agent 记忆。

```
node scripts/harness.mjs --init    识别已知栈，生成/合并契约（已有值不覆盖）
node scripts/harness.mjs --check   校验；有问题 exit 1
```

`--check` 只做确定性判断：

| 检查 | 失败条件 |
|---|---|
| 存在与版本 | 文件缺失 / `$schema` 不是 `how-to-work/harness@1` |
| 未决项 | `todo` 非空（未知栈、缺闸门都会写进去） |
| 特征文件 | 新增/消失，或有文件比 `detected.at` 新 → 契约过期 |
| 关键字段 | `project.kind` 空、`commands.gate` 空、`tempPrefixes` 不是数组 |
| hook 接线 | 只警告：有状态文件但找不到 `stop-gate` 接线 |

**闸门第一步与 Stop hook 都调用它**，所以"忘了适配"会直接红，不靠自觉。

### 契约长什么样

```json
{
  "$schema": "how-to-work/harness@1",
  "project": { "name": "nai3-studio", "kind": ["node"] },
  "commands": {
    "install": "pnpm --dir web install",
    "build": "pnpm --dir web build",
    "typecheck": "npx tsc --noEmit -p web/tsconfig.json",
    "test": null,
    "gate": "node scripts/gate.mjs"
  },
  "services": [{ "port": 8787, "name": "本地代理", "keep": true }],
  "tempPrefixes": ["nai3-", "playwright_chromiumdev_profile-", "playwright-artifacts-"],
  "detected": { "at": "2026-11-28T14:00:00.000Z", "manifests": ["package.json", "web/package.json"] },
  "todo": []
}
```

两条约定：

- `commands` 里**缺键 = 未确认**，`null = 确认不适用`。这样 agent 的判断是显式的，重跑 `--init` 不会把已确认的项又填回来。
- `detected` 与 `todo` 由脚本写；agent 只清 `todo`、改其它字段。锁文件不算过期依据（依赖升级不改变命令）。

### 任何栈的接入路径（四步）

```
① node scripts/harness.mjs --init
② 清 todo：未知栈就在 project.kind 写实际栈名；没有闸门先从 skill 复制 scripts/gate.mjs
③ node scripts/harness.mjs --check 变绿
④ 开工
```

**未知栈不阻断**。init 识别不出时把 `project.kind` 写成 `["unknown"]` 并留下 todo；
agent 填上真实栈名即可继续开发。等这个栈真的出现资源类问题（第 2 次），
才回 skill 给 `stack-probes.mjs` 加探针。

### 加一个新栈（满足回流判据才做）

在 `scripts/lib/stack-probes.mjs` 的 `STACKS` 里加一条：

```js
{
  id: 'flutter',
  label: 'Flutter / Dart',
  manifests: ['pubspec.yaml'],
  commands: () => ({ test: 'flutter test' }),
  probes: (root) => [
    dirWeight(root, '.dart_tool', 5 * 1024 ** 3, '.dart_tool'),
    dirWeight(root, 'build', 10 * 1024 ** 3, 'build'),
  ],
}
```

`detectStacks` / `listManifests` / `harness --init` / `inspect-system` 全部自动接上。
**扩展点只有 STACKS 一处**——不要改 hook，也不要为每个框架加开关。

## 工具选型：默认 Node，破例要付得起

这套 skill 的脚本一律 Node ESM、零依赖。理由不是"Node 快"，而是：

- **宿主保证**：Claude Code / Codex 本身跑在 Node 上，不需要额外安装；
- **可修改**：规则要随项目自生长，下一个 agent 必须能直接读改源码，二进制做不到；
- **瓶颈不在语言**：hook 的耗时在外部进程（PowerShell/CIM、npx），闸门在浏览器——换语言省不出数量级。

只有三个条件**同时**满足才考虑原生实现：热路径高频重复、单次自身计算 > 1 s、跨平台分发成本可接受。
否则按顺序做：减进程 → 减外部调用 → 用运行时内置 API → 加缓存 → 并行。

多栈协作只走 `commands` 契约：项目用什么栈就用什么命令，skill 不内置任何栈的实现。
确需原生 helper 时放项目自己的 `scripts/`，不进 skill；必须附源码与 SHA256。

## 栈 × 失控点映射（判据的参考，不是清单）

### 通用（所有项目都查）

| 项 | 阈值 | 为什么 |
|---|---|---|
| 进程 | 有本项目的孤儿浏览器/node | 审计跑完不退 |
| 端口 | CDP 9300-9400 仍在监听 | 同上 |
| 临时目录 | 有本项目前缀且超过 1 小时 | **实测 229 GB** |
| 大文件 | 仓库内 >50 MB | 多是误提交的产物 |
| 磁盘 | 剩余 <20 GB | 见底就一切停摆 |

### 临时文件放哪

默认全部放**项目内**：`Temp/`、`local/tmp/` 或项目已有的等价目录，并写进 `.gitignore`。
不要写系统盘 temp（`%TEMP%`、`/tmp`）或用户主目录。

宿主强制使用系统 temp 的（浏览器 profile、后台任务输出），必须：

- 用项目专属前缀注册（`.workrules/harness.json` 的 `tempPrefixes`）；
- 收工前按前缀清理，或交给 `clean-temp.mjs`；
- 报告里写明实际路径与是否已清理。

判据：如果产物的路径说不清、或落在 C 盘系统目录，就算没做完。

### 栈专属（目前内置的检测器）

| 栈 | 探针 | 阈值 |
|---|---|---|
| **Node** | `node_modules` / `dist` / `build` | 2 GB / 500 MB / 500 MB |
| | 构建产物 vs 源码时间戳 | 源码更新 = 改了没 build |
| **Python** | `.venv` / `venv`、陈旧 `.pyc` | 3 GB、30 天 |
| **Rust** | `target/` | 20 GB |
| **Go** | `vendor/` | 2 GB |
| **Docker** | 悬空镜像、已退出容器 | 5 个 / 3 个 |
| **Java / Android** | `target` / `.gradle` / `app/build` / 陈旧 apk | 5 GB、14 天 |
| **Apple** | `build/`、陈旧 `.dSYM/.xcarchive` | 5 GB、30 天 |
| **.NET** | `bin` / `obj` | 2 GB |
| **Flutter** | `.dart_tool` / `build` | 5 GB / 10 GB |
| **C/C++** | `build/` | 10 GB |
| **嵌入式** | `.pio`、陈旧 `.bin/.hex/.elf` | 5 GB、7 天 |
| **Git** | `.git` | 2 GB（历史大文件） |

阈值是默认判断，不是物理定律；项目在 `.workrules/rules.md` 里记 overrides 与理由。

## 边界：这套机制做不到什么

| 做不到 | 原因 | 替代 |
|---|---|---|
| 内存泄漏 | 只看磁盘和进程，不 profile 堆 | 跑久了看 RSS；或接入 eBPF/AgentSight 类工具 |
| 跨 pid namespace 的孤儿 | 容器里的进程宿主看不到 | 需要容器级清理 |
| 别人起的进程（非本项目） | 只认自己前缀，避免误杀 | 要靠系统级监控 |
| 语义问题（代码写错了） | 只查资源，不查正确性 | 闸门 + 独立审计管这段 |
| 网络层资源 | 只看端口监听，不看连接数 | 需要 netstat/lsof 细化 |
| 长期趋势 | 每次都是快照 | 把结果写成 JSONL 账本，按天对比 |

最后一条值得单独说：**快照能发现"现在很糟"，发现不了"正在变糟"**。
[fleet-guard](https://pypi.org/project/fleet-guard/0.1.0/) 用 append-only JSONL 账本解决这个问题——
每次检查追加一行，就能看出增长斜率。这是当前实现还没做的部分。

## 收尾清理：不留歧义

### 两条硬要求

任何一项工作做完，必须同时满足：

1. **产物可知** —— 自己产出的每个文件、每个目录、每个进程，位置和体量都能说出来
2. **无用即清** —— 临时产物当场删，不留给"下次"

**这两条不满足就不算做完**，和闸门不过一样。

### 四层落地

| 层 | 机制 | 作用时机 |
|---|---|---|
| **探针** | `scripts/inspect-system.mjs` | 随时可看：进程/端口/临时目录/大文件/磁盘/构建时效 |
| **代码** | `scripts/lib/temp-guard.mjs` | 建目录时注册清理，退出/异常/SIGINT 都触发 |
| **命令** | `node scripts/clean-temp.mjs` | 手工兜底：默认清 >1 小时的遗留，`--all` 连在用的也清 |
| **hook** | `Stop` hook 的机器资源检查 | 收工前调 `inspect-system`（没有则扫 `%TEMP%`），有问题就 block |

四层缺一不可：探针管可见，代码管新的，命令管旧的，hook 管遗忘。

### temp-guard 的正确用法

**任何会起浏览器 / 建临时目录的脚本都必须用**：

```js
import { makeProfile, sweepOld, killTree, exitClean } from './lib/temp-guard.mjs'

async function main() {
  // 1. 开头兜住上次崩溃留下的（超过 1 小时的直接删）
  const swept = sweepOld('nai3-audit')
  if (swept) console.log(`  🧹 清掉 ${swept} 个遗留 profile`)

  // 2. 建目录时自动注册清理
  const profile = makeProfile('nai3-audit')

  try {
    // ... 干活
  } finally {
    killTree(child.pid)          // 杀进程树，不是 kill(pid)
    await sleep(400)             // 等 Windows 释放句柄
    await fsp.rm(profile, ...)   // 再删
  }
  process.exit(code)
}
```

**四个必踩的坑**（都是实测）：

| 坑 | 现象 | 正确做法 |
|---|---|---|
| `child.kill()` 只杀主进程 | Chrome fork 的子进程变孤儿（实测留 29 个，攒到 150+ 后浏览器起不来） | `taskkill /F /T` 杀整树 |
| 删目录不等句柄释放 | Windows 上 `rm` 静默失败，留 15MB 空壳 | 先杀进程，等 400ms，再删 |
| 清理写在成功路径 | 异常/超时路径全漏 | 放 `finally`，或注册 `process.on('exit')` |
| `process.exit()` 在 try 里 | 可能跳过后续清理 | 记 `exitCode`，finally 后统一退 |

### 四类必须处理

| 类别 | 处理 |
|---|---|
| **可复用** | 留，并写进 README/文档说明用途与调用方式 |
| **一次性脚本** | 删。有方法价值 → 提炼成 `scripts/` 里的正式工具再删原件 |
| **中间产物** | 删，或移到 `Temp/` / `.cache/` 并确保在 gitignore 里 |
| **后台进程** | 关。开发用的服务、预览服务器、调试浏览器 |

### 后台服务：最容易被忘的一类

启动的服务会一直占着端口，下次启动撞端口、或者你连到的是**上一次的旧代码**。

**收尾时逐项确认**：

```
□ 开发服务器 / 预览服务器 —— 当前任务还需要它吗？
□ 本地代理 / mock 服务 —— 已经不用了就关
□ 调试用的浏览器进程 —— 无头浏览器泄漏是常见的
□ 后台 job —— 还在跑的 job 要么收结果、要么 kill
□ 数据库 / 容器 —— 临时起的要停掉
```

**例外**：用户日常在用的服务（比如本地代理是产品的组成部分）不要关，
但要在汇报里说明「它还在跑，是因为产品需要」。

### 命名歧义

清理不只是删，还包括**消除歧义**：

| 歧义 | 处理 |
|---|---|
| `test.png` / `test2.png` | 删，或改成语义名 |
| 两个几乎一样的脚本 | 合并成一个带参数的 |
| 注释掉的代码 | 删（git 里有历史） |
| `TODO` / `FIXME` 没有负责人和条件 | 要么做，要么删，要么写进 issue |
| `v2` / `new` / `old` 后缀 | 用功能命名 |

### 交付前的自检

```
□ 这次产生了哪些文件？逐个说得出用途和位置
□ 有没有两个做同一件事的脚本？
□ 有没有还在跑的后台进程？（job 列表 / netstat）
□ 临时目录干净吗？（node scripts/clean-temp.mjs --dry）
□ Temp/ 和 .cache/ 里有没有这次的一次性产物？
□ 有没有 *.bak / *.old 遗留？
□ 汇报里有没有说清"哪个服务还在跑、为什么"
```

### 反例（都是真实发生）

| 反例 | 后果 |
|---|---|
| 审计脚本从不清理浏览器 profile | **229 GB，C 盘爆红** |
| `child.kill()` 代替杀进程树 | 150+ 孤儿进程，下次浏览器起不来 |
| 清理写在成功路径 | 异常时全漏 |
| 临时排查脚本留在 `Temp/` | 后来有人以为它是正式工具，改了它 |
| 同一件事写了两个脚本 | 三个月后不知道哪个是准的 |
| 本地代理一直在跑，改了代码没重启 | 排查半小时"为什么改动不生效" |
