# 批次59 手动测试报告：只读 Reflect、事件化反馈与生命周期核心

- **日期**：2026-11-29（北京时间）
- **范围**：R0-T 全真回显、R0–R3 只读 Reflect、R8 反馈事件、R9/R10 生命周期核心。
- **提交状态**：未提交、未推送，等待用户明确授权。

## 用户需求 → 落地

| # | 需求 | 落地 |
|---|------|------|
| 1 | 回显数据全部接真 | Recall 摘要直连本次 `RecallResult`/`RecallHint`；无单价不补金额；DSH 卡片只读服务端 `display.card`，按 session 隔离，不跨会话兜底 |
| 2 | Hindsight 式 Reflect | 新增只读 `reflect_memory`：单轮 Recall、证据白名单、脱敏、预算、最多两次真实模型调用、严格 JSON/Schema/引用/冲突校验、真实 usage 与审计 |
| 3 | 反馈净化生长 | 新增不可变 `reflection_feedback` 事件；显式/隐式隔离，隐式仅作弱标签；幂等、supersede、版本/hash 校验；新事件进入 growth 采样 |
| 4 | 记忆生命周期 | 新增候选、人工审批、CAS 执行、保护记忆拒绝、审计失败回滚、提案重放与 `stale_pending` 纯函数；提案与执行分离 |
| 5 | 工具文档 | 更新 `recall_memory` 说明、`AGENTS.md`、代码地图、回显契约与 Reflect 实施方案；工具清单同步为 15 个 |

## 改动清单

- [echoFacts.ts](../src/core/memagent/echoFacts.ts)、[recallInsight.ts](../src/core/memagent/recallInsight.ts)、[mcpRecall.ts](../src/core/memagent/mcpRecall.ts)：事实质量、真实摘要与判档。
- [reflectTypes.ts](../src/core/memagent/reflectTypes.ts)、[reflectContract.ts](../src/core/memagent/reflectContract.ts)、[reflectionService.ts](../src/core/memagent/reflectionService.ts)、[mcpReflectTool.ts](../src/core/memagent/mcpReflectTool.ts)：只读 Reflect 核心与 MCP 编排。
- [mcpSchema.ts](../src/core/memagent/mcpSchema.ts)、[mcp.ts](../src/core/memagent/mcp.ts)、[mcpHttp.ts](../src/core/memagent/mcpHttp.ts)：工具注册、HTTP/TCP 分发与反馈快捷通道。
- [reflectionFeedback.ts](../src/core/memagent/reflectionFeedback.ts)、[mcpManageTools.ts](../src/core/memagent/mcpManageTools.ts)、[agent.ts](../src/core/memagent/agent.ts)：事件化反馈、证据快照与既有反馈语义隔离。
- [recallEval.ts](../src/core/memagent/evolution/recallEval.ts)、[loop.ts](../src/core/memagent/evolution/loop.ts)：强弱标签隔离与生长采样。
- [lifecycleProposal.ts](../src/core/memagent/lifecycleProposal.ts)、[fileStorage.ts](../src/core/memagent/fileStorage.ts)、[storage.ts](../src/core/memagent/storage.ts)：生命周期核心与原子 CAS。
- [llmGateway.ts](../src/electron/llmGateway.ts)、[main.ts](../src/electron/main.ts)：真实 provider usage 与运行时注入。
- [DSH 插件](../dsh-plugins/memagent-recall-card/client.js)：末尾折叠卡、session 隔离、真实字段与反馈按钮。
- [REFLECT-MEMORY.md](../specs/tasks/REFLECT-MEMORY.md)、[recall-echo-contract.md](../specs/recall-echo-contract.md)、[code-map.md](../specs/code-map.md)：实施边界与验收口径。

## 三道闸门证据

| 闸门 | 证据 |
|------|------|
| A 影响面回归 | 类型检查通过；oxlint 0 errors（2 个既有 `Workspace.tsx` warnings）；DSH 工具测试 18/18；索引新鲜；no-demo 与 test-noise 通过；`git diff --check` 无空白错误。最终 8 分片串行全量回归 **349 文件 / 4440 例 / 0 失败 / 0 重试**；单 worker 覆盖率 **349 文件 / 4440 例全绿**，Statements 81.60%、Branches 74.14%、Functions 79.02%、Lines 84.88%；Electron 主进程构建通过。 |
| B 效果验证 | HTTP 端到端覆盖 Recall→反馈 accepted/duplicate、记忆逐字不变、无 display 污染；Reflect 覆盖正常综合、无证据、无真实模型、模型列表异常、超时、脱敏、跨项目隔离、严格引用与冲突；反馈拒绝 mismatched recall_id/reflection_id 与缺失版本快照；生命周期覆盖候选、审批、CAS、版本冲突、审计回滚、保护记忆、重放与 stale_pending。 |
| C 变异验证 | C1：把 implicit 事件混入强标签 → 新增测试红灯 → 还原后 recallEval 12/12。C2：去掉 Recall 证据 version/hash 校验 → Recall 路径 stale 测试红灯 → 还原后 reflectionFeedback 8/8。C3：移除生命周期执行期 locked/pinned 判断 → 伪造已审批提案测试实际返回 applied 红灯 → 还原后 lifecycleProposal 10/10。另覆盖零命中、无单价、重复反馈、单次/多次 reject、版本变化、无 CAS 等输入状态矩阵。 |

## 手动验证步骤

1. 静默安装后启动桌面端，确认 `main.log` 有 `bootstrap:done`，8200–8204 全部监听。
2. 在 Qoder 中发起 Recall，确认末尾气泡默认收起、summary 无 `▶`，展开数字与本次返回一致。
3. 在 DSH 中分别使用两个会话，确认卡片不串会话；无真实 payload 时不显示伪造数字。
4. 调用 `reflect_memory`（显式 `project_id`、`write_policy=read_only`），确认结论只引用白名单证据；无真实 provider 时返回 `LLM_UNAVAILABLE`，不生成模板答案。
5. 对同一 Recall 重复提交显式反馈，确认第二次 duplicate、事件幂等、trust/version/强化数不变。
6. 在测试库中构造两次不同 Recall 的显式 reject，确认只生成候选；审批后执行须匹配 actor 与目标版本，locked/pinned 被拒绝。

## 已知边界与未完成项

- `reflect_memory` **仅支持 `read_only`**；Reflect 写回未开放。
- R6 独立 Reflection 持久化/版本链/outbox 未实现；`refresh`/`supersede`/`revoke` 明确返回 `reflection_store_not_available`。
- `stale_pending` 当前是纯函数，尚未接入真实派生记录存储与异步传播。
- 生命周期提案/审批/执行尚未暴露为 MCP 或 UI 工具；R11 看板未实现。
- 生命周期执行器是**受信内核函数**，不是外部授权边界：调用方必须保证提案来自候选构建器、审批主体真实且审批载荷未被篡改；当前 approval 记录 subject/时间，不含密码学签名，也未独立复核 proposal_id 与拒绝证据。对外开放前必须先补签名或服务端审批凭证校验。
- 既有 `feedback` 工具的默认即时 trust 语义保持不变；新卡片事件管道不直接改 trust。
- 单轮 Recall 不等于多轮检索；当前 Reflect 不会自动循环补证。
- 未提交、未推送。

## E2E 结果（2026-11-29）

- Chromium 安装成功，真实浏览器 E2E 已执行：**191 项中 179 通过、12 失败**，耗时 4.8 分钟；不能记为全绿。
- 失败项共 12 项：`app.spec.ts` 7 项、`growth.spec.ts` 1 项、`memory.spec.ts` 1 项、`monitor.spec.ts` 1 项、`retrieval.spec.ts` 2 项。
- 这些失败所在页面/断言未在本轮 Reflect 改动范围内；但未做基线对照，不能据此断言均为既有失败。接入页浏览器关闭原因尚未定位，保留为未解决验证问题。

| # | 用例 | 失败表现 | 初步影响判断 |
|---|---|---|---|
| 1 | `app.spec.ts:102` 首屏渲染 | 30 秒超时；`agent-tab-3` 点击时页面/浏览器已关闭 | 接入页未完成验证，需优先排查 |
| 2 | `app.spec.ts:121` 一键接入四段进度 | 期望 4 个完成阶段，实际 0 | 可能影响一键接入流程，需实机复测 |
| 3 | `app.spec.ts:141` R4 双通道至少一 | 页面/浏览器已关闭 | 接入页未完成验证 |
| 4 | `app.spec.ts:157` Codex tools.pref 布尔 false | 页面/浏览器已关闭 | 接入页未完成验证 |
| 5 | `app.spec.ts:172` 测试/轮换/保存联动 | 页面/浏览器已关闭 | 接入页未完成验证 |
| 6 | `app.spec.ts:201` 隔离开关 toast | 页面/浏览器已关闭 | 接入页未完成验证 |
| 7 | `app.spec.ts:211` 撤销自动绑定 | 页面/浏览器已关闭 | 接入页未完成验证 |
| 8 | `growth.spec.ts:157` 生长页场景分组 | 期望“判重样本”，实际“重复内容清理” | 文案断言漂移，未证明功能失效 |
| 9 | `memory.spec.ts:81` 标题区几何 | 期望 `flex-end`，实际 `flow-end` | CSS 计算值断言漂移，需看视觉回归 |
| 10 | `monitor.spec.ts:21` 指标卡数量 | 期望 20，实际 22 | 数量断言漂移，未证明指标错误 |
| 11 | `retrieval.spec.ts:29` 短查询预算面板 | 期望“实际注入”，实际显示 `payload` | 文案/字段断言漂移，需核对真实口径 |
| 12 | `retrieval.spec.ts:57` critical 禁极简 | 找不到 `option[value="minimal"]` | 选项渲染/定位变化，需确认禁用逻辑 |

## 最终验证补充

- 全量：`npm run test:gate -- --shards=8` exit 0；349 文件 / 4440 例，0 失败、0 重试。
- 覆盖率：`npm run test:coverage -- --maxWorkers=1` exit 0；349 文件 / 4440 例；Statements 81.60%、Branches 74.14%、Functions 79.02%、Lines 84.88%。
- 构建：`npm run build:electron` exit 0；主进程、preload 与召回硬钩子均生成。
- E2E：179 通过 / 12 失败，详见上节；`npm run verify` 整体不能记为通过。

## 安装包与运行态交付（2026-11-29 09:20，北京时间）

- 安装包：`release/installer/MultiAgent Memory-0.1.0-setup.exe`，**129,489,161 字节**。
- 安装包 SHA256：`4389be0cfe7d07789078d3e43dc9b67f0e4586ebe6c1a03b399018aef9078931`。
- 主进程 SHA256：`da76ab90be8ba75b86be8915798984e319da64f9cc5085b37bc5de78b9aed94a`；`dist-electron/main.cjs` 与安装目录 `app.asar.unpacked/dist-electron/main.cjs` 逐字节一致。
- 产物含本轮标记：`reflection_feedback`、`compareAndSwapMemory`、`reflect_memory` 均存在。
- `git diff -- package.json` 为空，打包未篡改依赖与脚本。
- 新端启动：2026-11-29 09:20:31 从 `release/installer/win-unpacked/MultiAgent Memory.exe` 启动；09:20:33 `bootstrap:done`，8200/8201/8202/8203/8204 全部 LISTENING。
- MCP 实测 `tools/list`：**15 个工具**，包含 `reflect_memory`，不含未实现工具。
- `get_write_status`：`l0_unlocked=true`、`writeDek_present=true`、`pending_count=0`。
- 验证临时物已清理：`test-results/`、`coverage/`；`design-mockups/` 未触碰。
- 未提交、未推送。
