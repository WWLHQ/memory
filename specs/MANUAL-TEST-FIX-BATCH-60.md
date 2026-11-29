# 批次 60：Qoder 原生召回工具回执实机测试报告

> **状态：方案已撤销。** 用户最终要求“还原原来的方式”，Qoder 已恢复 `bubble-details` 原气泡回显；本报告仅保留为 native 方案的历史测试记录，不代表当前运行时行为。当前口径以 `specs/recall-echo-contract.md` 与源码为准。

- 测试日期：2026-11-29（北京时间）
- 原目标：Qoder 召回回显默认收起、正文零重复、无 HTML/字符画，并保留可归因的反馈目标。
- 历史结论：服务端契约、全量回归与 Qoder 默认收起/正文零重复已通过；工具组展开及再次收起的点击交互仍未完成稳定验证。
- 撤销原因：原生工具区只显示通用“执行工具 N 次”，无法提供用户要求的可见召回摘要折叠卡；按用户要求恢复原气泡方式。

## 改动清单

运行时改动仅以下三个文件：

- `src/core/memagent/mcpRecall.ts`：新增 `native-tool-result`、Qoder 身份识别、结构化回执与反馈目标。
- `src/core/memagent/mcpHttp.ts`：Qoder 返回空 Markdown、完整结构化结果和展示约束，禁止正文重复回显。
- `src/core/memagent/mcpSchema.ts`：initialize 指令和工具说明改为优先处理原生工具回执。

同步更新 `AGENTS.md`、`CLAUDE.md`、`specs/code-map.md`、`specs/recall-echo-contract.md` 与代码索引。非 Qoder 客户端原有 compact/full/card 行为不变。

## 三道闸门证据

### A. 影响面回归

- 定向回归：178/178 通过。
- 八分片全量回归：351 个测试文件、4468 个用例通过。
- 单 Worker 全量覆盖率：351 个测试文件、4468 个用例通过；Statements 81.55%、Branches 74.14%、Functions 78.91%、Lines 84.88%。
- `typecheck` 通过；`oxlint` 0 errors、2 个既有 React hooks warnings；`test:tools` 18/18 通过。
- `code:index:check`、`check:no-demo`、`check:test-noise` 通过，测试残留 0 条。

### B. 真实效果验证

- 独立 Qoder 会话“调用 recall_memory 测试”真实触发召回，审计 `request_id=req_01M8K2QDKAY4A0N80QFQJTMFP7`、`client=qoder-cn`。
- 该会话截图显示“执行工具 2 次”工具组默认收起，正文仅“召回测试完成”，无 HTML、黑/白方块或重复摘要。
- 当前运行桌面再次召回：`request_id=req_01M8K48A5B3FE3V3KMEVSXNSHM`；即使 `detail=true`，仍为 `native-tool-result`。
- 运行态断言：`display.markdown=''`、`detail_url=null`、`card=null`；`display.receipt` 的 3 条命中、3 个反馈目标、统计快照与 `echo` 同源完整。
- 反馈事件真实测试：`event_status=accepted`、`trust_delta=0`，`reflection_feedback` 审计记录正确归因，`target_content_hash` 为 64 位小写十六进制。
- 运行日志：2026-11-29 15:40:03（北京时间）出现 `bootstrap:done`，8202/8203/8204 均 LISTENING。
- `get_write_status` 实测：`l0_unlocked=true`、`writeDek_present=true`、`pending_count=0`。

### C. 变异验证

- 将 Qoder 原生档临时变异为 `bubble-details`，指定测试 9 failed / 169 passed。
- 原样还原后 178/178 全绿。
- 身份矩阵覆盖 Qoder 四类身份及 detail/fold 不退回 HTML；非 Qoder compact/full/card 行为保持。

## 打包与运行产物

为避免混入并行会话未提交代码，本轮在隔离工作树只打包三个运行时文件：

- 隔离安装包：`D:\Work Folder\Agnet\Deepseek Harness\.qoder-recall-package-20261129\release\installer\MultiAgent Memory-0.1.0-setup.exe`
- 大小：129451432 bytes
- SHA256：`d2de01e0e4d1f7e10c221b7b13c62b1423912173747017f25978cb2bd6133174`
- 主进程产物与 `dist-electron/main.cjs` 逐字节一致，并含 `native-tool-result` 标记。
- `package.json` 未被打包流程篡改。

主仓库当前另有并行会话生成的安装包，SHA256 为 `4235b8a4a4881b4ca0e9f59e82a696ba8dbc373ff568510c78e111808c3dfc15`。为避免覆盖他人在制品，本轮未用隔离包替换主仓库 `release/installer/`；当前运行的主仓库产物已确认含本轮标记，并通过上述运行态验证。

## 实机边界与复测步骤

未完成项：工具组展开后能否完整显示原生回执、再次点击能否收起，仍未稳定验证。截图中的工具组可定位，但两次点击未观察到展开；共享 Qoder 窗口还存在并行会话切换。不得据此宣称宿主交互全部通过。

复测步骤：

1. 打开 Qoder 会话“调用 recall_memory 测试”，确认工具组默认收起且正文无重复回显。
2. 单击“执行工具 2 次”，确认能看到纯文本摘要、完整 JSON 和展示约束。
3. 再次单击同一工具组，确认恢复收起。
4. 核对无 HTML、无 `▮/▯`、无缺字 emoji、无正文重复摘要。
5. 重启后 L0 默认锁定属预期安全行为；需在安全页解锁后才能恢复写入。

## 清理与交付状态

- 已清理验证产生的 `test-results/`；`coverage/` 当前不存在。仓库仅保留测试源码、正式报告与交付安装包。
- 隔离安装包保留在上述隔离工作树，未覆盖并行产物。
- 本报告随批次 62 还原交付一并提交；native 运行时改动已撤销。
