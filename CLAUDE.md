# CLAUDE.md — Claude Code 协作入口

本仓库的完整协作指南在 [AGENTS.md](AGENTS.md)；Claude Code 会加载本文件，因此下面用 `@` 导入同一份规则，再补充本客户端专属的 MCP 触发说明。

@AGENTS.md

## 记忆库优先（与 AGENTS.md §1.1 同源，非重复发明）

桌面端在 `127.0.0.1:8204/mcp` 暴露 MCP 服务 `multiagent_memory`（另有 TCP `8202`）。回答本仓库实现、架构、历史决策、踩坑、偏好类问题前，优先调用 `recall_memory`（`query` = 用户问题关键词；多项目显式传 `project_id='P1'`）；用户说「继续上次 / 接手」时改用 `handoff_context`。

**回显（先判 `display.card`，数字与文案全部同源，禁止重算）**：

- `display.card` 非 null（富媒体宿主）：不输出文本摘要行、不原样输出 `display.markdown`；WorkBuddy / CodeBuddy 必调 `show_widget`，把 `display.card.widget_code` **原样传入、一个字符不改**，遵守 `WORKBUDDY_WIDGET_FLOW`（2027-01-01 最终定版「复盘后沉淀前」：回答 → 凭证 → 唯一复盘 → 恰好一次 `show_widget` → 唯一一行沉淀，卡后零其它正文）。DSH 由本地插件自动渲染，不调出卡工具。
- `display.card` 为 null（Claude Code 等纯文本宿主）：回答末尾**原样输出** `display.markdown`，不得改写、省略或自行展开；紧凑档（`markdown-compact`）无链接、无编号。要看明细用同一 query 再调一次并置 `detail=true`。
- `[n]` 引用：`hits[i]` → `[1]…[N]`（按返回顺序），采用命中作事实依据时就地标 `[n]`；`hits=0`、未采用或紧凑档不标；`scope=session` 命中说成「会话工作记忆」。
- 本库未命中或工具不可用时，才回退读代码/工作区笔记；形成新结论用 `write_memory` 落库。
