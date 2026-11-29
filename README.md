# how-to-work

> 审计闸门驱动的产品开发规范 —— 给 AI 编码代理装上一套可执行、可检查、可自生长的开发流程。

**版本** 2.3.0 · **许可** MIT · **仓库** 私有（内部使用与迭代）

## 这是什么

`how-to-work` 是一个 Agent Skill。规则文本告诉代理「怎么做」，hooks 与 scripts 负责「做不到就拦」——
不依赖代理自觉，也不绑定具体技术栈。

接入后，项目会在四个时机获得机械保障：

| 时机 | 脚本 | 作用 |
| --- | --- | --- |
| 开工 | `hooks/session-check.mjs` | 比对项目锁与已安装 skill，版本/树哈希/本地补丁漂移就提醒，不阻断 |
| 改动 | `hooks/mark-dirty.mjs` | 命中源码记进 `.dev-state.json`；界面文件同时作废旧审计 |
| 收工 | `hooks/stop-gate.mjs` | 五道拦截：dirty、闸门、页面审计、机器资源、栈契约；最多拦 3 次 |
| 审计 | `hooks/record-review.mjs` | 从子 agent 的 `AUDIT: <页面名>` 记录独立审计结论 |

规则正文在 [SKILL.md](SKILL.md)；设计背景、失败模式与真实事故在 [references/](references/)。
本 README 只负责三件事：**怎么接入、怎么维护、怎么发版**。

## 仓库结构

```text
.
├── SKILL.md              # 规范正文（触发条件、七条铁律、开发循环、完成判据）
├── VERSION               # 版本号，与 SKILL.md 的 metadata.version 同步
├── CHANGELOG.md          # 变更记录：影响面 + 受影响项目
├── hooks/                # 宿主的四个 hook 与 settings 模板
├── scripts/              # harness 契约、闸门模板、版本同步、探针与清理
│   └── lib/              # skill 锁、栈识别、临时目录守卫
└── references/           # 按需加载的细则（plan、recon、审计、动效、自进化……）
```

可执行资产（`hooks/` 与 `scripts/`）会被复制进接入项目；`SKILL.md`、`references/` 由宿主按需加载。

## 接入一个新项目

### 前提

- **Node.js ≥ 20.11**（脚本使用 `import.meta.dirname`；本机 Node 24 实测）
- **Windows** 走 Git Bash；Linux/macOS 未验证，但脚本只用 Node 标准库与 git
- 一个 git 仓库（收工兜底会读工作区；非 git 仓库时该项自动跳过）
- 支持 hooks 的宿主：Claude Code（桌面/CLI）或 Codex

### 1. 安装 skill

```bash
# Claude Code
git clone https://github.com/Shiaoming123/how-to-work.git ~/.claude/skills/how-to-work

# 或 Codex
git clone https://github.com/Shiaoming123/how-to-work.git ~/.codex/skills/how-to-work
```

两个宿主都用时，只保留一份真实目录，另一侧用符号链接指向它，
避免同一 skill 出现两份会各自漂移的副本。

### 2. 生成项目契约并同步

```bash
cd <project>
mkdir -p scripts
cp "<skill>/scripts/harness.mjs" "<skill>/scripts/lib" scripts/ -R
node scripts/harness.mjs --init
node "<skill>/scripts/skill-sync.mjs" --update --project .
```

- `--init` 识别技术栈，生成 `.workrules/harness.json`。未知栈会写进 `todo`，
  按提示补 `project.kind` 与 `commands.gate`；清空 `todo` 才算适配完成。
- `--update` 把 `hooks/` 与 `scripts/` 复制进项目，并在 `.workrules/harness.json`
  写入 `skill` 锁（版本、树哈希、逐资产哈希、已知本地补丁、同步时间）。

### 3. 接线 hooks

- **Claude Code**：把 [`hooks/settings.json`](hooks/settings.json) 合并进项目 `.claude/settings.json`；
  已存在 settings 时只并入 `hooks` 块，不要整体覆盖。
- **Codex**：写 `.codex/hooks.json`，事件名与结构同构（PascalCase）。
  Codex 没有 `$CLAUDE_PROJECT_DIR`，命令里用项目内脚本的绝对路径。
- 创建状态文件：`cp "<skill>/scripts/dev-state.template.json" .dev-state.json`
- `.gitignore` 追加：`.dev-state.json`、`*.upstream`、`*.bak-*`

### 4. 定制闸门

`scripts/gate.mjs` 的 `STEPS` 按项目改（类型检查、构建、测试、布局体检等）。
**第 0 步的 `harness --check` 不要删**——它是「栈适配没忘」的唯一机械保证。

### 5. 验证

```bash
node scripts/harness.mjs --check
node scripts/skill-sync.mjs --status --strict
```

两项都通过才算接入完成。之后每轮开工先读 `.dev-state.json`，不要凭记忆判断上次改了什么。

### 接入检查清单

- [ ] skill 已安装，`<skill>/VERSION` 可读
- [ ] `.workrules/harness.json` 存在、`todo` 为空、`--check` 退出 0
- [ ] `.claude/settings.json` 四个 hook 都在（或 `.codex/hooks.json` 等价）
- [ ] `.dev-state.json` 已创建并加入 `.gitignore`
- [ ] `skill-sync --status --strict` 退出 0
- [ ] `gate.mjs` 第 0 步仍是 `harness --check`

## 日常维护

| 场景 | 命令 |
| --- | --- |
| 查看所有接入项目的锁与漂移 | `node scripts/skill-sync.mjs --status` |
| 机器可读输出（给脚本/代理） | `node scripts/skill-sync.mjs --status --json` |
| skill 更新后同步项目 | `node scripts/skill-sync.mjs --update` |
| 只看会改什么 | `node scripts/skill-sync.mjs --update --dry` |
| 合并同步冲突 | 人工合并 `<file>.upstream` → `--update --resolve <技能相对路径>` |
| 首次接入、旧副本明显更旧 | `--update --accept <技能相对路径>`（自动留 `.bak-*`） |
| 校验项目契约 | `node scripts/harness.mjs --check` |

**同步规则（三方判断，不静默覆盖）**：

- 项目文件与上次同步的基线一致 → 可以覆盖
- 项目文件被本地改过 → 保留，写 `<file>.upstream`；若上游同时变了就是冲突，退出码 1
- 项目文件不存在 → 复制
- 可选资产（`inspect-system.mjs`、`clean-temp.mjs`、`temp-guard.mjs`）项目没有就不添加

冲突解决后跑 `--update --resolve <路径>`，把当前本地版本登记为新的补丁基线。
已登记的补丁是预期状态，`--strict` 不会因此报错。

### 自动下发（可选）

项目在 `.workrules/harness.json` 的 `skill` 段设置 `autoUpdate: true` 后，
每次 SessionStart 会自动 `git fetch` → 仅快进合并 `origin/master` → 复用 `--update` 同步，
不需要逐个项目手工维护。默认关闭。

- 离线、skill 工作区有本地改动、或与远端分叉：静默跳过，项目照常工作。
- 有冲突：写 `<file>.upstream` 并在会话里点名。
- major 版本默认不自动合并；确认后设置 `allowMajor: true`。

## 版本与发布

### 版本语义

| 变更 | 版本 | 项目侧影响 |
| --- | --- | --- |
| hooks/scripts 行为、harness 契约 | major | 闸门红，必须 `skill-sync --update` |
| 新增/修改通用规则（文本） | minor | 下次读取生效；闸门提示落后 |
| 错字、死链、措辞、README/License | patch | 无需动作；跑一次 `--update` 消除树哈希提示 |

`VERSION`、`SKILL.md` 的 `metadata.version`、`CHANGELOG.md` 的标题、git tag 必须一致。
项目锁比较的就是 `VERSION`；树哈希用于发现「内容变了但版本没变」。

### 发布清单

1. 改内容，并更新 `references/` 中受影响的文档
2. 同步 `VERSION` 与 `SKILL.md` 的 `metadata.version`
3. 在 `CHANGELOG.md` 顶部新增版本节，写清**影响面**（规则文本 / hooks / harness 契约 / 仅文档）
   和**受影响项目**
4. `git commit` → `git tag vX.Y.Z`
5. `git push origin master --tags`
6. 各接入项目跑 `node scripts/skill-sync.mjs --update`，再跑 `--strict` 确认退出 0
7. 提交各项目的 `.workrules/harness.json` 锁更新

### CHANGELOG 约定

- 格式参照 Keep a Changelog；破坏性变化放 `### Changed`，迁移方法放 `### Migration`
- 每条记录必须回答两个问题：**影响什么**（规则/代码/契约/仅文档）、**谁要动**（项目清单）
- 只有 `VERSION`、`CHANGELOG.md`、`README.md`、`LICENSE.md` 不参与树哈希；
  `references/` 与规则正文参与，改了照常发版并同步项目

## 故障排查

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 开工提示「skill 版本落后」 | 项目锁版本低于已安装版本 | `skill-sync --update` |
| 开工提示「主版本不一致」/ 闸门红 | major 升级未同步 | 先读 CHANGELOG，再 `--update` |
| 提示「内容已变化但版本号未变」 | 改了 skill 但没 bump 或没同步 | 确认改动后 bump，再 `--update` |
| 收工一直被拦 | `dirty` 非空 / `gateGreen=false` / 页面缺审计 | 跑 `node scripts/gate.mjs`，补审计记录 |
| 拦截 3 次后仍放行 | 防死循环上限 | 检查 `.dev-state.json` 的 `stopBlockCount` 与失败原因 |
| Stop hook 不生效 | `settings.json` 未接线或项目无 `.dev-state.json` | 按「接线 hooks」补齐 |
| 删临时目录报 EBUSY | Chrome 子进程仍持有句柄 | 已内置 `maxRetries`；仍失败时先关进程 |
| Codex 没有开工提醒 | Codex 侧 `SessionStart` 尚未实测 | 以 `harness --check` 与 `--status` 为准 |

## 外部 skill（可选）

计划与审计默认复用宿主已有的 skill，不重复造规则：

- 计划：`superpowers:writing-plans` → 用 `executing-plans` 执行
- 未提交代码审计：`everything-claude-code:code-review`
- 已提交审计：`superpowers:requesting-code-review`
- 收尾验证：`superpowers:verification-before-completion`
- 安全：`security-review`；UI：`apple-design` / `agent-design-system-builder`

缺失时回退到本 skill 的 `plan-first` / `audit-subagent`，不阻断。完整登记表见 `references/external-skills.md`。

## 边界与已知限制

- **只在 Windows 11 + Git Bash + Node 24 实测**；Linux/macOS 与 Codex 的 `SessionStart`
  未验证。发现差异先补测试，再改断言。
- **不包含业务代码**，也不替项目决定技术栈；栈识别只是草稿，项目契约才是权威。
- **本地优先**：状态与锁都在项目里，没有网络依赖；云端会话需要把 skill 随仓库 vendored。
- **仓库目前私有**。公开前需要：清理个人路径与私有项目名、补 `PROVENANCE.md`、
  在 README 标注公开支持范围；`LICENSE.md` 已按 MIT 准备。
- **没有 CI**：验证靠上面的命令清单，发版前必须在本机跑完。

## License

[MIT](LICENSE.md) © 2026 Shiaoming123
