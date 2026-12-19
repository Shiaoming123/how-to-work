# how-to-work

> 审计闸门驱动的产品开发规范 —— 给 AI 编码代理装上一套可执行、可检查、可自生长的开发流程。

**版本** 3.9.0 · **许可** MIT

## 这是什么

`how-to-work` 是一个 Agent Skill。规则文本告诉代理「怎么做」，hooks 与 scripts 负责「做不到就拦」——
不依赖代理自觉，也不绑定具体技术栈。

接入后，项目会在五个时机获得机械保障：
状态全部在 `.dev-state.d/`，按会话与内容哈希记：只读任务不触发检查，并行会话互不作废。

| 时机 | 脚本 | 作用 |
| --- | --- | --- |
| 开工 | `hooks/session-check.mjs` | 比对项目锁与已安装 skill，版本/树哈希/本地补丁漂移就提醒，不阻断 |
| 改动 | `hooks/mark-dirty.mjs` | 记下**本会话**写了哪些源码及写完时的内容哈希（Bash 靠前后快照归属） |
| 收工 | `hooks/stop-gate.mjs` | 只查本会话的写入：过没过闸门、审计档位、机器资源、栈契约；最多拦 3 次 |
| 审计 | `hooks/record-review.mjs` | 从子 agent 的 `AUDIT: <页面名>` 记录独立审计结论 |
| 推送 | `hooks/git/pre-push` | 全量闸门；内容与上次全量绿一致就直接通过 |

规则正文在 [SKILL.md](SKILL.md)；设计背景、失败模式与真实事故在 [references/](references/)。
本 README 只负责三件事：**怎么接入、怎么维护、怎么发版**。

## 仓库结构

```text
.
├── SKILL.md              # 规范正文（通用铁律、开发循环、完成判据；界面细则从 references/ui.md 进）
├── VERSION               # 版本号，与 SKILL.md 的 metadata.version 同步
├── CHANGELOG.md          # 变更记录：影响面 + 受影响项目
├── hooks/                # 宿主的四个 hook、settings 模板、git pre-push
├── scripts/              # harness 契约、闸门模板、版本同步、探针与清理
│   └── lib/              # skill 锁、栈识别、临时目录守卫、闸门锁与闸门台账
├── tests/                # 端到端测试：node --test tests/*.test.mjs
├── evals/                # 固定评测场景：改 skill 前后各跑一遍，防止行为退化
├── skills/knowledge-use/ # 自带知识检索与沉淀技能，独立加载时也能使用
└── references/           # 按需加载的细则（plan、recon、审计、动效、自进化……）
```

可执行资产（`hooks/` 与 `scripts/`）会被复制进接入项目；知识技能同时复制到 `.workrules/knowledge-use.md`。主 `SKILL.md`、`references/` 由宿主按需加载。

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
- `.gitignore` 追加：`.dev-state.d/`、`*.upstream`、`*.bak-*`
  （接入标记是随仓库提交的 `.workrules/harness.json`，worktree 里同样生效；旧的 `.dev-state.json` 可留可删）
- 装推送前的全量闸门：
  `f="$(git rev-parse --git-path hooks/pre-push)"; cp .claude/hooks/git/pre-push "$f"; chmod +x "$f"`

### 4. 定制闸门

`scripts/gate.mjs` 的 `STEPS` 按项目改（类型检查、构建、测试、布局体检等），每步标 `needs`：
`always`（任何改动都跑）/ `code`（有代码改动才跑）/ `ui`（需要浏览器审计才跑）。
**第一步的 `harness --check` 不要删**——它是「栈适配没忘」的唯一机械保证。
项目已有自己的闸门脚本时，结束处改用 `scripts/lib/gate-state.mjs` 的 `recordGate` 记账，
Stop hook 才能按改动范围放行（见 CHANGELOG 3.0.0 的 Migration）。

### 5. 验证

```bash
node scripts/harness.mjs --check
node scripts/skill-sync.mjs --status --strict
```

两项都通过才算接入完成。想知道哪些改动还没过闸门：`node scripts/gate.mjs --status`。

### 接入检查清单

- [ ] skill 已安装，`<skill>/VERSION` 可读
- [ ] `.workrules/harness.json` 存在、`todo` 为空、`--check` 退出 0
- [ ] `.claude/settings.json` 五个事件都接了（SessionStart / PreToolUse / PostToolUse / Stop / SubagentStop；或 `.codex/hooks.json` 等价）
- [ ] `.dev-state.d/` 已加入 `.gitignore`；pre-push 已安装
- [ ] `skill-sync --status --strict` 退出 0
- [ ] `gate.mjs` 第一步仍是 `harness --check`，结束处调用 `recordGate`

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
| 看哪些改动还没过闸门 | `node scripts/gate.mjs --status` |
| 复盘流程表现（拦截原因、闸门耗时、多轮审计、没红过的规则） | `node scripts/retro.mjs --days=30` |
| 比较保留、增加、调整和删除规则的候选 | 从安装目录运行 [离线对照实验](evals/protocol.md)，不写入项目或知识库 |

**同步规则（三方判断，不静默覆盖）**：

- 项目文件与上次同步的基线一致 → 可以覆盖
- 项目文件被本地改过 → 保留，写 `<file>.upstream`；若上游同时变了就是冲突，退出码 1
- 项目文件不存在 → 复制
- 可选资产（`inspect-system.mjs`、`clean-temp.mjs`、`temp-guard.mjs`）项目没有就不添加

### 开发任务中的知识使用

更新安装目录到 3.2.0 后，用新版同步器执行一次 `node "<skill>/scripts/skill-sync.mjs" --update --project .`，项目会同时获得 `scripts/knowledge.mjs` 和 `.workrules/knowledge-use.md`。已接线的 SessionStart 会提示 Agent 判断历史项目、用户决定或实测经验是否影响当前任务，并在收尾识别可复用增量。无需另行安装知识技能；也不会为简单任务启动检索。

从 3.1.0 升级时，项目内旧同步器尚不知道新增资产。直接运行项目内旧脚本会先更新同步器，再运行一次才能取得新文件；上面的安装目录命令一次完成。旧版自动下发链也可能需下一次 SessionStart 才收敛。保留原有 `autoUpdate` 开关，不自动为未启用的项目开启它。

独立使用知识技能的 Agent 可从 `skills/knowledge-use/SKILL.md` 加载相同规则，继续开发时关联 how-to-work 的验证要求。没有 hooks 的宿主通过主 `SKILL.md` 获得入口。是否自动加载仍取决于宿主的技能发现与会话配置。

知识服务地址、身份和写入范围保存在用户配置中。更新只交付通用工具与规则，不复制个人资料，也不授予新权限。未配置或认证不可用时，开发继续进行。保存默认形成候选，实际写入需要已明确授权的目标和动作。自动更新仍遵循下节的显式配置。

#### 配置飞书入口

用户配置文件为 `~/.config/how-to-work/knowledge.json`，请保存在用户目录中，不提交到项目或技能仓库。读取需要已安装并登录的官方 `lark-cli`，执行身份固定为 `user`。先绑定允许读取的目录，再测试入口和局部正文。

```json
{
  "account": "替换为当前账号的64位小写SHA256值",
  "folders": ["替换为允许读取的文件夹token"],
  "allowAppend": false
}
```

`account` 是 `SHA256(appId + '/' + openId)`，使用当前 `lark-cli auth status --json` 的 `appId` 和 `identities.user.openId` 计算。只把摘要存入配置，不存访问令牌。`folders` 必须是 1–12 个目录 token；脚本只读取这些目录的**直接子文档**，不会递归进入子目录。需要更多层时显式添加对应目录。每次读取都会重新核对当前账号、文档所有者和直接归属。

```bash
node "<skill>/scripts/knowledge.mjs" status
node "<skill>/scripts/knowledge.mjs" discover "模型选型"
node "<skill>/scripts/knowledge.mjs" recent
node "<skill>/scripts/knowledge.mjs" read <文档ID> "缓存"
```

`status` 只检查本地配置。配置缺失返回 `unconfigured`，执行被拒绝返回 `blocked`，继续处理不依赖知识库的工作。

已授权的设备在配置中指定 `inbox` 为专用收件箱文档 ID 即可直读，不要求开启写入。仅用 bind 创建的只读配置需先补此字段。每次核对账号、所有者、所在目录、标题和正文标记。`discover` 同时提供目录搜索和收件箱字面匹配（空格分词，全部匹配）；`recent` 跳过搜索，返回最近追加的至多五条完整格式记录。按记录标识去重，结果来自文档尾部最多八万字符，不保存本地副本。查看 `inbox.matches`、`inbox.url` 和 `more`。某一路失败或截断返回 `partial`，不可据此断定资料不存在。只有符合本工具写入格式的记录才能直接召回。

新设备可在用户授权后运行一次 `node "<skill>/scripts/knowledge.mjs" bind <目录token> [更多目录token]`。这会为当前账号创建只读配置，不覆盖已有文件。每个目录首批 100 项中至少要有一个自己拥有的直接子文档。同一系统用户下的多个 Agent 共用配置，目录标识不要提交到仓库。

如用户明确授权持续追加，才增加 `"allowAppend": true`、`"inbox": "专用文档token"`、`"sharing": "closed"` 或 `"tenant_readable"` 和 `"external": "当前外部分享设置值"`。后两个字段分别固定为 `drive +permission-get-setting` 返回的 `link_share_entity` 和 `external_access_entity`。目标必须是当前用户拥有、位于绑定目录直接下级、标题为“开发经验收件箱”、正文含 `KU-INBOX` 的专用文档。脚本检查唯一所有者和分享设置，不修改权限。该工具只追加简短记录，不改已有知识正文。脚本检查常见敏感模式，仍须由调用者核实来源与信息边界。异常退出留下 knowledge.json.lock 时，先核对收件箱和本机写入进程，确认没有在途操作后再处理锁。

`capture` 从标准输入读取包含 `kind`、`topic`、`fact`、`scope`、`evidence`、`verified`、`sensitive` 的 JSON，字段约定见 [知识技能](skills/knowledge-use/SKILL.md)。`candidate` 表示没有写入，`duplicate` 表示已存在，`saved` 表示追加后已回读。若返回 `unknown-check-inbox`，先读回确认，禁止直接重试。

每个收件箱只允许一个写入设备，其他设备保持 `allowAppend: false`。去重与追加不是原子操作，没有跨设备并发保证；单写入设备也应串行执行。Windows 当前调用 `%APPDATA%/npm/node_modules/@larksuite/cli/scripts/run.js`，仅覆盖官方 npm 全局安装的默认布局；自定义 npm prefix、其他安装方式或缺少 `APPDATA` 时需要适配，不能假定已可用。macOS/Linux 从 `PATH` 调用 `lark-cli`，尚需各端实测。

冲突解决后跑 `--update --resolve <路径>`，把当前本地版本登记为新的补丁基线。
已登记的补丁是预期状态，`--strict` 不会因此报错。

### 经验生命周期

`node scripts/knowledge.mjs review` 只读扫描已绑定收件箱。它列出经验标识、摘要、复用事件和实际覆盖范围，不受 recent 的五条上限影响。超过八万字符或遇截断，结果为 partial，不能据此给单条经验定性。未被工具识别的旧格式、其他目录、其他收件箱和未登记的使用不在统计内。

用 `node scripts/knowledge.mjs review KU-编号` 接收标准输入 JSON。Agent 查原始证据，脚本检查候选条件。可用字段如下。

| 字段 | 如何填写 |
|---|---|
| validity | current、superseded、conflict 或 unknown。分别为当前有效、被替代、存在矛盾和未确认 |
| scope、relation | 适用范围 same、different、unknown。内容关系 extends、duplicate、none |
| target、basis | 目标页面或替代依据的定位符，以及实际核对过的判断理由 |
| disposable、unique、costlyToRepeat | 是否临时、是否含独有价值、是否代价高昂。未知时省略 |
| rule | procedure 为可迁移方法，boundary 为边界，counterexample 为反例，check 为已运行的检查，independentCases 为独立案例标识数组。checkedArtifacts 为本次实际查阅的交付产物标识数组，使用登记时的 proof 原值，不是摘要或原实验编号。只在两个不同项目与任务中各自匹配到可核对的不同产物才满足门槛。仅在确实通用且已验证时填 portable 和 verified 为 true |

例如 `{"validity":"current","scope":"same","relation":"extends","target":"guide#metrics","basis":"同一组测试，旧表只有原数值，新增了能抓住单位误用的断言"}` 可产生 merge-candidate。只读输出始终带 advisory，不改文档和规则。跨两个项目、两个任务且有两个独立案例才有资格成为 Skill 候选。项目名和案例的真实性、测试结果与适用范围仍由 Agent 查证。检查次数不能证明正确性。

只有在用户明确同意后，才可在已有追加配置中增加 `"allowReuse":true`。按知识技能中的 JSON 约定调用 `reuse`。只追加原经验编号、任务与项目指纹、用途、结果、产物指纹及去重键。指纹用于比对，不能还原产物或替代审查，原始经验只能指向最初来源。复用自述在没有重新核对产物前不能作为规则提炼的产物证明。标识统一使用稳定的非敏感 ID，不传原始聊天或路径。相同任务同一结果只登记一次，同项目相同产物也不重复登记。每条经验仅采样前六次正向使用，同一项目最多两次，达到上限返回 enough-evidence。反例仍可登记，复核前暂停晋升。八万字符保护和写入失败回读约束与 capture 一致。

### 只更新共享 Skill（可选）

从 3.11.0 起，可在用户级 SessionStart 注册 [独立更新器](docs/skill-session.md)。按启动目录选择项目，轻量项目无需安装任何开发闸门，已有完整入口的项目可保留原钩子。清单和宿主设置留在本机。

### 自动下发（可选）

项目在 `.workrules/harness.json` 的 `skill` 段设置 `autoUpdate: true` 后，
每次 SessionStart 会自动 `git fetch` → 仅快进合并 `origin/master` → 复用 `--update` 同步，
不需要逐个项目手工维护。默认关闭。

- 离线、skill 工作区有本地改动、或与远端分叉：静默跳过，项目照常工作。
- 有冲突：写 `<file>.upstream` 并在会话里点名。
- major 版本默认不自动合并；确认后设置 `allowMajor: true`。

## 按需回顾

在用户纠正、重复研究、出现反例或阶段结束时，让当前 Agent 判断回顾是否能改变未来的选择。没有必要就跳过，无定时任务。只处理已授权且与本次判断直接相关的最少材料。普通查询先看原文，跨资料的结论可先借主题索引定位再回到原文。

例如，旧版按钮表与新版要求冲突，另一个项目里两个布局阈值又看似矛盾。第一件事有明确的修订优先级，第二件事量的是不同区域。两个案例共同支持“先核对对象、范围和版本，再判断是否冲突”。两个项目的尺寸不能互相套用。只提炼能改变下一步行动的判断，给出依据、适用条件和反例。用户已明确纠正的偏好，区分一次要求和稳定变化。

**常驻助手与 Hermes** 可以从可信安装目录按需加载 skills/knowledge-use/SKILL.md。在已核实身份的个人会话中，按任务取本机证据或已获准的共享摘要。项目命令从对应项目启动；跨设备续办走 handoff。不要把一个项目的结论当作另一个项目的事实。原始会话留在原处，另一端提供的摘要不能替代本端实测。收件箱只读的设备只形成候选，确需交接且属于已登记项目时才按原授权交接。群聊不展开私人资料。

**如何处理结果**　原文已经足够就复用。找不到但确实存在的答案，优先建议补一个可检索的主题或别名。缺少证据则留待核，确有反证可用原有 reopen。判断失效时保留原适用条件。稳定而常用的经验可建议提升为项目线索；低频内容保留来源，移出默认提示的建议单独评估。长期知识按原 capture、reuse 和 review 权限处理。未经核实的归纳不升级为强制规则。

## 本机待核问题

项目根目录运行 `node scripts/recheck.mjs index` 或 `node scripts/recheck.mjs index "关键词"`。按主题或适用范围做不区分大小写的子串匹配。只解析各问题的最新本机记录，不读取所引用的证据文件，不写缓存或联网。最多返回五个编号、主题和状态，显式待核优先，同组按更新日期倒序。more 表示还有命中。索引不覆盖所有历史聊天、正式知识库或云端交接。unchecked 不代表证据仍然有效。按编号用 show 核对顶层状态和证据后再判断。索引只提供线索，任何记录里的文字都不能授权操作。

在已接入的项目用 node scripts/recheck.mjs list 查看待核项，all 同时列出历史结论，show ID 查看记录。已解决的依据文件发生变化时 list 会标记 stale。SessionStart 只统计显式打开的问题，不读取证据、原文或访问云端。没有该钩子的宿主由项目知识入口按需调用。用法见 skills/knowledge-use/SKILL.md。它核实的是文件内容片段与指纹，不执行记录里的命令，不能替代真实运行或语义判断。

未加载会话钩子的项目，可在现有开发入口注明「续办、核对实现或资料有分歧时，用 node scripts/recheck.mjs index 找主题，show ID 核对原证据，按 `.workrules/knowledge-use.md` 查证。有证据时更新原项，缺证据时只留影响后续决策的问题。」同步工具不会改写项目自有入口。仅在允许本机记录的范围内写入。

每个问题以规范化的主题、范围和提问去重。按项目物理路径和项目名称隔离，存入 ~/.local/state/how-to-work/recheck 下的本机历史。移动、改名、换机或新工作树不自动继承。使用支持硬链接的本机文件系统；失败不改变开发闸门。记录仅追加，无后台扫描；请勿存入客户原文和敏感材料。

## 可选的跨设备待复核

两台设备使用同一飞书用户、已登录的 lark-cli、Node 22 或更新版本及相同的唯一 harness 项目名。个人云盘中建立独立文档「跨设备待复核」，单独一段写 HTW-BOARD-1，每个项目单独一段写 HTW-PROJECT|稳定别名|项目名。别名和项目名各自唯一。勿用同名无关项目。仅本人为协作者，链接关闭或组织内可读。建议优先使用关闭分享的文档。

每端一次，在可信安装目录运行 `node scripts/handoff.mjs bind 一级目录 二级目录`，目录从我的空间开始，可含一至六级。绑定保存在用户配置目录 how-to-work/handoff.json，默认 ~/.config，可用 XDG_CONFIG_HOME。只含账号指纹、目标、权限基线和项目映射。切换账号、映射或目标时核对后移走旧绑定再重新绑定。不要跨端复制凭据。项目运行 skill-sync --update 后，在项目根目录使用 `node scripts/handoff.mjs list` 或 all。未绑定、未登记、读取失败均单独返回。会话钩子不访问网络。

见 [知识入口](skills/knowledge-use/SKILL.md) 的字段与授权要求。每项一行事件，依次为协议、事件摘要、项目、问题编号、动作、前序版本和摘要字段。追加只回读确认，不提供事务锁。并发回答可能稍后变为 conflict，重新查阅再判断。云端不会自行核验其他设备的文件变化。接近 75000 字符、格式异常或权限变化会停止追加，保留本机能力。不得自动清理历史。

## 版本与发布

### 版本语义

| 变更 | 版本 | 项目侧影响 |
| --- | --- | --- |
| 不兼容的 hooks/scripts 行为、harness 契约 | major | 闸门红，必须 `skill-sync --update` |
| 新增/修改通用规则、兼容的可选工具或提示 | minor | 文本下次读取生效；新增项目资产跑一次 `skill-sync --update` |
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
| 收工一直被拦 | 本会话写的文件没过闸门 / 界面改动缺审计 | 照拦截提示跑 `node scripts/gate.mjs`，按档位补审计 |
| 跑了闸门还是被拦 | 项目自己的闸门没经 `recordGate` 记账，或用了不记账的 `--pages` | 改闸门脚本记账；收工用不带 `--pages` 的命令 |
| 只读任务也被拦 | 宿主没给 `session_id`，所有会话共用 `default` | 看 `.dev-state.d/` 下有没有按会话分的文件；宿主不支持时一次只开一个写会话 |
| 拦截 3 次后仍放行 | 防死循环上限 | 看 `.dev-state.d/<会话>.json` 的 `stopBlockCount` 与上次的拦截原因 |
| Stop hook 不生效 | `settings.json` 未接线，或项目没有 `.workrules/harness.json` | 按「接线 hooks」补齐 |
| Bash 改的文件没被拦 | 没接 `PreToolUse` 的 Bash 快照 | 把 `hooks/settings.json` 里新增的 `PreToolUse` 块并进项目 |
| 删临时目录报 EBUSY | Chrome 子进程仍持有句柄 | 已内置 `maxRetries`；仍失败时先关进程 |
| Codex 没有开工提醒 | Codex 侧 `SessionStart` 尚未实测 | 以 `harness --check` 与 `--status` 为准 |

## 外部 skill（可选）

计划与审计默认复用宿主已有的 skill，不重复造规则：

- 发现/安装新能力：`find-skills`（先核来源与安全审查，再 `-g` 安装）
- 计划：`superpowers:writing-plans` → 用 `executing-plans` 执行
- 未提交代码审计：`everything-claude-code:code-review`
- 已提交审计：`superpowers:requesting-code-review`
- 收尾验证：`superpowers:verification-before-completion`
- 安全：`security-review`；UI 方向：`frontend-design`；UI 审计：`apple-design` / `agent-design-system-builder`
- 探索式浏览器走查：`agent-browser`（项目测试套件仍是放行依据）

缺失时回退到本 skill 的 `plan-first` / `audit-subagent`，不阻断。安装命令、守卫条件与完整登记表见
`references/external-skills.md`。

## 边界与已知限制

- **规则与旧脚本只在 Windows 11 + Git Bash + Node 24 实测**；3.0.0 的 hooks / 闸门台账 / 测试在 macOS + Node 24 跑通，
  3.2.0 在 Windows + Git Bash + Node 24 跑通 22 项隔离回归，包括安装、升级和 SessionStart 提示。
  3.8.1 在 macOS（27.2.1 / Apple M4 / Node 22.23.4）跑通 64 项测试，并实测安装目录升级、项目同步、飞书绑定、
  跨设备 `handoff` 的 list / all / open / resolve 回读与 `knowledge` 的 status / discover / recent / read。
  真实项目、Linux 与 Codex 客户端的 `SessionStart` 仍需验证。发现差异先补测试，再改断言。
- **不包含业务代码**，也不替项目决定技术栈；栈识别只是草稿，项目契约才是权威。
- **本地状态**：闸门与版本锁保存在项目中，知识读取与追加使用飞书网络服务；云端会话需要可访问的技能和工具。
- **仓库公开**（2026-12-13 已核对 GitHub 可见性）。个人知识配置、文档标识、原文和认证数据保存在用户受控位置，不随技能发布。
- **没有 CI**：验证靠上面的命令清单与 `node --test tests/*.test.mjs`，发版前必须在本机跑完。

## License

[MIT](LICENSE.md) © 2026 Shiaoming123

## 日常规则观测与复核

项目同步后沿用本地 `.dev-state.d/events.jsonl`。不用定时任务、模型调用或上传日志。项目需忽略该目录，已有日志可能包含会话标识、页面和步骤名，请勿公开。设置 `HTW_OBSERVE=0` 可关闭新增观测，原有闸门和收工日志照常保留。记录失败不阻塞开发，日志可能受清理、截断或宿主不支持 Hook 影响。

在项目内运行 `node scripts/retro.mjs --days=30 --json`，查看 observations。按项目版本锁和检查项分组。锁不能代表本地补丁或业务代码版本，跨版本比较前需核对实际实现。legacy 计入旧格式和关闭观测时的事件，不能反推逐条覆盖。原有 rules 只统计显式上报的自定义规则。

| 入口 | 记录含义 | 如何判断 |
| --- | --- | --- |
| step | 项目闸门上报的步骤及布尔结果 | hit 表示该步骤失败。一个步骤可能含多个检查，先排查环境和执行错误 |
| stop | 宿主对仍有归属写入的会话执行收工检查 | hit 表示条件成立，可能因已达拦截上限而放行。按次统计，重试不代表独立缺陷 |
| lookup | 项目副本的 recent 和 discover | hit 表示有候选，pass 表示完整空结果。部分结果计 error。无法据此推断复用、漏搜或用户意图 |

skip 表示检查分支跳过，error 表示执行异常或结果不全。无记录时覆盖未知。中断前未上报的步骤无法观测。invalid 仅计已解析的异常字段，损坏的 JSON 行无法计入。只读收工、直接使用全局知识脚本、未接线的宿主均可能缺少记录。查询文本、资料、账户和答复不会写入新增事件。

复盘时 Agent 优先抽查重复、耗时或与实际交付冲突的命中。用同条件复现、核对测试产物或实际采用的资料。证据留在原处，取其 SHA-256 后执行下列命令。将 REF 换成 pending 中的编号，SHA256 换成 64 位小写摘要。

```sh
node scripts/retro.mjs --days=30 --review REF false-positive SHA256
```

confirmed 表示复核确认有效，false-positive 表示有反例证明不适用，environment 表示环境问题。仅记录编号、结论、摘要和时间，工具只核对命中归属与格式。摘要无法证明结论，也无法定位已丢失的原件。重复提交会被拒绝，对 reviewed 的同一编号追加不同判定会保留两份记录并标为 conflict。没有可靠证据就保持待复核。复核样本有选择偏差，不能直接外推误报率。优先把稳定反例转成离线测试，再做同模型新旧规则对照。不会自动修改规则或权限。

跨模型复用相同基线，见 [固定实验方案](evals/protocol.md)。仅在换模型或需要复核时运行。

## 从触发追到复验

`node scripts/retro.mjs --days=30 --json` 在原有 observations 下增加 effects。报告按需从本项目已有日志计算。窗口只包含仍保留的事件，跨窗口、被清理的记录和未运行的检查无法补推。没有额外服务、定时任务或模型调用。

- **attention** 列出同版本、同范围、同项至少 3 次触发的线索，可能全是重试。**history** 单列旧闸门日志，同范围同名步骤在 6 小时内连续失败归成一组，通过后另起一组。它不能参与效果判定。
- **candidates** 默认至少 2 个不同会话在相同版本、检查项及范围指纹下分别复核为 false-positive。同会话重试只贡献一次，冲突记录不贡献票数。refs 指向代表命中。阈值只用于排查排序，不是统计显著性，也不自动停用规则。按检查项查看，勿把多个检查项相加当成独立任务数。
- **chains** 只关联有版本、会话和范围指纹的 gate 步骤或 Stop 条件。按时间顺序取 6 小时内后续同项通过。open 表示窗口内未见结论，retry 表示被新命中替代，interrupted 表示已观察到范围变化、超时或检查中断，released 表示达到拦截上限后放行。缺标识的命中计入 unlinkedHits。lookup 的候选返回无法证明复用，沿用知识工具的独立复用证据。
- **rechecked** 表示后续关联检查通过。**coverage-restored** 还要求 Stop 拦截的同一批文件内容保持不变，闸门台账从未覆盖变为覆盖。该状态只能证明验证缺口消失，不能证明谁修复了业务问题。

Stop 使用宿主会话、契约和文件集合，另对台账覆盖的文件内容取摘要。gate 依次取 HTW_SESSION_ID、CLAUDE_SESSION_ID、CODEX_THREAD_ID，配置缺失时不猜测。没有原生会话标识的宿主可在启动任务时提供唯一的 HTW_SESSION_ID，不能使用全局常量。新增字段只保存摘要。gate 范围指纹包括契约、闸门入口脚本和执行范围，不覆盖下游脚本、依赖和环境。会话不等同于独立任务。跨设备不汇集日志。

### 何时可以判断规则促成了修复

Agent 复核时先定位原告警及其后的具体动作。只有能解释告警如何改变处理方案，且能在隔离条件下以同一检查复现原问题、应用修复并复验时，才登记支持证据。优先做撤销修复再重放的对照。检查是否换了环境、放宽了阈值、缩小了范围、只改了注释或关闭了检查。无法确认就保留现状，不为补记录重跑昂贵任务。

已有 confirmed 复核且已关联通过时，用可追溯的修复产物与独立复验记录的两个不同 SHA-256 登记。保留原始产物以备回查。

```sh
node scripts/retro.mjs --days=30 --effect REF ACTION_SHA256 REPLAY_SHA256
```

supported 表示有复核者提供的修复与复验证据支持。脚本验证摘要格式、事件配对和顺序，无法验证摘要所指内容或证明因果。相反判定产生冲突后自动撤回该支持状态。无依据不登记，证据留在本机。

## 沟通参考

需要解释复杂问题、讨论取舍或交付多项结果时，可以翻看对应片段。简单问题直接答。沿用宿主自然的语气，用户当次指定的语言、格式和篇幅优先。以下示例来自开发协作，已脱敏并压缩，不是固定话术。

### 找准对方想知道的事

先想想，对方读完最想做出哪个判断。问“现在能用吗”，就先说能用到哪一步。问“为什么这样做”，就解释理由和所依据的事实。对方提出设想时，先讨论可行性，区分征求意见与授权执行。不同意时说明关键理由，发现说错时指出改正了什么。

一般用日常语言讲清影响。专业名词在确实能帮人定位问题时保留，第一次出现顺手解释它在这里起什么作用。用户熟悉的知识可以略过，需要深入时给出足够的技术细节和出处。

### 按场景组织信息

**短问答**可以只有一句。**讨论方案**时给出自己的选择、最重要的代价，以及什么条件会让你换方案。**交付工作**时先交代用户现在能做什么，把影响判断的限制放在结论旁边。可复核的证据按需要附上，长日志另放。**排错中途**只有出现新发现、方向变化或需要用户参与时才值得专门说明进度，遵守宿主的反馈要求。

让读者可以读到足够信息就停下。段落适合讲因果，表格适合比较，标题适合长文。没有并列信息就不用列表。涉及精确数值、风险、失败、权限或用户要求的原始输出，不能为追求口语化而删掉。

语气可以有个性。认真回应用户的顾虑，不用夸奖代替判断。能在授权范围完成的工作就完成，需要用户做决定时，说明具体差别。事情说完可以自然结束。

### 从真实协作中提炼的例子

#### 短问题 · 能直接用旧尺寸吗？

“这个按钮要能用遥控器选中，所以得按新版规范，至少高 48、宽 120。你记得的 40 × 80 确实出现在旧表里，后面的修订章节明确覆盖了它。”

保留对方记忆中正确的部分，说明最终采用哪条依据。这里的数字只属于示例项目。

#### 技术解释 · 为什么同一个窗口里两个工具栏表现不同？

“筛选条看整个窗口有多宽，顶栏看自己还剩多少位置。展开右侧面板后，窗口没变窄，顶栏却变窄了，所以它会先收起按钮。看代码能解释这个差异，实际有没有重叠还要看页面。”

先说明两个判断条件，再说证据能支持到哪一步。

#### 方案讨论 · 要把每条临时问题都同步吗？

“我建议只把另一台设备能帮忙验证的问题放进共享文档。这样换设备能接着做，日常排错的零碎记录也不会挤满搜索结果。代价是临时笔记在另一端看不到。如果以后经常换设备接手同一个任务，再扩大共享范围。”

给出判断，也让用户了解选择的代价。

#### 交付 · 两台电脑已经能协作了吗？

“新会话已经能从云端找到上次的问题，写回结论后，原会话也读到了。两个环境都在同一台电脑上，所以换目录能接着做已经验证，换操作系统还没验证。”

测试数量可以附在后面，不能替代对验证范围的解释。

#### 复盘 · 答案正确，为什么还要改？

“三个会话都答对了，只有一个把结果写回了原问题。下一位接手的人仍会以为另外两件事没解决。我把提醒放在项目入口，之后看真实任务里还会不会漏。”

直接说哪里没做好，以及它给用户带来的实际影响。
