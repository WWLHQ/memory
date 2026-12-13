# 会话复盘 · 2026-12-13 · 未登记 Agent 的通用自动接入（A/B/C 三层）

## 1. 现象

- 用户原话：「请根据本次所有对话总结 agent 接入步骤，如果新安装的 agent 的怎么才能自动识别到并自动接入 MCP 和采集覆盖，不能每次带着做」。
- 可观察现象：接入页能认到的 Agent 全部来自代码里的三张静态表——`AGENT_FINGERPRINTS`（指纹）、`MCP_CLIENT_SPECS`（MCP 配方）、`AGENT_SESSION_RULES` + `agentSourceMap`（会话采集）。任何新装 Agent 只要不在这三张表里，就既不显示、也不写 MCP、也不采会话，必须由维护者改代码 + 重新打包才能支持。
- 前置事实（同一会话早前）：Hermes 双端、SCNet、Zcode 都是逐个手工补配方才接上的；每补一家都要改 3~4 个文件并重新打包。

## 2. 误判路径

- **继续扩品牌表**：批次92 曾按「补全品牌」加了 10+ 家指纹，结果把 ima / 豆包 / 千问 / 元宝 / Kimi 这些聊天桌面端也写进 Agent 指纹，扫到安装目录就 auto_bind 成 CONNECTED，用户截图质疑「它们不是 Agent」。→ 品牌表不是扩展方向，越加越错。
- **「任何卸载项都成卡」**：第一版想法是把注册表里所有软件都建卡。实测本机卸载项数百条（运行时/驱动/办公/浏览器），全建卡就是满屏假阳性；2026-12-12 已因假阳性被用户质疑两次（`CodeBuddyExtension` 扩展缓存、`cn.org.hermesagent.desktop` 空目录、`D:\Programs\CodeBuddy CN\resources` 只有资源目录）。
- **「文件名像就是配置文件」**：按 `mcp.json`/`settings.json` 文件名直接代写，会把普通软件设置文件当 MCP 配置写坏。必须验内容结构。
- **「会话目录存在就算能采」**：目录存在但没有 role/content 行时，注册采集源只会每轮空扫、覆盖表永远 0，用户看到「已覆盖但没数据」。

## 3. 真因（含运行时证据）

1. **识别面是静态闭集**：`src/electron/agentDetect.ts#detectLocalAgents` 只把 `AGENT_FINGERPRINTS` 的专属词拿去匹配卸载项/开始菜单/安装目录；`matchUninstallRows` 未命中任何指纹的行被直接丢弃，没有「未登记但像 Agent」的通道。
2. **MCP 配方是静态闭集**：`src/electron/mcpClients.ts#scanMcpClients` 只遍历 `MCP_CLIENT_SPECS`；未知名字在 `src/web/AgentOnboard/autoDiscovery.ts#autoWireMcpForAgents` 里 `if (!spec) continue`——连写的机会都没有。
3. **采集适配是静态闭集**：`src/core/memagent/sessionCollector.ts#agentSessionInventory` 对没有 `AGENT_SESSION_RULES` 的 Agent 一律返回 `no_store`（原原因文案「尚未登记会话适配器（可在 sessionCollector 的 AGENT_SESSION_RULES 增加映射）」），`defaultAgentSources` 只注册 `agentSourceMap` 里写死的目录。
4. 三处闭集的共同后果：**新装 Agent = 改代码**。与用户「不能每次带着做」的诉求直接冲突。

## 4. 修复（改动 — 性质 — 效果）

| # | 改动 | 性质 | 效果 |
|---|---|---|---|
| A | `agentDetect.ts` 新增 `looksLikeAgentName`（agent/assistant/copilot/智能体/助手/既有品牌）+ `NON_AGENT_NAME_DENY`（运行时/驱动/办公/浏览器/IM）+ `installDirOfUninstallRow` + `genericAgentsFromUninstall`；`probeUninstall` 在两路卸载项合并后补一层通用识别，`LocalAgentFound` 增 `installDir` | 新增能力（不改既有指纹判定） | 新装 Agent 只留卸载项也能成卡（`via:'uninstall'`、`label:'自动识别·P3'`），并把安装目录带下去给 B 层用 |
| B | 新增 `electron/mcpSniff.ts`：候选文件（安装目录 + `config`/`resources`/`app`/`data/*` + `%APPDATA%/<名字>`、`~/.<slug>`）里**结构判定** `mcpServers`/`mcp_servers` 才生成 `auto:<slug>` 运行时配方；`electron/mcpClients.ts` 增运行时配方注册表与 `resolveMcpSpec`，扫描/片段/读令牌/写配置全部按 id 解析；`IPC.mcpClients` 收 `genericAgents` 回 `autoSniff`；渲染侧先安装扫描再 MCP 扫描，`auto` 行按同名匹配，一键接入按 `auto:` id 写入 | 新增能力（写盘仍走原备份+原子替换） | 有 MCP 配置面的新装 Agent 自动补服务条目 + 身份头 + 严格召回门禁；没有配置面的如实留在「需手工」，不伪造已接入 |
| C | `sessionCollector.ts` 新增 `sniffSessionStore`（JSONL 的 role+content 行 / Markdown 的 `## User`·`## Assistant` 小节）、`genericSessionDirs`、`genericSessionSourceName`；`defaultAgentSources` 给白名单里未登记的 Agent 做结构嗅探并注册源；`agentSessionInventory` 命中即 `state:'source'` | 新增能力（只加源，不改既有解析器） | 结构可识别的会话文件新装 Agent 自动纳入采集；识别不了明说「未嗅探到」，覆盖表不再给空承诺 |
| 附 | `coreHome.test.ts` 断言 `3 次命中` → `3 条命中` | 测试同步（批次101 已改生产文案，测试漏改） | 解除历史红灯，与 `onboardGains.ts` 真实口径一致 |

## 5. 三道闸门证据

- **A 影响面**：改动 9 个源码/测试文件 + 1 个新模块（`mcpSniff.ts`）+ 1 个新测试（`sessionSniff.test.ts`）；`npm run typecheck` 过；`oxlint` 过（修掉一处 `no-useless-escape`）；索引 `--write` 后 `--check` 过；全量 `npm run test:gate` **462 文件 / 5794 例 / 失败 0**（片 4 原生崩溃 0xC0000409 按既有口径重试一次通过）。
- **B 效果**：新增正向/拒绝用例合计 19 例——A 层 4 例（命中成卡 / 已登记与聊天类排除 / 推不出目录不成卡）、B 层 7 + 2 例（JSON/TOML/YAML 结构判定、同名但无关内容不命中、批量命中出配方+未命中回候选、`genericAgents` 下传与 `auto` 行实测并入、按 `auto:` id 写入）、C 层 6 例（JSONL/Markdown 命中、非结构返回 null、候选目录推导、覆盖状态 source、嗅探不到时报 no_store）。
- **C 变异**：① `looksLikeAgentName` 临时 `return true` → `agentDetect` 2 例红灯；② JSON 判定去掉服务表判据（任何对象都算） → `mcpSniff` 3 例红灯；③ Markdown 判定改成「非空即会话」 → `sessionSniff` 1 例红灯。三处均原样还原后复跑绿（34/34）。

## 6. 遗留与边界

- A 层靠名字线索，**名字不含 Agent 语义的新软件不会自动成卡**（有意取舍：宁可漏报也不造假卡）。这类仍走「手动检测 + 按需补配方」。
- B 层只写**安装目录里客户端自己的配置文件**；配置存在注册表/云端/应用内数据库的客户端（如 Trae CN 应用内编辑、WorkBuddy 云同步）仍可能写不到，如实进「需手工」。
- 运行时配方只在主进程内存：**重启后需要一次真实扫描才重新出现**；重启后直接点 MCP 面板「一键接入」而未扫过，`auto:` id 会报「未知 MCP 客户端」，不会凭空写。
- C 层**不支持通用 SQLite**（sessions+messages），也不扫安装目录里的会话库；这两类仍要靠已登记适配器。
- 前端 UI 未新增专门「自动识别」页签/徽标列：`auto` 行在 MCP 面板按普通行展示（`note` 写明「自动识别」），`autoSniff.candidates` 已随扫描结果返回但暂未渲染候选清单。
- AI 侧未验证到的部分：本机当前没有「全新安装、名字带 agent 语义、安装目录里有 mcpServers 配置」的真实样本，B 层端到端只在临时目录 + 单测层面验证；真机上需装一家新 Agent 再点「手动检测」复核。

## 7. 可复用教训

1. **闭集不是扩展性问题**：凡是「产品知识表」驱动的能力（指纹/配方/采集源），都该设计一条「结构证据 → 运行时条目」的通用通道；否则每加一家都要改代码重打包。
2. **通用识别必须配「反证」**：只有正向线索（名字像）会把聊天端/运行时全收进来；必须同时有反证清单（聊天类、运行时、驱动、办公）+ 硬门槛（真实安装目录 / 真实服务表 / 真实会话结构），否则就是 2026-12-12 那两次假阳性的重演。
3. **降级要说出原因**：三层未命中分别给了「未嗅探到结构可识别的会话文件」「需手工」「推不出安装目录不成卡」的具体措辞，比静默跳过更能让用户判断该不该手工补。
4. **内存态注册表要标注生命周期**：`auto:<slug>` 只在进程内存在，重扫即重现、重启即清空——这条必须写进边界台账，否则下一个人会把它当持久配置排查。

## 8. 第二轮修正（同日用户驳回，覆盖第 4 节 A 行与第 6 节第 1 条）

- **用户原话**：「明明不是 agent 的你把他们显示出来是什么意思？你到底是什么逻辑？」截图里被红框圈出两张卡：`Logi Download Assistant`（罗技外设下载器）与 `MiPhoneAssistant 助手 4.2.1028.10`（小米手机助手），状态「已安装 · 仅文案（无 MCP）」。
- **误判根因**：A 层第一版把 `assistant` / `助手` / `助理` 当成 Agent 语义线索，且**只有名字线索 + 安装目录就建卡**；这两个消费者软件的名字恰好命中，安装目录也确实存在 → 成了「已安装」卡。名字线索被误当成证据。
- **修正**（判据改为「能接入或能采集才建卡」）：
  1. `GENERIC_AGENT_HINTS` 删除 `assistant` / `助手` / `助理`（保留 `agent` / `copilot` / `coder` / `coding` / `mcp` / `llm` / `gpt` / `智能体` / `智能助手` / 既有品牌）。
  2. `genericAgentsFromUninstall` 增加**结构证据门槛**：① 安装目录里 `sniffMcpConfig` 真读到服务表；② 名字带 Agent 语义时 `sniffSessionStore` 真读到会话结构。两条都没有 → 不成卡；`source` 里写明「证据:MCP 配置面 <路径>」或「证据:会话结构 <目录>（parser）」。
  3. 会话嗅探判据抽到 `core/memagent/sessionSniff.ts`，`agentDetect` 与 `sessionCollector` 共用同一份（避免「建卡能采集、采集器却不认」两套口径）。
- **验证**：新增 6 例（含 Logi/MiPhone 回归、会话结构证据成卡）；本机真扫 `detectLocalAgents()` 输出 11 个已登记 Agent，`FOUND` 里**不含** logi/miphone，通用自动识别数 0。`npm run test:gate` 462 文件 / 5796 例 / 失败 0（重试 0 次）。
- **残留卡片**：两张旧卡已在 `agent-onboard.json` 里；本轮真扫不再产出它们 → 打开「Agent 接入」页时既有 `findAutoPruneCards` 直接自动删除（无需手工改数据文件）。
- **可复用教训（追加）**：名字类线索永远只能当「要不要去看文件」的预筛，不能当「它是 Agent」的证据；凡是「消费者软件常见词」（assistant / 助手 / downloader / manager / driver）都必须从线索表剔除。
