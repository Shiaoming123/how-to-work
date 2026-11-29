# 外援 Skill 接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans（或 superpowers:subagent-driven-development）按任务逐条执行。步骤用 `- [ ]` 跟踪。

**Goal:** 让 how-to-work 默认复用 superpowers 的计划流程与现成的审计清单，不再自己维护一套重复规则，同时保留自有闸门、`AUDIT:` 契约与回退路径。

**Architecture:** 新增 `references/external-skills.md` 作为唯一“外援登记表”；`plan-first.md`、`audit-subagent.md`、`SKILL.md` 只引用它，不复制外援正文。外援只提供**流程与检查项**，放行仍由 gate / hooks 决定；任何外援不可用时回退到本 skill 原有模板。

**Tech Stack:** Markdown 文档；不改 hooks / scripts 行为；无新增依赖。

---

## 现状与触发证据

- 已有：`references/plan-first.md`（五要素 plan）、`references/audit-subagent.md`（独立审计 + `AUDIT:` 契约）、`references/audit-rules.md`、`references/audit-trust.md`。
- 可用外援（本机实测存在）：
  - superpowers 5.1.0：`writing-plans`、`executing-plans`、`subagent-driven-development`、`requesting-code-review`、`verification-before-completion`、`systematic-debugging`。
  - everything-claude-code 1.9.0：`code-review`（明确支持**未提交改动**或 PR）、`verification-loop`、`security-review`、`e2e-testing`。
  - 其他：`apple-design`（HIG 审查）、`agent-design-system-builder`（设计契约/视觉验收）、Playwright MCP（交互实测）。
- 触发：用户 2026-11-29 要求“审计关联外援、plan 默认用 superpowers，不重造规则”。
- 影响项目：**NAI3**、**查无此地 mod**（当前锁 2.1.0）。升级为 **2.2.0（minor，规则文本）**。

## 非目标

- 不复制、不改写外援内容；只引用名称与用法。
- 不新增运行时依赖；外援缺失时不阻断项目。
- 不改 hooks / scripts 行为；`AUDIT: <页面名>`、`dirty`、`gateGreen`、`reviewedPages` 契约不变。
- 不让外援替代闸门；外援结论必须回到本 skill 的记录与验收流程。

## 文件结构

| 动作 | 文件 | 职责 |
| --- | --- | --- |
| Create | `references/external-skills.md` | 外援登记表、调用规则、回退、迭代机制 |
| Modify | `references/plan-first.md` | 顶部加“默认先用 writing-plans，再按本文补齐” |
| Modify | `references/audit-subagent.md` | 任务模板加“先选外援清单”，保留 AUDIT 契约 |
| Modify | `SKILL.md` | 铁律 1、开发循环第 7 步、references 表 |
| Modify | `README.md` | 外部 skill 可选依赖与回退说明 |
| Modify | `VERSION`、`SKILL.md metadata.version`、`CHANGELOG.md` | 2.2.0 |

---

### Task 1: 新增外援登记表

**Files:**
- Create: `references/external-skills.md`

- [ ] **Step 1: 写入登记表**

内容：

```markdown
# 外援 skills

本 skill 不重复造计划与审计清单。宿主已安装下列 skill 时**默认先用**；没有就回退到本 skill 的对应 reference。

## 登记表

| 场景 | 默认外援 | 什么时候用 | 不可用时回退 |
| --- | --- | --- | --- |
| 写计划 | `superpowers:writing-plans` | 满足 plan-first 三条判据之一 | `references/plan-first.md` 模板 |
| 执行计划 | `superpowers:executing-plans` / `subagent-driven-development` | 计划已落盘、需要逐任务执行与检查点 | 按 plan-first 的“一步一验”手工执行 |
| 代码审计（未提交） | `everything-claude-code:code-review` | 工作区有改动、尚未提交 | `references/audit-subagent.md` + `audit-rules.md` |
| 代码审计（已提交） | `superpowers:requesting-code-review` | 有 BASE/HEAD 两个提交、需要独立 reviewer | 同上 |
| 收尾验证 | `superpowers:verification-before-completion` | 任何“完成/修好/通过”的声明之前 | 本 skill 的“证据必须新鲜”纪律 + gate |
| 安全审计 | `security-review`（或 `everything-claude-code:security-review`） | 改认证、输入、密钥、上传、API | `references/audit-rules.md` 的安全段 |
| UI / 视觉审计 | `apple-design`（Apple 平台）或 `agent-design-system-builder`（有设计契约时） | 改界面、设计系统、视觉验收 | `references/design-tokens.md` + `human-factors.md` |
| 交互 / E2E | Playwright MCP + `everything-claude-code:e2e-testing` | 需要真实浏览器走查关键路径 | 本 skill 的浏览器检查清单 |
| 调试 | `superpowers:systematic-debugging` / `diagnosing-bugs` | 同一错误第二次出现、原因不明 | 本 skill 的失败模式表 |

## 调用规则

1. **外援是清单与流程，不是放行依据。** `harness --check`、`gate`、Stop hook 仍是唯一放行条件。
2. **先确认可用，再调用。** skill 不在宿主里就静默回退，不阻断任务，不把“没装外援”写成失败。
3. **审计子 agent 仍以 `AUDIT: <页面名>` 结尾。** 外援的结论并入审计报告，不替代这行标记。
4. **计划仍要补齐本 skill 的字段。** 外援 plan 缺“数值验收 / 影响面 / 回滚”时，按 `plan-first.md` 补。
5. **报告里记下用了哪个外援。** 一行即可：`外援: writing-plans + code-review`，便于后续判断是否值得保留。
6. **不复制外援正文。** 只写名称、触发条件、回退方式；避免版权与体积问题。

## 版本与漂移

- 外援升级可能改流程；调用时以它当时的 `SKILL.md` 为准，本表只描述用途。
- 外援改名/移除时，只改这张表，不改 `plan-first.md` / `audit-subagent.md` 的正文。

## 迭代机制

- 每个项目结束后，在 `.workrules/rules.md` 记一行：`外援: <名称> | 用在哪 | 有效/无效/缺失`。
- 同一结论在 **≥2 个项目**复现，才调整本表；单项目的一次体验不回流。
- 下一个真实样本：查无此地 Wiki 的 UX 改造（计划 + 视觉审计各用一次外援）。
```

- [ ] **Step 2: 校验 Markdown 链接**

Run: `node -e "..."`（与 Task 6 的链接检查相同）
Expected: `links ok`

### Task 2: plan-first 接入

**Files:**
- Modify: `references/plan-first.md`（标题后插入）

- [ ] **Step 1: 插入默认外援段**

```markdown
## 默认先用外援 plan

宿主有 `superpowers:writing-plans` 时，先用它产出计划（默认存 `docs/superpowers/plans/`），
再按本文补齐四件事：**影响面、数值验收、依赖顺序、回滚**。
执行用 `superpowers:executing-plans` 或 `subagent-driven-development`；没有这些 skill 时用本文模板。
外援只负责“把计划写全”，不改变“一步一验”和“不划本轮范围”的纪律。
```

- [ ] **Step 2: 在“落地检查”前补一句回退**

```markdown
**外援不可用不阻断**：直接用上面的五件套写；不要因为没装 superpowers 就不 plan。
```

### Task 3: audit-subagent 接入

**Files:**
- Modify: `references/audit-subagent.md`（“任务模板”之前插入）

- [ ] **Step 1: 插入外援清单段**

```markdown
## 先选一份外援清单

派审计子 agent 前，按改动类型选一份现成检查项并入 prompt：

- 未提交代码：`everything-claude-code:code-review`（安全 + 质量清单）
- 已提交、有 BASE/HEAD：`superpowers:requesting-code-review`（独立 reviewer 模板）
- 认证 / 输入 / 密钥 / 上传：加 `security-review`
- 界面 / 设计系统：加 `apple-design`（Apple 平台）或 `agent-design-system-builder`（有设计契约）
- 收尾声明：`superpowers:verification-before-completion`（新鲜证据铁律）

外援只提供检查项；结论仍由本审计子 agent 给出，最后一行仍写 `AUDIT: <页面名>`。
外援不可用时直接用下面的模板。
```

### Task 4: SKILL.md 接入

**Files:**
- Modify: `SKILL.md`

- [ ] **Step 1: 铁律 1 句尾补默认路径**

在铁律 1 的“详见 `references/plan-first.md`”前加：
`默认先用 `superpowers:writing-plans` 出计划，再按 plan-first 补齐验收字段；`

- [ ] **Step 2: 开发循环第 7 步补外援**

`7. 独立审计子 agent → references/audit-subagent.md（默认并入 code-review 清单；结论最后一行写 AUDIT: <页面名>）`

- [ ] **Step 3: references 表新增一行**

`| 外援 skill 登记与回退 | `references/external-skills.md` |`

### Task 5: README 接入

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 在“边界与已知限制”前加一节**

```markdown
## 外部 skill（可选）

计划与审计默认复用宿主已有的 skill，不重复造规则：

- 计划：`superpowers:writing-plans` → 用 `executing-plans` 执行
- 未提交代码审计：`everything-claude-code:code-review`
- 已提交审计：`superpowers:requesting-code-review`
- 收尾验证：`superpowers:verification-before-completion`
- 安全：`security-review`；UI：`apple-design` / `agent-design-system-builder`

缺失时回退到本 skill 的 `plan-first` / `audit-subagent`，不阻断。完整登记表见 `references/external-skills.md`。
```

### Task 6: 版本、发布、同步

**Files:**
- Modify: `VERSION`、`SKILL.md` 的 `metadata.version`、`CHANGELOG.md`、`README.md` 顶部版本号

- [ ] **Step 1: 版本改为 2.2.0**

- [ ] **Step 2: CHANGELOG 新节**

```markdown
## [2.2.0] - 2026-11-29

影响面：规则文本 + 新增 reference（不改 hooks/scripts）。
受影响项目：NAI3、查无此地 mod（minor，闸门只提示落后；跑 `--update` 后消除）。

### Added
- `references/external-skills.md`：计划/审计/验证/安全/UI 的外援登记表、回退与迭代机制。
- `plan-first.md` 默认接 `superpowers:writing-plans`；`audit-subagent.md` 默认并入 `code-review` 清单。

### Changed
- `SKILL.md`：铁律 1 与开发循环第 7 步写清默认外援；references 表新增登记表入口。
- `README.md`：补“外部 skill（可选）”与回退说明。
```

- [ ] **Step 3: 链接检查 + 哈希**

```bash
node scripts/skill-sync.mjs --hash
```
Expected: `2.2.0 sha256:<新值>`

- [ ] **Step 4: 提交、打标签、推送**

```bash
git add -A
git commit -m "feat: 接入外援 plan/审计 skill（v2.2.0）"
git tag v2.2.0
git push origin master --tags
```

- [ ] **Step 5: 两个项目同步并验证**

```bash
cd "D:/Project/Local/Mod/查无此地 mod" && node scripts/skill-sync.mjs --update
cd "D:/Project/NAI3" && node scripts/skill-sync.mjs --update
node scripts/skill-sync.mjs --status --strict   # 退出 0
node scripts/harness.mjs --check                # 两个项目都通过
```

- [ ] **Step 6: 提交项目锁**

两个项目各自 `git add .workrules/harness.json && git commit -m "chore: 同步 how-to-work 2.2.0 锁"`；NAI3 推送。

### Task 7: 迭代记录

- [ ] **Step 1: 在登记表末尾保留“迭代机制”**（Task 1 已包含）
- [ ] **Step 2: 把下一次真实使用写进项目规则**

在查无此地 mod 的 `.workrules/rules.md` 末尾加一行：
`- 2026-11-29 起：计划默认 superpowers:writing-plans；审计默认 code-review 清单；用后记录有效性。`

---

## 风险与回退

| 风险 | 预案 |
| --- | --- |
| Codex 宿主没有 superpowers | 文档明确回退到 plan-first / audit-subagent，不阻断 |
| `requesting-code-review` 需要 BASE/HEAD，未提交改动用不了 | 未提交场景改用 ECC `code-review` 或自有审计 |
| 外援清单与项目栈不匹配（如 verification-loop 的 npm 步骤） | 只取通用项；项目 gate 仍是权威 |
| references 预算 14→15，达到上限 | 下次新增 reference 前先合并现有文件 |
| 外援升级改名 | 只改登记表，不改正文；调用时以实际 SKILL.md 为准 |
| 改动被误当成 hook 行为变化 | CHANGELOG 标明“规则文本 + 新增 reference”，受影响项目只跑 `--update` |

## 验证矩阵

| 验证 | 命令 | 期望 |
| --- | --- | --- |
| 链接 | 本地 Markdown 链接检查 | `links ok` |
| 版本一致 | `VERSION` / metadata / CHANGELOG / tag | 都是 2.2.0 |
| 发布 | `git ls-remote origin` | master 与 tag 指向同一提交 |
| 项目锁 | `skill-sync --status --strict` | 退出 0 |
| 项目契约 | `harness --check`（两个项目） | 通过 |
| 回归 | 两个项目 `gate.mjs` | 全绿 |
