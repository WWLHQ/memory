# SESSION-REVIEW-2026-12-14 · KB-MOUNT P2 实施（全量向量化与混合检索）

真源：`specs/tasks/KB-MOUNT-v1.md` §4 / §4.9 / §13.3；批次116（`specs/code-map.md`）。

## 现象与真正根因

- 用户指令「请按照方案开始 P1-P7」；P1 已在上一原子动作交付，本轮按 §13.3 推进 P2。
- 规格 §1.3 写 `chunks.jsonl`、§4.4 写 `chunks.sqlite.db`，表面是文件口径冲突；**真正根因是分阶段演进**：P1 只需分块索引、P2 才需要向量列与断点队列。处理方式不是改规格或回改 P1，而是加幂等桥（`chunkBridge.ts`），两阶段各用各的落点。
- 混合检索若直接复用现有 `dense-vectors.sqlite.db` 会混口径：那张表按「整条 Memory 正文 sha256」建 key，没有 heading/chunk/doc 归属；§4.0 还记录实库同时存在 1024 维与 64 维向量，混维 cosine 恒 0。因此必须独立建库并固定 1024 维。

## 排查弯路

1. `chunkStore.test.ts` 首次运行报 `Cannot bundle Node.js built-in "node:sqlite"`：项目 vitest 默认 `jsdom`，而 `node:sqlite` 只在 Node 运行时存在。参照既有 `src/electron/__tests__/denseVectorStore.test.ts`，在测试文件首行加 `// @vitest-environment node` 后通过，**不改全局 vitest 配置**（避免牵动 web 测试）。
2. `kbSearch.test.ts` 的「完全无命中」用例意外命中 `k-vector`：标题判定最初用单字正则，`向量化 > 分块` 含「量」，于是「量子纠缠」被当标题命中。根因是**标题分词与 BM25 分词口径不一致**；改为统一走 `tokenizeForBm25`（CJK bigram）后消失。
3. `normalizeQueryVec([3,4])` 的浮点断言 `toEqual([0.6,0.8])` 失败（实得 `0.6000000000000001`）：是测试断言过严，不是实现错误；改 `toBeCloseTo(..., 6)`。

## 修复与防复发

- **新增 6 个源文件**（`chunkStore.ts` / `chunkBridge.ts` / `embedQueue.ts` / `bm25.ts` / `kbSearch.ts` / `pipeline.ts`）+ 4 个测试文件；既有文件只改 `index.ts` 追加导出。Memory 主表、`dense-vectors.sqlite.db`、既有 electron/web 代码零改动。
- **A 闸门**：双 tsconfig 0 error；`npm run code:index -- --check` 在重建索引后通过；知识库 10 文件 125 例全绿（P1 73 + P2 52）。
- **B 闸门**：B1/B2/B3 存储与队列逐条断言；B5 实测 12 万块 × 1024 维——建索引 345 ms、余弦 p50 93 ms / p95 128 ms（≤500 ms）、BM25 查询 138 ms；B6 由 catalog `docIds` 白名单在检索层挡 private。性能临时用例验完即删，不入库。
- **C 闸门**：三处变异均实测「红灯 → 还原绿灯」，备份 `/tmp/kbmut/`，`diff` 三次全空：
  1. `upsert` 状态恒 `pending` → 「同文重复 upsert 不丢 ready」红灯；
  2. 去掉维度校验 → 「混维必须 failed」红灯；
  3. 取消 `docIds` 白名单 → private 过滤两例红灯。
- **防复发**：标题匹配与 BM25 强制共用 `tokenizeForBm25`（单字匹配是噪声源）；断点是「pending 状态」而非游标（游标会漏中间失败重试块）；指纹变化只清向量保留正文（重建粒度最小）。

### 遗留与下一步

- **P2 未闭环项**：B4 的 20 条人工查询相关率缺标注集；B7 仅提供 `KbSearchEngine.dispose()` 卸载路径，未在长驻进程实测 RSS；真 bge-m3-int8 编码器尚未注入（只留 `KbEmbedder` 契约与指纹），因此目前不会产出真向量——这是「内核就绪、模型未接」而非「向量化已完成」。
- **P3**（出站预留）无外部阻塞，可继续自主实施：egress 适配器接口、`preview/confirm/audit/undo`，默认 `deny`。
- **P4/P5/P6** 需人工闸门：Notion OAuth 同意、飞书 user OAuth + 租户授权、前 10 次写回人工确认与冲突裁决口径。
- **P7（IMA）** 接口与配额未验证，方案明确不排工期承诺。
- IPC 与知识库页面仍未接；本轮全部为内核能力，界面仍是设计稿。
- **打包闭环最后一步未通过**：关端（PID 35600，8200–8204 全部释放）→ `npm run package` 成功（EPERM 自动改输出目录再收口到固定 `release/installer`）→ 验产物通过（安装包 642,902,355 B / sha256 `fc450429ef987a42…`；`package.json` 指纹 `21efa5a3…` 未变；`main.cjs` 与包内 `9a1ca6fd…` 逐字节一致）→ **启端失败**：打包后的 GUI 进程在当前非交互会话中 304–364 ms 即退出，8200–8204 未监听、`/api/health` 无回包；清 `NODE_OPTIONS`/`NODE_ENV` 重试同样退出，Windows 事件日志无异常项。判定为会话形态限制，不判定打包产物损坏；运行态本轮**未核实**，需在有桌面会话的环境手工启动复核。
- 本轮 commit/push 按历史约定需用户明确确认，尚未执行。

沉淀：**记忆写回挂起（未落账）** —— 本轮两次 `write_memory` 回执均为失败：第一次 `MCP error -32603: Private Executor operation failed`，第二次 `Failed connecting via streamable-http (HTTP 500)`；无合法 `mem_id`，不予验真，待服务恢复后补写。

经验教训（待落账内容）：阶段性规格出现落点分歧时，用幂等桥消解而不是回改已交付阶段；派生数据的重建粒度要落到「只失效变化的部分」——清向量不清正文、状态而非游标做断点、检索与分词共用同一口径。
