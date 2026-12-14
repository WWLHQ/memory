# SESSION REVIEW · 2026-12-14 · P4 Notion 只读内核 + 知识库接入页导航移位

真源：`specs/tasks/KB-MOUNT-v1.md` §5A / §13.5；批次119。

## ① 现象与真正根因
用户两条指令：① 把知识库接入页移到「AI 助手接入」与「大模型配置」之间；② 开始 P4。
导航项原本在连接组末尾（同步中枢之后），是真值页落地时按追加顺序放的位置，不是设计口径。P4 的表面障碍是「需要 OAuth、不能全自动」——但按 §13.5，真正可自主推进的是**不依赖凭证的内核**：只读工具闸门、令牌信封、页面映射、增量与删除生命周期、限流退避；OAuth 同意与真 MCP 握手是宿主/人工闸门，内核不该假装已授权。

## ② 排查弯路与实际修复
- **`export *` 命名冲突**：`notionMap.revOf` 与 P1 `obsidianScan.revOf` 撞名 → TS2308。改名 `notionRevOf`，不动 P1。
- **`KbSource.cursor` 结构不兼容**：它是 Obsidian 的 `last_commit_seq/path` 结构，Notion 游标塞不进去。改为独立 `NotionCursor` 由选项注入，不污染 P1 类型。
- **增量判定真实缺陷**：初版 `pageUnchanged` 用 `rev 命中 || hash 命中`，导致「last_edited_time 改了但正文恰好相同」的页被 skip——1000 页改 5 页用例只重扫 0 页。改为 **rev 与 hash 同时命中才 skip**；并把这一退化路径做成 C 变异③，一改就红。
- **dryRun 漏报 stale**：`staleDocIds` 压在 `if (!dryRun)` 里，试扫看不到「哪些会因源缺失被降权」。把只读结果移出写闸，仅写入仍受 dryRun 控制。
- **测试桩类型**：vi.fn mock 返回 `code: string` 推断不符 `McpResult` 的字面量联合，标注 `Promise<McpResult>` 返回类型。测试断言错不改实现。

## ③ 三道闸门证据
- **A 影响面**：双 tsconfig 0 error；知识库 13 文件 168 例全绿（P1 73 + P2 52 + P3 24 + P4 19）；Memory 主表与 P1–P3 内核零改动，既有文件仅纯追加（paths 2 函数、index 5 行导出、views 导航移位+断言同步）。
- **B 效果**：§5A 逐条——只读白名单（写工具传输层零调用）、并发 2 + 指数退避封顶、5xx 重试 3/403 立即停/429 退避成功、token fail-closed + 密文落盘搜不到明文 + 过期暂停、external_id=page_id + rev=last_edited_time + 层级路径 + P1 splitter 复用、1000 页改 5 页 → updated=5/unchanged=995、归档标 stale、403 不删、7 天墓碑 + dryRun 零写；导航移位后 views/workspace 88 例全绿。
- **C 变异**：三处均红灯→还原绿灯、diff 全空——① guardTool 放行所有工具 → 只读闸门 2 例红；② saveToken 明文落盘 → 加密 2 例红；③ pageUnchanged 退化只判 hash → 改5页增量例红。

## ④ 遗留项与下一步
- **OAuth 人工闸门**：`mcp.notion.com/mcp` 真实握手、PKCE code exchange、Electron safeStorage 加解密器装配留宿主层；未装配时 `REFUSING_CIPHER` fail-closed，内核不伪造已授权状态。
- **未做**：Notion 页面实拉（search/fetch 真调）、端到端 1000 页 10 分钟时延（本轮只测内核编排 137ms）、P5 飞书、P6 双向、P7 IMA。
- **全量测试**：`npm test` 的既有在途 web 模块失败（Home / overview / sessions 等）与本批无关，如实归因不修不掩盖。
- **commit/push**：按历史约定需用户明确确认，本轮未执行。
- **打包闭环**：关端（PID 33984 释放 8200–8204）→ `npm run package`（EPERM 改目录 `installer-20261214-114405` 后收口到固定 `release/installer`）→ 验产物（安装包 642,925,899 B / sha256 `fb8f515f…`；`package.json` 指纹 `21efa5a3…` 未变；`main.cjs` 与包内逐字节一致 `70485e08…`；P4 内核模块未被入口 import 故未进 bundle，同 P1–P3 口径属预期）→ 启端任务 `sXqjN2` 215 ms 结束、stdout/stderr 空、8200–8204 未监听。运行态未核实，判为**非交互会话限制、不判产物损坏**，需桌面会话复核。

沉淀：阶段性阶段内核与人工闸门要分层——内核能做的（只读闸门、信封、映射、增量）先做完并用变异锁住，缺凭证的部分用 fail-closed 明确暴露而不是假装可用；增量信号用「主信号 + 防御兜底」双命中，避免时间戳抖动或正文巧合导致的漏扫。

**沉淀回执**：`write_memory` 已成功（回执 `dedup.action=new`、`layers.content_l1` 完整非空、`refined_by=stub`），mem_id `mem_01M9T5TM1KEQF2KXHDVSD8HF5Y`（L1 stub，L2 因未接入真实 LLM 跳过）。
