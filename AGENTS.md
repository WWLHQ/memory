> **本文件是唯一真源。** 2026-11-12 起 `AGENTS.full.md` 已删除：原 §3 改哪里、§9 已知边界两块大部头（合计约 96k 字符）已拆到 `specs/` 随规格库维护，其余章节全部并入本文件。
> **必须控制在 40,000 字符以内**（当前约 13k）——超过该上限会被 WorkBuddy 整份跳过加载，规则一条都不生效。新增内容优先写进 `specs/` 再在此留指针。
> **每轮第一步（硬性）**：收到任何用户消息，先调用 `recall_memory` 检索本记忆库并拿到结果，再推理或调用其它工具；检索为空才可回退通用知识/代码。禁止未检索先作答。引用命中记忆作为事实依据时就地标注 `[n]`。

# AGENTS.md — 协作与维护指南

> 目标：人或大模型在 5 分钟内回答三个问题——**代码在哪、怎么复现、改完怎么验**。
> 阅读顺序：本文件 → [`specs/code-map.md`](specs/code-map.md)（人工维护的模块地图）→ [`specs/code-index.generated.md`](specs/code-index.generated.md)（自动导出符号索引，`npm run code:index -- --write` 刷新）。

## 0. 开发纪律：三道闸门（2026-11-05 起强制）

**每个原子动作收尾必须过 A·影响面回归 / B·效果验证 / C·变异验证 三道闸门**，缺一不得提交、不得宣称完成。
单一真源见 [`specs/开发纪律_三道闸门.md`](specs/开发纪律_三道闸门.md)：
A = 影响面清单 + 全量回归 + 静态门禁 + 索引一致性 + 既有行为未变；
B = 每条 AC 的正向端到端用例，断言状态/审计**真的变了**（只读类反向断言**真的没变**）；
C = **至少一次代码级变异**（临时把关键判定改错 → 指定测试必须红灯 → 原样还原 → 必须绿灯）+ 输入/状态变异矩阵。
收尾时按文档 §4 模板给出三栏证据，写入提交信息、`code-map.md` 与成果说明，并等待人工确认再进入下一原子任务。

### 0.1 纯净度纪律（2026-11-12 起强制，与三道闸门并列）

**验收即清扫**：验证通过后、`commit` 之前，清掉本次为「验证」而产生的一切东西。仓库与构建目录只留交付物。
判定标准一句话：**下一个任务不会再用的，就是临时物。**

| 必须删（临时物） | 必须留（交付物） |
|---|---|
| 一次性验证脚本与探针：`*-probe.mjs`、`tmp-*.js`、`verify-*.ps1` | `tools/` 下被 `package.json` script 或 CI 引用的脚本（如 `tools/recall-stats.mjs`） |
| 散落在**仓库根目录**的 `*-report.md`、`*-fix-report.md` | `specs/` 规格、`specs/reports/` 正式报告 |
| `test-results/`、`playwright-report/`、`coverage/`、失败截图 | `e2e/`、`__tests__/` 下的用例**源码** |
| 构建残留：根目录 `main.cjs`（真入口是 `dist-electron/main.cjs`）、旧 `dist*` 副本、历史 `release/installer-*` | `dist/`、`dist-electron/`、`release/installer/`（当前交付产物） |
| `*.log`、临时 html、`*.bak`、`nul` | 持续累积的数据文件（如 `specs/reports/recall-snapshots.jsonl`） |

**收尾五步**（用户 2026-11-12 授权默认执行，不必每次再问）：
跑验（三道闸门）→ 扫（列临时物路径+体积）→ 清（按路径逐项删，删不掉的单列）→ 核（`git status` 只剩待提交项，复扫 `test-results/`、`coverage/`、`*.log`）→ 报（复述删了什么/留了什么/为什么），然后才 `commit`。

四条硬边界：

1. **禁 `rm -rf` 扫根目录**，按具体路径逐项删。
2. **`.gitignore` 不等于可留**——测试产物每次验证完都要删，忽略只是防止误入库。
3. 删不掉的**如实说**并给出可执行命令，**不得换 shell 工具或写脚本穿透安全检查**（本机 `rm -rf` 被 genie-trash 守护 fail-closed 拦截即属此类；`CODEBUDDY_SAFE_DELETE_ENABLED=0` 只对走 Node `fs.rm` 的打包脚本有效，对 Bash 的 `rm` 无效）。
4. **报告归位**：一次性修复报告写进 `specs/reports/`；外部程序误写的垃圾（如显卡驱动日志 `NVIDIA Corporation/`）删掉并补 `.gitignore` 防复发。

### 0.2 交付闭环纪律（用户 2026-11-12 约定，2026-11-19 修订，长期生效）

**程序有优化（任何会进入运行时的改动）后，必须走完整闭环：关闭旧桌面端 → 重新打包 → 验证产物 → 启动新桌面端 → 核对运行态。** 只提交代码、只打包不重启、或只重启不重打包，都算未完成——旧进程仍跑旧口径，用户看到的行为与仓库不一致（批次60 观察计划里「常驻进程仍跑旧口径，必须重启桌面端」即此坑）。

**【2026-11-19 用户明确 · 覆盖此前"停下等确认再关端打包"的旧做法】一旦判定需要打包（本轮有源码改动即触发），assistant 直接关端 → 打包 → 验产物 → 启端 → 核运行态，一气呵成，不在中途停下来等用户确认、也不等用户手动关端。** 关端动作本身仍须先验证（进程数 0 + 8200~8204 无 LISTENING）再打包。本条只免「打包前的确认等待」；git commit/push 仍按《提交前必须人工确认》铁律单独等用户明确确认，两者不混淆。

| 步 | 动作 | 判据 / 已知坑 |
|---|---|---|
| 1 | 关旧端（直接关，不等确认） | assistant 直接关闭运行中的桌面端，无需先问用户；关完核实 `MultiAgent Memory.exe` 进程数 0、8200~8204 无 LISTENING；否则打包会 EBUSY，产物收口不到固定路径 |
| 2 | 重打包 | `CODEBUDDY_SAFE_DELETE_ENABLED=0 npm run package`；随后 `git diff -- package.json` 必须为空，非空则 `git checkout -- package.json`（electron-builder 会清空 `scripts`/`devDependencies` 且不还原） |
| 3 | 验产物 | 安装包 exe 非空 + SHA256；**主进程代码在 `resources/app.asar.unpacked/dist-electron/main.cjs` 而非 `app.asar` 内**，须与 `dist-electron/main.cjs` 逐字节一致且含本轮改动标记（NSIS 压缩包明文 grep 不到字符串属正常） |
| 4 | 启新端 | `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u https_proxy -u HTTPS_PROXY -u http_proxy -u HTTP_PROXY "./MultiAgent Memory.exe"`，用后台托管；不清 `ELECTRON_RUN_AS_NODE` 会以纯 Node 模式启动、不起 Chromium |
| 5 | 核运行态 | `main.log` 有 `bootstrap:done` + 8202/8203/8204 LISTENING + `get_write_status`；**重启后 L0 写密钥默认 `write_unlocked:false`**，须在安全页重新解锁，否则采集/写入诚实进 `cursor-hold(l0_locked)` 与退避，属预期安全行为不是代码缺陷 |

**边界**：纯文档/规格改动沿用「重建索引 + 三道闸门 + 推送」，不触发重新打包（不改变运行时行为）；但只要本轮有源码改动，即使同时改了文档仍必须走本闭环。历史 `release/installer-*` 与 `release/win-unpacked` 因句柄占用删不掉时如实记录，`release/` 已 gitignored，不阻塞交付、不绕过安全护栏强删。

### 0.3 会话收尾必须复盘沉淀（用户 2026-12-11 约定，2026-12-14 修订为四段式，长期生效）

**每次会话收尾（用户说「复盘沉淀」，或一轮交付完成）都必须在对话内按四段式输出复盘；禁止生成、写入或输出复盘文档（包括 `specs/reports/SESSION-REVIEW-*.md`）**，这不是可选动作。固定四段，缺段视为未完成：

1. **现象与真正根因**：用户原话要点 + 截图/日志里能观察到的具体现象；区分表层症状与根因，根因必须有运行时证据（调用栈 / CPU 采样 / 日志行 / 数据规模实测），不许只写「应该是」；
2. **排查中走过的弯路**：试过哪些判断、为什么无效、浪费了什么动作——本节最有价值，下次别再走；
3. **修复点与防复发机制**：逐条写「改动 — 性质（等价改写 / 有意取舍）— 效果」；同时附 A 影响面 / B 效果 / C 变异三项证据。没有代码改动时 C 写「不适用」或用一致性检查替代，不得伪造代码级变异；
4. **遗留未解项与下一步**：含「AI 侧没验证到的部分」、已知边界/降级、风险、下一步与负责人/时间，不留给用户猜。

复盘末尾必须有一行「沉淀结论」，三选一，不得省略（只加在复盘末尾，不另起第二段复盘）：

- `沉淀：已写 mem_xxx（本轮有新耐久知识并已 write_memory）`
- `沉淀：本轮无新耐久知识，跳过`
- `沉淀：L0 未解锁，已挂起待重放`

此前七节复盘保留原样、不回写；自本约定起新复盘统一用四段式，避免两套格式并存。同一轮收尾还必须同时做三件事，缺一视为未完成：`specs/code-map.md` 追加本批「改哪里 → 测试」条目；`specs/已知边界台账.md` 补本次引入的边界（**含「有意漏报 / 降级」的口径**）；`npm run code:index -- --write` 后 `--check` 通过，才进入 `commit` / `push`。

## 1. 项目是什么

MultiAgent Memory：Electron 45 + React 19 + Vite 的本地优先「多 Agent 记忆」桌面应用（24 个 HTML 入口，含批次37-B 的首启强制向导 `setup.html`、批次57 的个人记忆独立页 `personal.html` 与记忆反思页 `reflect.html`）。
数据与审计全部落本机，无云依赖；未接线的能力会显式报错，绝不伪造数据。
**批次37 起数据分两个库文件**：`memories.db.json`（L1–L6 可检索正文）与 `memories.l0.json`（L0 原文，只存 v2/v1 密文信封），密钥环 `l0-keyring.json` 与 L0 库同目录；两个目录由首启向导让用户各自选定（可同可不同）。**批次41-A 起内核审计另成第三份文件** `audit.jsonl`（追加式 JSONL，跟 `memories.db.json` 同目录，轮转出的旧档进同目录 `audit-archive/`）——审计不再参与整库序列化，记忆库体积不随审计增长。

| 层 | 目录 | 职责 |
|---|---|---|
| 记忆内核 | `src/core/memagent/` | 存储（FileStorage/PGlite）、L0 原数据库（`l0Store`）与拆分/重建/恢复（`l0Split`/`rebuild`/`l0Recovery`）、召回、合并、遗忘、审计、MCP、webhook、sync |
| 桌面主进程 | `src/electron/` | bootstrap、静态服务、数据根与两库位置、双库备份、IPC、悬浮窗、动作日志 |
| 本机后端 | `src/home/`、`src/agentOnboard/`、`src/auth/` | 登录/会话/账号角色/审计镜像、Agent 接入、密码哈希与锁定 |
| 渲染页面 | `src/web/` | 23 个页面（Setup/Home/Overview/Memory/Personal/Write/Audit/…/Security/Params） |
| 渲染基座 | `src/desktop/`、`src/shared/` | 宿主桥（iframe 代理）、IPC 存储适配、跨端日志格式 |
| 端壳/验收 | `src/electron/`、`e2e/` | Playwright 点击级 E2E（真构建产物 + 真后端） |

本机端口（不要硬编码，渲染层统一走 `src/web/backend.ts`）：静态页随机端口、home `8201`、agentOnboard `8200`、MCP `8202`/`8204`、webhook `8203`。

### 1.1 Agent 先查记忆库（MCP）

桌面端在 `127.0.0.1:8204/mcp` 暴露标准 MCP 服务 `multiagent_memory`（2026-12-07 起共 **26 个工具**（新增 5 个会话工具与 5 个跨 Agent 共享投影工具 `list_sessions` / `get_session` / `handoff_context` / `share_session` / `forget_session`；2026-11-30 新增 `lifecycle_op`：生命周期执行器对外暴露，action=plan 零写入 / approve 管理员签名 / apply 带回 approval 执行 / outbox 只读队列）：`recall_memory` / `reflect_memory` / `write_memory` / `list_projects` / `get_preferences` / `get_write_status` / `recall_hook_status` / `list_memories` / `growth_evolve` / `get_memory` / `feedback` / `manage_memory` / `gc_report` / `create_project` / `mint_token` / `lifecycle_op` / `list_sessions` / `get_session` / `handoff_context` / `share_session` / `forget_session` / `share_status` / `share_read` / `share_write` / `share_export` / `share_import`；`gc_report` 缺省 `dry_run=true` 只演算不改库；`create_project`/`mint_token` 为**管理员专属**——`mint_token` 明文令牌只在结果出现一次须原样转交用户，非 admin 调用一律被明确拒绝）。**接入 Agent 回答本仓库实现、架构、历史决策、踩坑、偏好类问题前，优先调用 `recall_memory`（query = 用户问题关键词，project_id 可省略），并在回答末尾原样输出返回的 `display.markdown`**（例外：**WorkBuddy / CodeBuddy 属富媒体宿主，按 2026-12-04 用户终裁每轮命中必用 show_widget 出卡、卡后零文字**，不输出 `▶ ⚙ 命中 N 条 …` 文本摘要、不原样输出 display.markdown；`display.card` 为 null 时从 `display.line`/`display.echo` 逐字取数出卡。DSH 仍由本地插件自动渲染、不调用出卡工具）。**批次32 起按「客户端能不能折叠」分四档下发**（`display.mode` 说明本次是哪一档，数字全部同源）：① `bubble-details`——判据是 `client.split('/')[0]` **命中白名单 `{qoder, qoder-cn, qoder-desktop-mcp-host}`**（批次41-Q 建、批次41-X 补 `qoder-cn`：一键接入写进配置的显式身份头 `X-Memagent-Client` 值就是**配方 id**，白名单不认它等于把已接入的 Qoder CN 打回摘要档，属重演方案 A；`mcpRecall.clientSupportsHtmlDetails`）的客户端得 `<details>` 折叠版（**批次 RAG 起重构**：外层 summary 短收成「🧠 Memory ｜ 命中 N 条 (Nt) ｜ 📎 背景 N 条 (Nt) ｜ ⚡ 本次省 Xt（全量约 Yt） ｜ 💰 本次 ¥a（省 ¥b）｜ 今日 N 次 ｜ 全部 N 次」，**不含黑三角 `▶`**，数字直接取本次 `RecallResult` / `RecallHint`，默认收起；展开即见「📊 本次召回统计汇总」四行 + 「🎯 本次用上的依据」`[n]` 编号列表，项目背景 / 命中记忆 / Token 用量 / 省钱与费用降为各自可再收起的二级折叠，告警段仅在真有告警时出现）。**〔2026-11-04 实测校正 → 批次41-Q 已修判据〕**原先判据是「精确等于 `qoder`」，而 Qoder Desktop 的 MCP 宿主自报的是 `qoder-desktop-mcp-host/1.0.0`（首段不是 `qoder`）→ 该档在本机从未生效（现役 `audit.jsonl` recall 行命中白名单 0 条，2026-11-04 11:51 实测 100 条、12:15 复测 102 条，含本会话为验证 41-L/41-R 自己发的 2 条；原先写的「当前 `qoder/*`」两头都不准）。41-Q 把 `qoder-desktop-mcp-host` 加进白名单；**〔2026-11-05 实机证实〕**「Qoder 聊天气泡真渲染 `<details>`」这条已由用户在真机目视确认成立——走方案 B 后 Qoder 连接器（自报 `qoder-desktop-mcp-host/1.0.0`、通用 UA `node`、不带会话头）拿到 `bubble-details`，气泡里默认收起成一行「🧠 Memory…」，不含 `▶`，摘要数字直连本次真实召回结果，点开是四段（项目背景 / 命中记忆 / Token 用量 / 省钱与费用）各自可再收起。旧 `html-details` 纯 Markdown 明细档保留给既有调用方，新客户端不再命中。**这是所有接入 Agent 应当呈现的目标效果**：凡命中白名单的可信客户端都应走这套折叠档；DSH 那类把 `<details>` 吐成纯文本的客户端仍走 ②/③ 兜底，不撤 `qoder-desktop-mcp-host`；② `markdown-compact`——**其余客户端默认档**（DSH 实测只渲染 Markdown、且把 `<details>` 当纯文本原样吐出，2026-10-31 与 2026-11-01 两次实测一致 → 聊天气泡里做不出黑三角折叠）：**一整行五段加粗摘要（`▶ ⚙ 自动（事实优先） ｜ 🎯 命中 N 条 ｜ 📎 背景 N 条 ｜ ⚡ 本次注入 Xt（¥a） ｜ 📅 今日消费 Yt（¥b） ｜ 今日 N 次 ｜ 全部 M 次`，模式必须显示具体模式；告警短版内联行尾）+ 一条可点的一次性本机明细链接** `http://127.0.0.1:<端口>/recall/<随机 id>`（批次33-C；`display.detail_url` 同值）。点链接开的是本进程 8204 上的真 HTML 页：状态条 + 统计汇总表 + `[n]` 命中卡（`#hit-n` 锚点、复制引用、就地反馈）+ 背景/用量/费用三段折叠，另有「全部展开/收起」；URL **必须逐字保留**，不得截断或改写；③ `markdown-full`——明细链接已过期（30 分钟）或客户端连链接都渲染不了时，**用同一个 query 再调用一次 `recall_memory` 并置 `detail=true`**，得到纯 Markdown 的两行摘要 + 统计汇总 + `[n]` 依据 + 四小节（零 HTML 标签）。原样输出即可，不要自行改写格式、添加 HTML 标签或补写明细；**不要因为觉得「这样更完整」就自动调 `detail=true`**（那等于把明细铺回聊天窗口，违背本档目的）；客户端连 Markdown 都渲染不了时改为输出 `display.line` 单行。**回退规则**：本库未命中或工具不可用时，才回退读代码/工作区笔记/客户端自带 memory 文件——Qoder 等客户端的本地 memory 不是本记忆库，不能替代首选检索；形成新结论时用 `write_memory` 落库。**批次44-D5-4 起 `recall_memory` 增会话工作记忆参数变体（参数变体不新增条目；D6-5 后条目数为 12）**：用户问「本次会话 / 刚才 / 我们聊到哪」时用 `recall_memory(scope='session', session_id=<write_memory 写入时同一个>)`，按 `session_id` 精确过滤 + `created_at` 倒序取最近 `top_k` 条（1–10），**不走向量语义检索、不注入项目背景**，`hit.score=0` 是「未计算相关度」的诚实值；历史行没有 `session_id` 一律不进会话视图，绝不拿 `created_at`/`project_id` 冒充；没有 `session_id` 时不要猜、不要拿项目召回冒充会话历史。项目问答继续用缺省 `scope='project'`，该路径一行未改；两者都受令牌作用域与 3000t 硬熔断约束。

- 桌面端未运行则 8204 不可达：如实说明，不编造记忆、不假装检索过。
- **会话交接（Phase 3 UI）**：工作台「会话交接」页（`sessions.html`）展示会话列表、脱敏摘要、交接包预览/预算、复制交接包与开场提示词、共享范围与重新总结；读取走 `session:list/get/coverage`，写操作走 `session:share/summarize`。页面不展示 L0 原文。Agent 接入页的「项目内共享」只决定**新采集会话**默认可见性（全部开启=project，任一关闭=private），已有会话不追溯；DSH 未确认 turn-start API，不冒充自动注入，WorkBuddy 首轮 `session_handoff.mjs` 失败一律 fail-open。
- **会话交接（Phase 2 工具）**：用户说「继续上次 / 接着之前 / 从另一个 Agent 接手 / 不要重新介绍背景」时，优先调用 `handoff_context`（返回项目背景卡、已定决策、待办、关键文件与 `[S1]` 证据，默认 2500t、上限 6000t）；它是召回等价入口，调用后无需再补 `recall_memory`。普通项目问答仍先 `recall_memory`；`list_sessions` / `get_session` 只读且永不返回 L0 原文；`team` 可见性对非所有者只给摘要，所有者/管理员才可读脱敏轮次；`share_session` 仅会话所有者或管理员可用，必须用户明确要求才改共享范围，不得自动把私有会话升级为项目/团队共享；`forget_session` 是不可逆删除，只在用户明确要求时调用，只删会话轮次/摘要并写墓碑，不碰 memories 历史记忆与 L0。
- Qoder 等客户端可能不注入 MCP `initialize.instructions`，本文件是其触发规则的兜底（新会话生效）；是否真的检索过，以数据根 `audit.jsonl` 的 `recall` 审计为准（批次41-A 起审计不再在 `memories.db.json` 里；批次15 起审计 `detail.client` 记录调用方，如 `Qoder/9.9.9`。**〔2026-11-04 批次41-S 校正〕这个 `detail.client` 不是每条都可证**：8204 对「不带 `Mcp-Session-Id` 的请求」按 **UA → 最近一次 initialize 的自报名** 归并，而 Node/Electron 客户端的默认 UA 都是字面量 `node`，实测两台设备串到同一条记录上——按客户端身份做结论前先读 §9 的批次41-S。**〔2026-11-05 批次41-X 起有新数据可用〕**一键接入现在往每份客户端配置写显式身份头 `X-Memagent-Client: <配方 id>`（如 `qoder-cn`），带该头的请求**每次自带身份、不再走 UA 归并**，这类 `detail.client` 就是可证的；**没补这个头的老配置仍按上面「不可证」口径处理**（面板上「补身份头」按钮就是这条升级路径）。）
- **客户端接入推广（批次15）**：同一份提示/折叠明细对所有客户端生效（服务端返回），差异只在客户端注册与触发规则。Agent 接入配置页新增「MCP 客户端接入状态」面板：真实读取 `~/.qoder-cn/settings.json`、`~/.claude.json`、`~/.codex/config.toml`、`~/.cursor/mcp.json` 等，按内容判定「已接入 / 缺令牌 / 未配置 / 冲突 / 无配置 / 需手工」；含令牌片段与一键写入仅管理员，写入前备份原文件，冲突/无法解析一律拒绝。Claude Code 另有根目录 `CLAUDE.md`（`@AGENTS.md` + 本触发规则）。
- **WorkBuddy 回显（2026-12-04 用户终裁，覆盖 11-12「禁用 HTML 档」旧口径）**：`workbuddy` 服务端判档仍恒 `markdown-compact`、文本通道零 HTML 标签（不出 `<details>`/`<mark>`，否则露裸标签）；但**客户端回显必走 show_widget 折叠卡、卡后零文字**，不输出文本摘要行、不在文本里放明细链接。折卡由 `show_widget` 组件承载（默认收起、两行标题、卡内 📊 汇总 / 依据 `[n]`），数字从 `display.line`/`display.echo` 逐字取；`display.card` 为 null 不构成不出卡理由。反向断言见 `mcpHttp.test.ts` C4。
- **回显逻辑与格式统计表**：[`specs/recall-echo-contract.md`](specs/recall-echo-contract.md) —— 四档判档链、四档+明细页精确模板、档位矩阵、Agent 侧禁止事项、影响面文件清单；改动回显前先读它，不必重读 7 个源码文件。**重设计来源**：[`specs/tasks/RECALL-ECHO-RAG.md`](specs/tasks/RECALL-ECHO-RAG.md)（T1–T8）。
- **折叠档怎么吃到（T8，2026-11-12 Qoder 真机验证通过）**：判档优先级 `X-Memagent-Render: fold` 自证头 > 白名单（`qoder` / `qoder-cn` / `qoder-desktop-mcp-host` / `qoder-*` 派生名 / `MEMAGENT_HTML_DETAILS_CLIENTS`）> `detail`。**任何客户端想按 Qoder 那种气泡折叠卡渲染，就在接入配置 `headers` 加一行 `X-Memagent-Render: fold`**；渲染不了折叠的客户端（CLI 纯文本）不要加，否则 `<details>` 会露成文本。**只能折叠一层的客户端（如 SCNet，2026-11-29 实测会把嵌套 `<details>` 提升为同级独立折叠行、四段看起来跑到卡外）改加 `X-Memagent-Render: fold-flat`**：仍走 `bubble-details`（`display.mode` 不变），但项目背景/命中记忆/Token/费用四段降为卡内小节（`<p><strong>` + `<ul>`），全程只有一层折叠。Qoder 仍用 `fold`（嵌套二级折叠已验证），两者互不覆盖。**2026-11-30 起气泡档也带反馈入口**：HTTP 入口在 `💠 命中记忆` 每条行尾挂「反馈 ↗」（`.../recall/<id>#hit-n`），卡底再挂一行本机明细页入口——点开是带真按钮的页面（页面只生成可粘贴的 `feedback(...)` 指令文本，不冒充已生效）；TCP 8202 不签票、零命中不签票，仍走原文字口令。
  > **⚠️ DSH 桌面端（deepseek-harness）不能加 fold 头（2026-11-26 代码级定论，勿再试）**：声明 fold 会拿到新增的 `bubble-details` 档（真 `<details>`/`<summary>` + `<p>`/`<ul>` HTML 正文，服务端 `buildRecallBubbleMarkdown` 生成），但 DSH 的 Markdown 渲染器 `MarkdownText`（`dsh-web-frontend` 壳包内 `Bp` → `fK`/`pK`）对 `html` 节点走 `case"html": return r.omitHtml ? null : e.value`——把原始 HTML 当**字符串子节点**交给 React，React 转义后显示成**字面尖括号文本**；全包 15 处 `dangerouslySetInnerHTML` 均为 React 内部/SVG 图标/代码高亮，**没有一处用于 Markdown HTML**，且所有 UI 调用方传 `omitHtml` 的次数为 0（默认 false，即"露出文本"而非"吞掉"）。因此 DSH 恒走 `markdown-compact`（单行摘要）才是最优，`~/.dsh/profiles/desktop/cordis.patch.yml` 的 memagent 条目**不得**再写 `X-Memagent-Render: fold`。真要在 DSH 内做折叠，只能走 DSH 侧插件（工具卡自定义渲染器），MCP 文本通道做不到。**〔2026-11-27/28 实机落地并验证通过〕** DSH 侧插件 `@local/memagent-recall-card` 已实现：经 `conversation.chat.turnTail` 槽位把折叠卡渲染到**对话末尾**（工具行 `tool.call.toolview` 只留一行指针），形态沿用 §7.1 验收版，带「N 有用/没用」反馈按钮（经宿主命令 `/memagent-feedback` → Host 插件调 MCP `feedback`，令牌现读不落配置）。三处槽位坑实机踩出并锁定（详见 `specs/recall-echo-contract.md` §7.3）：① `tool.call.toolview` 的 props 是一组选择器 hook，`phase` 在 `props.call.phase`、结果块在 `props.block`；② `useEffect` 不保证执行，解析/发布必须在渲染期做并按 `request_id` 幂等去重；③ `turnTail` 的 `props.turn` 是对象非数字，且不能用 `seq/shownSeq` 去重（发布已推进序号会把卡片自己判掉）——拿到 payload 就渲染。WorkBuddy 恒禁 HTML——**2026-11-12 手机端 + 桌面端双端实测：它能解析 `<details>` 但不提供折叠交互（summary 与内容直接平铺、没有三角）**，加白名单只会让明细默认全铺、比两行摘要更差；折叠只在「点明细页链接」与「Agent 富媒体卡片」两处成立，其中**富媒体折叠卡形态已由用户验收**（默认收起、标题=首行摘要、点开看「📊 汇总 + 🎯 依据 [n]」）→ 有卡片能力的宿主**必须**输出该卡，不是可选。
- **`[n]` 引用锚点（批次 RAG，按 RAG 标准做法）**：`hits[i]` → `[1]…[N]`（1-based，按返回顺序，不是 `mem_id`）。回答里采用某条命中记忆作为事实依据时**就地标注 `[n]`**，编号必须存在于本次回显的依据段（`bubble-details` / `html-details` / `markdown-full` 见「🎯 本次用上的依据」；`markdown-compact` 只有首行的 `[1][2][3]`），**不得编造编号**，`hits=0` 不标；依据段与明细页 `#hit-n` 一一对应。`scope=session` 的命中须说成「会话工作记忆」，不伪装成语义相关命中。
- **整条回显零链接（2026-11-30，四次实机回归后的定论）**：`bubble-details` 卡内卡外**都不得出现 `<a>`**。第一轮：逐条链接被折成「在侧栏预览 127.0.0.1:8204」chip（锚文本与 `#hit-n` 全丢）；第二轮：卡内一条链接 → **整张折叠卡不显示**；第三轮：卡内零链接 + 卡后一行链接 → 卡回来了，但链接本身有问题（用户实机反馈）。最终：**整条零链接**，卡内只留纯文本反馈口令「回复 N 有用/没用」；明细页票据仍签，仅放在 `display.detail_url`（JSON 字段不参与渲染）。票据失效/过期返回 **HTTP 200** 的 `buildRecallDetailExpiredPage()`，不是 404。
- **气泡档显示召回模式（2026-11-30 用户要求，已定稿）**：summary 在「命中」**前面**先报模式简称（形态 `⚙ 模式：<简称> ｜ 命中 N 条 …`，取自 `result.dispatch.applied`，auto ⇒ 「自动」；会话视图 `dispatch=null` 不显示、不猜）；**展开区第一行**给完整分流口径，统一取 `buildRecallModeLine`，之后再是统计汇总/依据/四段。**「自动（分流建议极简轻量 · 本轮按默认口径执行）」只是形态示例**，实际简称与括号内依据必须按本次 `dispatch`（applied/suggested/source）实时生成，禁止写死为「自动」。

- **S5（2026-12-08）已实施五项增强**：召回侧时间索引（`time_filter='as_of'` + `query_timestamp`，参数页独立开关，关闭时审计 `time_index_skip='disabled'`）与实体图 1 跳扩展（`memory_links`，`cfg.graph_expand` 默认关，请求 `graph_expand` 可覆盖）；反射侧项目指令（反思页「项目指令」页签，只作约束不作证据）、完成通知（本机 outbox + 可配 webhook，只含计数与项目、失败退避 ≤5 次）、`answer_style`（neutral/concise/detailed，仅文风）。关闭对应开关即回退到 S4 行为。详见 [`specs/tasks/REFLECT-HINDSIGHT-ALIGN.md`](specs/tasks/REFLECT-HINDSIGHT-ALIGN.md) §0.1.12。

**Reflect 能力边界（2026-11-29）**：已注册只读 `reflect_memory`（第 15 个 MCP 工具），复用 Recall 证据白名单、严格引用/冲突校验、真实 provider usage 与审计；无真实模型返回 `LLM_UNAVAILABLE`。R8 卡片反馈只写不可变事件，显式/隐式标签隔离；R9/R10 提供净化候选、人工审批、CAS 执行、审计失败回滚与 stale_pending 传播函数（执行器仅限受信内核调用，审批无签名、未对外开放）。R6 派生记录持久化/outbox 与 R11 看板尚未实现，不得声称已支持 Reflect 写回或自动生命周期传播。工作台入口位于“记忆管理 → 反思”（`src/web/reflect/`），页面统一命名“记忆反思”；保持确认稿的上方页头、横向八页签与状态页 2×2 卡片；页面只经 `reflect:run/feedback/history` 宿主桥接真实会话，缺失字段显示“未记录 / 不可用”而不补零，未开放动作禁用。详见 [`specs/tasks/REFLECT-MEMORY.md`](specs/tasks/REFLECT-MEMORY.md)。

## 2. 常用命令

```bash
npm run verify:fast     # typecheck + oxlint + 索引新鲜度 + vitest 覆盖率（改完必跑）
npm run verify          # 上面 + Electron 构建 + E2E（交付前必跑）
npm run dev             # 一键开发：自动拉起本机登录后端 + Vite 127.0.0.1:5180（登录开箱可用；默认端口已有兼容后端时复用，被桌面端占用且不授信时自动换备用端口并带 ?backend= 打开）
npm run dev:backend     # 仅本机登录/mirror 服务（默认 8201，可 PORT=8211 另起），供 npm run dev 复用或单独联调
npm run package         # NSIS 安装包 → release/installer/（打包前自动刷新索引；只留最新）
npm run code:index -- --write   # 刷新 specs/code-index.generated.md（每完成一个功能必跑）
npm run code:index:check        # 只检查索引是否过期（verify:fast 已包含）
npm run rejudge                 # 只读回放真实账本：按当前质量门重判会删多少（批次36，绝不写盘）
npm run rejudge -- --code narration --limit 20   # 只看某个拦截码；--json 机器可读、--file/--root 指别处账本
npm run test:gate       # 全量测试门禁：4 分片串行，仅原生崩溃 0xC0000409 重试一次，JSON 报告留档 test-results/test-gate/（批次48 A27）
```

---

## 4. 动作日志（排查第一入口）

- **位置**：数据根下 `actions.log`（设置页「数据目录」卡片与 `dataRoot:get` 返回的 `actionsLogPath` 可查）。超过 5 MiB 轮转为 `actions.log.1` / `actions.log.2`（keep=3 → 当前文件 + 2 份历史，最旧的后移删除）。
- **格式**（一行一个动作，可直接 grep）：
  `[2026-10-30T08:00:00.000Z] [info] [ipc:storage:putMemory] [req_ab12] {"mem_id":"m1","ms":3}`
- **scope**：`app`（启动/退出）、`ui`（点击/提交/页面进入/脚本错误）、`host`（宿主桥调用）、`ipc`（主进程通道）、`home`（登录后端 HTTP 与账号事件）、`onboarding`（接入服务 HTTP）、`backup`、`dataRoot`、`kernel`、`mcp`、`webhook`、`llm`（引擎配置保存 `llm:config-saved` 与连通拨测 `llm:test-engine`，批次34 起双写；此前只落 `main.log`）。
- **写入路径**：页面入口 `import '../shared/actionLog.ts'`（自动安装全局捕获）→ `uiLog()` → `hostLog()` → preload `window.api.log.write`（`ipcRenderer.send`，不阻塞）→ 主进程 `registerLogIpc` → `actionLog()`；iframe 子页经宿主桥转发。HTTP 服务通过 `onLog` 回调写入同一文件。
- **脱敏**：`src/shared/actionLog.ts` 对 key 命中 `password|secret|token|authorization|api_key|credential|cookie|session_id` 的字段整体写 `***`；字符串截断 500 字、数组 20 项、深度 4。**绝不记录输入框明文值**。
- **其它日志**：`main.log`（启动/迁移诊断）、`float.log`（悬浮窗）、`home-audit.json`（登录/角色/改密审计）、`home-mirror.json`（页面动作上抛账本）、内核审计（批次41-A 起独立文件 `audit.jsonl`，跟记忆库同目录，轮转档在 `audit-archive/`；不再随 `memories.db.json` 整库序列化）。
- **程序运行日志窗口（日志记录页，批次17 建 / 批次19 迁 / 批次24 人话化）**：日志记录页顶部常驻，一次取最近 **50** 条真实 `actions.log`（`tailActionLog` 尾读，跨 `.1..N` 轮转回退；`TAIL_MAX_LINES=50`，渲染层传更大值也被钳到 50），全部渲染在**固定高度、常驻上下滚动条**的正文区内可回看整段（用户滚上去看历史时不再被新日志拽回底部；重新滚回底部即恢复自动跟随，没有单独按钮）。默认**人话视图**：`scope:action` 与 IPC 通道翻译成中文标题 + 关键字段摘要（`src/web/Home/programLogLabels.ts`），原始 `scope:action` 同行保留可 grep；「原文」视图按原样显示。时间统一 UTC+08:00。窗口内出现 `[error]` 时提示「复制诊断信息反馈给维护者」。`log:tail` 与 `log:write` 一样**不写自身调用日志**，防止轮询观测把日志刷屏；纯浏览器如实显示不可用。
- **排查示例**：`rg "req_ab12" actions.log`；`rg "\[error\]" actions.log`；`rg "\[home:login" actions.log`。

新增日志点：主进程用 `actionLog(scope, action, detail)`（`src/electron/actionLog.ts`），渲染层用 `uiLog(scope, action, detail)`（`src/web/shared/actionLog.ts`）。日志失败绝不影响业务。

## 5. 权限模型（批次7）

- 账号角色 `admin | member`，随登录会话下发（`TenantContext.role`）。
- 内置管理员：账号 `admin`，初始口令**无公开默认值**。部署方设置 `ADMIN_SEED_PASSWORD` 时用该值；未设置时首次启动生成一次性随机口令并写入数据根 `home-admin-initial.txt`（0600）。登录后请在「账号与安全」页立即修改；已有 admin 绝不被覆盖/重置。
- **仅管理员**：修改数据根/恢复默认、备份配置与立即备份、密码策略、成员/密钥管理、账号角色与团队分配。
- **三层强制**（缺一不可）：
  1. 后端：`src/home/server.ts` 对 `/api/accounts*`、`/api/password` 校验会话角色；
  2. 主进程：`main.ts` §6 `requireAdmin` 用 `homeServerRef.getSessionContext(sid)` 校验（不信任渲染层自报）；
  3. UI：`useSessionContext()` 只读展示 + 禁用控件并提示「需管理员」（`src/web/shared/session.ts`）。
- 普通用户可用其余页面；未登录/无后端时敏感区一律只读，不伪造成功。

## 6. 数据根（用户选定，默认 `%APPDATA%/MultiAgent Memory`）

`memories.db.json`（L1–L6 正文；**批次41-A 起内核审计不再写在这里**，只有上次迁移没走完时才残留历史 `audit` 数组）、`memories.l0.json`（批次37-A：L0 原文库，只存 v2/v1 密文信封，0600）、`audit.jsonl`（批次41-A：内核审计账本，追加式 JSONL，一行一条，跟 `memories.db.json` **同目录**）、`audit-archive/`（同目录，轮转出的旧审计档，`audit-<UTC时间戳>-<序号>.jsonl`，**只增不删**）、`l0-keyring.json`（批次37：与 L0 库**同目录**，密钥环和它要保护的库不能分开放）、`actions.log`、`main.log`、`float.log`、`collector-cursor.json`、`backup-config.json`、`mcp-token.txt`、`home-audit.json`、`home-locks.json`、`home-accounts.json`、`home-mirror.json`、`agent-onboard.json`、`llm-config.json`（引擎启用/模型/地址/最近拨测延时，**绝不含密钥**）、`llm-keys.json`（0600，`{引擎id: 密钥}`，仅以 `Authorization: Bearer` 发给对应远端引擎，绝不进日志/审计；批次32 起替代单文件密钥）、`llm-deepseek-key.txt`（批次31 遗留单引擎密钥，仅作 `deepseek` 的只读兜底，不自动删除/改写）、`backups/`、`memories-export/`。
**子目录归类（2026-11-18 用户约定「按实际情况分文件夹归类」）**：`src/shared/dataLayout.ts` 是唯一真源（`DATA_SUBDIRS` + `FILE_PLACEMENT`/`DIR_PLACEMENT`，纯函数不碰 fs，主进程与外部 node 钩子共用同一份，禁止各处再手拼）。落地为 `<数据根>/data`（两库 + `l0-keyring.json` + `audit.jsonl`，向导默认库目录指向它）、`config/`（`collector-cursor`/`backup-config`/`llm-config`/`recall-hard-config`/`agent-onboard`/`chat-exports`/`webchat-ingest`/`webchat-export-status`/`refine-queue`）、`keys/`（`mcp-token(s)`/`llm-keys`/`llm-billing-keys`/`llm-deepseek-key.txt`/`tenant`/`members`/`personal-owner-bindings`）、`accounts/`（`home-*` 全家含 `home-mirror.key`——`mirrorLedger` 用 `dirname(auditFile)` 推导，拆开就写不进镜像账）、`logs/`（`main.log`/`actions.log`/`float.log`/`recall-hook-status.json`/`recall-hook-log.jsonl`）。`backups/`、`sync-hub/`、`recall-hard/`、`webchat-extension/`、`exports/{memories-export,webchat-verify}` 与 Electron 自管目录（`Cache`/`Code Cache`/`Local Storage`/`GPUCache`…）**保持根级**，不进归类映射。两库与 `audit.jsonl` 不单独归类：位置由指针 `ledgerDir`/`l0Dir` 决定，审计跟库**同目录**（搬库不拆证）——铁律，别为了「目录整齐」把它拆出去。
> ⚠️ **目录名禁忌（2026-11-18 事故，代价是连续 7 次启动清库）**：`databases` 是 Chromium 用户配置目录的保留名，而 `app.setPath('userData', root)` 让数据根**同时就是** Chromium 的 userData → 库一旦放进 `<root>/databases`，启动瞬间被引擎在 C++ 层**整目录递归删除**（Node 的 `unlink/rename/rm` 探针全抓不到，业务代码里零调用点，asar 注入探针也打不出痕迹）。判别法：同内容放 `<root>/libs` 存活、放 `<root>/databases` 连 31 字节哨兵文件一起消失 = **与内容无关、只与名字有关**。现库目录叫 `data`；老布局 `<root>/databases` 由 `migrateLegacyLibraryDir()` 在 `bootstrap()` **读指针之前**搬到 `data/`（逐文件 rename，目标同名时老件改名 `*.legacy-<stamp>`，绝不覆盖目标数据，随后改写指针 `ledgerDir`/`l0Dir`）。禁止再用任何 Chromium 保留名做应用数据子目录——`isChromiumReservedSubdir()` + `dataLayout.test.ts` 的「子目录名不得撞保留名」断言双重锁死。
> 🔧 **柔性路径铁律（2026-11-18 用户明确，与目录名禁忌同级）**：任何会被「复制到应用之外」的配置项（路径 / URL / 令牌），只能是**指针或引用**，不许是写死的值。三条落地：
> ① 应用内部路径一律经 `dataLayout.ts` / `dataRoot.ts` 从引导指针解析；禁止在业务代码、**外部 node 钩子脚本**、客户端配置里写死 `%APPDATA%\MultiAgent Memory\…` 或盘符路径。反面实例（2026-11-18 实查）：两个召回钩子把平铺路径写死（连 `mcp-token.txt` / `recall-hook-status.json` 都读废弃副本），迁库后**静默失效**且 fail-open 让人看不见；现已改成「先读 `data-root.json` 指针 → 再按归类取 `keys/`、`logs/`」。
> ② 迁移必须做到「搬完不用改代码」：新增/改名子目录只允许改 `DATA_SUBDIRS` 一处 + 一次启动迁移，其它任何地方不得再手拼路径。
> ③ **令牌不落客户端副本（2026-11-18 已落地 stdio 零维护形态）**：原来一键接入会把 Bearer 复制进每个客户端配置（Qoder CN / Claude Code / Codex / Trae CN / Zcode / DeepSeek Harness 各一份），令牌一轮换就全部 401，而接入页 `status` 是历史记录 + 安装证据、**不是实时连通性探测**，所以「全挂了仍显示已接入」（当天实测 6 处已死）。现在两条都补上了：
> · **stdio 启动器**（`mcpBridgeScript.ts` + `agentOnboard/mcpClients.ts` 的 `buildStdioMcpEntry`）：客户端配置里只写 `node <桥接脚本> <引导指针> <端点> <客户端id>`，**没有任何令牌**。桥接脚本落在**引导指针同目录**（`%APPDATA%\MultiAgent Memory\mcp-bridge.cjs`，指针按设计永不搬 → 这条绝对路径跨数据根迁移稳定），运行时读指针定位数据根、现取 `keys/mcp-token.txt`（回落 `<root>/mcp-token.txt` 与指针目录）→ **令牌轮换/数据根搬家都不用改客户端配置**。身份走 argv[4] 上报 `X-Memagent-Client`，比 HTTP 形态的请求头更准。
> · **实测连通 + 循环检测**（`mcpProbe.ts`）：接入页每行拿**该客户端自己配置里的令牌**真调一次 `tools/list`，以 HTTP 状态码判定（401 = 令牌过期），12 秒静默复检、由好变坏时主动提示并落 `mcp/client-live-probe-bad`。stdio 行没有令牌可读，改用现役令牌实测（等价于它启动后能否调通）。`probe.transport`（`http`/`stdio`）是新增的**附加**字段，七态契约不变。
> 判别口径：**「已接入」= 配置里写着条目；「实测 ✓ N 工具」才是真能调通**。两者不可互相替代。
切换数据根只复制白名单文件（`DATA_ROOT_MIGRATE_FILES` 已含两个库、密钥环与 `audit.jsonl`；`DATA_ROOT_MIGRATE_DIRS` 含 `backups`/`memories-export`/`audit-archive`），不覆盖、不删源；指针固定 `%APPDATA%/MultiAgent Memory/data-root.json`，批次37-B 起另带 `ledgerDir`/`l0Dir`（两个库各自选目录，缺省=root，属**兼容读取**）与 `setupDone`（首启向导三件事——两库位置、L0 管理密码、恢复卡导出——全做完才置真；没置真每次都进向导，升级的老指针同样强制）。
`backups/` 里四类文件按前缀分：`memories-<UTC时间戳>.json`（记忆库）/`meml0-…`（L0 原库）/`l0key-…`（密钥环）/`memaudit-<UTC时间戳>.jsonl`（批次41-A 审计账本），各按 `keep` 份数滚动，滚动互不挤占（`backupFiles.ts`）——**只备记忆库会让审计账本成为唯一没有退路的那一份**。
批次39 起 **L1–L6 所在目录（`ledgerDir`）另有一个 `refine-queue.json`**（0600，后台补炼队列：mem_id → 状态/原因码/时间，**正文与密文都不落这里**）。它**不在** `DATA_ROOT_MIGRATE_FILES` 白名单里——丢了也不丢数据：启动时 `startRefineQueue` 按「有 L1 但无任何深层」重新扫出存量并入队，等价于一次自动「把存量入队补炼」。
批次42 起 **数据根另有一个 `sync-hub/` 目录**（云端同步中枢，主进程 pglite 进程内 Postgres 落盘——各端账本的上行镜像 + 裁决队列 + 中枢审计）。它与 `refine-queue.json` 同口径：**不在迁移白名单、不进备份四源配方**——中枢是**衍生可重建数据**（真源在各端本地账本；丢失恢复 = 任一端 `syncUp` 全量上行，sha256 幂等 + 向量时钟保证不丢不重），且热复制 pglite 落盘目录有一致性风险（备份需中枢 close/checkpoint，复杂度与收益不匹配）。应用退出经 `before-quit` **优雅关闭**（`PgSyncHub.close()`，pglite 显式 close 才保证 WASM 存储层完整刷盘）。换数据根后中枢在新根首启自动重建（空镜像），各端重新同步即恢复。

## 7. 编码约定（评审会按此检查）

1. **诚实化**：没有真实实现就报错/标注未实现（如 `sync()` 抛 `E_NOT_IMPLEMENTED`），严禁 seed 假数据、造假回执。
2. **可定位**：新文件首行写职责；大文件用 `§` 区块（见 `src/electron/main.ts` 文件地图）；导出符号语义化。
3. **有动作就有日志**：新增交互/IPC/HTTP/后台任务必须落一条动作日志，带 scope/action/关键参数/耗时（错误带 error）。
4. **敏感信息零落盘**：密码、令牌、密钥不进日志/审计/URL；审计只记动作与目标。
5. **审计成对**：成功的写操作要能在内核账本或 home 审计中查到（`request_id` 可回查）。
6. **测试同步**：修 bug 先写失败用例；新能力至少覆盖正常/拒绝/边界三条路径；E2E 断言打到真实后端。
7. **外科手术式修改**：只改必要文件，不动无关代码；不引入无需求的抽象/兼容层。
8. **界面只说人话（2026-12-16 用户约定）**：UI 可见文案禁止出现内部参数名/命名空间/工具名/文件路径式标识（如 `param_save`、`growth:v1.echo`、`params:v1`、`share_write`、`policyFor`、`E_XXX`）与原始报错包装（如 `Error invoking remote method 'backup:getConfig': Error`）；报错一律经 `humanErrorText` 剥离包装、用大白话给出下一步，原始细节只写日志。

## 8. 门禁与交付

- 合入门槛：`npm run verify` 全绿（typecheck → oxlint → 索引新鲜度 → 覆盖率阈值 → Electron 构建 → E2E）。
- **功能完成即建索引**：每完成一个功能/修复批次，先 `npm run code:index -- --write` 刷新 `specs/code-index.generated.md`，并同步 `specs/code-map.md`、`AGENTS.md` 的相关条目；索引过期视为功能未完成。`verify:fast` 内置 `code:index:check`（过期直接失败），`npm run package` 打包前自动刷新索引。
- 每次用户可感知的改动：`npm run package` 重新打包，并在 `specs/MANUAL-TEST-FIX-BATCH-<n>.md` 写手动测试报告（安装包路径/大小/SHA256、改动清单、管理员与日志验证步骤）。
- 未完成/已知限制必须写进报告与本节，不留给用户猜。

---

## 附录：细则去这两篇

- **§3 改哪里（任务 → 文件）**：34 条「我要改 X → 先看 Y」定位表 → [`specs/改哪里-任务到文件速查.md`](specs/改哪里-任务到文件速查.md)
- **§9 当前已知边界**：36 个批次的踩坑与边界台账 → [`specs/已知边界台账.md`](specs/已知边界台账.md)

> 这两块分别约 22k / 74k 字符，塞进本文件会突破 40,000 字符上限，故拆到 `specs/` 随规格库一起维护。

> **MCP 召回触发口径的同步集已从四处变三处**（2026-11-12 起）：`src/core/memagent/mcpSchema.ts`（`MCP_INSTRUCTIONS`）+ 本文件 §1.1 + `CLAUDE.md`。原第一处 `AGENTS.full.md` 已删除，改动时不必再找它；`specs/POSTMORTEM-2026-11-11-*.md` 里写的「四处同改」是该文成文时的口径，已过时。
