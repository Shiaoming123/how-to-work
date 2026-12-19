# 用户级会话更新器

适用于已有工作流程、只想跟进共享 Skill 的项目。更新器不安装项目钩子，不修改用户设置。需要 Node.js 22.13+ 和 Git。使用前先检查当前宿主的 SessionStart 支持、信任设置和已有命令。

## 首次接入

1. 找到实际安装位置。Codex 使用 ~/.codex/skills/how-to-work，Claude Code 使用 ~/.claude/skills/how-to-work。允许二者链接到同一个 Git 主检出。自定义路径、普通文件副本和链接工作树不在本脚本的自动查找范围。先核实来源和本地修改，勿覆盖旧目录。
2. 已安装的旧版本可在干净的 master 上从 Shiaoming123/how-to-work 快进升级至 3.11.0 或更新的兼容版本。确认 scripts/skill-session.mjs 已存在。无需把它复制到项目里。
3. 在用户目录单独保存 UTF-8 JSON 清单，例如 ~/.config/how-to-work/projects.json。用本机真实绝对路径，先从少量项目开始。示例路径必须替换。

```json
{
  "light": ["/Users/example/Work/blog"],
  "full": {
    "/Users/example/Work/app": ["claude"]
  }
}
```

- light 只刷新宿主共享 Skill，项目中无需 harness、开发脚本或状态文件。共享安装的其他使用者也会看到新版。
- full 只用于已有完整安装的项目。数组列出已注册原生更新入口的宿主，更新器对它们返回 native 并退出，避免重复执行。其他宿主调用共享安装的 skill-sync.mjs --auto，要求项目 .workrules/harness.json 的 skill.autoUpdate 为 true。没有完整项目时填空对象。
- 按启动目录向上匹配最近的项目根。未命中返回 off。会话中途切换目录不会触发。不要把整个用户目录加入清单。

## 验证与注册

在目标项目中先检查路由。以下为 macOS 的 Codex 示例，Claude Code 同时替换宿主名与安装路径。

```sh
node "$HOME/.codex/skills/how-to-work/scripts/skill-session.mjs" codex "$HOME/.config/how-to-work/projects.json" --plan
```

--plan 仅读取清单。--check 会真正执行更新并显示状态。full 表示同步器正常退出，要核实版本和补丁还需检查项目锁。先在未接入目录和目标目录分别验证，再对照更新前后的工作区。若是 native，另查项目原有启动命令。

将以下条目追加到宿主用户设置的 hooks.SessionStart 数组，保留其余内容。使用该宿主可执行的 Node 和脚本绝对路径。常见位置为 ~/.codex/hooks.json 和 ~/.claude/settings.json。检查是否已有同类命令，避免重复注册。命令不带诊断参数。

```json
{
  "matcher": "startup|resume",
  "hooks": [{
    "type": "command",
    "command": "\"/absolute/path/to/node\" \"/Users/example/.codex/skills/how-to-work/scripts/skill-session.mjs\" codex \"/Users/example/.config/how-to-work/projects.json\"",
    "timeout": 22
  }]
}
```

如宿主要求审核，请由用户确认钩子。新会话中复核实际触发情况。已读取的规则不会在对话中强制重载。

## 行为与撤回

轻量模式只接受指定 GitHub 仓库的标准 HTTPS 或 git@github.com 地址、干净的 master、同一主版本且不降级的快进。成功后缓存一小时。离线、目录不匹配、锁忙或异常时正常启动不被阻断。诊断时从目标目录运行 --check。用户级入口按实际安装目录互斥，原生项目入口仍使用各自的同步保护。

停用时移除清单对应项。原生更新由原项目自行管理。完全撤回用户级入口时仅移除本命令，保留其他 SessionStart 项及项目钩子。
