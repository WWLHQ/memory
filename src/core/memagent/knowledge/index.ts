// 知识库接入内核出口（KB-MOUNT v1）。
// 只导出已落地能力；P4–P7 未实现前不在这里声明空壳函数（避免调用方误以为可用）。
export * from './types.ts';
export * from './paths.ts';
export * from './obsidianParse.ts';
export * from './obsidianScan.ts';
export * from './classify.ts';
export * from './chunker.ts';
export * from './split.ts';
export * from './store.ts';
export * from './scanner.ts';
export * from './ingest.ts';
export * from './sourceConfig.ts';
// P2（2026-12-14）：向量化与混合检索
export * from './chunkStore.ts';
export * from './chunkBridge.ts';
export * from './embedQueue.ts';
export * from './bm25.ts';
export * from './kbSearch.ts';
export * from './pipeline.ts';
// P3（2026-12-14）：出站预留（默认 deny / preview-confirm / 快照撤销 / 审计）
export * from './egressPolicy.ts';
export * from './egressPlan.ts';
export * from './egressJob.ts';
export * from './egress.ts';
// P4（2026-12-14）：Notion Remote MCP 只读内核（OAuth 信封 / 只读闸门 / 页面映射 / 增量删除）
export * from './notionTypes.ts';
export * from './notionAuth.ts';
export * from './notionMcp.ts';
export * from './notionMap.ts';
export * from './notionScan.ts';
// P5（2026-12-14）：飞书 user OAuth 只读内核（令牌信封 / 调用层 / blocks→Markdown / 树扫描）
export * from './feishuTypes.ts';
export * from './feishuAuth.ts';
export * from './feishuApi.ts';
export * from './feishuMap.ts';
export * from './feishuScan.ts';
// P6（2026-12-14）：双向同步内核（字段归属 / 三方合并 / 写回闸门与防环 / 快照撤销 / 冲突裁决 / 删除传播）
export * from './syncTypes.ts';
export * from './syncMerge.ts';
export * from './syncGate.ts';
export * from './syncLedger.ts';
export * from './syncWriteback.ts';
export * from './syncConflict.ts';
export * from './syncDelete.ts';
// P7（2026-12-14）：IMA（证据化能力矩阵 / OpenAPI 调用 / 笔记扫描；知识库正文 220030 不入库）
export * from './imaTypes.ts';
export * from './imaApi.ts';
export * from './imaScan.ts';
