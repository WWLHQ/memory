# 批次 62：Qoder 召回回显还原与原气泡验收

- 日期：2026-11-29（北京时间）
- 触发：用户最终要求“请还原原来的方式”。
- 结论：已撤销 `native-tool-result` 方案，Qoder 恢复服务端直出的 `bubble-details` 真 `<details>/<summary>` 气泡；当前运行桌面端真实召回已确认生效。
- 提交状态：随本轮还原交付一并提交并推送。

## 1. 还原范围

恢复以下运行时文件到还原前基线：

- `src/core/memagent/mcpRecall.ts`
- `src/core/memagent/mcpHttp.ts`
- `src/core/memagent/mcpSchema.ts`
- `src/core/memagent/__tests__/mcpHttp.test.ts`
- `src/core/memagent/__tests__/recallInsight.test.ts`
- `CLAUDE.md`

精准撤销文档中的 native 口径：

- `AGENTS.md`：恢复四档回显规则，仅保留并行 Reflect 条目。
- `specs/recall-echo-contract.md`：恢复四档、8 字段 `display` 与 HTTP 四块 content 结构。
- `specs/code-map.md`：删除“Qoder 原生工具回执”章节，恢复原气泡章节标题。
- `specs/MANUAL-TEST-FIX-BATCH-60.md`：标记 native 方案已撤销，仅作历史记录。

并行会话的 Reflect、WebChat、`design-mockups/`、`vibe_images/` 等改动未覆盖、未清理、未混入本轮还原。

## 2. 当前行为

Qoder 请求召回时：

1. `display.mode = bubble-details`。
2. `display.markdown` 为非空真 HTML 折叠气泡，外层为 `<details>/<summary>`。
3. summary 以 `🧠 Memory` 开头，不含 `▶`，数字取本次真实召回结果。
4. `display.card = null`，不依赖 `show_widget`。
5. 非 Qoder 客户端仍按原 `markdown-compact` / `markdown-full` / `html-details` 契约返回。

当前源码不再包含：

- `native-tool-result`
- `NativeRecallReceipt`
- `clientUsesNativeRecallReceipt()`
- `buildNativeRecallReceipt()`
- `display.receipt`
- `feedback_targets`

## 3. 三道闸门证据

### A. 影响面与回归

- 运行时 5 个文件与 `CLAUDE.md` 对基线 `git diff --exit-code`：通过，无差异。
- 定向回归：`mcpHttp.test.ts` + `recallInsight.test.ts`，175/175 通过。
- 干净隔离基线 `npm run verify:fast`：349 个测试文件、4442 个用例全部通过；覆盖率 Statements 81.6%、Branches 74.15%、Functions 79.02%、Lines 84.89%；typecheck、oxlint、索引、静态门禁均通过。
- 主工作树 `verify:fast`：349 文件通过、2 个并行 WebChat 在制品用例失败（`webchatIdReconcile.test.ts`、`webchatAutoCollect.ua.test.ts`），未修改、未绕过。

### B. 效果验证

- 隔离工作树安装包：
  - `D:\Work Folder\Agnet\Deepseek Harness\.qoder-recall-package-20261129\release\installer\MultiAgent Memory-0.1.0-setup.exe`
  - 大小：129,450,745 bytes
  - SHA256：`fa8dfbf6775f8b69e07fa776ac73b9a12bded75b951d6195ac5db1e64c855e95`
- 当前主工作树安装包：
  - `D:\Work Folder\Agnet\Deepseek Harness\2026-10-06-16-15-17\release\installer\MultiAgent Memory-0.1.0-setup.exe`
  - SHA256：`2efb23327b29fe8f0e310a2e0bb0c1e22985d46437f9839083f3da08ea5db32b`
- 便携包主进程与 `dist-electron/main.cjs` 逐字节一致；SHA256：`80eaee3f0d7080efbff924f1f387017a37b60037d31ccd3ee028d5d4006e3449`（隔离树）。
- 包内主进程标记：`bubble-details` 6 处，`native-tool-result` 0 处。
- 当前运行态：
  - `D:\MultiAgent Memory\logs\main.log` 最新 `bootstrap:done`：2026-11-29 16:56:19（北京时间）。
  - 8200 / 8201 / 8202 / 8203 / 8204 均 LISTENING。
  - `get_write_status`：`l0_unlocked=true`、`writeDek_present=true`、`pending_count=0`。
- 真实 MCP 召回：`display.mode=bubble-details`，`display.markdown` 含 `<details>/<summary>`，`display.card=null`，无 native 标记。

### C. 变异验证

- 临时将判档条件改为 `if (false && (renderFold || clientSupportsHtmlDetails(client))) return 'bubble-details';`。
- 指定测试结果：8 failed / 167 passed，证明测试能抓住 Qoder 被错误降回摘要档。
- 原样还原后：175/175 全绿，无残留变异。

## 4. E2E 限制（未冒充通过）

- 完整 E2E 首轮：191 项中 179 passed、12 failed。
- 失败集中在既有接入页、检索页、成长页、监控页、记忆页的控件等待/布局断言，不涉及召回文件。
- 单独重跑 `e2e/app.spec.ts`：7/7 失败，均为同一基线问题（`agent-tab-3` 等待超时或发现流程阶段未完成）。
- 因此本轮**不能声称 `npm run verify` 全绿**；还原相关定向回归、静态门禁、干净基线 `verify:fast`、打包与真实运行态均已通过，完整 E2E 仍受既有基线失败阻塞。

## 5. 人工复核步骤

1. 在 Qoder 中提出需要召回记忆的问题。
2. 确认回答末尾出现默认收起的 `🧠 Memory …` 气泡。
3. 点击 summary，确认可展开统计、依据、背景、用量与费用。
4. 再次点击 summary，确认可收起。
5. 确认气泡后没有重复正文，也没有黑/白方块字符画。
