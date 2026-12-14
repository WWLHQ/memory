# SESSION REVIEW · 2026-12-14 · P4 宿主接通 + P5 飞书只读内核

> 范围：KB-MOUNT v1 §5A 宿主层装配、§6 飞书只读内核。批次 120。
> 前置：P1（Obsidian 只读）、P2（向量与混合检索）、P3（出站预留）、P4（Notion 内核）已交付。

## 1. 现象与真正根因

用户指令是「P4 连上 Notion 后接着做 P5 飞书」。上一轮 P4 只交了**内核**：令牌信封、只读工具闸门、页面映射、增量删除，全部靠注入接口跑通，但主进程里没有任何一处能真正发出 MCP 请求、也没有 safeStorage 装配——所以页面点「接入」不会发生任何事。

真正根因不是缺 OAuth 代码，而是**分层缺口**：内核把「传输」定义成注入接口（这是对的，便于测试与变异），但宿主层一直是空的，等于只有插座的形状没有电。第二个根因是 P5 被误认为「飞书比 Notion 复杂所以更难」——读完 §6 会发现飞书难在**权限模型与树结构**，不难在协议：它是标准 REST + user token，比 MCP 更容易做成内核。

## 2. 排查路径与弯路

- **先查有没有 SDK**：仓库没有 `@modelcontextprotocol/sdk`。为一条只读传输引整包不值当，于是手写最小 streamable-http 客户端：POST JSON-RPC、`accept: application/json, text/event-stream`、从响应头取 `Mcp-Session-Id` 回传、响应体可能是 JSON 也可能是 SSE 逐条 `data:`。
- **OAuth 的形态选择**：一开始想「begin 阻塞等到回调」，那是 10 分钟的 IPC 长挂，渲染进程会以为卡死。改成 begin 只起回环返回 URL、complete 去消费回调（另留手动粘贴 code 的兜底）。
- **`TokenCipher.decrypt` 是两参**（`ciphertext, cipher`），P5 初版只传一个导致 TS2554；这不是设计问题，是读接口没读全。
- **`feishuRevOf` 与 P4 的 `notionRevOf` 同名不同义**，容易在 `export *` 后混淆，命名上做了区分。
- **`nodeUnchanged` 的 `markdown===null` 守卫在第一轮变异里没红**——不是测试写漏，而是这段守卫本身不可独立观测（hash('') 与真实 hash 必然不同，天然返回 false）。如实记入边界台账，不假装它被锁住。

## 3. 修复点与防复发

### P4 宿主层（4 个新模块）

| 模块 | 职责 | 关键防线 |
|---|---|---|
| `notionCipher.ts` | safeStorage → TokenCipher | 不可用/未注入直接回 `REFUSING_CIPHER`，写 token 抛错而不是明文落地 |
| `notionMcpClient.ts` | 最小 MCP streamable-http | 握手失败**透传判定码**（缺 token 是 permission_denied，不是 network_error）；非 JSON 的 data 行丢弃 |
| `notionOAuth.ts` | PKCE + state + 回环 + 换 token | 授权 URL 不含 secret 与 verifier；state 不符不发网络；换失败不产生半授权信封 |
| `notionCollect.ts` | search 列页 → fetch 取正文 | 容错解析三形状；单页 403 只记 failed 并继续 |

接入方式：`kb:invoke` 增 `notionStatus / notionAuthBegin / notionAuthComplete / notionScan` 四个 op，写操作全过会话闸门；`main.ts` 只加 `createSafeStorageCipher(safeStorage)` 与 `shell.openExternal`。**client_secret 只活在主进程内存**，换完 token 随回环关闭清空。

### P5 飞书内核（5 个新模块）

`feishuTypes`（契约/常量/状态）、`feishuAuth`（双 token 信封 + 刷新决策）、`feishuApi`（调用层 + 重试 + 分页）、`feishuMap`（blocks→Markdown + 树遍历）、`feishuScan`（增量 + 删除生命周期）。

实现期发现并修复的三个真实缺陷：

1. **403 节点被当缺失** → 原先不进 `seen`，删除生命周期会在两次后把它判 deleted 并降权条目 —— 等于用权限问题删用户数据。改为登记 `seen` 但不动 document。
2. **5xx 不重试** → `classifyFeishuStatus` 命中后一律 return，把 §6.7 的「5xx 退避 3 次」架空了。改为只有 401/403 立即返回。
3. **深度裁剪漏算子树** → 只计被截的那一个，998 个真实节点被瞒成 1；且被裁节点未进 `seen`，末尾孤岛统计把它们计入 `cycles`（实测 971）。改为子树计数 + 子树登记。

## 4. 三道闸门证据

**A 影响面回归**
- 双 tsconfig `0 error`
- 知识库 + 宿主 17 个测试文件 **231 例全绿**（P1 73 + P2 52 + P3 24 + P4 19 + P5 28 + 宿主 21 + Notion IPC 9 + 既有 IPC 5）
- 既有文件仅纯追加：`knowledge/index.ts` 5 行导出、`main.ts` 一处导入 + 两行 deps；`ipcChannels`、`preload`、页面均未动

**B 效果验证（§6.8 D1–D7 + P4 §5A）**

| 项 | 证据 |
|---|---|
| D1 鉴权 | 信封往返；落盘文件搜不到明文 token；未装配加密器拒存；到期前 5 分钟即 refresh；refresh 也过期 → reauth |
| D2 树 | 1000 节点遍历 < 10 分钟（实测毫秒级）；`maxDepth=2` 时有序结果 `a,c1,c2`、子树裁剪 3；父子成环 `cycles>0` 且不死循环 |
| D3 增量 | 1000 节点首扫 created=1000；复扫 unchanged=1000；改 5 篇 updated=5 / unchanged=995 |
| D4 删除 | 首缺 missing 不降权；第 8 天 deleted 且进 stale；回收站直删；dryRun 不落盘但回报 stale |
| D5 权限 | 403 节点 permission_denied=1、missing=0、stale 空、兄弟节点仍 created；HTTP 403 只调 1 次不重试 |
| D6 内容 | 标题/段落/列表/引用/代码/todo/分割线逐类正确；表格按 column_size 切行；2 MiB 截断；未支持类型计数 |
| D7 限流 | 429 带 `Retry-After: 2` → 退避 2000ms 后成功；5xx 重试 3 次共 4 调；分页三页取全；`maxPages` 硬封顶 |
| P4 宿主 | SSE 只取 data 行；initialize→initialized→tools/call 三次且回传 session；PKCE challenge=sha256(verifier)；state 不符不发网络；回环非约定路径 404 |

**C 变异验证（三处，均红灯 → 还原绿灯，diff 为空）**

1. `feishuRevOf` 丢掉 `revision_id` → **D6 rev 双取例红灯**
2. `callFeishu` 5xx 不重试 → **D7 重试例红灯**
3. `verifyCallback` 去掉 state 校验 → **宿主 2 例红灯**（回调校验 + 不发网络）

首轮选的第一处变异（`nodeUnchanged` 去掉 `markdown===null` 守卫）**没有红灯**，如实记为「防御性代码，单测不可观测」，换用可观测的 rev 变异，并未修改测试去迁就实现。

## 5. 遗留与边界

- **Notion 真工作区未跑**：需用户点一次授权；`search/fetch` 返回结构是容错解析，未与官方文档逐字对齐。
- **飞书未接真实 OAuth 与 open-apis**：P5 交付是内核 + 注入式传输，授权跳转与实调留给宿主层。
- **页面未加授权按钮**：`notionStatus/AuthBegin/AuthComplete/Scan` 已在 `kb:invoke` 可用，知识库接入页仍只展示状态。
- **P6 双向、P7 IMA 未做**。
- **全量 `npm test`**：既有在途 web 模块失败与本批无关，如实归因不修不掩盖。
- **commit/push**：按历史约定需用户明确确认，本轮未执行。
- **打包运行态**：与非交互会话其他阶段同口径，GUI 静默退出、端口未监听，需桌面会话复核。

## 6. 可复用教训

1. **内核定接口、宿主做实现，但宿主不能长期留空**：留空期间所有测试都绿，用户却一个动作也做不成。「能跑」与「能连」要分开验收。
2. **权限问题不能走删除路径**：任何「读不到」都必须先登记为「存在但不可读」，否则删除生命周期会把权限故障翻译成数据丢失。
3. **统计口径要覆盖子树**：裁剪、限流、超时这类「中断」在计数时若不覆盖被中断的范围，报表会系统性偏乐观。
4. **变异不红要如实说**：防御性代码无法被单测锁住是事实，写进台账比改测试迁就实现诚实。

沉淀：分层交付里最危险的不是没实现，而是「实现了接口却没人接」——每一层都要有一条能被用户动作触发的端到端路径，否则绿测试只是自证。

## 7. 收尾实况（2026-12-14 20:32）

- **索引**：`npm run code:index -- --write` → 625 个源码文件 / 239 个文档；`--check` 通过。
- **全量测试**：`6054` 例中 `11 failed / 6043 passed`，失败全部落在既有在途 web 模块（`src/web/Home/Dashboard.tsx`、`Home/coreHome.ts`、`overview/OverviewPage.tsx`、`overview/homePage.css` 为 `git status` 里本批之前的改动），本批零触碰，不修不掩盖。
- **打包闭环**：关端（PID 20884 释放 8200–8204）→ `npm run package`（`release/installer` 被子进程占用触发 EPERM，自动输出到 `installer-20261214-122929` 后收口到固定目录）→ 验产物：安装包 `642,931,978 B` / sha256 `0d93999e…`；`package.json` 指纹 `21efa5a3…` 未变；`main.cjs` `1ebf7ff8…` 与包内逐字节一致。
- **本轮与 P1–P4 的关键差别**：`grep` 在 `dist-electron/main.cjs` 里能搜到 `notionAuthBegin` / `createSafeStorageCipher` / `mcp.notion.com`（4 处），说明**宿主装配真的进了 bundle**——不像前几轮内核未被入口 import 而缺席。P5 内核（`feishuScan` / `wiki:wiki:readonly`）仍为 0，属预期（P5 暂无 IPC 入口）。
- **启端**：后台任务 `Q5Xz2t` 240 ms 结束、stdout/stderr 全空、8200–8204 未监听。与 P2/P3/P4 的 215–364 ms 签名一致，判为**非交互会话限制**；但需说明：本环境无法据此排除「新增宿主代码导致的启动失败」，只能声明**运行态未核实**，必须由有桌面会话的环境复核后才可宣称页面可点通。

**沉淀回执**：本轮两次 `write_memory` 均失败——第一次 `MCP error -32603: Private Executor operation failed`，第二次 `Failed connecting via streamable-http (HTTP 500)`，**无合法 mem_id**。沉淀**挂起未落账**，不写「已写 mem」。
