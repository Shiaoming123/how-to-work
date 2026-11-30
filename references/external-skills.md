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
   **外援自带的审查轮次不叠加**：审计几轮只按 `audit-subagent.md` 的档位算，外援的检查项并进那一轮。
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
