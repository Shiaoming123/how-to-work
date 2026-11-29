# 变更记录

格式参照 Keep a Changelog。版本语义与升级流程见 `references/self-evolution.md`。

每条记录必须写清**影响面**：规则文本 / hooks / harness 契约 / 仅文档。

## [1.0.0] - 2026-11-29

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
