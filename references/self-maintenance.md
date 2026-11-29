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

**闸门第 0 步与 Stop hook 第 5 条都调用它**，所以"忘了适配"会直接红，不靠自觉。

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
| 状态文件 | dirty 非空 | 改了没验 |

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

## 一个反直觉的教训

第一次做 harness 时只写了**清理**，没写**探针**。

结果：清理脚本每轮都在跑，但从来没人知道到底积累了多少，
直到用户来说"C 盘怎么爆了"——**229 GB**。

**清理让问题消失，探针让问题可见。只做前者，等于假装它不存在。**
