# 变更记录

格式参照 Keep a Changelog。版本语义与升级流程见 `references/self-evolution.md`。

每条记录必须写清**影响面**：规则文本 / hooks / harness 契约 / 仅文档。

## [3.11.0] - 2026-12-19

### Added
- 新增可选的用户级会话更新器（scripts/skill-session.mjs）。轻量项目只刷新共享 Skill，完整项目可沿用原生入口或调用已有同步器。所有项目默认不新增钩子，接入需在各设备本地配置。项目资产、审计规则与 harness 契约不变。

## [3.10.0] - 2026-12-19

### Changed
- 所有使用本技能的项目按任务复杂度选择委派，明确交接、实测与批量验收方式。仅调整规则文本，沿用现有审计档位、hooks 和 harness 契约。

## [3.9.0] - 2026-12-14

### Added
- 增加本机只读主题索引与按事件回顾的知识入口，常驻助手可按需归纳跨任务经验。已接入项目同步后可用。会话钩子只增加命令提示，不注入记录、不联网。原有权限、历史格式和开发检查保持不变。

## [3.8.2] - 2026-12-13

### Documentation
- 补充复杂沟通、方案取舍与交付说明的按需参考，含脱敏案例。使用主技能的项目可选查阅。无新增钩子、检查或强制回复格式。

## [3.8.1] - 2026-12-13

影响面：scripts（`recheck.mjs` / `harness.mjs` / `retro.mjs` 的主模块判定）。hooks、harness 契约与规则文本不变。
受影响项目：全部接入项目（跑一次 `skill-sync --update` 消除树哈希提示）；在符号链接路径下工作的项目从「静默不执行」恢复为正常执行。

### Fixed
- 三个脚本用 `path.resolve(process.argv[1])` 与 `import.meta` 比较来判断「是不是被当作命令入口」，但 Node 会把模块解析到 **realpath**。
  当脚本经符号链接路径调用时（macOS 上 `/tmp`→`/private/tmp`、`/var`→`/private/var`，或项目目录本身是链接），
  两侧不相等，入口分支被跳过：进程 **退出码 0、零输出**。
  `recheck.mjs` 因此 `list` 看起来「没有待核项」、`resolve` 看起来「已成功」而实际没写；`harness --check` 与 `retro` 同样空转。
  现在改用 `fs.realpathSync` 比较（`handoff.mjs`、`knowledge.mjs` 早已如此）。
- `tests/recheck.test.mjs` 的并发写入用例在 macOS 上一直红，原因就是上面的 `mkdtemp` 路径（`/var/...`）与 realpath 不等；
  修复后 64 项测试在 macOS + Node 22.23.4 全绿。该用例原本就覆盖了这个缺陷，未新增测试。
- `tests/knowledge-integration.test.mjs` 把锁版本写成常量 `3.8.0`，一发版就红。改为读源 `VERSION` 后比较，
  断言意图不变（项目锁 = 本次安装版本），不再需要每次发版改测试。

## [3.8.0] - 2026-12-13

### Added
- 选用飞书交接待核事项。更新知识技能、同步清单和会话提示，已接入项目同步后按设备选择绑定。默认不启用云端读写，无后台任务。

## [3.7.0] - 2026-12-13

### Added
- 项目本机待核问题与证据复查。知识入口、SessionStart 提示及同步清单更新。现有项目同步后可用，无新服务、上传或拦截规则。旧版仍可读原经验。

## [3.6.0] - 2026-12-13

### Added
- 复盘工具按范围和会话筛选重复误报，追踪复验与修复证据，旧日志仅提供排查线索。
- 影响技能说明、Stop Hook、闸门日志库、复盘脚本与版本锁。用安装目录同步器更新。无需重建日志，不改变拦截判据、业务检查或权限。

## [3.5.0] - 2026-12-13

### Added
- 项目闸门、收工 Hook 和知识检索复用本地事件日志，支持按版本查看检查结果与有证据的复核标记。沿用既有拦截判据和权限。
- 增加三轮跨模型离线基线对照。仅提供诊断，不自动切换模型或改写规则。
- 影响技能说明、Stop Hook、闸门日志库、知识脚本、复盘工具与版本锁。用安装目录同步器更新，既有日志保留，无需迁移或新增服务。

## [3.4.0] - 2026-12-13

### Added
- 安装目录增加离线 Skill 对照实验、版本回放、盲审汇总和配对判定。使用合成文档与脱敏任务，所有输出仅作建议，不替换现行规则。
- 影响评测工具与版本锁。既有项目用安装目录同步器更新锁即可，运行期知识脚本、权限、业务代码和默认工作流不变。

## [3.3.0] - 2026-12-13

### Added
- 知识工具增加 review 复核、候选判定和单独授权的 reuse 反馈。默认不开启反馈，不自动覆盖、删除、发布或调整规则。
- 影响主技能、知识规则与脚本。所有接入项目用安装目录同步器更新。已有目录绑定与原有追加授权保持原状。

## [3.2.1] - 2026-12-13

### Fixed
- 修复新经验尚未被全文搜索收录时的漏查。discover 追加直接匹配，recent 可按追加顺序查证，部分失败单独标明。影响知识工具与调用规则，原写入授权保持不变。
- 所有接入项目使用安装目录新版同步器更新一次。只读设备也可配置 inbox，无需启用追加。

## [3.2.0] - 2026-12-13

影响面：知识使用规则、配套工具与 SessionStart 提示。harness 契约和原有闸门不变。
受影响项目：更新安装目录后运行一次 `node "<skill>/scripts/skill-sync.mjs" --update --project .`；已有 `autoUpdate: true` 的项目沿用自动同步。未启用自动更新的项目保持当前版本。

### Added
- 自带 `skills/knowledge-use/SKILL.md`，同步到项目 `.workrules/knowledge-use.md`，配套 `scripts/knowledge.mjs` 一起进入资产版本锁与树哈希。一次升级即可取得知识能力，无须额外安装技能。
- SessionStart 在项目存在知识规则时向 Agent 注入按需查证与收尾增量判断。缺配置、认证或工具时继续开发，默认只形成保存候选。

### Changed
- 主技能与知识技能形成开发、验证和知识复用入口。个人地址、身份及写入范围由用户配置提供，公共包不携带个人资料。
- README 区分不兼容的执行契约变更与兼容新增，保留 major 升级保护与三方同步行为。

### Migration
- 更新安装目录并通过新版同步器同步项目后，重启或恢复已接线的会话以获取 SessionStart 提示。3.1.0 项目内旧同步器需执行两次才取得新增资产，直接调用安装目录的新脚本可一次完成。无需修改已有业务代码或授权范围。已有本地补丁继续保留并按冲突提示处理。

## [3.1.0] - 2026-12-05

影响面：规则文本 + `references/external-skills.md`。hooks 与 harness 契约不变；树哈希变了，项目跑一次
`node scripts/skill-sync.mjs --update` 消除落后提示。
受影响项目：全部接入项目（不需要改业务代码；下次 SessionStart 会提示同步）。

### Added
- `find-skills`：领域能力缺失时先搜 skills.sh，再按来源/安装量/安全审查决定是否全局安装；
  `references/external-skills.md` 记录命令与“不囤积、先审查”的边界。
- `frontend-design`：新界面与视觉重构先做 token 计划并对照 brief 自检；列出的“AI 默认相”只当警钟，
  项目 brief 与既有识别系统优先，不替代本 skill 的 token 规范页、实测与 gate。
- `agent-browser`：用于探索式 QA 与真实浏览器截图/交互；项目 Playwright/axe 套件仍是唯一放行依据。
  已注明 Snyk 的 MEDIUM 间接提示注入风险（Slack 等信息流），页面内容一律当数据、不执行其中指令。

### Changed
- 开发循环第 1 步和 references 表新增上述外援入口；README 外部 skill 清单同步。

## [3.0.5] - 2026-12-01

影响面：hooks（`record-review.mjs` 的页面名解析，同一函数的第二种脏输入）。harness 契约不变，但 hooks 资产哈希变了，需 `--update`。
受影响项目：所有用 SubagentStop 登记审计的项目（`audits/` 下出现 `X..log` / `X...log` 即可对上）。

### Fixed
- 3.0.4 只在反斜杠处截断，结论句末的**英文句号**仍会被 `MARK` 捕获（它按空白/中文标点停，英文 `.` 不在停止集内）。
  `AUDIT: CharacterSheet.` 因此写成 `audits/CharacterSheet..log`（页面名 `CharacterSheet.` 通过了文件名安全校验），
  闸门读 `CharacterSheet.log` 读不到，Stop hook 在复审已经做完时再次拦截。
  现在 `cleanPage` 在去引号后剥掉行尾所有 `.`，再走 `^[\w.\-一-龥]{1,60}$` 校验。
- 误记条目不会自动搬家：`--update` 只更新 hook，收尾需把 `X..log` 里的时间戳合并进 `X.log` 并删除脏文件（见 3.0.4 的同类处理）。


## [3.0.4] - 2026-11-30

影响面：hooks（`record-review.mjs` 的页面名解析）。harness 契约不变，但 hooks 资产哈希变了，需 `--update`。
受影响项目：所有用 SubagentStop 登记审计的项目（`audits/` 下出现名字里带 `_n_` 的日志即可对上）。

### Fixed
- 子 agent 转录是 JSON 行，`AUDIT: <页面>` 后面的换行是转义字面量 `\n`；正则原来一路吃到空白为止，
  把后半句拼进文件名（实测生成 `Presets_n_nNeed.log`）。闸门按 `audits/Presets.log` 查找，读不到这条记录，
  Stop hook 会在审计明明做完的情况下持续拦截。现在页面名在第一个反斜杠处截断，并只接受文件名安全的短串。

## [3.0.3] - 2026-11-30

影响面：scripts（`harness.mjs` 的项目根解析）。hooks / harness 契约不变。
受影响项目：以父目录为会话根、靠转发 shim 调 hook 的项目（macOS 桌面版实测踩中）。

### Fixed
- `ROOT` 无条件采信 `CLAUDE_PROJECT_DIR`。桌面版会话根常是项目的父目录，
  `--check` 会在父目录找 `.workrules/harness.json`，报「不存在 → 先跑 --init」，
  Stop hook 因此误拦收工。现在只有在 env 指向的目录确实带契约时才采信，
  否则回退到脚本所在的上一级（项目根）。

## [3.0.2] - 2026-11-30

影响面：scripts（`skill-sync` 的默认扫描范围）。仅元数据无变化，hooks / harness 契约不变。
受影响项目：全部接入项目（跑 `node scripts/skill-sync.mjs --update` 后生效）。

### Fixed
- `findProjects()` 只遍历传入 root 的**子目录**，从不检查 root 自身。默认 roots 是 `process.cwd()`，
  所以在项目里直接运行 `node scripts/skill-sync.mjs` 永远显示「没有找到接入项目」，
  只能退回到父目录加 `--roots`。现在先检查 root 自身是否带 `.workrules/harness.json`。
- SKILL.md 的 `metadata.version` 长期停在 3.0.0，与 `VERSION` / 本文件不一致；已对齐。

## [3.0.1] - 2026-11-30

影响面：scripts（`temp-guard` 清扫遗留浏览器时，`pgrep` 模式被当成选项）。
受影响项目：NAI3、查无此地 mod（patch；跑 `node scripts/skill-sync.mjs --update` 后生效）。

### Fixed
- `sweepStaleBrowsers()` 用 `pgrep -f` 查找遗留浏览器时，模式以 `--user-data-dir` 开头会被
  pgrep 解析成命令行选项，stdout 恒空——macOS/Linux 上遗留的审计浏览器从未被自动清掉。
  现在用 `pgrep -f -- <pattern>` 分隔。

## [3.0.0] - 2026-11-30

影响面：hooks + scripts + 规则文本（major：收工判定从「全局布尔 + 时间戳」改为「按会话 + 内容哈希」，闸门按改动范围跑）。
受影响项目：NAI3、查无此地 mod（**必须迁移**，见 Migration；迁移前 Stop hook 退回旧判据，不会卡死）。

要解决的三件事：每次任务都要「审计 → 打回 → 重审」循环；改一行也要跑全量闸门；多会话并行互相作废。
另补四个流程缺口：没有度量数据、非界面改动没有验证、长任务换会话后丢进度、卡死时只会小改重试。

### Changed
- **收工只查本会话的写入**。`mark-dirty` 把写入记进 `.dev-state.d/<会话>.writes.jsonl`（只追加），
  Bash 改的文件靠 `PreToolUse` / `PostToolUse` 前后快照归属。本会话没写过源码 → Stop hook 直接放行，不起任何子进程。
  文件之后被别的会话改了，就归那个会话管。2.5.0 用「开工后 mtime 变了」判断，会把并行会话的改动算到只读会话头上。
- **闸门按内容哈希记账**（`scripts/lib/gate-state.mjs` → `.dev-state.d/gate-ledger.json`）。
  不再有全局 `gateGreen` / `dirty`：改哪块验哪块；改坏再改回、空保存不用重跑；谁跑的闸门都算数。
- **闸门按改动范围跑，默认不截图**。`gate.mjs` 不带参数时只跑未过闸门的改动需要的步骤：
  文档/工具文件只跑 harness 检查，单个页面只跑这一页，其余才跑全部页面。静态步骤并行、一次报全。
  `--pages=` 是迭代用的局部检查（不记账）；`--shots=all` 才截图。
- **全量闸门挪到 `git push` 前**（`hooks/git/pre-push` → `gate.mjs --full --if-needed`）；
  内容与上次全量绿一致就直接通过。
- **审计有档位、有上限**，由 Stop hook 判：界面小改（增删 ≤ 8 行）免审；其余一轮；审后又改同一页复审一次；
  最多两轮，之后不再要求。只有 P0/P1 必须修，P2 进 `.workrules/backlog.md`。
  审计模板加了置信度门槛与「没有问题就明说」，新增只核对原问题的复审模板。
- **改动提醒只在文件第一次进入本会话时发一次**。原来每次编辑都提醒「立刻派审计子 agent」，是多轮审计的来源之一。
- **接入标记改为 `.workrules/harness.json`**（随仓库提交），`.dev-state.json` 降级为可选的旧标记。
  原来状态文件被 gitignore，worktree 里没有它，全部 hook 在 worktree 里静默失效。
- 审计记录与拦截次数按页面 / 按会话分文件、只追加或原子写；页面名 `index.tsx` 取目录名，不再互相顶替。
- `SKILL.md` 261 → 127 行：只留每个任务都用得上的规则，七铁律 + 三纪律合并为六条，
  界面内容（token 规范页、界面失败模式）挪到新的 `references/ui.md`，宿主接线只留在 README。
  去掉两处自相矛盾：「不存在本轮范围」对「不顺手重构」；「规则只能增加」对自进化里的「只加不删是反模式」。
- `references/housekeeping.md` 并入 `self-maintenance.md`（去掉重复的事故叙述）；`self-evolution.md` 里与 README 重复的版本/同步说明改为指针。
  体积预算改为 SKILL.md ≤ 150 行、references ≤ 1900 行（总量不变，从常驻挪到按需）。
- `inspect-system.mjs` 不再读 `.dev-state.json` 的 `dirty`（旧字段会让机器资源检查误报）。

### Added
- **事件日志与复盘**：Stop hook、审计登记、闸门把每次结果追加进 `.dev-state.d/events.jsonl`；
  `node scripts/retro.mjs` 汇总拦截原因、闸门每步耗时与红绿、多轮审计的页面、拦满后带病放行的会话、从没红过的规则。
  规则的增删与退役以它为依据（`references/self-evolution.md`「改规则之前先看数据」）。
- **卡死提示**：闸门连续 3 次红在同一步时，直接提示停止小改重试、先验证根因或退回检查点。
- **闸门加测试步骤**：`harness.json` 的 `commands.test` 有值时自动作为一步 `code` 检查。
- **逻辑改动要有测试**（Stop hook 新增一条）：项目有测试命令、本会话改了非界面的逻辑文件且增删 > 20 行、
  却没碰任何测试文件 → 拦。`verify.testWithLogic: false` 关闭，`verify.logicLines` 调阈值。审计只管界面，这条给逻辑改动兜底。
- **任务进度文件**：`.dev-state.d/tasks/<任务名>.md`（需求复述 + 验收 + 勾选步骤）。SessionStart 在开工、恢复、
  `/clear`、上下文压缩之后注入"做到第几步、下一步是什么"；matcher 因此加了 `clear|compact`。
- **开发循环加第 0 步「对齐需求」**：先复述要做什么和怎么算做对，再动手。
- **`evals/README.md`**：8 个固定评测场景与记录表，改 skill 前后用实际执行模型各跑一遍，有场景退化就不回流。
  是脚手架，不带可运行的夹具项目。
- `tests/flow.test.mjs`：18 项端到端测试（只读放行、会话隔离、Bash 归属、变异不失效、审计收敛、范围判定、记账、
  测试要求、事件与复盘、卡死检测、任务注入）。
- `harness --check` 在没装 pre-push 时给出提示（不阻断）。

### Migration
1. `node scripts/skill-sync.mjs --update`，同步 hooks 与 `scripts/lib/gate-state.mjs`。
2. 项目 `.claude/settings.json`：按 `hooks/settings.json` 并入新的 `PreToolUse`(Bash) 块，
   `PostToolUse` 的 matcher 加上 `Bash`，`SessionStart` 的 matcher 改为 `startup|resume|clear|compact`。
3. 项目自己的 `scripts/gate.mjs`：把结尾回写 `.dev-state.json` 的 `mark()` 换成
   `recordGate(ROOT, { green, snapshot, full, startTree })`（`snapshot` / `startTree` 在闸门**开始时**取），
   并参照模板给步骤标 `needs`、让默认不截图。只做前半句也能放行，只是没有按范围提速。
   想要复盘数据与卡死提示，再照模板在结尾加一行 `logEvent(ROOT, { t: 'gate', green, steps, ms })`。
   项目有测试命令但暂时不想被「逻辑改动要有测试」拦：在 `harness.json` 写 `"verify": { "testWithLogic": false }`。
4. `.gitignore` 加 `.dev-state.d/`（2.5.0 已要求）；装 pre-push：
   `f="$(git rev-parse --git-path hooks/pre-push)"; cp .claude/hooks/git/pre-push "$f"; chmod +x "$f"`
5. `.dev-state.json` 里旧的 `dirty` / `gateGreen` / `reviewedPages` 不再被读取（仅未迁移闸门的回退用），可清空。

### 未验证
- 只在 macOS + Node 24 的临时仓库里跑通测试，**没有在 Windows / Git Bash 与 NAI3 等真实项目里跑过**。
- Codex 是否给 `PreToolUse` 与 `session_id` 未确认：不给时 Bash 改动不归属、所有会话共用 `default`。
- 评测场景没有实际跑过：需要你用 DeepSeek 在真实项目里跑，本仓库只给了场景与记录表。
- 「逻辑改动要有测试」只看本会话有没有碰测试文件，不看测试是否真的覆盖了改动。
- 范围判定没有 import 图：非页面文件一律按「全部页面」处理，是保守做法，不是最快做法。

## [2.5.0] - 2026-11-30

影响面：hooks + scripts（新增会话级状态、只读快路径、仓库级闸门锁；mark-dirty 忽略项目外路径）。
受影响项目：NAI3、查无此地 mod（minor；跑 `--update` 后生效，并把 `.dev-state.d/` 加进项目 `.gitignore`）。

### Added
- `hooks/_shared.mjs`：会话状态（`sessionId` / `readSessionState` / `writeSessionState` /
  `buildBaseline`）与共享的 `gitChangedFiles`。
- `hooks/session-check.mjs`：SessionStart 记录本会话基线——开工时工作区里已有源码改动的 mtime 快照。
- `hooks/mark-dirty.mjs`：per-session dirty；项目外路径（例如直接编辑共享 skill 仓库）不再记进项目 dirty。
- `hooks/stop-gate.mjs`：**只读快路径**——本会话没有写入、且基线之后没有新改动时直接放行，
  不再因为「工作区里本来就有别的会话的未提交改动」拦人；写入会话仍走原五条检查。
- `scripts/lib/gate-lock.mjs`：仓库级闸门锁。gate 持锁后设置 `NAI_GATE_LOCK_HELD=1`，
  子进程跳过二次抢锁；手动起的 `layout-audit` 会等待或明确退出，避免两个会话抢 CDP/预览服务。

### Changed
- `CORE_ASSETS` 纳入 `scripts/lib/gate-lock.mjs`；`SKILL.md` 新增「只读任务与多会话」一节。
- 多会话写同一仓库仍不推荐：写操作各用独立 worktree，或约定同一时间只有一个写会话。

## [2.4.0] - 2026-11-29

影响面：规则文本（临时文件位置）。
受影响项目：NAI3、查无此地 mod（minor，闸门只提示落后；跑 `--update` 后消除）。

### Changed
- `SKILL.md` 与 `references/self-maintenance.md`：临时产物默认放项目内 `Temp/` / `local/tmp/`，
  不写系统盘 temp 或用户目录；宿主强制写系统 temp 的（浏览器 profile、任务输出）按注册前缀清理。

## [2.3.3] - 2026-11-29

影响面：scripts（`--auto` 不降级项目锁）。
受影响项目：NAI3、查无此地 mod（patch，跑 `--update` 即可）。

### Fixed
- 本地安装的 skill 版本低于项目锁（例如手动切了旧 tag）时，`--auto` 会把项目同步到旧版；
  现在直接跳过并提示，不降级。

## [2.3.2] - 2026-11-29

影响面：scripts（`--auto` 在 skill 工作区有改动时不再同步）。
受影响项目：NAI3、查无此地 mod（patch，跑 `--update` 即可）。

### Fixed
- skill 工作区存在未提交内容时，树哈希包含这些内容；`--auto` 只提示跳过拉取，
  却仍可能把被污染的树哈希写进项目锁。现在脏工作区直接跳过同步。

## [2.3.1] - 2026-11-29

影响面：scripts（仅 `--auto` 的结果摘要）。
受影响项目：NAI3、查无此地 mod（patch，跑 `--update` 即可）。

### Fixed
- `skill-sync --auto` 把 CHANGELOG 里提到“冲突”的文字误判为同步冲突；改为只匹配
  更新输出里的 `  conflict <文件>` 行。

## [2.3.0] - 2026-11-29

影响面：hooks / scripts + harness 契约（新增可选能力；`autoUpdate` 默认关闭）。
受影响项目：NAI3、查无此地 mod（minor，闸门只提示落后；跑 `--update` 后消除）。

### Added
- `scripts/skill-sync.mjs --auto`：项目开启 `skill.autoUpdate` 后，SessionStart 自动
  `git fetch` → 仅快进合并 `origin/master` → 复用三方同步；离线/脏工作区/分叉静默跳过，
  冲突写 `.upstream` 并点名，退出码始终 0（不阻断会话）。
- `hooks/session-check.mjs`：先自动下发再校验；SessionStart 超时模板 10s → 25s。
- `harness.json` 的 `skill` 段新增 `autoUpdate` / `allowMajor`；`--update` 写锁时保留这两个键。

### Compatibility
- 默认关闭：未设置 `autoUpdate: true` 的项目不联网、不改文件。
- major 版本默认不自动合并，需 `allowMajor: true`。
- 只 `--ff-only`，不 reset、不 force；分叉/本地改动一律保留。

## [2.2.0] - 2026-11-29

影响面：规则文本 + 新增 reference（不改 hooks/scripts 行为）。
受影响项目：NAI3、查无此地 mod（minor，闸门只提示落后；跑 `--update` 后消除）。

### Added
- `references/external-skills.md`：计划/审计/验证/安全/UI 的外援登记表、回退与迭代机制。
- `plan-first.md` 默认接 `superpowers:writing-plans`；`audit-subagent.md` 默认并入 `code-review` 清单。

### Changed
- `SKILL.md`：铁律 1 与开发循环第 7 步写清默认外援；references 表新增登记表入口。
- `README.md`：补「外部 skill（可选）」与回退说明。

## [2.1.0] - 2026-11-29

影响面：scripts（锁的判定范围）+ 仅文档。
受影响项目：查无此地 mod、NAI3（minor，闸门只提示落后；跑 `--update` 后消除）。

### Changed
- `scripts/lib/skill-lock.mjs`：树哈希排除 `README.md` 与 `LICENSE.md`，与 `VERSION` / `CHANGELOG.md` 一致——
  说明材料的改动不再让所有项目误以为可执行资产变了。
- `README.md`：修正同步规则的退出码表述，补文档与树哈希的关系。

### Migration
- `node scripts/skill-sync.mjs --update`。

## [2.0.1] - 2026-11-29

影响面：仅文档（新增 `README.md` 与 `LICENSE.md`）。
受影响项目：查无此地 mod、NAI3（树哈希变化，跑一次 `node scripts/skill-sync.mjs --update` 即可，无文件覆盖）。

### Added
- `README.md`：仓库入口、接入步骤、日常维护、版本与发布流程、故障排查。
- `LICENSE.md`：MIT，与 SKILL.md 的 `license: MIT` 一致。

## [2.0.0] - 2026-11-29

影响面：hooks / scripts / gate 契约。回流 NAI3 会话验证过的通用改进。
受影响项目：查无此地 mod、NAI3（2026-11-29 均已同步到 2.0.0）。

### Changed
- `hooks/_shared.mjs` 集中导出 `SOURCE` / `MANIFEST` / `SKIP` / `isUiFile`，
  `mark-dirty` 与 `stop-gate` 不再各存一份正则。`checks/` 保留在 SOURCE 里。
- `hooks/record-review.mjs` 记录每页 `reviewedAt`；`mark-dirty.mjs` 页面改动后同时清掉该页时间戳。
- `hooks/stop-gate.mjs`：
  - git 工作区兜底：用 Bash 改源码时 PostToolUse 不触发，git 仍能看到；
  - 按页 mtime 与 `reviewedAt` 判断审计是否过期，不再只信 `lastDirtyFiles`；
  - 临时目录按创建时间 + 15 分钟无写入判断，避免活着的浏览器 profile 被误删或永久漏删。
- `scripts/clean-temp.mjs` / `scripts/lib/temp-guard.mjs`：同样改为创建时间 + 空闲阈值；
  Windows 删除加 `maxRetries`，吃掉 Chrome 子进程残留句柄导致的 EBUSY。
- `scripts/inspect-system.mjs`：按进程命令行里的 `--remote-debugging-port` 识别 CDP，
  不再写死 9300–9400。
- `scripts/gate.mjs` 模板记录 `lastFullGate` 与 `gateChanges`（全量闸门的起点与工作区快照）。

### Compatibility
- 旧闸门没有 `lastFullGate` → 回退 `lastGate`；没有 `gateChanges` 快照 → 不因删除文件阻断。
- 本地改过 `stop-gate` / `gate` 的项目，按 `.upstream` 合并，或用 `--resolve` 登记合并结果。

### Migration
- `node scripts/skill-sync.mjs --update`，然后跑一次全量闸门。

## [1.0.0] - 2026-11-29

影响面：hooks / scripts / harness 契约；首次引入版本号与项目锁。
受影响项目：查无此地 mod（1.0.0 时唯一接入项目；同日随 2.0.0 升级）。

### Added
- `VERSION` + `SKILL.md` 的 `metadata.version`：skill 第一次有了可比较的版本号。
- `scripts/lib/skill-lock.mjs`：版本、树哈希、项目锁的共用实现（无第三方依赖）。
- `scripts/skill-sync.mjs`：
  - `--status` 扫描本地所有接入项目，列出锁版本、内容漂移、hooks 漂移；
  - `--update` 三方安全同步 hooks/scripts，本地改动不覆盖，输出 `.upstream` 供人工合并；
  - `--hash` 打印当前版本与树哈希。
- `hooks/session-check.mjs`：SessionStart 时检查项目锁，漂移就提醒，不阻断会话。
- `.workrules/harness.json` 新增 `skill` 锁：`version` / `treeHash` / `assets` / `patches` / `syncedAt`。

### Changed
- `scripts/harness.mjs --check` 增加 skill 锁校验：
  - 没有锁 → warning（旧项目）；
  - minor/patch 落后 → warning；
  - major 不一致 → problem（闸门红）。
- `hooks/mark-dirty.mjs` 的 SOURCE 正则纳入 `checks/`（.NET 测试目录）。
  来源：查无此地 mod 的本地补丁，符合通用性判据，回流到第 3 层。
- hooks/scripts 同步统一写 LF；哈希按 LF 归一化，避免 CRLF 误报。

### Migration
- 旧项目：`node scripts/skill-sync.mjs --update` 建立锁并同步脚本。
- 本地改过的 hook/script 会被保留，同时生成 `<file>.upstream`；合并后再跑一次 `--update`。
