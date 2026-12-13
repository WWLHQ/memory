# 会话复盘：全部卡片「已降级」+ 四步流水线只剩 3 步（批次96）

日期：2026-12-12　主题：Agent 接入页状态被超时污染；扫描/绑定/验证后的第 4 步

## 1. 现象

用户截图（21:18，9 张卡）：所有卡片徽标「已降级」、右侧「待处理」，KPI「MCP 已连通 0」；扫描与发现只剩 扫描 / 绑定 / 验证 3 步。用户问：

> 1. 怎么全部显示已降级 待处理？
> 2. 我说的是扫描、绑定、验证还有一步是啥？第一版就有现在怎么就剩3步了？

## 2. 误判路径

1. 先查后端卡片文件：全部 `status=CONNECTED`、`lastTest.ok=true`——后端并没有降级。
2. 再查 `withSignals`：它只补 installHit / mcp，不改 state。
3. 查内核账本：页面 A29 写入的 `auto_bind` 记录带 `status`，`mergeLedgerIntoCards` 会用最后一条审计覆盖卡片状态 → 账本里是旧 DEGRADED。
4. 回到写入点：`status: c?.status ?? 'DEGRADED'`，`c` 来自后端回执；回执为空时全部兜底 DEGRADED。

## 3. 真因（运行时证据）

- `actions.log`：`POST /discover` 实际耗时 **52,922 ms**。
- 客户端 `BACKEND_TIMEOUT_MS = 30_000`：30s 时 `withTimeout` 先失败 → `backendCards=[]`、`backendError=超时`。
- 页面随后对 9 个发现项逐家 `logAgent({ result:'fail', status:'DEGRADED' })`，账本回放把 9 张卡刷成「已降级」；后端在 52.9s 时其实已全部 `CONNECTED`，但页面没有再回刷 `/agents`。
- 四步：`RUNNING_STAGES` 一直是 4 段（读取安装痕迹 / 绑定 / 验证 / **写入审计**），但 `pipelineSteps` 只画了 3 张卡；第 4 步是**审计**（写内核账本 `auto_bind`，可按 request_id 回查）。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| `BACKEND_TIMEOUT_MS` 30s → 120s | 阈值修正 | 覆盖 9 家串行真实耗时 |
| 后端无回执（`backendCards` 为空）→ 不写任何卡片状态，只提示 + 10s/35s 后回刷 | 诚实化 | 不再把「没拿到」写成「降级」 |
| `logAgent` 仅在回执中确有此卡时写；缺失项跳过 | 诚实化 | 不臆造状态 |
| `syncLedger` 合并账本后 `backend.refresh()` | 数据真值优先 | 历史 DEGRADED 不再长期压过后端 CONNECTED |
| `pipelineSteps` 恢复第 4 张卡「审计」；完成态 `stageIndex=4` | UI 还原 | 与 `RUNNING_STAGES` 四段一致 |

## 5. 三道闸门证据

- **A**：`typecheck` EXIT=0；`vitest --shard=1..4`：片2/3/4 通过，片1 仅 SessionsPage 一例在满载下偶发失败、单独复跑 7/7 通过；索引 write→check 通过（582 源 / 227 文档）。
- **B**：新增用例「后端没给接入回执：不把没拿到写成全部已降级」；页面 24 例全绿；四步断言改为 4 个 done。
- **C**：把超时分支改回逐家写 `DEGRADED` → 新用例红灯；还原后 24/24 绿。

打包与运行态：安装包 642,886,904 字节，SHA256 `77EA00746EDD9394C7B4E0CEB57BF53AF84ADC2FD9F6CA025635D42EC0391DCF`；`package.json` 未改；重启后 8200–8204 全部 LISTENING、主窗口可见。

## 6. 遗留与边界

1. 旧账本里已写入的 DEGRADED 记录不会删除，只会在页面加载后由 `/agents` 真值覆盖（审计可追溯）。
2. 后端若真失败，卡片仍会如实显示降级。
3. 四步只是展示进度，不是可回滚事务；审计失败不影响已完成绑定。
4. 重启后需用户重新登录，再打开 Agent 接入页核对（预期四步齐全、卡片回到已安装/已接入）。

## 7. 可复用教训

1. **客户端超时必须按真实耗时校准**：串行探测 9 家 53s，30s 超时必然误判；超时分支绝不能兜底写「失败状态」。
2. **两套账本要有主从**：历史审计只记录动作，当前状态必须以后端 `/agents` 为准，合并后要回刷。
3. **进度条要与真实阶段表同源**：`RUNNING_STAGES` 有 4 段、UI 只画 3 张卡，用户一眼就发现断层。
