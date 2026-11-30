# FEEDBACK-LOOP · 回显反馈 → 净化 / 生长 / 生命周期闭环

> 2026-11-29 建立。落地批次：T1（回显反馈入口）、T2（反馈归因补全）、T4（反馈降档策略启用）、
> 验收看板页（`feedback-loop.html`）。T3（隐式采信自动提交）与 T5（outbox / 审批签名 / 看板列）仍待办，
> 现状与边界见 §4，**不得声称已支持自动生命周期传播**。

## 1. 闭环四层

| 层 | 职责 | 真实落点 |
|---|---|---|
| L1 采集 | 卡片按钮 / 文本提示 / 引用即确认 / 会话复核 | `recallInsight.ts#buildRecallBubbleMarkdown`（T1 新增反馈入口行）、`mcpSchema.ts` 反馈快捷通道、`feedback` 工具 `implicit` |
| L2 归因 | 每条反馈可回答「谁 / 哪次召回 / 哪一版」 | `memory_op` 审计 `detail.client`（T2）、`recall_feedback` 审计 `recall_id` |
| L3 决策 | 降档 / 隔离 / 刷新 / 取代 / 撤销提案 | `lifecycleProposal.ts`（`lifecycle-v1`，`MIN_EXPLICIT_REJECT_RECALLS=2`）、`feedbackSignal.ts#downgradeClass` |
| L4 执行 | 六态机 + CAS + 回滚 | `lifecycleProposal.ts#approveLifecycleProposal/applyLifecycleProposal`、`propagateReflectionStaleness` |

## 2. 验收指标（`feedback-loop.html` 一页看板）

| 指标 | 口径 | 目标 | 数据源 |
|---|---|---|---|
| 反馈覆盖率 | 被反馈归因的召回 / 总召回（7 天） | ≥15% | `recall` + `recall_feedback` 审计 |
| 强标签样本量 | 显式 `recall_feedback` 条数 | ≥100/月 | 同上（implicit 不计） |
| 证据不足率 | `detail.evidence_thin` 召回 / 总召回 | ≤5% | `recall` 审计 |
| reject 占比 | reject /（confirm+reject+disputed） | ≤10% | `memory_op` 审计 |
| 反馈可归因 | 带 `detail.client` 的反馈 / 全部反馈 | 100% | `memory_op` 审计 |
| 反馈驱动净化 | `growth_op.event=reject_downgrade` 条数 | ≥1/周期 | `growth_op` 审计 |
| 单周期净化 | `gcFull(dry_run=true)` 真实演算 | 只演算 | 内核 |

硬约束：分母为 0 一律显示「不可核算」（`quality=unavailable`），**禁止补 0**；implicit 只进弱标签。

## 3. 已落地改动

- `src/web/feedbackLoop/metrics.ts` / `FeedbackLoopPage.tsx` / `feedbackLoopPage.css` / `feedbackLoopEntry.tsx` / `feedback-loop.html`：只读看板，接 `audit.jsonl` + `memories` + `growth:v1` + `gcFull(dry_run)`。
- `src/web/shell/views.ts` + `vite.config.ts`：导航「记忆管理 → 反馈闭环验收」与构建入口。
- T1：`buildRecallBubbleMarkdown` 在 `hits>0` 时追加「💬 反馈入口」行（`<details>` 内），零命中不出现。
- T2：`coreFeedback` / `MemAgent.feedback` / `runFeedbackTool` 透传 `client`，`memory_op.detail.client` 落账本（MCP HTTP 入口）；TCP 入口未传则如实缺省。
- T4：`growth_evolve(action='policy', enabled=true, window_days=14, reject_downgrade_threshold=2)` 已写入 `growth:v1`（只降不升、不推 dormant）。

### 3.1 T3 隐式采信自动提交（2026-11-29 落地）

- `src/core/memagent/implicitCitation.ts`：`extractCitedIndices`（只认 `[n]`/`[1,3]`，越界与重复剔除）、`citedHits`（编号→mem_id，不补位）、`submitCitedImplicitFeedback`（逐条走 `recordFeedbackEvent`，`signal='implicit'`、`source='stop_hook'`，天然幂等）。
- `mcpHttp.ts` 门禁例外：仅当 `name='feedback' && implicit===true && recall_id` 非空时放行首调前提交；其余 feedback（含显式 confirm/reject）仍受门禁。理由：隐式事件是纯追加写入，且内核仍会校验 `recall.evidence_objects`，写不进任何记忆字段。
- `tools/implicit-feedback.mjs`（`npm run mem:implicit`）：宿主 Stop/会话复核钩子的提交器，默认 dry-run，`--apply` 才落事件；读 `MEMA_MCP_URL` / `MEMA_TOKEN_FILE` / `MEMA_TOKEN` / `MEMA_ACTOR`，无硬编码绝对路径，**不回显令牌**。
- 实测（2026-11-29 14:4x）：首调直接 POST `feedback(implicit=true, recall_id=rec_probe_absent)` → 无「尚未调用 recall_memory」拦截，内核返回 `event_status=stale / reason=memory_missing`，账本零写入。
- 看板新增指标「隐式采信自动提交」（`reflection_feedback` 中 `signal=implicit` 计数），并复核隐式不进强标签（`strong_labels` 口径不变）。

### 3.2 T5 outbox / 审批签名 / 看板四列（2026-11-29 落地）

- `src/core/memagent/lifecycleOutbox.ts`：JSONL outbox（`pending → applied|blocked|conflict|rolled_back`），`enqueue` 按 `proposal_id` 幂等、`settle` 终态不可回退、`replayPending` 重启重放（exec 抛错保持 pending 并记 attempts，不伪造 applied）；`createFileOutboxIo` 走临时文件 + rename 原子写。
- `src/core/memagent/lifecycleProposal.ts`：新增 `proposalHash()`（只覆盖提案内容，不含 stage/approval）与 `applyLifecycleProposal(..., opts.requireSignature/verifyApproval)`；开启签名门禁后无签名/无验签器/载荷被改一律 `blocked`。
- `src/core/memagent/lifecycleApproval.ts`（node 专用）：HMAC-SHA256 审批签名 `signApproval` / `verifyApprovalSignature`（timingSafeEqual）/ `loadOrCreateApprovalKey`（0600，不覆盖既有密钥）。
- 看板新增「生命周期四列」：候选（`buildLifecycleProposals` 零写入演算）/ 批准（`lifecycle_op` 审计带 approval）/ 生效（`status=applied`）/ 回滚（`status=rolled_back`），并显示 signature 覆盖 signed/unsigned、阻断与冲突数。
- 测试：`__tests__/implicitCitation.test.ts`（5）、`__tests__/lifecycleOutbox.test.ts`（8）+ `metrics.test.ts`（+2）= 新增 15 例；变异验证：让 `timingSafeEqual` 恒真 + 删终态守卫 → 2 例红灯，还原后全绿。

### 3.3 生命周期执行器对外暴露（2026-11-30）

- 新增 MCP 工具 `lifecycle_op`（第 16 个工具）：`plan`（零写入演算候选）/ `approve`（管理员专属，HMAC 签名但不落盘）/ `apply`（管理员专属，必须原样回传 approval；载荷被改、验签失败、目标版本已变一律 blocked/conflict）/ `outbox`（只读队列）。
- `src/core/memagent/mcpLifecycleTools.ts`：只做编排与门禁，判定全部复用 `buildLifecycleProposals` / `approveLifecycleProposal` / `applyLifecycleProposal`，不复制策略。
- 落盘接线：`lifecycle-outbox.jsonl` → `config/`，`lifecycle-approval.key`（0600）→ `keys/`，均在 `dataLayout.ts` 登记；主进程 TCP(8202) 与 streamable-HTTP(8204) 两条入口都注入同一路径。
- 入口差异（如实）：TCP 通道不装配 outbox 与审批密钥，`apply` 走未签名路径并如实回 `unsigned`/不入队；8204 才是带签名与队列的执行入口。
- 测试：`__tests__/mcpLifecycleTools.test.ts`（6 例：plan 零写入、非管理员拒绝、approve→apply 全链路 + outbox 终态、篡改/版本失效拒绝、无密钥如实 unsigned、outbox 未装配 available:false）。

## 4. 未落地（诚实边界）

- **T3 宿主钩子仍未内置**：提交器与门禁例外已就绪，但本仓库 `.codebuddy/settings.json` 只挂了 `UserPromptSubmit`；Stop/会话复核事件由宿主提供，需在宿主侧把「回答 + 命中编号」喂给 `npm run mem:implicit`（未擅自新增未知契约的钩子，避免坏钩子常驻）。
- **T5 看板未读 outbox**：outbox 落盘在内核侧（config/lifecycle-outbox.jsonl），渲染进程不直接读盘（避免第二份真相）；看板四列仍从审计派生，「未完成队列」要看就看 `lifecycle_op(action=outbox)`。
- **T5 outbox 未接页面读数**：outbox 落盘在内核侧，渲染进程不直接读盘（避免第二份真相），看板四列只从审计派生。
- `verdicts_attributable` 目前只在 MCP HTTP 入口为真；TCP 与页面直调仍缺 `client`。

## 5. 门禁

改回显/反馈/看板/生命周期后必跑：`npx tsc --noEmit`、`npx oxlint src tools`、`npx vitest run`（全量，含 `implicitCitation` / `lifecycleOutbox` / `feedbackLoop`）、
`npm run code:index -- --write`；源码改动走「关端 → 打包 → 验产物 → 启端 → 核运行态」闭环。
注意：本机非交互 PowerShell 无 `APPDATA` 时 `pointerRoot.test.ts` 会误报（回退 `~/.config`），跑全量前先 `$env:APPDATA="$env:USERPROFILE\AppData\Roaming"`。
