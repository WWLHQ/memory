> **本文件是规则指针层；细则真源在 [`specs/AGENTS/`](specs/AGENTS/)。** 2026-11-12 起 `AGENTS.full.md` 已删除（原 §3、§9 等细则拆至 `specs/AGENTS/`）；2026-12-31 起 AGENTS.md 拆出的规则文档统一归入 `specs/AGENTS/`。
> **必须控制在 40,000 字符以内**——超过该上限会被 WorkBuddy 整份跳过加载，规则一条都不生效。新增细则优先写进 `specs/AGENTS/`，本文件只留指针，每条规则 1–2 行。
> **每轮第一步（硬性）**：收到任何用户消息，先调用 `recall_memory` 检索本记忆库并拿到结果，再推理或调用其它工具；检索为空才可回退通用知识/代码。禁止未检索先作答。引用命中记忆作为事实依据时就地标注 `[n]`。

# AGENTS.md — 协作与维护指南

> 目标：人或大模型在 5 分钟内回答三个问题——**代码在哪、怎么复现、改完怎么验**。
> 阅读顺序：本文件 → [`specs/code-map.md`](specs/code-map.md)（人工维护的模块地图）→ [`specs/code-index.generated.md`](specs/code-index.generated.md)（自动导出符号索引，`npm run code:index -- --write` 刷新）→ 细则全部在 [`specs/AGENTS/`](specs/AGENTS/)；Claude Code 宿主从 [`CLAUDE.md`](CLAUDE.md)（`@AGENTS.md` 导入）进入。

## 0. 开发纪律（细则真源：[`specs/AGENTS/开发纪律_三道闸门.md`](specs/AGENTS/开发纪律_三道闸门.md)）

- **三道闸门（2026-11-05 强制）**：每个原子动作收尾必须过 A 影响面回归 / B 效果验证（正向用例断言真的变了）/ C 代码级变异（改错→指定测试红灯→还原→绿灯），缺一不得提交；证据按其 §4 三栏模板写入提交信息与 `specs/code-map.md`。
- **纯净度**：验收即清扫——下一个任务不会再用的就是临时物（一次性脚本、根目录报告、`test-results/`、`coverage/`、`*.log`，验证完必删）；禁 `rm -rf` 扫根、按路径逐项删、删不掉如实说、不穿透安全护栏；一次性报告归位 `specs/reports/`。
- **交付闭环**：有源码改动即走「关旧端 → 打包 → 验产物 → 启端 → 核运行态」全闭环，一气呵成不等中途确认；`commit`/`push` 仍单独等用户明确确认。
  关键判据：
  - 关端：进程数 0 + 8200~8204 无 LISTENING。
  - 打包：`CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run package`，完成后 `git diff -- package.json` 必须为空；`app.asar.unpacked/dist-electron/main.cjs` 须与 `dist-electron/main.cjs` 一致且含改动标记。
  - 启端：`env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u https_proxy -u HTTPS_PROXY -u http_proxy -u HTTP_PROXY "./MultiAgent Memory.exe"`。
  - 重启后 L0 写锁默认 `write_unlocked:false`，须安全页重解锁（预期行为非缺陷）；纯文档改动不触发打包。
- **复盘沉淀（四段式）**：会话收尾在对话内输出四段复盘（现象与真正根因 / 排查弯路 / 修复点+三闸门证据 / 遗留与下一步），**禁止另写复盘文档**；末行「沉淀：…」三选一，**沉淀内容同时写入记忆库（`write_memory`）与本文件 §9 沉淀台账**（两处都要写，缺一不可；记忆库被质量门拦截时如实说明并仍必须写本文件台账）；**写入本文件 §9 只收「规则」与「记忆（可复用判据/坑）」两类，其他一律禁止写入**（任务流水、改动清单、验证数据、排障过程、报告正文归 `specs/code-map.md` / 已知边界台账 / 日报）；同轮必须补 `specs/code-map.md` 条目 + [`specs/AGENTS/已知边界台账.md`](specs/AGENTS/已知边界台账.md) + `npm run code:index -- --write/--check` 全绿，才进 commit。

## 1. 项目是什么

MultiAgent Memory：Electron 45 + React 19 + Vite 的本地优先「多 Agent 记忆」桌面应用（**29 个** HTML 构建入口，真源 `vite.config.ts#build.rollupOptions.input`；含首启向导 `setup.html`、个人记忆页 `personal.html`、反思页 `reflect.html`）。根目录另有 9 个不入构建的设计演示页（`memory-lifecycle-*` / `program-runtime-*`），不是真实入口。
数据与审计全部落本机、不依赖云端存储（LLM 网关/webhook 是出网能力，但数据不出本机）；未接线的能力显式报错，绝不伪造数据。
**两库三文件**：`memories.db.json`（L1–L6 正文）+ `memories.l0.json`（L0 密文信封，密钥环 `l0-keyring.json` 同目录）+ `audit.jsonl`（内核审计，跟记忆库同目录，轮转档进 `audit-archive/`）；两库目录由首启向导各自选定（可同可不同）。细则见 [`specs/AGENTS/数据根细则.md`](specs/AGENTS/数据根细则.md)。

| 层     | 目录                                          | 职责                                                                                                                |
| ----- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 记忆内核  | `src/core/memagent/`                        | 存储（FileStorage/PGlite）、L0 原数据库（`l0Store`）与拆分/重建/恢复（`l0Split`/`rebuild`/`l0Recovery`）、召回、合并、遗忘、审计、MCP、webhook、sync |
| 桌面主进程 | `src/electron/`                             | bootstrap、静态服务、数据根与两库位置、双库备份、IPC、悬浮窗、动作日志                                                                         |
| 本机后端  | `src/home/`、`src/agentOnboard/`、`src/auth/` | 登录/会话/账号角色/审计镜像、Agent 接入、密码哈希与锁定                                                                                  |
| 渲染页面  | `src/web/`                                  | 页面层（构建入口 29 个，真源 `vite.config.ts` input；`shared/`、`shell/` 为公共层非页面）                              |
| 渲染基座  | `src/desktop/`、`src/shared/`                | 宿主桥（iframe 代理）、IPC 存储适配、跨端日志格式                                                                                    |
| 端壳/验收 | `src/electron/`、`e2e/`                      | Playwright 点击级 E2E（真构建产物 + 真后端）                                                                                   |
| 周边配套  | `tools/`、`browser-extension/`、`dsh-plugins/` | 构建/门禁脚本、浏览器插件（webchat 采集）、DSH 回显卡插件                                                              |

本机端口（不要硬编码，渲染层统一走 `src/web/backend.ts`）：静态页随机端口、home `8201`、agentOnboard `8200`、MCP `8202`/`8204`、webhook `8203`。

### 1.1 Agent 先查记忆库（MCP）

桌面端在 `127.0.0.1:8204/mcp` 暴露标准 MCP 服务 `multiagent_memory`（另有 TCP `8202`）。工具清单以 `src/core/memagent/mcpSchema.ts` 的 `MCP_TOOLS` 为唯一真源，当前共 **28 个**：`recall_memory` / `reflect_memory` / `write_memory` / `list_projects` / `get_preferences` / `get_write_status` / `recall_hook_status` / `list_memories` / `growth_evolve` / `get_memory` / `feedback` / `manage_memory` / `gc_report` / `create_project` / `mint_token` / `lifecycle_op` / `list_sessions` / `get_session` / `handoff_context` / `share_session` / `forget_session` / `share_status` / `share_read` / `share_write` / `share_export` / `share_import` / `handoff_offer` / `handoff_take`。`gc_report` 缺省 `dry_run=true` 只演算不改库；`create_project` / `mint_token` 为管理员专属，`mint_token` 明文令牌只返回一次须原样转交用户。

**触发与硬门禁**：接入 Agent 回答本仓库实现、架构、历史决策、踩坑、偏好类问题前，首先调用 `recall_memory`（`query` = 用户问题关键词；多项目下显式传 `project_id='P1'`，唯一项目可省略）。会话工作记忆用 `scope='session', session_id=<write_memory 写入时同一个>`：按 `session_id` 精确过滤 + `created_at` 倒序、不走向量检索、不注入项目背景，`hit.score=0` 是「未计算相关度」的诚实值，历史行无 `session_id` 一律不进会话视图。用户说「继续上次 / 接着之前 / 从另一个 Agent 接手 / 不要重新介绍背景」时优先 `handoff_context`（召回等价入口，调用后无需再补 `recall_memory`）；零粘贴交接用 `handoff_offer` / `handoff_take`。要让未召回时硬拦其它工具，在一键接入写 MCP 配置 headers 加 `x-memagent-recall-gate: strict`（`mcpHttp.ts#clientDeclaresStrictGate`）；`force_recall.mjs` 是 UserPromptSubmit 宿主钩子，只对支持 hooks 的宿主有效，与通用接入链路不是一回事。桌面端未运行则 8204 不可达：如实说明，不编造记忆、不假装检索过。本库未命中或工具不可用时，才回退读代码/工作区笔记/客户端自带 memory 文件；形成新结论用 `write_memory` 落库。

**回显（先判 `display.card`，数字与文案全部同源，禁止重算）**：

- `display.card` 非 null（富媒体宿主；仅 WorkBuddy / CodeBuddy 直调 show_widget，DSH 见下）：不输出文本摘要行、不原样输出 `display.markdown`。WorkBuddy / CodeBuddy 必调 `show_widget`，把 `display.card.widget_code` **原样传入、一个字符不改**；遵守 `WORKBUDDY_WIDGET_FLOW`（2027-01-01 最终定版，**复盘后沉淀前**）：主要回答 → 仅一次凭证行 → 唯一复盘 → 恰好一次 `show_widget` → 唯一一行「沉淀：…」；卡前不得出现沉淀，卡后除沉淀行外零正文，禁重写/重复出卡。DSH 由本地插件 `@local/memagent-recall-card` 在对话末尾自动渲染，不调用出卡工具。
- `display.card` 为 null（纯文本宿主）：在回答末尾原样输出 `display.markdown`，不得改写、省略或自行展开明细。四档 = `bubble-details`（真 `<details>` 折叠；`fold-flat` 为其不嵌套变体，供 SCNet 等只能折叠一层的客户端）/ `markdown-full`（`detail=true`）/ `markdown-compact`（一整行摘要、无链接、无编号）/ `html-details`（legacy），文本档零 HTML；判档优先级 `X-Memagent-Render` 自证头 > 白名单（qoder 系与 `MEMAGENT_HTML_DETAILS_CLIENTS`）> `detail=true`，细则见契约。
- 气泡档卡内卡外零 `<a>`：只留纯文本反馈口令「回复 N 有用/没用」；明细页票据只放在 `display.detail_url`（JSON 字段不参与渲染），过期返回 HTTP 200 的过期页。WorkBuddy（能解析 `<details>` 但无折叠交互）、DSH（Markdown 渲染器把 HTML 转义成字面文本）在文本通道恒禁 `fold` 头，折叠只走组件卡或本机明细页。
- `[n]` 引用锚点：`hits[i]` → `[1]…[N]`（1-based，按返回顺序，不是 `mem_id`）；采用某条命中作为事实依据时就地标 `[n]`，编号须与本次依据段一致。`hits=0`、未采用命中或 `markdown-compact` 档不得凭空标；`scope=session` 命中须说成「会话工作记忆」，不伪装成语义相关命中。
- 判档链、四档模板、档位矩阵、Agent 禁止事项与影响面见 [`specs/AGENTS/召回回显契约.md`](specs/AGENTS/召回回显契约.md)；改动回显前先读它，不从旧批次叙事反推。

**会话交接、客户端接入与审计**：

- 工作台「会话交接」页（`sessions.html`）展示会话列表、脱敏摘要、交接包预览/预算、复制交接包与开场提示词、共享范围与重新总结；读取走 `session:list/get/coverage`，写操作走 `session:share/summarize`，页面不展示 L0 原文。Agent 接入页「项目内共享」只决定**新采集会话**默认可见性，已有会话不追溯；WorkBuddy 首轮 `session_handoff.mjs` 失败一律 fail-open。
- `list_sessions` / `get_session` 只读且永不返回 L0 原文；`team` 可见性对非所有者只给摘要，所有者/管理员才可读脱敏轮次。`share_session` 仅会话所有者或管理员可用，必须用户明确要求才改共享范围，不得自动把私有会话升级为项目/团队共享；`forget_session` 不可逆删除，只在用户明确要求时调用，只删会话轮次/摘要并写墓碑，不碰历史记忆与 L0。
- Qoder 等客户端可能不注入 MCP `initialize.instructions`，本文件是其触发规则兜底（新会话生效）；是否真的检索过，以数据根 `audit.jsonl` 的 `recall` 审计为准。无 `Mcp-Session-Id` 的请求按 UA → 最近一次 initialize 自报名归并，Node/Electron 默认 UA 都是 `node` 会串号，故老配置 `detail.client` 不可证；一键接入写入显式身份头 `X-Memagent-Client: <配方 id>` 后每次自带身份、可证（面板「补身份头」即升级路径）。
- Agent 接入配置页「MCP 客户端接入状态」真实读取 `~/.qoder-cn/settings.json`、`~/.claude.json`、`~/.codex/config.toml`、`~/.cursor/mcp.json` 等，判定「已接入 / 缺令牌 / 未配置 / 冲突 / 无配置 / 需手工」；含令牌片段与一键写入仅管理员，写入前备份原文件，冲突/无法解析一律拒绝。判别口径：「已接入」= 配置里有条目；「实测 ✓ N 工具」（`mcpProbe.ts` 真调 `tools/list`，401=令牌过期）才是真能调通，两者不可互替。Claude Code 另有根目录 `CLAUDE.md`（`@AGENTS.md` + 本触发规则）。

**S5 增强与 Reflect 边界**：

- S5（2026-12-08）：召回侧时间索引（`time_filter='as_of'` + `query_timestamp`，参数页开关，关闭时审计 `time_index_skip='disabled'`）与实体图 1 跳扩展（`memory_links`，`cfg.graph_expand` 默认关，请求 `graph_expand` 覆盖）；反射侧项目指令（只作约束不作证据）、完成通知（本机 outbox + 可配 webhook，仅计数与项目，失败退避 ≤5 次）、`answer_style`（仅文风）。详见 [`specs/tasks/REFLECT-HINDSIGHT-ALIGN.md`](specs/tasks/REFLECT-HINDSIGHT-ALIGN.md) §0.1.12。
- `reflect_memory` 为只读综合，复用 Recall 证据白名单与严格引用/冲突校验，无真实模型返回 `LLM_UNAVAILABLE`。S1–S2 已落地：`reflect_runs` 运行记录、派生表、outbox、提案门槛与 HMAC-SHA256 签名审批（`reflect:approve` / `reflect:proposals` / `reflect:writeback` IPC；写回从 `reflect_approvals.payload_json` 精确重建提案，不重跑 `reflect:run`）。工作台入口「记忆管理 → 反思」（`src/web/reflect/`），缺失字段显示「未记录 / 不可用」而不补零。详见 [`specs/tasks/REFLECT-MEMORY.md`](specs/tasks/REFLECT-MEMORY.md) 与 [`specs/tasks/REFLECT-HINDSIGHT-ALIGN.md`](specs/tasks/REFLECT-HINDSIGHT-ALIGN.md)。

## 2. 常用命令

```bash
npm run verify:fast     # typecheck + oxlint + 索引新鲜度 + vitest 覆盖率（改完必跑）
npm run verify          # 上面 + Electron 构建 + E2E（交付前必跑）
npm run dev             # 一键开发：自动拉起本机登录后端 + Vite 127.0.0.1:5180
npm run package         # NSIS 安装包 → release/installer/（打包前自动刷新索引；只留最新）
npm run code:index -- --write   # 刷新 specs/code-index.generated.md（每完成一个功能必跑）
npm run test:gate       # 全量测试门禁：4 分片串行，JSON 报告留档 test-results/test-gate/
npm run typecheck       # 双 tsconfig 类型检查（tsconfig.json + tsconfig.electron.json）
npm run test:coverage   # vitest 全量 + 覆盖率阈值（本机须整链带 CODEBUDDY_SAFE_DELETE_ENABLED=0）
npm run docs:gate       # 规则文档门禁：字符上限/索引/工具数/行号引用/中文命名/章节号（已接入 verify:fast）
```

## 3. 改哪里（已拆出）

任务 → 文件速查表见 [`specs/AGENTS/改哪里-任务到文件速查.md`](specs/AGENTS/改哪里-任务到文件速查.md)；附录含全部细则索引。

## 4. 动作日志（排查第一入口）

- **位置**：数据根 `logs/actions.log`（设置页「数据目录」与 `dataRoot:get` 的 `actionsLogPath` 可查）；超 5 MiB 轮转 `actions.log.1/.2`（keep=3），轮转失败宁超上限不丢日志（`actionLog.ts#rotate`）。
- **格式**：一行一个动作可直接 grep——`[2026-10-30T08:00:00.000Z] [info] [ipc:storage:putMemory] [req_ab12] {"mem_id":"m1","ms":3}`；scope 是自由字符串、无类型约束，不手抄清单——真源 = 全库 `actionLog()/uiLog()` 字面量（当前常见：kernel/ui/app/ipc/collector/session/home/llm/mcp/dataRoot/webhook 等，新增 scope 先在代码出现再引用）。
- **写入路径**：渲染层 `uiLog()`（`src/web/shared/actionLog.ts`，另有宿主桥共用层 `src/shared/actionLog.ts`）→ host 桥 `log:write` → 主进程 `registerLogIpc` → `actionLog(scope, action, detail)`（`src/electron/actionLog.ts`）；日志失败绝不影响业务。
- **脱敏**：真源 `src/shared/actionLog.ts#SECRET_KEY`（键名命中 password/secret/token/authorization/api-key/credential/cookie/session_id/**recovery** 等整体写 `***`）；字符串 500 字 / 数组 20 项 / 深度 4；绝不记录输入框明文值。
- **其它日志**：`main.log`（启动/迁移诊断）、`home-audit.json`（登录/角色/改密）、`home-mirror.json`（页面上抛账本，HMAC 链式签名见 `src/home/mirrorLedger.ts`）、内核审计 `audit.jsonl`（跟记忆库同目录）；悬浮窗日志并入 actions.log，无独立文件。
- **日志页**：固定高度滚动区取最近 50 条（`tailActionLog` 尾读，跨轮转回退；渲染层更大值钳到 50），默认人话视图（`programLogLabels.ts`），原始行同行保留可 grep；`log:tail`/`log:write` 不写自身调用日志。
- **排查示例**：`rg "req_ab12" actions.log`；`rg "\[error\]" actions.log`。

## 5. 权限模型

- 账号角色 `admin | member`，随登录会话下发（真源 `src/types/home.ts#TenantContext.role`）；内置管理员 `admin`，无公开默认口令：设了 `ADMIN_SEED_PASSWORD` 用之，否则首启生成一次性随机口令写**账号文件同目录** `home-admin-initial.txt`（0600），已有 admin 绝不被覆盖/重置。
- **角色时效边界**：角色/团队/密码变更后，旧会话快照里的 role 最长可活 12h 才强制失效（`src/home/server.ts` 会话快照口径）；敏感操作以服务端实时校验为准，不信任快照。
- 仅管理员：改数据根/恢复默认、备份配置与立即备份、密码策略、成员/密钥管理、账号角色与团队分配。
- 三层强制缺一不可：后端 `src/home/server.ts` 校验 `/api/accounts*`、`/api/password` 会话角色；主进程 `main.ts` `requireAdmin` 用 `homeServerRef.getSessionContext(sid)` 校验（不信任渲染层自报）；UI `useSessionContext()` 只读展示 + 禁用控件提示「需管理员」。
- 未登录/无后端时敏感区一律只读，不伪造成功。

## 6. 数据根（用户选定，默认 `%APPDATA%/MultiAgent Memory`）

- 细则单一真源：[`specs/AGENTS/数据根细则.md`](specs/AGENTS/数据根细则.md)（布局与归类 / 目录名禁忌 / 柔性路径铁律 / 迁移与向导 / 备份与衍生数据，共五组、每条 1–2 行）；代码真源是 `src/shared/dataLayout.ts`（归类映射）与 `src/electron/dataRoot.ts`（指针/迁移白名单），文档不手抄枚举。
- 2026-12-31 §6 审查教训（细节见细则 §1）：文档手抄枚举与真源分叉即文档事故，规则一律「指针 + 判据」。
- 三条铁律不随细则搬走：两库与 `audit.jsonl` 位置由指针 `ledgerDir`/`l0Dir` 决定、审计跟库同目录（搬库不拆证）；库目录名不得撞 Chromium 保留名（`databases` 事故锁，见细则 §2）；应用内外路径一律指针解析，唯一例外是落指针同目录的 `mcp-bridge.cjs`。

## 7. 编码约定（评审会按此检查）

1. **诚实化**：没有真实实现就报错/标注未实现（如 `sync()` 抛 `E_NOT_IMPLEMENTED`），严禁 seed 假数据、造假回执。
2. **可定位**：新文件首行写职责；大文件用 `§` 区块（见 `src/electron/main.ts` 文件地图）；导出符号语义化。
3. **有动作就有日志**：新增交互/IPC/HTTP/后台任务必须落一条动作日志，带 scope/action/关键参数/耗时（错误带 error）。
4. **敏感信息零落盘**：密码、令牌、密钥不进日志/审计/URL；审计只记动作与目标。
5. **审计成对**：成功的写操作要能在内核账本或 home 审计中查到（`request_id` 可回查）。
6. **测试同步**：修 bug 先写失败用例；新能力至少覆盖正常/拒绝/边界三条路径；E2E 断言打到真实后端。
7. **外科手术式修改**：只改必要文件，不动无关代码；不引入无需求的抽象/兼容层。
8. **界面只说人话**：UI 可见文案禁止出现内部参数名/命名空间/工具名/文件路径式标识（如 `param_save`、`growth:v1.echo`、`E_XXX`）与原始报错包装；报错一律经 `humanErrorText` 剥离包装、用大白话给出下一步，原始细节只写日志。
9. **规则文档中文命名**：`specs/AGENTS/` 下规则文档一律中文命名，禁英文名。
10. **枚举不手抄**：文档不手抄 scope/工具/文件等枚举清单，只留判据 + 代码真源指针；枚举变更以代码为准回写判据，不回写清单。工具全名清单除外（§1.1 须让 Agent 免读 schema 即知全名，但数量与真源锚点必须同步核对）。

## 8. 门禁与交付

- 合入门槛：`npm run verify` 全绿（组成见 §2）；本机跑 verify/test:coverage 须整链带 `CODEBUDDY_SAFE_DELETE_ENABLED=0`，否则 coverage 清理撞 safe-delete 护栏。
- **功能完成即建索引**：随 §0 复盘沉淀一次完成——`code:index --write/--check` 全绿 + 同步 `specs/code-map.md` 与本文件条目，索引过期视为功能未完成。
- 每次用户可感知的改动：`npm run package` 重新打包，并在手动测试报告写安装包路径/大小/SHA256、改动清单、验证步骤；报告统一命名 `specs/MANUAL-TEST-FIX-BATCH-<n>.md`（旧 `MANUAL-TEST-BATCH*` 命名留档不再新增）。
- 未完成/已知限制必须写进报告与 [`specs/AGENTS/已知边界台账.md`](specs/AGENTS/已知边界台账.md)，不留给用户猜。

---

## 9. 沉淀台账

> 每次会话收尾的「沉淀：…」一行按时间倒序（新条目在下）追加在这里，与记忆库写入同源。日期一律北京时间。
> **准入白名单（硬性）**：只允许写入两类——**规则**（约束/流程/口径，如「必须…」「一律…」「禁止…」）与**记忆**（可复用判据、坑、根因级教训）。其余一律禁止写入本文件：任务流水、改动清单、逐条实现细节、测试/打包数据、排障过程、报告正文、待办清单；这些分别归 `specs/code-map.md`、`specs/AGENTS/已知边界台账.md`、`.workbuddy/memory/YYYY-MM-DD.md`、`specs/reports/`。

- **2026-12-31 · 沉淀准入边界**：本文件 §9 只收「规则」（约束/流程/口径）与「记忆」（可复用判据、坑、根因级教训）；任务流水、改动清单、实现细节、验证数据、排障过程、报告正文一律禁止写入本文件，分别归 `specs/code-map.md`、`specs/AGENTS/已知边界台账.md`、`.workbuddy/memory/YYYY-MM-DD.md`、`specs/reports/`。
- **2026-12-31 · 反思输出容错与引擎白名单**：① 模型输出只做「剥围栏/截取 JSON」不放松结构校验；② 服务端可推导字段（`support.method`/证据与矛盾计数）一律服务端回填，不让模型自报；③ 重试提示必须带上轮具体失败原因；④ Reflect 引擎白名单排除模型名匹配 `/qwen2\.5:3b/i` 的引擎，只剩它时回退全量；⑤ 审批后写回档 = `suggest_observation` 出候选 → 人工签发审批 → `reflect:writeback` IPC，`writeback=off` 只挡免审批直接持久化，不挡审批档出候选。
- **2026-12-31 · 反思运行态审查**：① 熔断 24h 要真生效，任何写回配置的路径（自动拨测 / 手动测试 / 首启保存）都必须保留未过期的 `blocked`，只回 `{ engines }` 等于每次拨测清空全部熔断；② 输出校验失败的重试必须换引擎（`LlmCallCtx.exclude_engines`），同序重投必再失败；③ SLO「可用性」口径只算服务可用，`CITATION_INVALID` 属模型输出质量问题，单列「引用非法」；指标实测值统一走 `formatSloValue`，`null` 按结论分档（样本不足 / 不可用），告警文案不拼原始小数。
- **2027-01-01 · 长表分页与壳层属性检查器下线**：账本类长表一律接 `shared/paginate` + `shared/PageNav`（默认每页 10 条，10/20/50/100 可切，表底显示范围）；壳层属性检查器已删除——右侧仅任务窗按需出现，`Ctrl+Shift+I` 无壳层动作、主进程不再拦截；选中项回传（`selectionChannel`）仍服务状态栏「已选」与底部审计，与检查器无关。
- **2027-01-01 · 展示层全员可见（取代同日 fail-closed 判据）**：`displayVisibleToSession` 对已登录成员与管理员一律放行——不再按租户、归属用户、私人池过滤（缺 `enterprise_id/team_id` 的内核直写审计行 `echo_action`/`echo_state`/`echo_receipt`/`auto_feedback_decision`/`reflection_feedback`/`lifecycle_op`/`memory_op` 也能被反馈看板读到）；数据面归属尺 `memoryVisibleToSession` / `auditVisibleToSession` 保持原样（单条 get 与写入归属校验不放松）。
- **2027-01-01 · 反馈看板读数判读**：① `auto_feedback_decision.detail.signals` 落账是对象映射 `{S2:{count,weighted}}` 而非数组，按数组读会让独立信号占比与重问率恒 0；② `toneOf` 未显式列出的指标 key 会落入 `default:'ok'`，新增指标必须补分支；③ 「需关注」列表只取 warn/bad，不可核算（muted）另计，不得混进顶栏清单；④ 六态空态必须按真实 `echoStyle`（`growth.echo.echo_style`）说明，不得硬写 classic；⑤ `lifecycle_auto.t1='shadow'` 时净化吞吐 0 是影子档配置而非读数丢失，需在指标里带上原因说明；⑥ 拒绝占比/反馈可归因的分母是「明确反馈裁决」数而非召回数，0 裁决时不可核算原因必须指向「无明确反馈裁决」，禁写「窗口内无召回」；⑦ 覆盖率 0% / 反馈驱动净化 0 次是因果链断在第一环（窗口内无明确反馈），文案须指向真实因果，不得当统计故障渲染；首页「模型成本节省」= Σ(每条非内部召回 saved_tokens) × 参数单价，累计只增（约 +¥1.8/次召回），跳变只来自新增召回或单价调整；⑧ 「不可核算」必须讲数据在哪：审计日增体积真源 = `digestAuditRows().bytesToday`（主进程算，渲染层不读文件），复活成功率 0 分母时 reason 带「已复活 N 次（最早 X 天前）」，出数据的唯一路径是 Agent 调 `feedback` 工具回传 confirm/reject/disputed + recall_id。
- **2027-01-01 · 钩子预召回出卡**：UserPromptSubmit 钩子成功召回时把同一响应的 `display.card.widget_code` 以「指令 + `<widget>` 原样模板」附在注入块末尾（`recallPrelude.appendCardPrelude`，预算 24k、零命中/缺失/超限 fail-open）；富媒体宿主（WorkBuddy/CodeBuddy）按统一协议出卡，不再只有亲调 `recall_memory` 才能出卡；B 网关与纯文本宿主不附加。参数页「回声 / 生命周期自动」入口在「记忆策略」页签底部「回显与闭环」组。
- **2027-01-01 · 参数页双保存口径**：全局「保存/Ctrl+S」只写 params 快照；T1/文风/画像等回显开关在 growth 账本（判据 = `param_save` 审计 detail.kind='growth_config'，快照版本号 +1 不代表 T1 已落账）。回显卡未保存改动由全局保存收尾统一冲刷（`echoLoopPendingSave.ts` 登记处），组件只在 dirty 时注册（未 dirty 注册 null 会抹掉外部登记）；toast 必须区分「含回显闭环开关」与「回显闭环开关保存失败：<原因>」。
- **2027-01-01 · 回显折叠卡位置铁律（复盘后沉淀前）**：唯一完整顺序 = 主要回答 → 仅一次凭证行 → 唯一复盘 → 恰好一次 `show_widget`（原样 `display.card.widget_code`）→ 唯一一行「沉淀：…」；卡前不得出现沉淀，卡后除沉淀行外零正文，禁重写/重复出卡/确认语。三处下发（`WORKBUDDY_WIDGET_FLOW` 被 `MCP_INSTRUCTIONS`、`recall_memory.description`、`recallEchoNote` 引用）+ 钩子 `CARD_INSTRUCTION_HEAD` + 三个 host hook 审计（全文校验 + `classifyCardPlacement` 位置校验）必须同口径；任何「卡前零正文」「卡后一条最终正文」「卡片位于最终正文之前」互斥旧措辞一律禁止残留。根因：agent loop 在出卡工具返回后必再产出一条 assistant 消息，审计侧若只看卡后正文会把卡前复盘误判缺失并回灌，触发重写循环。
- **2026-12-31 · 反思页运行记录**：长表列表一律接 `shared/paginate` + `shared/PageNav`（默认每页 10 条，预设 10/20/50/100），表底 `p0-tblft` 显示范围与页码条；变异验证临时改 `pageSize` 必须用 `cp` 备份还原，禁 `git checkout --`。

---

## 附录：细则索引

> 术语：**真源** = 唯一权威定义处（代码或单一规格文件）；**指针** = 只指向真源、不复制内容的行；**判据** = 可执行验证的判定条件；**铁律 / 锁** = 不可违背的强约束；**台账** = 已知边界与暂缓项登记处；**档位** = 回显呈现形态（四档之一，见契约）；**气泡档** = 真 `<details>` 折叠的回显卡；**会话工作记忆** = `scope=session` 的时间序召回视图；**批次** = 一次原子改动的历史编号（真源 `specs/code-map.md`）。

- **三道闸门执行表与模板**：[`specs/AGENTS/开发纪律_三道闸门.md`](specs/AGENTS/开发纪律_三道闸门.md)
- **改哪里（任务 → 文件速查，35 条定位表）**：[`specs/AGENTS/改哪里-任务到文件速查.md`](specs/AGENTS/改哪里-任务到文件速查.md)
- **已知边界台账**：[`specs/AGENTS/已知边界台账.md`](specs/AGENTS/已知边界台账.md)
- **数据根细则**：[`specs/AGENTS/数据根细则.md`](specs/AGENTS/数据根细则.md)
- **召回回显契约**：[`specs/AGENTS/召回回显契约.md`](specs/AGENTS/召回回显契约.md)
- **规则文档维护与校验方案（职责表 / 引用防漂移 / docs:gate 清单 / 人工评审清单）**：[`specs/AGENTS/规则文档维护与校验方案.md`](specs/AGENTS/规则文档维护与校验方案.md)

> **MCP 召回触发口径的同步集已从四处变三处**（2026-11-12 起）：`src/core/memagent/mcpSchema.ts`（`MCP_INSTRUCTIONS`）+ 本文件 §1.1 + `CLAUDE.md`。旧报告（如 `specs/POSTMORTEM-2026-11-11-*.md`）里的「四处同改」口径已过时；「改哪里」速查的源头为 `AGENTS.full.md` §3（full.md → 本文件 §3 → `specs/AGENTS/`，沿革链条以此为准）。
