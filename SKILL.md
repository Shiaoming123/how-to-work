---
name: how-to-work
description: 审计闸门驱动的产品开发规范（HowToWork）。开发或改动产品的任何一层（交互、UI、组件、布局、动效、数据存储、接口封装）、给项目搭质量闸门与可复用规范、或让规范随项目演进时使用。触发场景：新项目启动、新功能、加控件/页面/交互、修溢出错位、改响应式、被反馈"不专业/不像成品"、同类问题反复出现、换技术栈（Web→App/桌面/CLI）、把某个项目的经验沉淀成流程。
license: MIT
metadata:
  version: "2.5.0"
---

# 审计闸门驱动的产品开发

## 这套东西解决什么

缺陷分两类：一类肉眼能看出，一类看不出。对比度 1.1:1、命中区 44×20 差 24px、
抽屉压住关闭按钮 44×44——第二类只能靠测量发现。所以审计不是锦上添花，是唯一真相来源。

产出也分两层：表层是产品功能，底层是**让"专业"可执行、可检查、可自生长的流程**。
流程才是主产物；功能只是它的第一个试验田。

## 七条铁律

任一条被跳过，产出的都是"看起来做完、实际不专业"的东西。

1. **先 plan 再动手** —— 会碰 3 个以上文件、有依赖顺序、或"修一处可能坏另一处"时，先把全貌列清楚：涉及谁、分几层、谁先谁后、每步用什么数值验收。默认先用 `superpowers:writing-plans` 出计划，再按 plan-first 补齐验收字段；直接上手改的结果是改一处坏一处（真实案例：补命中区 → 撑高头部 → 溢出 → 回退重来）。详见 `references/plan-first.md`。
2. **先找现成方案，再动手** —— 页面、控件、交互、数据存储、接口封装，互联网上都有人做过且做得更好。自己从头想的，九成不如业界的。
3. **不自己发明有名有姓的东西** —— 开关、抽屉、分段控件、下拉、虚拟列表、乐观更新、鉴权刷新，全都有权威规格或成熟实现。抄，不要造。
4. **一次缺陷换一条规则** —— 修完立刻把这类问题变成可自动检测的规则。规则只能增加，不能删。同一个问题第二次出现说明流程失效。
5. **一次做到底** —— 能做的优化当场做完再汇报。**不存在"本轮范围"**：skill 和 hook 里都没有这个概念，自己划一条线把问题留到下一轮是找台阶。
6. **产物可知、无用即清** —— 自己产出的每个文件/目录/进程都要说得清位置和体量；临时产物当场删。**规范没有强制力等于没写**，所以落到四层：`scripts/inspect-system.mjs`（探针：现在占了什么）、`scripts/lib/temp-guard.mjs`（建目录即注册清理）、`scripts/clean-temp.mjs`（清历史遗留）、Stop hook 第 4 条（收工前按探针结果拦）。实测代价：审计脚本从不清理浏览器 profile，累积 **610 个目录 / 229 GB** 把 C 盘撑爆，靠用户来说才发现。详见 `references/self-maintenance.md` 与 `references/housekeeping.md`。
7. **闸门全绿 + 独立审计才算完成** —— 自己看不算证据。命令退出码、实测数值、另一个 agent 的校核结果才算。

## 宿主接线（Claude Code / Codex / cloud）

规范不绑定宿主。铁律、闸门脚本、dirty 状态都不变；变的只是「谁在什么时候调用它」。

| 宿主 | skill 放哪 | hooks 怎么接 | 关键差异 |
|---|---|---|---|
| **Claude Code**（本地/桌面） | `~/.claude/skills/how-to-work/` 或项目 `.claude/skills/` | 项目 `.claude/settings.json` 的 `hooks` 块 | 命令用 `$CLAUDE_PROJECT_DIR`；`SubagentStop` 只给最终消息，所以审计子 agent 要在最后一行写 `AUDIT: <页面名>` |
| **Codex CLI** | `~/.codex/skills/how-to-work/` | `~/.codex/hooks.json` 或项目 hooks 文件（同样 PascalCase 事件名） | 没有 `CLAUDE_PROJECT_DIR`；脚本会从自身位置向上找 `.dev-state.json` |
| **Cloud session** | 提交到仓库的 `.claude/skills/`（随仓库分发） | 仓库里的 `.claude/settings.json` 随 clone 生效 | 项目必须是 git 仓库；装在 `~/.claude` 的本地副本不会跟过去 |

**接入四件事**：

```
① skill 目录放到宿主的 skills 下（Claude Code 要求 name 全小写连字符、与目录同名）
② hooks/ 复制到项目 .claude/hooks/；hooks/settings.json 并进项目 .claude/settings.json
③ scripts/dev-state.template.json → 项目根 .dev-state.json；scripts/gate.mjs 按项目改 STEPS
   （第 0 步的 harness --check 不要删）
④ scripts/harness.mjs 与 scripts/lib/ 一起复制，跑 node scripts/harness.mjs --init，
   把 .workrules/harness.json 的 todo 清空 —— --check 绿才算接入完成
```

**接入后维护**：skill 有版本号与项目锁。更新后用 `node scripts/skill-sync.mjs --update`
同步 hooks/scripts 并更新 `.workrules/harness.json` 的 `skill` 锁；`--status` 一次查看所有本地项目。
漂移检查由 `harness --check` 与 SessionStart hook 共同完成，规则见 `references/self-evolution.md`。

**没有 hooks 时**：铁律与状态文件照旧，只是"收工拦截"退化成自查清单——
收工前手动确认 `dirty` 为空、`gateGreen=true`、改过的页面都在 `reviewedPages` 里、`node scripts/inspect-system.mjs` 无问题、`node scripts/harness.mjs --check` 通过。

### 栈自适配：契约，不是枚举

不预置"所有技术栈"的适配表——那永远不全，也会把 skill 撑成工具包。
每个项目把认识写进 `.workrules/harness.json`：`node scripts/harness.mjs --init`
从特征文件识别已知栈并生成草稿，`--check` 校验它存在、不过期、没有 todo。
闸门第一步与 Stop hook 都调用 `--check`，所以"忘了适配"会直接红。

**未知栈不阻断**：init 把它列成 todo，agent 补 `project.kind` 与闸门命令即可。
只有同类栈专属探针在 **≥2 个项目**复现，才回流 `scripts/lib/stack-probes.mjs`——
扩展点只有 STACKS 一处，不是每个框架一个开关。

## 项目启动：先定 token 规范页

**只有存在视觉表面的项目才走这一步**（纯后端/CLI 跳过，但"限制只有一处定义"仍然适用）。

在写第一行业务代码之前，先产出 `design-tokens.html`（单页、可直接浏览器打开）。
规范页之前的每一步都只允许「读与检索」：

```
第 0 步  .dev-state.json + 四个 hook（机械兜底，不是产物）
第 1 步  检索现成方案，留下来源证据（references/recon-first.md）
第 2 步  design-tokens.html ← 第一份产品产物
第 3 步  tokens.css（只出变量，与规范页同一次提交）
第 4 步  第一行组件代码
```

规范页必含：颜色（语义名、明暗两套、对比度实测）、字体、间距、圆角/阴影/模糊、
动效（时长与曲线各三档）、每个可复用控件的成品样式与全部状态。
此后只允许引用 token，不允许写裸值；规范页是唯一权威。详见 `references/design-tokens.md`。

## 开发循环（每一步都不可省）

```
1. 检索现成方案     → references/recon-first.md
2. 定位现有实现     → 先读代码，别重写
3. 实现（最小改动） → 只解决当前问题，不顺手重构
4. 加/更新审计规则  → 如果是新类型缺陷
5. L0 审计          → 只跑受影响的页
6. 反向验证规则     → 改回错误状态，确认会红
7. 独立审计子 agent → references/audit-subagent.md（默认并入 code-review 清单；结论最后一行写 AUDIT: <页面名>）
8. L2 闸门          → 全绿
9. 回填规范页 + 记录 → 版本节写清取舍
```

**第 7 步不可跳过**：它看不到你的推理过程，只看到成品。自己审自己会漏掉自己的假设。

## 状态文件与 hooks

长上下文会让规则被稀释。两个机械手段兜住。

### 状态文件

项目根 `.dev-state.json`，由 hooks 与闸门自动维护：

```json
{
  "dirty": ["web/src/pages/Create.tsx"],
  "lastGate": "2026-11-28T18:05:00Z",
  "gateGreen": true,
  "reviewedPages": ["Gallery"],
  "lastDirtyFiles": ["web/src/pages/Create.tsx"],
  "stopBlockCount": 0
}
```

**每次开始工作先读它**，不用凭记忆判断"上次改了什么、审没审"。
耐久事实（栈、命令、常驻端口、临时前缀）在 `.workrules/harness.json`，
由 `scripts/harness.mjs --check` 校验；`.dev-state.json` 只存运行时状态。

### 四个 hook 与五条硬约束

| 事件 | 脚本 | 作用 |
|---|---|---|
| `SessionStart` | `session-check.mjs` | 开工时比对项目锁与已安装 skill（版本/哈希/本地补丁），只提醒不阻断 |
| `PostToolUse` | `mark-dirty.mjs` | 命中源码就记进 `dirty`；界面文件同时**清掉旧审计记录**（审的是旧代码，不算数）；立即提醒派 agent |
| `Stop` | `stop-gate.mjs` | 五道拦截：`dirty` 非空 / `gateGreen=false` / 改过的页面缺审计 / 机器资源有遗留（项目有 `inspect-system` 则用全景结果，否则扫超过 1 小时的 temp 目录）/ harness 契约未适配（缺失、过期或有 todo）；最多拦 3 次防死循环 |
| `SubagentStop` | `record-review.mjs` | 从子 agent 的最终消息/描述/转录里读 `AUDIT: <页面名>`，写进 `reviewedPages` |

**五条硬约束**（脚本已实现，改脚本时别破坏）：

1. **没有 `.dev-state.json` 就什么都不做**——不创建、不阻断。这样 hook 可以安全地全局安装。
2. **找项目根按 `CLAUDE_PROJECT_DIR` → 脚本位置 → cwd 的顺序**，不依赖 hook 从哪启动。
3. **闸门必须回写状态**：成功 → `dirty=[]`、`gateGreen=true`；失败 → `gateGreen=false`。
   缺了这段，"跑完闸门自动放行"就是假的，Stop hook 会永远拦人。
4. **机器资源检查不误伤在跑的任务**：项目有 `scripts/inspect-system.mjs` 就调它的全景结果；
   没有则退回扫契约的 `tempPrefixes`（旧项目回退 `.dev-state.json`）。两种都只把**超过 1 小时**的临时目录算问题，正在跑的审计不算。
5. **栈适配不靠记忆**：`.workrules/harness.json` 由 `harness.mjs --check` 校验，
   闸门第一步与 Stop hook 都调用它；契约缺失、过期或有 todo 视同未接入。

### 只读任务与多会话（2.5.0）

- 每个会话在 `.dev-state.d/<session_id>.json` 记录开工基线、per-session dirty 与审计；
  Stop hook 只用**本会话的写入**判断，工作区里原有的 dirty 不再算到这个会话头上。
- **只读会话不触发闸门/审计**：本会话没有写入、且基线之后没有新改动时直接放行。
  查询、调研、只跑审计不写源码的任务都属于这一类。
- **同一仓库同一时间只跑一个闸门**：`scripts/lib/gate-lock.mjs` 提供仓库级锁；
  gate 持锁后通过 `NAI_GATE_LOCK_HELD=1` 让子进程跳过二次抢锁。手动起的浏览器审计会被锁挡住。
- 多会话同时**写**同一个仓库仍不推荐：各用独立 worktree，或约定同一时间只有一个写会话。
  共享 `.dev-state.json` 的 `gateGreen` / `reviewedPages` 仍是全项目状态，不按会话隔离。
- `.dev-state.d/` 必须加进项目 `.gitignore`（会话状态是本地运行时数据）。

## 完成判据（六条全满足）

1. **功能通**：主流程能走完，错误路径有提示，中断能恢复
2. **闸门绿**：类型 / 构建 / 一致性 / 数据体检 / 布局体检全部通过
3. **独立审计过**：换上下文的子 agent 审过，P0/P1 全部修完
4. **规范页同步**：新用到的 token、新组件、新交互都回填
5. **优化已做完**：没有"留待确认"的项
6. **证据可核对**：命令输出、实测数值、截图路径都在汇报里

**汇报形态**：结论 + 关键数值 + 证据位置 + 有意的取舍。不要过程流水账、不要"还剩几项"、不要"要不要继续"。

**只有三种情况允许停下来问**：不可逆且有外部影响；产品的价值判断；关键信息缺失且无法推断。
技术方案、实现细节、优化取舍、优先级——都自己决定。

## 自进化：三层结构

```
第 1 层  通用铁律        SKILL.md           跨项目不变
第 2 层  项目规则        .workrules/        每个项目自己长
第 3 层  本 skill 本体    SKILL.md / refs    ≥2 个项目复现才回流
```

当次对话的临时判断**不是一层**——不沉淀，也不写进任何文件。
所有规则都往第 1 层塞，三个项目后它就会变成没人读的八百行；第 2 层是缓冲，第 3 层只收真正通用的。

**体积预算（防膨胀）**：

```
SKILL.md        ≤ 250 行
references      ≤ 15 份、合计 ≤ 1800 行
新增 reference 前，先问能不能并进现有文件；不能并才新建
总数超预算时先合并/删除，再新增
```

**回流判据**：同一条规则在 ≥2 个项目出现，或某条通用条款在 ≥2 个项目被推翻，
或发现新的失败模式（真实事故）。回流前必须先跑 RED（子 agent 基线）再 GREEN。

项目规则目录：`rules.md`（新铁律 + overrides）、`tokens.html`、`audit/`、`stack.md`。
**读规则顺序：先 `.workrules/rules.md`，再 SKILL.md。** 详见 `references/self-evolution.md`。

## 三条纪律

1. **证据必须新鲜** —— 没有在**本条消息里**跑过的验证，不能用来声称通过。断言"通过/修好/完成"时，往上翻三条消息以内必须有对应的命令输出。
2. **独立问题域，一个 agent 一个** —— 互不依赖的审计/排查**并行派**，每个 prompt 自包含（它看不到你的对话），并写明"你只负责 X，不要动 Y"。
3. **收到反馈先验证，不做情绪回应** —— 复述要求 → 对代码/实测验证 → 判断是否适用 → 给技术性回应。禁止"你说得完全对！"、禁止没验证就照着改。
   真实案例：用户说"图库筛选出 0 张"，实际是列表截断，不是筛选逻辑。

## 快与稳

- **快**靠分层与并行：改一个页面只跑那一页；多个独立页面并行派。**稳**靠同一套闸门，不允许"这次特殊"。冲突时稳优先。
- **产物零歧义**：同类脚本合并成带参数的一个；一次性脚本用完即删；中间产物进项目内 `Temp/` 或 `local/tmp/`（不写系统盘 temp / 用户目录）并写进 gitignore；宿主强制写系统 temp 的（浏览器 profile、任务输出）按注册前缀收工前清理。不留 `TODO`、注释掉的死代码、`v2/new/old` 后缀。
- **优化必须可验证**：说"变快了"就给前后耗时，说"省了请求"就给请求数对比。没有数字的优化等于没做。

## 常见失败模式（都是真实事故）

| 症状 | 真实原因 | 正确做法 |
|---|---|---|
| "开关看着怪" | 自己发明尺寸，拇指比例失衡、单层阴影没体积感 | 查平台规格：51×31 / 15.5 / 拇指 27 / 双层阴影 |
| "开关的圆点不见了" | 伪元素 `absolute` 但父元素没 `position: relative` | 给宿主补定位上下文 |
| "搜索框只剩一个字母" | 为修溢出加了 `min-width: 0` 让控件无限收缩 | 容器 `flex-wrap` + 控件设**下限** |
| "下拉超出了屏幕" | 写死 `bottom: 100%` + 固定高度 | Floating UI / Radix Popover 的 `flip` + `size` |
| "改完这儿坏了那儿" | 没加规则，同类问题在别处还在 | 一次缺陷换一条规则，全站扫 |
| "明明没重叠却报重叠" | 动画中间态被量到 | 测量前 `document.getAnimations().forEach(a => a.finish())` |
| "审计红但看着没问题" | 对比度、命中区肉眼看不准 | 相信数值；先怀疑夹具，再怀疑规则 |
| "为了不溢出牺牲可用性" | 把溢出问题转成压缩问题 | 溢出用换行/滚动解决，绝不用压缩 |
| "做到一半问用户要不要继续" | 把判断权推回给用户 | 自己做决定、自己推进、最后一次性汇报 |
| "C 盘怎么没空间了" | 审计脚本从不清理临时 profile | 建目录即注册清理 + 收工扫 `%TEMP%` |

## Red Flags —— 看到立刻停

- 正在写的数值（尺寸/色值/曲线）说不出出处
- 为了让检查通过而缩小、隐藏、绕过元素
- "这个规则应该没问题"，但没反向验证过
- 修完没跑审计，凭肉眼说"看起来好了"
- 同一个问题第二次出现 / 用户已经提过一次同类问题
- 准备向用户确认"要不要继续" / 准备汇报"还剩几项没做"
- 准备"先交一版再优化"（半成品会消耗用户的判断力）
- 批量改完再一起测（出问题不知道是哪一处）
- 给静态内容批量加动画（首屏只给前 12 项）
- 规则写成"尽量"（审计规则必须是布尔判定）

任何一条命中，回到铁律。

## references

| 主题 | 文件 |
|---|---|
| 先 plan 再动手 | `references/plan-first.md` |
| 检索现成方案 | `references/recon-first.md` |
| REA / scrapling 逆向与爬取 | `references/recon-rea-scrapling.md` |
| 人因与可用性 | `references/human-factors.md` |
| 布局稳定性 | `references/layout-stability.md` |
| 动效审计 | `references/motion-audit.md` |
| 审计可信度（变异/夹具/交叉验证） | `references/audit-trust.md` |
| 自维稳（探针/拦截/清理 + harness 契约与栈自适应） | `references/self-maintenance.md` |
| 收尾清理 | `references/housekeeping.md` |
| token 规范 | `references/design-tokens.md` |
| 审计规则 | `references/audit-rules.md` |
| 独立审计子 agent | `references/audit-subagent.md` |
| 闸门 | `references/gate.md` |
| 自进化 | `references/self-evolution.md` |
| 外援 skill 登记与回退 | `references/external-skills.md` |
