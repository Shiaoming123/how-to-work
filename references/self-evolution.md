# 自进化：让这套规范活着

规范最容易死在两件事上：**换项目就失灵**、**被自己绕过**。
这个文件定义怎么让它在不膨胀的前提下持续管用。

## 三层结构

```
第 1 层  通用铁律        SKILL.md           跨项目不变
第 2 层  项目规则        .workrules/        每个项目自己长
第 3 层  本 skill 本体    SKILL.md / refs    ≥2 个项目复现才回流
```

**为什么必须分三层**：如果所有规则都往第 1 层塞，它会在三个项目后变成没人读的八百行。
第 2 层是缓冲，第 3 层只收真正通用的。
当次对话的临时判断**不是一层**——不沉淀，也不写进任何文件。

## 体积预算（防止无限膨胀）

```
SKILL.md        ≤ 250 行
references      ≤ 15 份、合计 ≤ 1800 行
新增一份 reference 前，先问能不能并进现有文件；不能并才新建
总数超预算时先合并/删除，再新增
```

**判断"该删"的三个信号**：

| 信号 | 动作 |
|---|---|
| 两条规则讲同一件事（措辞不同） | 合并，留判据更硬的那条 |
| 某条规则从未被触发过 | 删，或降级到项目规则 |
| 某份 reference 只对单个项目/单个工具成立 | 移到 `.workrules/`，不占通用预算 |

## 第 2 层：`.workrules/` 目录

新项目第一步建：

```
.workrules/
  rules.md        本项目新增铁律 + 对通用条款的推翻与理由
  tokens.html     本项目的 token 规范页
  audit/          本项目的审计规则（可含自定义阈值）
  stack.md        平台映射（单位、控件对应、平台特有约束）
  harness.json    机器可读的 harness 契约（栈/命令/端口/临时前缀），由 harness.mjs 校验
```

### rules.md 模板

```markdown
# 本项目规则

## 新增铁律（通用规范之外）
- [ ] <一句话规则>
  - 起因：<真实事故>
  - 判据：<怎么算违反>
  - 检查：<脚本/审计规则名>

## 对通用条款的推翻
- overrides: <条款名>
  - 本项目为什么不适配：<具体原因>
  - 替代做法：<用什么代替>
  - 何时可以恢复：<条件>

## 待回流（候选给第 3 层）
- <条款> — 出现于 <项目A>、<项目B>
```

### 读写规则

| 时机 | 动作 |
|---|---|
| 开工 | **先读 `.workrules/rules.md` 与 `harness.json`**，再读 SKILL.md |
| 换栈/加依赖清单 | 跑 `node scripts/harness.mjs --init`，清 todo，`--check` 绿 |
| 发现新类型问题 | 加进 `rules.md` 的「新增铁律」，同时加审计规则 |
| 通用条款做不了 | 加进「对通用条款的推翻」，写清理由 |
| 收工 | 看一眼有没有该回流的 |

## 换技术栈：先补 harness 契约，再谈映射表

换栈时第一件事不是写代码，是让 harness 认识这个栈：

```
node scripts/harness.mjs --init    识别新栈，更新契约
清 todo                            未知栈写 project.kind；补 gate 命令
node scripts/harness.mjs --check   绿了才开工
```

之后才是设计层的映射。铁律是「命中区够大」「不出屏」「弹层不越界」「动效分三层」。
换平台换的是**判据的单位**，不是原则。

| 原则 | Web | iOS | Android | 桌面（Win/macOS） |
|---|---|---|---|---|
| 命中区够大 | 44 px | 44 pt | 48 dp | 32–44 px（指针精度更高） |
| 不出屏 | 视口矩形 + `overflow` | 安全区 + 键盘避让 | `WindowInsets` | 窗口矩形 + 多显示器 |
| 弹层不越界 | Floating UI `flip`+`size` | `UISheetPresentationController` | `BottomSheet` + insets | 系统 menu / 自绘 + 边界钳制 |
| 动效三档 | 120/200/320ms | UIKit 默认节奏 | Material motion tokens | 系统动画优先 |
| 列表入场 | 只给前 12 项 | 可见 cell 才动 | 可见 item 才动 | 同 |
| 状态提醒 | 顶部胶囊 / 安全区 | 状态栏 / 灵动岛 | Snackbar | 系统通知区 |
| 数据体检 | 索引与文件对应 | 同 | 同 | 同 |

**只有"原则真的不成立"才走 overrides**，单位换算是 `stack.md` 的事。

## 第 3 层：什么值得回流

### 三个条件（满足任一）

| 条件 | 例子 |
|---|---|
| 同一条项目规则在 **≥2 个不同项目**出现 | "图标按钮必须有 aria-label" 在两个 Web 项目都立了 |
| 某条通用条款在 **≥2 个项目**被推翻 | "44 命中区" 在桌面端项目被推翻两次 → 降级为"按输入方式" |
| 发现**新的失败模式**（真实事故） | 长按误触删除 → 加"破坏性操作不能只有长按" |

### 不值得回流的

- 单个项目的命名约定
- 某个库的版本差异
- 个人审美偏好（除非用户反复提 ≥2 次）
- 一次性的业务规则

### 回流流程（照 `writing-skills` 的 RED-GREEN）

```
1. RED   用看不到本轮上下文的 subagent 跑同类场景，确认它会犯这个错
         记录它原话里的理由（rationalization）
2. GREEN 改 SKILL.md / references，条款直接针对那条理由
3. 验证  同一个 subagent 场景重跑，确认它现在按规则走
4. REFACTOR 它找到新漏洞就补，直到稳定
```

**没跑过 RED 就改 skill = 猜**。猜出来的条款往往打不中真实失败点。

## 版本、项目锁与升级

skill 有版本号（`VERSION`，与 SKILL.md 的 `metadata.version` 同步），项目用
`.workrules/harness.json` 的 `skill` 段锁住它。目的只有一个：**改了主 skill，
其他项目不能不知情**。

### 版本语义

| 变更 | 版本 | 项目侧影响 |
|---|---|---|
| hooks/scripts 行为、harness 契约 | major | 闸门红，必须 `skill-sync --update` |
| 新增/修改通用规则（文本） | minor | 下次读取生效；闸门提示落后 |
| 错字、死链、措辞 | patch | 无需动作 |

每次改完：更新 `VERSION` 与 `metadata.version`，并在 `CHANGELOG.md` 写清影响面
（规则文本 / hooks / harness 契约 / 仅文档）。

树哈希只覆盖可执行代码与规则文本；`VERSION`、`CHANGELOG.md`、`README.md`、`LICENSE.md`
不进树哈希，改说明材料不用发版。

### 锁与检查

项目锁记录 `version` / `treeHash` / 每个可执行资产的 hash / `patches`（已知本地补丁）/ `syncedAt`。

- `harness.mjs --check`：无锁 → warning；minor 落后 → warning；major 不一致 → problem。
- `hooks/session-check.mjs`（SessionStart）：开工时提示漂移，不阻断会话。
- `scripts/skill-sync.mjs --status`：一次列出所有本地项目的锁版本、内容与 hooks 漂移。
- 项目设置 `skill.autoUpdate: true` 时，SessionStart 会自动快进拉取并同步；离线 / 脏工作区 / 分叉跳过。

### 同步与本地补丁

项目还没有 `scripts/skill-sync.mjs` 时（首次接入），用 skill 内的副本引导一次：
`node "<skill 目录>/scripts/skill-sync.mjs" --update --project <项目根>`。
之后用项目内的副本即可。

在项目里跑 `node scripts/skill-sync.mjs --update`：

```
项目文件 == 上次同步的 base   → 覆盖
项目文件 != base（本地改过）   → 保留，写 <file>.upstream，退出码 1
项目文件不存在               → 复制
```

本地改动不静默覆盖。合并 `.upstream` 后再跑一次 `--update`。
首次接入时没有 base，旧副本会被当成"本地改动"；确认上游更完整的文件用
`--accept <技能相对路径>` 覆盖（自动留 `.bak-*`）。
人工合并完成后，用 `--resolve <技能相对路径>` 把当前本地版本登记为新的补丁基线（不复制上游）。
项目 `.gitignore` 加 `*.upstream` 与 `*.bak-*`，同步产物不进版本库。
可选资产（`inspect-system.mjs` / `clean-temp.mjs` / `temp-guard.mjs`）项目没有就不添加。
哈希按 LF 归一化，CRLF checkout 不会误报。

### 分叉的边界

- 整份复制 skill 正文不算"隔离"：Claude Code 的 personal 作用域优先级高于 project，
  同名副本不会被加载；而且 N 份副本会失去唯一的回流终点。
- 真正需要分叉的是单个可执行文件：按上面的 `.upstream` 流程处理，或把通用部分回流。
- 只有云端会话（只能看到仓库）才把 skill 随仓库提交；那是 vendored 模式，锁仍按同一套记录。

## 自检周期

每完成一个项目，或每 20 次交付：

```
1. 通读 .workrules/rules.md
   ├─ 标"这个项目特有"的 → 留在第 2 层
   └─ 标"其实通用"的，且 ≥2 个项目都有 → 回流候选

2. 通读 SKILL.md
   ├─ 从未被触发过的条款 → 降级或删（留着只会稀释注意力）
   └─ 被绕过过的条款 → 补 Red Flag，而不是加重语气

3. 看失败模式表
   └─ 本周期新增的事故 → 加进去（这是最有价值的部分）

4. 跑一次规则有效性自检
   └─ 抽 3 条规则，故意把代码改回错误状态，确认都会红（不会红的删掉）
```

## 反模式

| 做法 | 为什么错 |
|---|---|
| 项目一有问题就改 SKILL.md | 三个月后它变成八百行的许愿池 |
| 项目规则不写理由 | 下个人（或三个月后的你）不知道为什么，会推翻它 |
| 推翻通用条款但不记 overrides | 规范和现实脱节却没人知道 |
| 只加规则不删规则 | 规则越多越没人读，最后全体失效 |
| 改 skill 不跑 RED 验证 | 猜出来的条款打不中真实失败点 |

## 一个真实的演化例子

```
项目 A（Web）：为了不溢出让控件无限收缩 → 搜索框只剩一个字符
              → 立规则 narrow-control（控件宽 < 88）
项目 B（App）：窄屏下按钮被压成一排竖条，同样的问题
              → 确认是同类 → 回流 SKILL.md 铁律 2「不牺牲可用性换不溢出」
项目 C（桌面）：指针精度高，32px 按钮是合理的
              → overrides：44 命中区在桌面端降为 32
              → 同时说明"触屏模式仍用 44"
```

结果是：铁律变强了（更通用），而不是变臃肿了（平台差异进 stack.md）。
