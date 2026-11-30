# 变更记录

格式参照 Keep a Changelog。版本语义与升级流程见 `references/self-evolution.md`。

每条记录必须写清**影响面**：规则文本 / hooks / harness 契约 / 仅文档。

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
