# 代码索引（自动生成）

> 由 `npm run code:index` 生成，请勿手改；改代码/文档后重跑即可。
> 用法：先在本表定位文件与导出符号，再只读该文件的局部区间（省 token、少误改）。

共 695 个源码文件、245 个文档。

## e2e

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [e2e/dev-server.ts](e2e/dev-server.ts) | 48 | 人工实页测试用：零依赖静态服务（镜像 e2e/servers.ts，端口 8127） | — |
| [e2e/global-setup.mjs](e2e/global-setup.mjs) | 175 | 启动一个 detached 的 Chromium（headless，开 CDP 端口），供 E2E 用 connectOverCDP 连接。 | — |
| [e2e/global-teardown.mjs](e2e/global-teardown.mjs) | 24 | 关闭 globalSetup 启动的 detached Chromium。taskkill/进程信号被安全策略拦截时静默失败： | — |
| [e2e/harness.ts](e2e/harness.ts) | 86 | E2E 测试基座：覆盖 page fixture，改用「外部已启动的 Chromium（CDP 连接）」。 | disconnectBrowser(fn), collectErrors(fn), test(const) |
| [e2e/run.mjs](e2e/run.mjs) | 33 | E2E 启动器：① 构建被测产物（vite build → dist/）② 以空 NODE_OPTIONS 拉起 Playwright。 | — |
| [e2e/servers.ts](e2e/servers.ts) | 146 | E2E 用：进程内静态文件服务器 + 复用真实后端，避免 Playwright webServer 子进程在 Windows 上卡 teardown。 | startStatic(fn), startHomeBackend(fn), closeServer(fn), stopRunningServer(fn), StaticServer(type) |

## src/agentOnboard

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/agentOnboard/client.ts](src/agentOnboard/client.ts) | 135 | Agent 接入 HTTP 客户端（REQ-003 接真实后端 · T14） | AgentOnboardClient(class) |
| [src/agentOnboard/formMatrix.ts](src/agentOnboard/formMatrix.ts) | 35 | 按端置灰矩阵 (REQ-003 §9 / 19.10 / T10) | signalSourcesForForm(fn), isSourceGrayed(fn), SIGNAL_SOURCES(const), SignalSource(type) |
| [src/agentOnboard/mcpClients.ts](src/agentOnboard/mcpClients.ts) | 1126 | MCP 客户端接入配方（批次15）：单一真源。 | specOfMcpClient(fn), findMcpSpecByName(fn), hasMcpConfigSurface(fn), impliedTransport(fn), isStrictGateValue(fn), mcpHeaderPairs(fn), buildMcpEntry(fn), buildStdioMcpEntry(fn), isStdioEntry(fn), renderMcpSnippet(fn), normalizeConfigText(fn), probeJsonConfig(fn), probeTomlConfig(fn), probeYamlConfig(fn), probeYamlMapConfig(fn), probeClientConfig(fn), mergeMcpYamlConfig(fn), mergeMcpYamlMapConfig(fn), mergeMcpJsonConfig(fn), mergeMcpTomlConfig(fn), MCP_ENDPOINT(const), MCP_BRIDGE_FILE_NAME(const), MCP_STDIO_COMMAND(const), MCP_CLIENT_SPECS(const), MCP_CLIENT_HEADER_NAME(const), MCP_RECALL_GATE_HEADER_NAME(const), MCP_RECALL_GATE_HEADER_VALUE(const), McpStdioTarget(type), McpClientSpec(type), McpConfigProbe(type), McpTransport(type), McpClientId(type), McpConfigFormat(type), McpEntryStyle(type), McpWireState(type) |
| [src/agentOnboard/probe.ts](src/agentOnboard/probe.ts) | 39 | Agent 接入真实拨测（Phase C2）：以「本机安装痕迹」为唯一真相。 | createHostAgentProbe(fn), HostAgentProbeOptions(type) |
| [src/agentOnboard/server.ts](src/agentOnboard/server.ts) | 517 | Agent 接入真实后端（REQ-003 接真实后端 · T13） | createServer(fn), RunningServer(type) |
| [src/agentOnboard/service.ts](src/agentOnboard/service.ts) | 534 | Agent 接入服务层(REQ-003 T11 集成 / T12 E2E 链路) | ONBOARD_SYNC_SCOPE(const), ONBOARD_DECAY_EXEMPT(const), AgentOnboardService(class), OnboardBackend(type), ConfigureResult(type), TestResult(type), RotateResult(type), RevokeKeyResult(type), RevokeBindResult(type), ProbeResult(type), TenantStamp(type), AuditStore(type), OnboardServiceOptions(type), OneClickResult(type), AuditEntry(type), DiscoverInput(type), AgentProbe(type) |
| [src/agentOnboard/stateMachine.ts](src/agentOnboard/stateMachine.ts) | 66 | Agent 接入卡片状态机 (REQ-003 §0 页面状态 / T2) | transition(fn), TRANSITIONS(const), CardEvent(type) |
| [src/agentOnboard/validators.ts](src/agentOnboard/validators.ts) | 116 | Agent 接入配置校验器 (REQ-003 §6 校验规则 R1-R6 / §7 边界约束 R1-R10 / T9) | checkR1_tenantNotHandFilled(fn), checkR2_projectIdRequired(fn), checkR3_criticalNoMinimal(fn), checkR4_dualChannelAtLeastOne(fn), checkR5_keyNotReflected(fn), checkR6_circuitDegrade(fn), checkR7_requestIdAudit(fn), checkR8_oneClickReadOnly(fn), checkR9_autoBindRevocable(fn), checkR10_discoverLocalOnly(fn), validateOnboard(fn), Violation(type) |

## src/auth

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/auth/hash.ts](src/auth/hash.ts) | 81 | REQ-005 T2：密码哈希与校验（规格 §4.1 安全） | hashPassword(fn), hashPasswordAsync(fn), verifyPassword(fn), verifyPasswordAsync(fn) |
| [src/auth/loginService.ts](src/auth/loginService.ts) | 446 | REQ-005 T3：登录业务逻辑 + 锁定策略（规格 §0.3 / §4.2 / §4.3） | isAllowedLoginAccount(fn), registerAccount(fn), hasAccount(fn), resetAuthStore(fn), exportAccountSnapshot(fn), replaceAccountSnapshot(fn), importAccountSnapshot(fn), listAccounts(fn), adminCount(fn), isDefaultAdminPasswordInUse(fn), seedAdminAccount(fn), changePassword(fn), changePasswordAsync(fn), setAccountRole(fn), assignAccountTeam(fn), assignAccountEnterprise(fn), lockoutState(fn), exportLockSnapshot(fn), readLockState(fn), writeLockState(fn), clearLockState(fn), importLockSnapshot(fn), login(fn), loginAsync(fn), LOCK_THRESHOLD(const), LOCK_WINDOW_MS(const), MAX_LOCK_ENTRIES(const), ADMIN_ACCOUNT(const), MAX_LOGIN_ACCOUNT_CHARS(const), DEFAULT_ADMIN_PASSWORD(const), AccountView(type), ChangePasswordResult(type) |
| [src/auth/memberSync.ts](src/auth/memberSync.ts) | 67 | 批次45-B2：home 账号 ↔ 内核 Member 打通。 | syncMembersFromHome(fn), syncMembersFromHomeNow(fn), MemberSyncReport(type) |

## src/core

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/core/memagent/agent.ts](src/core/memagent/agent.ts) | 1408 | createMemAgent（§1 入口）：内核装配 + 9 核心API + 全动作审计（§3.2） | isEvidenceThin(fn), createMemAgent(fn), EVIDENCE_THIN_RELEVANCE(const) |
| [src/core/memagent/agentUsage.ts](src/core/memagent/agentUsage.ts) | 176 | 批次61 GAP-3：Agent 侧 × 桌面侧双向可观测。 | summarizeAgentUsage(fn), readAgentUsage(fn), CLIENT_UNKNOWN(const), AGENT_USAGE_NOTE(const), GC_CONCURRENCY_NOTE(const), AgentUsageRow(type), AgentUsageSummary(type), AgentUsageRead(type) |
| [src/core/memagent/atomicFile.ts](src/core/memagent/atomicFile.ts) | 75 | 通用原子写（2026-12-07）。 | defaultTmpSuffix(fn), atomicWriteFileSync(fn), AtomicWriteOptions(type) |
| [src/core/memagent/auditLog.ts](src/core/memagent/auditLog.ts) | 451 | 内核审计账本（批次41-A）：从 memories.db.json 里搬出来，独立成追加式 JSONL。 | auditAgentOf(fn), AUDIT_FILE_NAME(const), AUDIT_ACTIVE_MAX_BYTES(const), AuditLogCorruptError(class), AuditLogLockedError(class), FileAuditLog(class), AuditFilter(type), AuditLogStats(type), FileAuditLogOptions(type) |
| [src/core/memagent/autoFeedback.ts](src/core/memagent/autoFeedback.ts) | 494 | 自动回显反馈（2026-12-09）：不等人点，用真实行为生成弱信号与分流标签。 | pickReusePairs(fn), autoFeedbackOnRecall(fn), recordCoverageSnapshot(fn), runAutoFeedbackPolicy(fn), autoFeedbackStats(fn), reconcileAutoFeedback(fn), REUSE_WINDOW_DAYS(const), REUSE_MIN_GAP_MS(const), REUSE_MAX_PER_RECALL(const), AutoFeedbackResult(type), AutoPolicyRunInput(type), AutoPolicyRunResult(type), AutoReconcileResult(type) |
| [src/core/memagent/autoFeedbackPolicy.ts](src/core/memagent/autoFeedbackPolicy.ts) | 249 | 自动回显反馈裁决器（2026-12-13，P0）——纯函数、零 I/O。 | isValidFeedbackAutoMode(fn), decayFactor(fn), scoreSignals(fn), decideAutoFeedback(fn), beijingDayKey(fn), querySimilarity(fn), isRepeatQuery(fn), detectTextCorrection(fn), negativeCandidatesFromAudits(fn), AUTO_SIGNAL_WEIGHTS(const), SELF_EVIDENCE_SIGNALS(const), INDEPENDENT_POSITIVE_SIGNALS(const), STRONG_NEGATIVE_SIGNALS(const), CROSS_AGENT_REUSE_WINDOW_MS(const), SESSION_END_IDLE_MS(const), CORRECTION_MAX_TURNS(const), REUSE_CAP(const), POSITIVE_MIN_SCORE(const), NEGATIVE_MAX_SCORE(const), HALF_LIFE_DAYS(const), REPEAT_QUERY_SIMILARITY(const), REPEAT_QUERY_WINDOW_MS(const), CORRECTION_PATTERNS(const), AutoSignalSample(type), AutoSignalScore(type), AutoDecisionResult(type), AutoNegativeCandidate(type), AutoSignalCode(type), FeedbackAutoMode(type), AutoDecision(type) |
| [src/core/memagent/collectDaemon.ts](src/core/memagent/collectDaemon.ts) | 188 | 批次44-A：独立采集守护（headless）——daemon 只做「扫描 + 指纹去重 + 暂存分片」，**永不碰账本**。 | runDaemonRound(fn), drainCollectPending(fn), DAEMON_DIR_NAME(const), PENDING_DIR_NAME(const), DaemonState(type), DaemonRoundReport(type), DrainReport(type) |
| [src/core/memagent/conflict.ts](src/core/memagent/conflict.ts) | 429 | 批次46-3：内核冲突裁决原子 API（方案 §3 / §9.7 + P7 hold） | detectConflicts(fn), coreListConflicts(fn), coreResolveConflict(fn), CONFLICT_NOTE(const), CONFLICT_VERDICTS(const), CONFLICT_DETECT_MIN_SCORE(const), CONFLICT_DETECT_TOKEN_BUDGET(const) |
| [src/core/memagent/conversationVaultExport.ts](src/core/memagent/conversationVaultExport.ts) | 489 | 记忆库 → 知识库（Obsidian Vault）的单向脱敏 Markdown 导出。 | emptyVaultRedactionStats(fn), beijingIso(fn), beijingDate(fn), safeFileNameSegment(fn), resolveAgentName(fn), normalizeExportDir(fn), resolveExportDir(fn), vaultFileName(fn), renderConversationMarkdown(fn), exportConversationsToVault(fn), readVaultExportConfig(fn), writeVaultExportConfig(fn), VAULT_EXPORT_DEFAULT_ROOT(const), VAULT_EXPORT_SUBDIR(const), VAULT_EXPORT_DEFAULT_SUBDIR(const), AGENT_EXPORT_DEFAULT_SUBDIR(const), VAULT_EXPORT_DEFAULT_DIR(const), AGENT_EXPORT_DEFAULT_DIR(const), VAULT_EXPORT_MAX_BYTES(const), WEBCHAT_EXPORT_AGENT_PREFIX(const), DEFAULT_VAULT_EXPORT_CONFIG(const), VaultExportConfig(type), VaultConversationTurn(type), VaultConversation(type), VaultRedactionStats(type), VaultExportResult(type), ExportConversationsOptions(type) |
| [src/core/memagent/crypto.ts](src/core/memagent/crypto.ts) | 366 | L0 加密层（§4.1）：AES-256-GCM + PBKDF2 派生密钥。 | splitCipherTag(fn), encryptL0(fn), parseL0Envelope(fn), decryptL0(fn), randomBytes(fn), generateDek(fn), newWrapSalt(fn), deriveKek(fn), kekIterOf(fn), wrapSecret(fn), unwrapSecret(fn), encryptL0WithKey(fn), parseL0EnvelopeV2(fn), decryptL0WithKey(fn), L0_KEK_ITER(const), L0_LEGACY_KEK_ITER(const), MAX_KDF_ITER(const), L0_DEK_BYTES(const), MASK(const), L0_KEY_BYTES(const), L0Envelope(type), L0EnvelopeV2(type), L0Wrap(type) |
| [src/core/memagent/dedup.ts](src/core/memagent/dedup.ts) | 312 | 五维查重（§6.1）：语义 35% / 关键词 20% / 实体 15% / 结构 10% / LLM 仲裁 20%。 | layerText(fn), keywordSet(fn), entitySet(fn), structuralSimilarity(fn), baseDimensionScores(fn), weightedDedupScore(fn), fourDimScore(fn), fiveDimScore(fn), normalizeExactKey(fn), digestNormalizedKey(fn), exactKeyDigest(fn), memoryExactDigest(fn), findDuplicate(fn), DEDUP_EVAL_SCHEMA_V(const), DEFAULT_DEDUP_POLICY(const), JUDGE_TOP_N(const), EXACT_DEDUP_MIN_KEY(const), DimensionScores(type), DedupEvaluation(type), DedupOutcome(type), DedupPolicy(type), DedupOptions(type) |
| [src/core/memagent/docTokenSet.ts](src/core/memagent/docTokenSet.ts) | 52 | P1-8′（2026-11-23）：召回热路径的正文 tokenSet 进程内缓存。 | docTokenSet(fn), clearDocTokenCache(fn), docTokenCacheSize(fn) |
| [src/core/memagent/echoFacts.ts](src/core/memagent/echoFacts.ts) | 60 | — | actualFact(fn), providerFact(fn), derivedFact(fn), estimatedFact(fn), unavailableFact(fn), staleFact(fn), notApplicableFact(fn), canonicalJson(fn), hashEchoSnapshot(fn), EchoFact(type), FactQuality(type) |
| [src/core/memagent/echoInbox.ts](src/core/memagent/echoInbox.ts) | 208 | 回执收件箱（ECHO-LOOP v2 · E6 侧栏，specs/tasks/ECHO-LOOP-V2.md §4.7）： | buildReceiptInbox(fn), INBOX_RECALL_WINDOW_MS(const), INBOX_ACTION_WINDOW_MS(const), INBOX_MAX_ROWS(const), INBOX_MAX_ACTIONS(const), ReceiptInboxRow(type), InboxActionItem(type), ReceiptInboxModel(type) |
| [src/core/memagent/echoProfile.ts](src/core/memagent/echoProfile.ts) | 400 | Agent 能力档案 ACP-1（ECHO-LOOP v2 · E0）：声明 → 种子 → 实测 → 默认，判档与回执通道的唯一协商入口。 | normalizeClientId(fn), parseCapabilityHeader(fn), findForbiddenCapabilityKeys(fn), resolveEchoProfile(fn), agentProfilesDir(fn), agentProfilePath(fn), sanitizeProfile(fn), readAgentProfile(fn), writeAgentProfile(fn), MCP_CAPABILITIES_HEADER(const), MCP_RECEIPT_HEADER(const), MCP_RECALL_HEADER(const), MCP_SESSION_HEADER(const), MCP_TURN_HEADER(const), ECHO_PROFILE_SCHEMA(const), ECHO_PROFILE_TTL_MS(const), CONSERVATIVE_ABILITIES(const), CONSERVATIVE_RECEIPTS(const), FORBIDDEN_CAPABILITY_KEYS(const), AgentAbilities(type), AgentReceipts(type), AgentCapabilityProfile(type), EchoProfileSeed(type), DeclaredCapabilities(type), ObservedCapability(type), ResolveEchoProfileInput(type), ResolvedEchoProfile(type), ReadAgentProfileResult(type), EchoDisplayMode(type), ProfileSource(type), ProfileConfidence(type) |
| [src/core/memagent/echoProfileCard.ts](src/core/memagent/echoProfileCard.ts) | 208 | 用户/项目画像卡（ECHO-LOOP v2 · E6，specs/tasks/ECHO-LOOP-V2.md §7.4）： | buildUserProfile(fn), deriveUserProfile(fn), readLatestUserProfile(fn), profileAgeHours(fn), PROFILE_DERIVE_INTERVAL_MS(const), PROFILE_MIN_UTILITY(const), PROFILE_MAX_STATEMENTS(const), PROFILE_MAX_CARDS(const), PROFILE_WINDOW_DAYS(const), PROFILE_INJECT_MAX_TOKENS(const), PROFILE_INJECT_MAX_STATEMENTS(const), PROFILE_CATEGORIES(const), ProfileStatement(type), ProfileCard(type), UserProfileSnapshot(type), ProfileDeriveResult(type) |
| [src/core/memagent/echoReceipt.ts](src/core/memagent/echoReceipt.ts) | 328 | 回执协议 ERP-1（ECHO-LOOP v2 · E0）：召回签发确定性回执 → 宿主/桥接/明细页回传 → 幂等消费。 | makeReceiptId(fn), isReceiptId(fn), hitsDigest(fn), stablePayloadHash(fn), signalPolicyOf(fn), issueEchoReceipt(fn), receiptFromRecallAudit(fn), consumeEchoReceipt(fn), recordCoverageGap(fn), ECHO_RECEIPT_SCHEMA(const), ECHO_RECEIPT_TTL_MS(const), ECHO_RECEIPT_KINDS(const), EchoReceipt(type), EchoReceiptReport(type), ReceiptConsumeResult(type), EchoReceiptKind(type), EchoSignalPolicy(type), ReceiptConsumeStatus(type) |
| [src/core/memagent/echoUtility.ts](src/core/memagent/echoUtility.ts) | 446 | 效用分投影（ECHO-LOOP v2 · E2，specs/tasks/ECHO-LOOP-V2.md §5.2/§5.3）： | isSelfEvidenceSignal(fn), collectUtilitySamples(fn), computeUtility(fn), applyUtilityEwma(fn), utilityBonus(fn), decideUtilityMove(fn), utilityTargetClass(fn), isExploreRecall(fn), readUtilityHints(fn), utilityHintsForRecall(fn), refreshUtilityProjection(fn), resetUtilityProjectionThrottle(fn), UTILITY_BONUS_MAX(const), EWMA_ALPHA(const), EWMA_MAX_STEP(const), UTILITY_DOWNGRADE_THRESHOLD(const), UTILITY_UPGRADE_THRESHOLD(const), UTILITY_MIN_DECAY_SAMPLES(const), UTILITY_MIN_INDEPENDENT(const), UTILITY_7D_CHANGE_CAP(const), UTILITY_UPGRADE_GUARD_MS(const), UTILITY_LOOKBACK_DAYS(const), UTILITY_MAX_PER_RUN(const), UTILITY_SNAPSHOT_MIN_GAP_MS(const), UtilityScore(type), UtilityHint(type), UtilityRefreshInput(type), UtilityRefreshResult(type), UtilityMoveInput(type), UtilityMove(type) |
| [src/core/memagent/embedWorkerHost.ts](src/core/memagent/embedWorkerHost.ts) | 121 | 2026-12-05：worker 侧 embedding provider（主进程代理）。 | DEFAULT_WORKER_EMBED_TIMEOUT_MS(const), WorkerEmbeddingProvider(class), WorkerEmbeddingOptions(type) |
| [src/core/memagent/embedWorkerMain.ts](src/core/memagent/embedWorkerMain.ts) | 37 | 2026-12-05：embedding 推理 worker 入口（worker_threads）。 | — |
| [src/core/memagent/entityGraph.ts](src/core/memagent/entityGraph.ts) | 96 | S5-H12（2026-12-08）：实体/标签图 —— 从 L1–L6 抽实体、写 `memory_links`、供 1 跳图扩展。 | extractEntities(fn), MEMORY_ENTITY_MAX(const), MemoryNeighbor(type), MemoryLinkStore(type), GraphExpansionInfo(type) |
| [src/core/memagent/errors.ts](src/core/memagent/errors.ts) | 41 | memagent-core 错误码（§6，各端统一处理） | isL0LockedError(fn), isL0LockedText(fn), MemAgentError(class) |
| [src/core/memagent/evidenceThin.ts](src/core/memagent/evidenceThin.ts) | 86 | — | recomputeFromDetail(fn), resolveEvidenceThin(fn), EVIDENCE_THIN_RULE(const), ResolvedEvidenceThin(type), EvidenceThinSource(type) |
| [src/core/memagent/evolution/loop.ts](src/core/memagent/evolution/loop.ts) | 862 | M3：统一进化轮 + 回诊回滚。 | runEvolutionRound(fn), adoptSuggestedRecallWeights(fn), adoptSuggestedModeDispatch(fn), runDedupRollbackCheck(fn), runRollbackCheck(fn), runDispatchRollbackCheck(fn), validWeightStepProposal(fn), adoptSuggestedWeightStep(fn), LoopOptions(type), FamilyDecision(type), LoopResult(type), RollbackCheckOptions(type), AdoptResult(type), DispatchAdoptResult(type), RollbackCheckResult(type), DedupRollbackResult(type), DispatchRollbackResult(type), WeightStepAdoptResult(type), LoopStatus(type), RollbackStatus(type), DispatchRollbackStatus(type) |
| [src/core/memagent/evolution/modeDispatchRegression.ts](src/core/memagent/evolution/modeDispatchRegression.ts) | 383 | 7.2 读取侧（P2-11）：把 mode_feedback + mode_dispatch + recall 账本行变成「分流修正建议」。 | buildDispatchSamples(fn), knownWordPool(fn), proposeModeDispatch(fn), dispatchBaseline(fn), applyDispatchProposal(fn), validDispatchProposal(fn), dispatchHitRate(fn), computeDispatchRollbackPlan(fn), computeDispatchBackfill(fn), DispatchSample(type), DispatchMetrics(type), DispatchProposal(type), DispatchRollbackPlan(type), DispatchBackfillStatus(type) |
| [src/core/memagent/evolution/rankWeightStep.ts](src/core/memagent/evolution/rankWeightStep.ts) | 139 | weight_step 建议（2026-11-26，方案 MODE-FEEDBACK-TARGET-FIELD.md §2.2）： | buildRankSamples(fn), proposeWeightStep(fn), WeightStepProposal(type), RankSample(type) |
| [src/core/memagent/evolution/recallEval.ts](src/core/memagent/evolution/recallEval.ts) | 324 | M2（可验证的自动进化）· 召回权重离线评估引擎。 | rescoreRow(fn), rankIds(fn), ndcgAtK(fn), signTestP(fn), guardCheck(fn), decideOutcome(fn), evaluateRecallWeights(fn), isMemDetailRow(fn), samplesFromAudits(fn), MIN_NDCG_GAIN(const), MAX_GUARD_RISE(const), SIGN_TEST_P(const), DEFAULT_EVAL_K(const), EvalDecision(type), EvalSample(type), EvalInput(type), RecallEvalResult(type), EvalStatus(type) |
| [src/core/memagent/evolution/recallPreview.ts](src/core/memagent/evolution/recallPreview.ts) | 263 | OPT-5（2026-12-08）：采纳前预估 + 回溯试算（纯函数，只读）。 | beijingDay(fn), suggestionExpiry(fn), previewRecallWeights(fn), PREVIEW_K(const), PREVIEW_DEFAULT_WINDOW_DAYS(const), PREVIEW_MAX_WINDOW_DAYS(const), SuggestionExpiry(type), PreviewInput(type), PreviewSeriesPoint(type), PreviewResult(type) |
| [src/core/memagent/evolution/registry.ts](src/core/memagent/evolution/registry.ts) | 121 | M3：参数族注册。每族提供「提议（propose）/ 护栏（guard）/ 应用（apply 由 loop 执行）」。 | proposeRecallWeights(fn), guardRecallWeights(fn), computeRollbackPlan(fn), isRollbackDue(fn), rollbackDropExceeded(fn), EVOLUTION_FAMILIES(const), Proposal(type), GuardOutcome(type), RollbackPlan(type), Family(type) |
| [src/core/memagent/evolution/sceneProfile.ts](src/core/memagent/evolution/sceneProfile.ts) | 80 | 批次 D：场景画像（只读派生，不落库）。 | buildSceneProfile(fn), SceneProfileRow(type), SceneProfile(type) |
| [src/core/memagent/evolution/versioning.ts](src/core/memagent/evolution/versioning.ts) | 109 | M3：生长配置版本化与回滚。 | saveConfigWithHistory(fn), historyMemories(fn), latestHistory(fn), configFromHistoryMem(fn), rollbackGrowthConfig(fn), HistoryWriteOptions(type), RollbackResult(type), RollbackOptions(type) |
| [src/core/memagent/feedbackLink.ts](src/core/memagent/feedbackLink.ts) | 33 | 反馈 → 召回归因（M1-3 / M1-4） | resolveRecallLink(fn) |
| [src/core/memagent/feedbackSignal.ts](src/core/memagent/feedbackSignal.ts) | 204 | 批次61 GAP-2：反馈信号回灌净化因果链。 | isLiveForConflict(fn), downgradeClass(fn), feedbackPolicyFromLedger(fn), countRejects(fn), tallyRejects(fn), findConflictCounterpart(fn), summarizeFeedbackSignals(fn), readFeedbackSignals(fn), CONFLICT_PAIR_MIN_SIM(const), RejectTally(type), ConflictCounterpart(type), ConflictPairing(type), FeedbackSignalSummary(type), FeedbackSignalRead(type) |
| [src/core/memagent/fieldBackfill.ts](src/core/memagent/fieldBackfill.ts) | 347 | 存量「补齐缺失的 sha256 与向量」（批次41-T）：批次41-B 之后新写的每一行都带这两个字段， | parseBackfillFields(fn), scanRowsForBackfill(fn), backfillMissingFields(fn), DEFAULT_BACKFILL_FIELDS(const), BackfillDecision(type), BackfillPreview(type), BackfillReport(type), BackfillCtx(type), BackfillSkipCode(type), BackfillField(type) |
| [src/core/memagent/fileStorage.ts](src/core/memagent/fileStorage.ts) | 970 | FileStorage（§5.3）：桌面/CLI 本地库 = P0 主源（零依赖，纯文件系统，无 node:sqlite）。 | StorageCorruptError(class), StorageLockedError(class), FileStorage(class), CorruptionNotice(type), FileStorageOptions(type) |
| [src/core/memagent/forgetting.ts](src/core/memagent/forgetting.ts) | 636 | REQ-010 遗忘机制后台任务（17.4–17.11）：新鲜度/打分/层迁移/合并摘要/周期任务 | policyFor(fn), freshnessOf(fn), scoreParts(fn), scoreFromParts(fn), scoreMemory(fn), buildMemsDetail(fn), tokenCoverage(fn), tokenCoverageWeighted(fn), fuseRelevance(fn), fusedRelevanceOf(fn), hardFilter(fn), classifyLayer(fn), forgetOne(fn), restoreOne(fn), reinforceOne(fn), buildSummary(fn), clusterSimilar(fn), archiveAgedMemories(fn), runForgettingCycle(fn), SCORE_WEIGHTS(const), RELEVANCE_FUSION_LAMBDA(const), MERGE_SIM_THRESHOLD(const), ForgettingPolicy(type), ScoreParts(type), ForgettingCycleReport(type), ForgettingOptions(type), ArchivePassOptions(type), MemDetailRow(type), SummaryBuildResult(type) |
| [src/core/memagent/graftDelta.ts](src/core/memagent/graftDelta.ts) | 151 | OPT-1：嫁接差异校验（影子模式）——回答「这条命中的目标，真的装得下新内容吗」。 | graftTargetCorpus(fn), graftVerdict(fn), computeGraftDelta(fn), graftActionFor(fn), graftConfidenceStep(fn), GRAFT_DELTA_SCHEMA_V(const), GRAFT_DELTA_MODE(const), GRAFT_DETACH_BELOW(const), GRAFT_WEAK_BELOW(const), GRAFT_TARGET_MAX_CHARS(const), GraftDelta(type), GraftDeltaMode(type), GraftVerdict(type), GraftAction(type) |
| [src/core/memagent/hitHighlight.ts](src/core/memagent/hitHighlight.ts) | 127 | 批次59：召回回显的「命中片段」计算（方案 C —— 后端定相关性、渲染层定偏移）。 | matchedTerms(fn), pickHitSpans(fn), displayTerms(fn), HitSpan(type) |
| [src/core/memagent/homeDigest.ts](src/core/memagent/homeDigest.ts) | 454 | 首页数据聚合（内核侧，2026-12-12）： | deriveKernelAnomalies(fn), finalizeAnomalies(fn), deriveTodos(fn), deriveRecentMemories(fn), deriveRecentRecalls(fn), selectAuditDetailWindow(fn), buildHomeDigest(fn), startOfToday(fn), emptyHomeDigest(fn), HOME_AUDIT_DETAIL_WINDOW_MS(const), L0_LOCK_ANOMALY_WINDOW_MS(const), HOME_ANOMALY_CAP(const), HomeStrataCount(type), HomeFacts(type), HomeRecallRow(type), HomeRecentMemory(type), HomeDigest(type), BuildHomeDigestInput(type), HomeStrataLayer(type) |
| [src/core/memagent/hybridProvider.ts](src/core/memagent/hybridProvider.ts) | 185 | 阶段B（2026-12-03）：双路输出 embedding provider —— dense（可注入 ONNX）+ sparse（词法降级）。 | lexicalSparse(fn), BgeM3Int8Provider(class), BgeM3Int8Options(type) |
| [src/core/memagent/hybridRank.ts](src/core/memagent/hybridRank.ts) | 247 | 阶段A（2026-12-03）：混合检索纯算法层 —— RRF 融合 / 归一化 / MMR 重排。 | fuseRRF(fn), sparseDot(fn), normalizeScores(fn), blendUnrankedRel(fn), mmrRerank(fn), hybridRank(fn), hybridRelevance(fn), DEFAULT_HYBRID_RANK_CONFIG(const), DEFAULT_HYBRID_COARSE_TOP_K(const), HybridRankArgs(type), HybridRelevanceInput(type), HybridRelevanceResult(type), Similarity(type) |
| [src/core/memagent/implicitCitation.ts](src/core/memagent/implicitCitation.ts) | 87 | T3（2026-11-29）：隐式采信自动提交 —— 把「回答引用了 [n]」变成不可变弱信号事件。 | extractCitedIndices(fn), citedHits(fn), submitCitedImplicitFeedback(fn), CitedHit(type), ImplicitSubmitResult(type) |
| [src/core/memagent/knowledge/bm25.ts](src/core/memagent/knowledge/bm25.ts) | 156 | KB-MOUNT v1 P2（§4.5 混合检索 · BM25 路）。 | tokenizeForBm25(fn), buildBm25Index(fn), searchBm25(fn), Bm25Doc(type), Bm25Index(type), Bm25Hit(type) |
| [src/core/memagent/knowledge/chunkBridge.ts](src/core/memagent/knowledge/chunkBridge.ts) | 56 | KB-MOUNT v1 P2：P1 旁表（`chunks.jsonl`）→ P2 向量库（`chunks.sqlite.db`）的桥。 | bridgeChunksToStore(fn), KB_BRIDGE_META_KEY(const), BridgeResult(type) |
| [src/core/memagent/knowledge/chunkStore.ts](src/core/memagent/knowledge/chunkStore.ts) | 478 | KB-MOUNT v1 P2（§4.4）：独立 chunk 向量表 `knowledge/chunks.sqlite.db`。 | buildKbVectorFingerprint(fn), openKbChunkStore(fn), KB_VECTOR_MODEL_ID(const), KB_VECTOR_DIM(const), KB_VECTOR_MAX_LENGTH(const), KbChunkRow(type), KbPendingChunk(type), KbReadyVector(type), KbStoreStats(type), KbChunkStore(type) |
| [src/core/memagent/knowledge/chunker.ts](src/core/memagent/knowledge/chunker.ts) | 257 | 标题感知分块（KB-MOUNT v1 §3.3.2 / §4.2）。 | estimateTokens(fn), chunkSection(fn), chunkDocument(fn), chunkIdOf(fn), ChunkDraft(type) |
| [src/core/memagent/knowledge/classify.ts](src/core/memagent/knowledge/classify.ts) | 158 | 文档分类白名单与类别映射（KB-MOUNT v1 §3.4 / §3.3.3 类别映射）。 | isOptOut(fn), isPrivate(fn), sensitivityOf(fn), classifyDocument(fn), mapCategory(fn), resolveProjectId(fn), producesItems(fn), usesPostmortemTemplate(fn), ClassifyInput(type), ClassifyResult(type) |
| [src/core/memagent/knowledge/egress.ts](src/core/memagent/knowledge/egress.ts) | 292 | 出站主编排（KB-MOUNT v1 §5）：preview → confirm → apply → undo，默认 deny。 | previewEgress(fn), confirmEgress(fn), applyEgress(fn), undoEgress(fn), EgressOptions(type), PreviewOutcome(type), ApplyOutcome(type), UndoOutcome(type) |
| [src/core/memagent/knowledge/egressJob.ts](src/core/memagent/knowledge/egressJob.ts) | 187 | 出站任务与快照（KB-MOUNT v1 §5.3 apply/undo、§2.1 egress_job、§5.1 可撤销）。 | emptyLedger(fn), createJob(fn), confirmJob(fn), consumeToken(fn), finishJob(fn), getJob(fn), listJobs(fn), saveSnapshot(fn), findSnapshot(fn), restoreSnapshot(fn), assertCanWrite(fn), EgressLedger(type), TokenCheck(type) |
| [src/core/memagent/knowledge/egressPlan.ts](src/core/memagent/knowledge/egressPlan.ts) | 84 | 出站预览（KB-MOUNT v1 §5.3 plan(items)）：只读，不落盘、不写任何外部系统。 | buildBlock(fn), buildPlan(fn), appendBlockToNote(fn), MEMAGENT_BEGIN(const), MEMAGENT_END(const), EgressDiff(type), EgressPlan(type) |
| [src/core/memagent/knowledge/egressPolicy.ts](src/core/memagent/knowledge/egressPolicy.ts) | 204 | 出站策略（KB-MOUNT v1 §5.1 / §5.2）：默认全关 + 逐目标开启 + 永不出口。 | defaultTargetConfig(fn), defaultEgressConfig(fn), normalizeEgressConfig(fn), capabilitiesOf(fn), policyCheck(fn), guardForEgress(fn), screenCandidate(fn), withinLimit(fn), EgressCapabilities(type), EgressTargetConfig(type), EgressConfig(type), EgressCandidate(type), EgressAllow(type), EgressBlock(type), EgressTarget(type), EgressBlockCode(type), EgressGuardResult(type) |
| [src/core/memagent/knowledge/embedQueue.ts](src/core/memagent/knowledge/embedQueue.ts) | 158 | KB-MOUNT v1 P2（§4.6 增量嵌入与重建）。 | drainPendingChunks(fn), KB_EMBED_BATCH(const), KB_EMBED_MAX_RETRY(const), KbEmbedder(type), EmbedQueueOptions(type), EmbedProgress(type), EmbedQueueResult(type) |
| [src/core/memagent/knowledge/feishuApi.ts](src/core/memagent/knowledge/feishuApi.ts) | 190 | P5 · 飞书开放平台调用层（KB-MOUNT v1 §6.3 / §6.7）。 | classifyFeishuStatus(fn), retryAfterMs(fn), classifyFeishuBizCode(fn), callFeishu(fn), readPage(fn), paginateFeishu(fn), FeishuRequest(type), FeishuHttpResponse(type), FeishuHttp(type), FeishuResult(type), FeishuCallOptions(type), PageChunk(type), PaginateOptions(type), FeishuErrorCode(type) |
| [src/core/memagent/knowledge/feishuAuth.ts](src/core/memagent/knowledge/feishuAuth.ts) | 124 | P5 · 飞书令牌信封（KB-MOUNT v1 §6.2）。 | saveFeishuToken(fn), loadFeishuEnvelope(fn), openFeishuTokens(fn), decideRefresh(fn), feishuTokenFingerprint(fn), FeishuTokenPair(type), RefreshDecision(type) |
| [src/core/memagent/knowledge/feishuMap.ts](src/core/memagent/knowledge/feishuMap.ts) | 331 | P5 · 飞书对象 → 统一 document/chunk 映射（KB-MOUNT v1 §6.4 / §6.5）。 | feishuRevOf(fn), feishuContentHash(fn), blockTextOf(fn), blocksToMarkdown(fn), nodeToDocument(fn), nodeToSections(fn), nodeUnchanged(fn), walkFeishuTree(fn), FEISHU_PARSER_V(const), FeishuBlock(type), FeishuElement(type), BlocksToMarkdownResult(type), FeishuDocInput(type), TreeWalkResult(type) |
| [src/core/memagent/knowledge/feishuScan.ts](src/core/memagent/knowledge/feishuScan.ts) | 203 | P5 · 飞书只读扫描编排（KB-MOUNT v1 §6.6）。 | shouldDeleteFeishuDoc(fn), scanFeishuSpace(fn), FeishuScanOptions(type), FeishuScanOutcome(type) |
| [src/core/memagent/knowledge/feishuTypes.ts](src/core/memagent/knowledge/feishuTypes.ts) | 145 | P5 · 飞书只读接入契约（KB-MOUNT v1 §6）。 | emptyFeishuStats(fn), feishuSourceId(fn), feishuExternalId(fn), feishuDocId(fn), isFeishuReadonlyScopes(fn), feishuTokenStatus(fn), FEISHU_API_BASE(const), FEISHU_READONLY_SCOPES(const), FEISHU_WRITE_SCOPE_MARKERS(const), FEISHU_REFRESH_AHEAD_MS(const), FEISHU_MAX_TREE_DEPTH(const), FEISHU_MAX_DOC_BYTES(const), FEISHU_PAGE_SIZE(const), FeishuTokenEnvelope(type), FeishuNodeProjection(type), FeishuCursor(type), FeishuScanStats(type), FeishuObjType(type), FeishuTokenState(type) |
| [src/core/memagent/knowledge/imaApi.ts](src/core/memagent/knowledge/imaApi.ts) | 276 | P7 · IMA OpenAPI 调用层（POST + JSON；认证头 ima-openapi-clientid / ima-openapi-apikey）。 | callIma(fn), collectNotes(fn), searchNotes(fn), collectKnowledgeMeta(fn), tryReadWikiBody(fn), importNote(fn), ImaCallOptions(type), ImaResult(type) |
| [src/core/memagent/knowledge/imaScan.ts](src/core/memagent/knowledge/imaScan.ts) | 211 | P7 · IMA 扫描编排（KB-MOUNT v1 §6 / §13.3）。 | imaExternalId(fn), imaRevOf(fn), noteToDocument(fn), noteUnchanged(fn), shouldDeleteImaDoc(fn), scanImaNotes(fn), IMA_PARSER_V(const), ImaScanOptions(type), ImaScanOutcome(type), ImaDocInput(type) |
| [src/core/memagent/knowledge/imaTypes.ts](src/core/memagent/knowledge/imaTypes.ts) | 149 | P7 · IMA 接入契约与**证据化能力矩阵**（KB-MOUNT v1 §6 / §13.3「IMA 单列 P7：先验证接口与配额」）。 | mapImaError(fn), emptyImaStats(fn), IMA_OPENAPI_BASE(const), IMA_CLIENT_ID_HEADER(const), IMA_API_KEY_HEADER(const), IMA_VERIFIED_AT(const), IMA_CAPABILITY(const), IMA_CONCURRENCY(const), IMA_MAX_PAGES(const), IMA_PAGE_LIMIT(const), IMA_BATCH_LIMIT(const), ImaCapability(type), ImaCredential(type), ImaNoteProjection(type), ImaWikiEntry(type), ImaCursor(type), ImaScanStats(type), ImaCapabilityStatus(type), ImaErrorCode(type) |
| [src/core/memagent/knowledge/index.ts](src/core/memagent/knowledge/index.ts) | 50 | 知识库接入内核出口（KB-MOUNT v1）。 | — |
| [src/core/memagent/knowledge/ingest.ts](src/core/memagent/knowledge/ingest.ts) | 193 | 知识库条目写入 Memory 主表（KB-MOUNT v1 §3.3.3 字段映射）。 | evidenceRefOf(fn), ingestPending(fn), IngestOptions(type), IngestOutcome(type) |
| [src/core/memagent/knowledge/kbSearch.ts](src/core/memagent/knowledge/kbSearch.ts) | 327 | KB-MOUNT v1 P2（§4.5 混合检索）：BM25 + chunk 向量余弦 + 标题命中 → RRF 融合。 | buildKbVectorIndex(fn), normalizeQueryVec(fn), cosineTopK(fn), searchKbChunks(fn), KB_SEARCH_PER_ROUTE(const), KB_SEARCH_RRF_K(const), KB_SEARCH_TOP_K(const), KbSearchEngine(class), KbVectorIndex(type), KbSearchHit(type), KbSearchOptions(type), SearchKbArgs(type) |
| [src/core/memagent/knowledge/notionAuth.ts](src/core/memagent/knowledge/notionAuth.ts) | 83 | P4 · Notion OAuth 令牌信封（KB-MOUNT v1 §5A）。 | saveToken(fn), loadEnvelope(fn), tokenStatus(fn), redactedToken(fn), isReadOnlyScopes(fn), REFUSING_CIPHER(const), TokenCipher(type) |
| [src/core/memagent/knowledge/notionMap.ts](src/core/memagent/knowledge/notionMap.ts) | 99 | P4 · Notion 页面 → document/chunk 映射（KB-MOUNT v1 §5A）。 | externalIdOf(fn), notionRevOf(fn), notionContentHash(fn), pathOf(fn), pageToDocument(fn), pageToSections(fn), pageUnchanged(fn), NOTION_PARSER_V(const), NotionDocInput(type) |
| [src/core/memagent/knowledge/notionMcp.ts](src/core/memagent/knowledge/notionMcp.ts) | 103 | P4 · Notion Remote MCP 传输抽象 + 只读闸门 + 限流退避（KB-MOUNT v1 §5A）。 | isReadOnlyTool(fn), guardTool(fn), backoffMs(fn), callReadOnly(fn), ConcurrencyGate(class), McpResult(type), NotionMcpTransport(type), RetryOptions(type) |
| [src/core/memagent/knowledge/notionScan.ts](src/core/memagent/knowledge/notionScan.ts) | 196 | P4 · Notion 只读扫描编排（KB-MOUNT v1 §5A）。 | shouldDeleteDoc(fn), scanNotionPages(fn), pagesSinceCursor(fn), NotionScanOptions(type), NotionScanOutcome(type) |
| [src/core/memagent/knowledge/notionTypes.ts](src/core/memagent/knowledge/notionTypes.ts) | 89 | P4 · Notion 只读接入契约（KB-MOUNT v1 §5A）。 | emptyNotionStats(fn), NOTION_MCP_URL(const), NOTION_READONLY_TOOLS(const), NOTION_DENIED_TOOLS(const), NotionPageProjection(type), NotionCursor(type), NotionOAuthConfig(type), NotionTokenEnvelope(type), NotionScanStats(type), NotionReadonlyTool(type), NotionObjectType(type), NotionPageAction(type) |
| [src/core/memagent/knowledge/obsidianParse.ts](src/core/memagent/knowledge/obsidianParse.ts) | 324 | Obsidian 笔记解析（KB-MOUNT v1 §3.3.1/§3.3.2/§3.8）。 | normalizeContent(fn), contentHash(fn), sha256Hex(fn), parseFrontmatter(fn), isSkippedHeading(fn), splitByHeadings(fn), extractLinks(fn), extractInlineTags(fn), resolveTitle(fn), ParsedFrontmatter(type), HeadingSection(type), ExtractedLinks(type), FrontmatterValue(type) |
| [src/core/memagent/knowledge/obsidianScan.ts](src/core/memagent/knowledge/obsidianScan.ts) | 309 | Obsidian 只读扫描（KB-MOUNT v1 §3.1 扫描范围 / §3.6 增量 / §3.8 边界情况）。 | extOf(fn), isExcludedPath(fn), isContentFile(fn), isAttachment(fn), decodeText(fn), listVaultFiles(fn), scanOneFile(fn), revOf(fn), looksLikeVault(fn), ScannedFile(type), ListResult(type) |
| [src/core/memagent/knowledge/paths.ts](src/core/memagent/knowledge/paths.ts) | 90 | 知识库旁表目录布局（KB-MOUNT v1 §1.3）。 | knowledgeRoot(fn), knowledgePath(fn), vectorsDir(fn), vectorFile(fn), vectorMetaFile(fn), feishuCacheDir(fn), modelDir(fn), revisionsDir(fn), keysDir(fn), keyFile(fn), KB_FILES(const), KbFileName(type) |
| [src/core/memagent/knowledge/pipeline.ts](src/core/memagent/knowledge/pipeline.ts) | 128 | KB-MOUNT v1 P2 编排：扫描（P1）→ 桥接入库 → 增量嵌入 → 建检索索引。 | chunkDbPath(fn), visibleDocIds(fn), runKbIngest(fn), openChunkStoreFor(fn), KB_CHUNK_DB(const), KbIngestOptions(type), KbIngestOutcome(type) |
| [src/core/memagent/knowledge/scanner.ts](src/core/memagent/knowledge/scanner.ts) | 555 | 增量扫描编排（KB-MOUNT v1 §3.6 / §3.7）。 | scanSource(fn), KB_L1_SPEC(const), ScanOptions(type), PendingItem(type), ScanOutcome(type) |
| [src/core/memagent/knowledge/sourceConfig.ts](src/core/memagent/knowledge/sourceConfig.ts) | 158 | 接入源配置（KB-MOUNT v1 §3.2 五步配置 / §5.2 出站默认 deny）。 | defaultPolicy(fn), createObsidianSource(fn), listSources(fn), getSource(fn), updateSourcePolicy(fn), touchSourceScan(fn), setSourceEnabled(fn), DEFAULT_CLASSES(const), CreateSourceInput(type), CreateSourceResult(type) |
| [src/core/memagent/knowledge/split.ts](src/core/memagent/knowledge/split.ts) | 329 | 拆条与引文硬门（KB-MOUNT v1 §3.5）。 | normalizeQuote(fn), quoteHitsSection(fn), postmortemFieldsPresent(fn), headingWeight(fn), itemHashOf(fn), splitDocument(fn), validateQuote(fn), SplitDraft(type), RejectedDraft(type), SplitInput(type), SplitResult(type) |
| [src/core/memagent/knowledge/store.ts](src/core/memagent/knowledge/store.ts) | 246 | 知识库旁表存储（KB-MOUNT v1 §1.3 / §2.4）。 | emptyScanState(fn), KbStore(class) |
| [src/core/memagent/knowledge/syncConflict.ts](src/core/memagent/knowledge/syncConflict.ts) | 132 | 冲突登记与裁决（KB-MOUNT v1 §7.2 / §7.6）。 | conflictSidecarDir(fn), openConflict(fn), listOpenConflicts(fn), resolveConflict(fn), ConflictDeps(type) |
| [src/core/memagent/knowledge/syncDelete.ts](src/core/memagent/knowledge/syncDelete.ts) | 102 | 删除传播（KB-MOUNT v1 §7.4）—— 四条规则逐条落地，**任何分支都不级联硬删**： | decideDeletePropagation(fn), canRestoreWithinDays(fn), isTombstoneExpired(fn), DeletePlan(type), DeleteActor(type), DeleteEntity(type) |
| [src/core/memagent/knowledge/syncGate.ts](src/core/memagent/knowledge/syncGate.ts) | 88 | 写回闸门与防环（KB-MOUNT v1 §7.3 写回闸门 / §7.5 防环）。 | shouldSkipScan(fn), checkWritebackGate(fn), checkBatchLimit(fn), markWritten(fn), GateDecision(type), SyncGateCode(type) |
| [src/core/memagent/knowledge/syncLedger.ts](src/core/memagent/knowledge/syncLedger.ts) | 112 | P6 旁表读写（KB-MOUNT v1 §1.3 / §7）：sync.json（基线+任务+补偿）、conflicts.json（待裁决）。 | emptySyncLedger(fn), loadSyncLedger(fn), saveSyncLedger(fn), docStateOf(fn), loadConflicts(fn), saveConflicts(fn), writeSyncAudit(fn), SyncConflictRecord(type), SyncLedger(type) |
| [src/core/memagent/knowledge/syncMerge.ts](src/core/memagent/knowledge/syncMerge.ts) | 282 | 三方合并（KB-MOUNT v1 §7.1 字段归属 + §7.2 冲突）。 | parseDoc(fn), serializeDoc(fn), splitTags(fn), joinTags(fn), mergeTags(fn), merge3Lines(fn), extractBlock(fn), mergeBody(fn), mergeDocument(fn), ParsedDoc(type) |
| [src/core/memagent/knowledge/syncTypes.ts](src/core/memagent/knowledge/syncTypes.ts) | 137 | 双向同步契约（KB-MOUNT v1 §7.1 字段归属 / §7.2 冲突 / §7.3 写回闸门 / §7.5 防环）。 | emptyDocState(fn), FIELD_OWNERSHIP(const), MEMAGENT_FM_PREFIX(const), LOCAL_TAG_PREFIX(const), SYNC_BLOCK_BEGIN(const), SYNC_BLOCK_END(const), SYNC_WRITEBACK_ORIGIN(const), WB_CONFIRM_FIRST_N(const), WB_QUIET_MS(const), WB_BATCH_LIMIT(const), SyncDocState(type), KbSyncJob(type), SyncCompensation(type), FieldMerge(type), SyncSuggestion(type), MergeResult(type), SyncFieldOwner(type), SyncJobStatus(type), SyncVerify(type), SyncConflictDecision(type) |
| [src/core/memagent/knowledge/syncWriteback.ts](src/core/memagent/knowledge/syncWriteback.ts) | 288 | 写回编排（KB-MOUNT v1 §7.3）：plan → confirm → apply → 回读校验 →（可选）undo。 | planWriteback(fn), confirmWriteback(fn), applyWriteback(fn), undoWriteback(fn), WritebackPlan(type), WritebackDeps(type), SyncApplyOutcome(type) |
| [src/core/memagent/knowledge/types.ts](src/core/memagent/knowledge/types.ts) | 249 | 知识库接入（KB-MOUNT v1）实体、状态机与常量。 | KB_PARSER_V(const), KB_CHUNKER_V(const), KB_SPLIT_V(const), KB_CHUNK_TOKENS(const), KB_CHUNK_OVERLAP(const), KB_MAX_ITEMS_PER_DOC(const), KB_MISSING_GRACE_DAYS(const), KB_PURGE_AFTER_DAYS(const), KB_TOMBSTONE_DAYS(const), KB_MAX_FILE_BYTES(const), SourcePolicy(type), KbSource(type), KbDocument(type), KbChunk(type), KbItem(type), KbLink(type), KbTombstone(type), KbConflict(type), KbEgressJob(type), KbScanStats(type), KbScanState(type), KbCatalog(type), DocumentStatus(type), VectorStatus(type), ItemGateStatus(type), ConflictStatus(type), DocumentClass(type), Sensitivity(type), KbCategory(type), SourceKind(type), EgressMode(type) |
| [src/core/memagent/l0Recovery.ts](src/core/memagent/l0Recovery.ts) | 123 | L0 恢复码（批次37-G）：管理密码忘了还能把 L0 原数据库捞回来的唯一通道。 | generateRecoveryCode(fn), formatRecoveryCode(fn), normalizeRecoveryCode(fn), wrapDekWithRecovery(fn), unwrapDekWithRecovery(fn), createKeyringSecrets(fn), keyringFingerprint(fn), buildRecoveryCard(fn), RECOVERY_CODE_BYTES(const), RECOVERY_BAD_CODE(const), RecoveryCardInput(type) |
| [src/core/memagent/l0Split.ts](src/core/memagent/l0Split.ts) | 263 | 存量拆分迁移（批次37-C）：把「还躺在记忆库行上」的 L0 原文搬进独立的 L0 原数据库。 | scanLedgerForSplit(fn), splitLedger(fn), SplitDecision(type), SplitPreview(type), SplitReport(type), SplitCtx(type) |
| [src/core/memagent/l0Store.ts](src/core/memagent/l0Store.ts) | 507 | L0 原数据库（批次37）：把每条记忆的 L0 密文从「记忆库」里搬出来，单独落一个文件。 | normalizeL0Blob(fn), shouldRetryL0AfterCorrupt(fn), isSealedL0(fn), L0NotSealedError(class), L0StoreLockedError(class), L0StoreCorruptError(class), FileL0BlobStore(class), InMemoryL0BlobStore(class), L0BlobMeta(type), L0Blob(type), L0BlobStore(type), FileL0BlobStoreOptions(type) |
| [src/core/memagent/l0vault.ts](src/core/memagent/l0vault.ts) | 1092 | L0Vault（§4.4）：主进程独占的 L0 密钥环 —— DEK 只在内存，密码经 PBKDF2 派生 KEK 包裹 DEK。 | L0_IDLE_TIMEOUT_MS(const), L0_MAX_FAILURES(const), L0_LOCK_MS(const), L0_MIN_SECRET_LEN(const), L0Vault(class), L0RecoveryIssue(type), L0GrantRecord(type), L0RecoveryRecord(type), L0RequestRecord(type), L0Keyring(type), L0KeyringStore(type), L0LockState(type), L0LockStore(type), L0AuditSink(type), L0VaultOptions(type), L0SessionInfo(type) |
| [src/core/memagent/layerGraph.ts](src/core/memagent/layerGraph.ts) | 328 | 首页 L1–L6 关系图谱数据推导（批次8-A，纯函数）： | categoryMeta(fn), memoryLayerText(fn), deriveLayerGraph(fn), emptyLayerGraph(fn), GRAPH_LAYERS(const), GRAPH_CATEGORIES(const), LayerMeta(type), CategoryMeta(type), LayerHubNode(type), MemoryGraphNode(type), LayerGraphEdge(type), LayerGraphStats(type), LayerGraph(type), LayerGraphOptions(type), GraphLayerId(type), GraphCategoryId(type), GraphEdgeKind(type) |
| [src/core/memagent/layerRules.ts](src/core/memagent/layerRules.ts) | 361 | 层级规则单一真源（§2.1/§2.2/§6.1/§6.2/§16.1/§4.4）：每层规格、查重阈值/权重、L0 授权常量、L1 脱敏与规格校验。 | layerSpecOf(fn), layerMaxOutputTokens(fn), depthCapFor(fn), meaningfulLength(fn), sanitizeL1(fn), layerBand(fn), checkLayerSpecDetailed(fn), checkLayerSpec(fn), targetLayers(fn), isFullyRefined(fn), headlineLayer(fn), LAYER_ORDER(const), LAYER_SPECS(const), LAYER_MAX_OUTPUT_TOKENS_FALLBACK(const), DEDUP_THRESHOLDS(const), DEDUP_WEIGHTS(const), DEDUP_WEIGHTS_NO_LLM(const), L0_POLICY(const), MIN_MEANINGFUL_CHARS(const), MIN_MEANINGFUL_WITHOUT_FACTS(const), DEPTH_CAP_BANDS(const), LayerSpec(type), LayerBand(type), LayerViolation(type), RefineLayer(type), LayerViolationCode(type) |
| [src/core/memagent/ledgerReset.ts](src/core/memagent/ledgerReset.ts) | 125 | 记忆库清空重采（批次35）：按新入库口径「彻底重来」的纯函数层。 | scanLedgerForReset(fn), purgeLedger(fn), LedgerResetPreview(type), LedgerPurgeReport(type), LedgerPurgeCtx(type) |
| [src/core/memagent/ledgerView.ts](src/core/memagent/ledgerView.ts) | 389 | 列表页只读投影（批次81，2026-12-06） | projectAuditRow(fn), projectAuditRows(fn), projectMemoryRow(fn), projectMemoryRows(fn), projectMemoryRowLean(fn), projectMemoryRowsLean(fn), projectMemoryRowConflict(fn), projectMemoryRowsConflict(fn), digestAuditRows(fn), AUDIT_DETAIL_DROP_KEYS(const), AUDIT_LITE_STRING_MAX(const), AUDIT_LITE_NESTED_STRING_MAX(const), AUDIT_LITE_ARRAY_MAX(const), AUDIT_LITE_OBJECT_MAX(const), TRUNCATED_MARK(const), AUDIT_LITE_STRUCTURED_MAX(const), MEMORY_LITE_CONTENT_MAX(const), MEMORY_LEAN_CONTENT_MAX(const), AuditDigestOpts(type), AuditDigest(type) |
| [src/core/memagent/legacyLayers.ts](src/core/memagent/legacyLayers.ts) | 164 | 遗留账本清理（批次24）：把「未接真实 LLM 却带 L2–L6」的历史行诚实降级回 L1。 | isStubDeepLayered(fn), isMislabeledLayer(fn), scanStubLayers(fn), demoteStubLayers(fn), LegacyScan(type), LegacyDemoteReport(type), LegacyDemoteCtx(type) |
| [src/core/memagent/lifecycleApproval.ts](src/core/memagent/lifecycleApproval.ts) | 63 | T5（2026-11-29）：审批 HMAC 签名。node 专用（node:crypto），不要被浏览器端 import。 | signApproval(fn), verifyApprovalSignature(fn), loadOrCreateApprovalKey(fn), APPROVAL_SIGNATURE_ALG(const) |
| [src/core/memagent/lifecycleAuto.ts](src/core/memagent/lifecycleAuto.ts) | 544 | T0/T1 自动执行层（ECHO-LOOP v2 · E4，specs/tasks/ECHO-LOOP-V2.md §6/§6.1）。 | autoTier(fn), isAutoExecutable(fn), buildRollbackPlan(fn), resetLifecycleAutoThrottle(fn), runLifecycleAuto(fn), undoAutoAction(fn), verifyDueAutoActions(fn), AUTO_APPROVER_SUBJECT(const), T1_SHADOW_MS(const), AUTO_UNDO_TTL_MS(const), AUTO_ACTION_COOLDOWN_MS(const), AUTO_RUN_MIN_GAP_MS(const), AUTO_MAX_APPLY_PER_RUN(const), AutoRollbackPlan(type), LifecycleAutoInput(type), LifecycleAutoDecision(type), LifecycleAutoResult(type), UndoAutoActionOptions(type), UndoAutoActionResult(type), AutoTier(type) |
| [src/core/memagent/lifecycleOutbox.ts](src/core/memagent/lifecycleOutbox.ts) | 201 | T5（2026-11-29）：生命周期 outbox —— 提案执行意图的持久化队列。 | reconcilePendingOnRestart(fn), createFileOutboxIo(fn), LifecycleOutbox(class), LifecycleOutboxEntry(type), OutboxIo(type), OutboxStatus(type) |
| [src/core/memagent/lifecycleProposal.ts](src/core/memagent/lifecycleProposal.ts) | 489 | — | proposalHash(fn), buildLifecycleProposals(fn), approveLifecycleProposal(fn), applyLifecycleProposal(fn), propagateReflectionStaleness(fn), LIFECYCLE_POLICY_VERSION(const), MIN_EXPLICIT_REJECT_RECALLS(const), ARCHIVE_IDLE_DAYS(const), REVOKE_CONFLICT_DAYS(const), LifecycleProposal(type), ReflectionLifecycleRecord(type), ReflectionCandidateInput(type), ApplyLifecycleResult(type), ApplyLifecycleOptions(type), LifecycleStage(type), LifecycleAction(type) |
| [src/core/memagent/llm.ts](src/core/memagent/llm.ts) | 84 | LlmProvider（§5.1）+ 内核统一反代理路由（19.8：先免费 → 后低价 ≤ price_cap → cost_cap → 回退本地） | routeProxy(fn), FakeLlmProvider(class), ProxyPick(type) |
| [src/core/memagent/mcp.ts](src/core/memagent/mcp.ts) | 630 | MCP Server（§19.5）：JSON-RPC 2.0 over TCP，暴露记忆工具，供 Agent 调用记忆助手。 | runMcpServer(fn), McpOptions(type), McpServerHandle(type) |
| [src/core/memagent/mcpAccountStorage.ts](src/core/memagent/mcpAccountStorage.ts) | 54 | MCP 账户作用域存储视图（2026-12-05 审核修复）： | scopedStorageForAccount(fn), storageForAccount(fn), canAccessMemoryRow(fn), filterAuditsForAccount(fn) |
| [src/core/memagent/mcpAuth.ts](src/core/memagent/mcpAuth.ts) | 216 | MCP 鉴权：MCP 端口只对持有本机令牌的 Agent 开放。 | isAdmin(fn), scopeHasWildcard(fn), classifyProject(fn), memoryInAccountScope(fn), auditInAccountScope(fn), assertMemoryInAccountScope(fn), sessionInAccountScope(fn), sessionTurnsReadable(fn), projectInScope(fn), tokenEquals(fn), tokenFromHeaders(fn), assertMcpToken(fn), MCP_TOKEN_HEADER(const), DEFAULT_MCP_ACCOUNT(const), McpAccount(type), ScopeAccount(type), ProjectPool(type) |
| [src/core/memagent/mcpGcTools.ts](src/core/memagent/mcpGcTools.ts) | 179 | MCP 遗忘引擎报告编排（批次44-D5-3 → 批次46-4）：gc_report。 | runGcReportTool(fn), GC_REPORT_NOTE(const), GcReportToolResult(type), GcReportDeps(type) |
| [src/core/memagent/mcpGrowthTools.ts](src/core/memagent/mcpGrowthTools.ts) | 386 | MCP 自进化工具编排（批次 B/C/D + OPT-5）：growth_evolve = status \| adopt \| preview \| profile \| policy \| rollback。 | countRejectDowngrades(fn), growthCardSummary(fn), latestRecallSuggestion(fn), runGrowthEvolveTool(fn), GrowthEvolveResult(type) |
| [src/core/memagent/mcpHookTools.ts](src/core/memagent/mcpHookTools.ts) | 183 | MCP 钩子健康度自检（第 13 个工具 `recall_hook_status`）。 | hookReasonZh(fn), runHookStatusTool(fn), HOOK_STATUS_STALE_MS(const), HOOK_STATUS_FILENAME(const), HookStatusReport(type), HookStatusDeps(type), HookVerdict(type) |
| [src/core/memagent/mcpHttp.ts](src/core/memagent/mcpHttp.ts) | 1453 | 标准 MCP（Model Context Protocol）streamable-http 服务器 | normalizeClientLabel(fn), clientFromInitialize(fn), clientFromUserAgent(fn), isIdentifiableUserAgent(fn), isTrustedClientSelfName(fn), clientFromExplicitHeader(fn), clientDeclaresFold(fn), clientDeclaresFlatFold(fn), clientDeclaresStrictGate(fn), recallEchoNote(fn), runMcpHttpServer(fn), MCP_CLIENT_HEADER(const), MCP_RENDER_HEADER(const), MCP_STRICT_GATE_HEADER(const), McpHttpOptions(type), McpHttpHandle(type) |
| [src/core/memagent/mcpLifecycleTools.ts](src/core/memagent/mcpLifecycleTools.ts) | 300 | 生命周期执行器对外暴露（2026-11-30）：MCP 工具 `lifecycle_op` 的内核实现。 | runLifecycleOpTool(fn), LifecycleOpOptions(type) |
| [src/core/memagent/mcpManageTools.ts](src/core/memagent/mcpManageTools.ts) | 317 | MCP 治理工具编排（批次44-D5-2）：feedback / manage_memory。 | deleteAllowed(fn), runFeedbackTool(fn), runManageMemoryTool(fn), ManageToolOpts(type), FeedbackToolResult(type), ManageToolResult(type) |
| [src/core/memagent/mcpProjectTools.ts](src/core/memagent/mcpProjectTools.ts) | 171 | MCP 管理工具编排（D6-5 / 子方案 §3.3）：create_project / mint_token。 | runCreateProjectTool(fn), runMintTokenTool(fn), CreateProjectToolResult(type), MintTokenToolResult(type) |
| [src/core/memagent/mcpReadTools.ts](src/core/memagent/mcpReadTools.ts) | 161 | MCP 读工具编排（批次44-D5-1）：list_memories / get_memory。 | toMemoryView(fn), runListMemoriesTool(fn), runGetMemoryTool(fn), MemoryView(type), ListMemoriesResult(type), GetMemoryResult(type) |
| [src/core/memagent/mcpRecall.ts](src/core/memagent/mcpRecall.ts) | 599 | MCP 召回工具编排（批次11/13/29/32/33）：项目自动定位 / 列表 / 提示行与明细组装 / 按客户端能力选档位。 | clientIsRichCardHost(fn), extraHtmlDetailsClients(fn), clientSupportsHtmlDetails(fn), projectInfosFromMemories(fn), resolveProjectId(fn), runRecallTool(fn), recallDisplayMode(fn), runListProjectsTool(fn), ensureSharedProject(fn), McpToolError(class), ProjectInfo(type), ResolvedProject(type), RecallToolPayload(type), RecallDetailTicketsPort(type), RecallToolDetailOpts(type), RecallToolOutput(type), RecallDisplayMode(type) |
| [src/core/memagent/mcpReflectTool.ts](src/core/memagent/mcpReflectTool.ts) | 92 | MCP reflect_memory 编排：与 recall_memory 共用项目定位、作用域与真实单价快照；不生成召回回显卡。 | runReflectTool(fn), ReflectToolOptions(type), ReflectToolOutput(type) |
| [src/core/memagent/mcpSchema.ts](src/core/memagent/mcpSchema.ts) | 549 | MCP 工具清单与初始化指令（批次11/12/13）：HTTP(8204) 与 TCP(8202) 共用同一份 schema/instructions， | mcpInstructions(fn), withRecallFirstNotes(fn), RECALL_FIRST_SELF_NOTE(const), RECALL_FIRST_TOOL_NOTE(const), RECALL_EQUIVALENT_TOOL_NOTE(const), RECALL_FIRST_REMINDER(const), RECALL_FIRST_GATE_MSG(const), RECALL_FIRST_STRICT_GATE_MSG(const), RECALL_ROUND_GATE_MSG(const), RECALL_GATE_STRICT_INSTRUCTIONS(const), RECALL_GATE_STRICT_TOOL_NOTE(const), RECALL_SOURCE_BOUNDARY(const), RECALL_FACT_QUALITY_NOTE(const), WORKBUDDY_WIDGET_FLOW(const), RECALL_FEEDBACK_FAST_NOTE(const), MCP_INSTRUCTIONS(const), MCP_TOOLS(const) |
| [src/core/memagent/mcpSessionTools.ts](src/core/memagent/mcpSessionTools.ts) | 573 | 会话共享 MCP 工具（Phase 2）：HTTP 8204 与 TCP 8202 共用这一份实现，避免两端漂移。 | runListSessionsTool(fn), runGetSessionTool(fn), runHandoffContextTool(fn), runHandoffOfferTool(fn), runHandoffTakeTool(fn), runShareSessionTool(fn), runForgetSessionTool(fn), buildSessionSummaryView(fn), SessionToolDeps(type), SessionPublicView(type) |
| [src/core/memagent/memberStore.ts](src/core/memagent/memberStore.ts) | 370 | 成员 / API 密钥内核域模型（批次45-B1，ROADMAP §二 45-B1）： | resolveApiKeyAccount(fn), InMemoryMemberStore(class), FileMemberStore(class), MemberRecord(type), CreateMemberInput(type), ApiKeyRecord(type), MintApiKeyInput(type), MintedApiKey(type), MemberStorePort(type), MemberRole(type), MemberStatus(type) |
| [src/core/memagent/memories.ts](src/core/memagent/memories.ts) | 1178 | 内核记忆业务（§3 schema + 行为红线）：write 逐层生成/查重/分支嫁接 / browse L0 授权 / gc 衰减 / memoryOp 17.3 操作 | buildSourceExcerpt(fn), layerSpecsFrom(fn), buildL6Input(fn), makeLayerGenerator(fn), parseWriteKnobs(fn), coreWrite(fn), coreBrowse(fn), coreGc(fn), coreGcFull(fn), coreMemoryOp(fn), coreFeedback(fn), SOURCE_EXCERPT_MAX_CHARS(const), GC_FULL_NOTE(const), WriteInput(type), WriteCtx(type) |
| [src/core/memagent/modelFetch.ts](src/core/memagent/modelFetch.ts) | 108 | T3（2026-12-04）：模型文件解析——只做 localPath / cacheDir 的文件就位与 SHA 校验。 | resolveModelFiles(fn), ModelFetchError(class), ModelFetchOptions(type), ModelFetchResult(type) |
| [src/core/memagent/modelGate.ts](src/core/memagent/modelGate.ts) | 267 | L0→L1 模型判定层（2026-12-12，用户拍板「规则门之后再加模型判断」）。 | buildModelGatePrompt(fn), parseModelGateVerdict(fn), clearModelGateCache(fn), modelGateCacheSize(fn), judgeWithModel(fn), sensitiveKindZh(fn), MODEL_GATE_VERSION(const), ModelSensitiveFlag(type), ModelGateVerdict(type), ModelJudgeOptions(type), ModelGateReasonCode(type) |
| [src/core/memagent/onboardGains.ts](src/core/memagent/onboardGains.ts) | 239 | 效果证据五卡（纯函数，内核侧）： | computeCrossAgentReuse(fn), computeOnboardGains(fn), emptyOnboardGains(fn), CrossAgentReuseResult(type), RecallAggregate(type) |
| [src/core/memagent/onnxEmbedding.ts](src/core/memagent/onnxEmbedding.ts) | 316 | 阶段2a（2026-12-02）：本地 ONNX embedding provider。懒加载、依赖注入、可降级。 | defaultIntraOpThreads(fn), ortSessionOptions(fn), createEmbeddingProviderWithFallback(fn), OnnxEmbeddingProvider(class), EncodedInput(type), TokenizerLike(type), OnnxSessionLike(type), OnnxEmbeddingOptions(type), OrtSessionOptions(type), FallbackEmbeddingOptions(type) |
| [src/core/memagent/paramsSnapshot.ts](src/core/memagent/paramsSnapshot.ts) | 357 | 全局参数快照（params:v1: preference 记忆）的共享读取口。 | isInternalPrefRow(fn), isInternalPrefContent(fn), parseParamsSnapshot(fn), findParamsSnapshot(fn), autoOrganizeEnabled(fn), forgettingPrefsFromSnapshot(fn), proxyAccountingFromSnapshot(fn), proxyCapsFromSnapshot(fn), saveProxyCapsToLedger(fn), findGrowthMemory(fn), growthConfigFromLedger(fn), modeDispatchFromLedger(fn), saveGrowthConfigToLedger(fn), timeIndexEnabled(fn), graphExpandEnabled(fn), normalizeWebhookUrl(fn), reflectWebhookUrl(fn), PARAMS_PREF_PREFIX(const), GROWTH_PREF_PREFIX(const), GROWTH_HISTORY_PREFIX(const), ParamsSnapshot(type), ForgettingPrefs(type), ProxyCapsSaveOptions(type), ModeDispatchLedgerState(type), GrowthConfigSaveOptions(type) |
| [src/core/memagent/pendingCrypto.ts](src/core/memagent/pendingCrypto.ts) | 142 | pending 队列 / 采集分片的静态加密（node-only）。 | loadPendingKey(fn), createPendingCodec(fn), createFilePendingCodec(fn), cleanupPendingKeyTempFiles(fn) |
| [src/core/memagent/pendingStoreFile.ts](src/core/memagent/pendingStoreFile.ts) | 246 | 文件落盘实现（node-only）：pending 队列持久化到 <dir>/pending-<id>.json。 | FilePendingStore(class), PendingIssueLogger(type) |
| [src/core/memagent/pendingWrites.ts](src/core/memagent/pendingWrites.ts) | 348 | 落盘兜底队列（A3 §4.4.4 / 批次44-D4） | retryDelayMs(fn), MAX_PENDING_ATTEMPTS(const), PENDING_RETRY_BASE_MS(const), PENDING_RETRY_MAX_MS(const), MemoryPendingStore(class), PendingWrites(class), PendingWrite(type), PendingStoreIssue(type), PendingIdentity(type), PendingStore(type), PendingCodec(type), PendingFlushResult(type), WriteKnobs(type) |
| [src/core/memagent/personal.ts](src/core/memagent/personal.ts) | 748 | 个人记忆内核 API（第一轮本机闭环 + 第二轮跨端同步）：quick_add / confirm / reject / revoke / delete | personalList(fn), personalQuickAdd(fn), personalImportFromAgent(fn), personalRejectFromAgent(fn), personalConfirm(fn), personalReject(fn), personalRevoke(fn), personalDelete(fn), personalEdit(fn), personalPushToTeam(fn), personalRetrySync(fn), createPersonalApi(fn), personalRecallScore(fn), selectPersonalRecall(fn), PERSONAL_MAX_CHARS(const), PERSONAL_CONFIDENCE_DELTA(const), PersonalImportInput(type), PersonalSyncPort(type), PersonalReceipt(type), PersonalSyncOutcome(type), PersonalSyncReceipt(type), PersonalSnapshot(type), PersonalApi(type), PersonalApiContext(type), PersonalOp(type), PersonalSyncOp(type) |
| [src/core/memagent/personalStore.ts](src/core/memagent/personalStore.ts) | 209 | 个人记忆独立存储（第一轮本机闭环 + 第二轮跨端同步）。 | personalContentHash(fn), normalizePersonalEntry(fn), resolvePersonalOwner(fn), parsePersonalOwnerBindings(fn), InMemoryPersonalStore(class), PersonalSyncError(type), PersonalEntry(type), PersonalMemoryStore(type), PersonalOwnerBinding(type), PersonalOwnerResolution(type), PersonalState(type), PersonalSource(type), PersonalSyncState(type), PersonalSyncStage(type) |
| [src/core/memagent/personalStoreFile.ts](src/core/memagent/personalStoreFile.ts) | 150 | 个人记忆独立文件存储（桌面主进程）：<dataRoot>/personal-memory.db.json。 | FilePersonalStore(class) |
| [src/core/memagent/pgSyncHub.ts](src/core/memagent/pgSyncHub.ts) | 617 | PgSyncHub（REQ-008 §2 服务端中枢 Postgres 落地）：与内存版 SyncHub 接口同构、语义一致。 | PgSyncHub(class), HubTx(type), HubDb(type), CanonicalTenant(type), PgSyncHubOptions(type), SyncHubInfo(type) |
| [src/core/memagent/pointerRoot.ts](src/core/memagent/pointerRoot.ts) | 56 | 引导指针 → 真实数据根（召回链共享纯模块，不依赖 electron）。 | pointerFilePath(fn), legacyDataRoot(fn), readPointerRoot(fn), resolveRecallDataRoot(fn), POINTER_DIR_NAME(const), POINTER_FILE_NAME(const) |
| [src/core/memagent/qualityGate.ts](src/core/memagent/qualityGate.ts) | 854 | L0→L1 质量过滤器（§2.1 清洗红线）：拦截无用/低质信息，禁止其进入 L1 污染记忆库。 | checkL0ToL1Quality(fn), checkL0ToL1QualityWithModel(fn), filteredAuditDetail(fn), QUALITY_GATE_VERSION(const), DEFAULT_MODEL_GATE(const), QualityCheckResult(type), ModelGateConfig(type), ModelGateInfo(type), QualityGateResult(type), QualityBlockCode(type) |
| [src/core/memagent/rebuild.ts](src/core/memagent/rebuild.ts) | 443 | 按 L0 重建 L1–L6（批次37-E）：用户口径「删的只是 L1–L6 那一份库，不用重新采集，直接从 L0 重新生成」。 | makeL0Reader(fn), scanRowsForRebuild(fn), rebuildLayersFromL0(fn), L0ReaderOptions(type), RebuildDecision(type), RebuildPreview(type), RebuildScanOptions(type), RebuildReport(type), RebuildCtx(type), RebuildUnavailableCode(type), RebuildSource(type), L0Reader(type) |
| [src/core/memagent/recallDetailTickets.ts](src/core/memagent/recallDetailTickets.ts) | 125 | 批次33-C：召回明细页的一次性访问票据（id → 已渲染的明细 HTML）。 | RECALL_DETAIL_TTL_MS(const), RECALL_DETAIL_MAX_TICKETS(const), RecallDetailTickets(class), RecallDetailPayload(type), RecallDetailTicket(type) |
| [src/core/memagent/recallEchoState.ts](src/core/memagent/recallEchoState.ts) | 166 | ECHO-LOOP v2 · E3：回显六态判定（specs/tasks/ECHO-LOOP-V2.md §4.1）。 | classifyEchoState(fn), echoStateSuffix(fn), withEchoDegradedNote(fn), ECHO_OK_TOP1(const), ECHO_LOW_CONFIDENCE(const), ECHO_STALE_IDLE_DAYS(const), ECHO_STALE_HALF_LIFE_MULTIPLE(const), ECHO_STATE_LABELS(const), EchoState(type), EchoStateOptions(type), EchoStateName(type) |
| [src/core/memagent/recallHook.ts](src/core/memagent/recallHook.ts) | 418 | 硬前置召回 A 方案 · 钩子主体逻辑（单一真源）。 | hookStatusFilePath(fn), hookLogFilePath(fn), readLatestHookRoundAt(fn), readHookRunLog(fn), hookIsLoopback(fn), runHook(fn), hookSelfTest(fn), DEFAULT_MCP_URL(const), HOOK_TIMEOUT_MS(const), HOOK_SELFTEST_PREFIX(const), HOOK_STATUS_FILE(const), HOOK_LOG_FILE(const), HOOK_LOG_MAX_BYTES(const), HOOK_LOG_KEEP_LINES(const), DEFAULT_RECALL_HOOK_CLIENT(const), DEFAULT_RECALL_PROJECT_ID(const), RecallHookOptions(type) |
| [src/core/memagent/recallHookCli.ts](src/core/memagent/recallHookCli.ts) | 32 | 硬前置召回 A 方案 · CLI 壳（打包态入口）。 | — |
| [src/core/memagent/recallInsight.ts](src/core/memagent/recallInsight.ts) | 1472 | 召回洞察（批次11/13）：项目背景筛选 / 省量核算 / 聊天窗口提示行与累计金额的唯一纯函数真源。 | selectRecallBackground(fn), corpusTokens(fn), computeRecallSavings(fn), localDayStart(fn), isInternalRecallAudit(fn), rollupRecalls(fn), formatCny(fn), normalizeUnitPrice(fn), buildRecallEchoSnapshot(fn), buildRecallHint(fn), recallSavingRatio(fn), recallHitTerms(fn), recallWarnings(fn), buildRecallModeGlance(fn), buildRecallModeLine(fn), buildRecallEchoSummary(fn), buildRecallStatLines(fn), buildRecallCitationLines(fn), markHitFragments(fn), buildRecallSections(fn), buildRecallMarkdown(fn), buildRecallBubbleSummary(fn), buildRecallBubbleMarkdown(fn), buildRecallCompactMarkdown(fn), secondaryDisplayLine(fn), buildRecallWidgetCode(fn), buildRecallCardData(fn), htmlEscape(fn), buildRecallDetailPage(fn), buildRecallDetailExpiredPage(fn), CHARS_PER_BUDGET_UNIT(const), estTokens(const), BACKGROUND_MAX_ITEMS(const), BACKGROUND_ITEM_CHARS(const), BACKGROUND_MAX_TOKENS(const), RECALL_CARD_HINT(const), RECALL_FEEDBACK_HINT(const), RECALL_CARD_TEMPLATE_MARK(const), RecallRollup(type), RecallEchoSnapshot(type), RecallMoneyBlock(type), RecallMoney(type), RecallEchoSummary(type), RecallHint(type), BuildRecallHintOpts(type), RecallMarkdownOpts(type), RecallHitStyle(type), RecallSection(type), RecallBubbleRenderOpts(type), RecallCardHit(type), RecallCardData(type), RecallDetailPageMeta(type), HitMarkup(type) |
| [src/core/memagent/recallModeKernel.ts](src/core/memagent/recallModeKernel.ts) | 131 | P2-9 内核增量纯函数（已批准口径 2026-11-25）： | buildConflictNotes(fn), applyDepthGuard(fn), ConflictNote(type), DepthGuardInfo(type) |
| [src/core/memagent/recallModes.ts](src/core/memagent/recallModes.ts) | 322 | recallModes.ts — 召回模式调度层（§2.4.3 模式定义 + §2.4.4 自动分流，直译单一真源） | normalizeScene(fn), isManualMode(fn), isConcreteMode(fn), resolveMode(fn), modeWeights(fn), modeSpec(fn), RECALL_MODE_SPECS(const), COMMON_INVARIANTS(const), DEFAULT_DISPATCH_CONFIG(const), MODE_FEATURE_WORDS(const), ModeWeights(type), RecallModeSpec(type), ModeDispatchConfig(type), ResolveModeInput(type), ResolvedMode(type), LayerKey(type), ConcreteMode(type) |
| [src/core/memagent/recallPrelude.ts](src/core/memagent/recallPrelude.ts) | 332 | 硬前置召回的「拼装规则」单一真源（A 宿主钩子 / B LLM Gateway / C 内核门禁 共用）。 | parseMcpRpcBody(fn), extractRecallHits(fn), appendSharePrelude(fn), extractRecallCardWidget(fn), appendCardPrelude(fn), lastUserQuery(fn), stripRecallPrelude(fn), injectSystemPrelude(fn), buildHookOutput(fn), buildHookRunState(fn), parseHookRunState(fn), serializeHookRunState(fn), RECALL_PRELUDE_MARKER(const), RECALL_PRELUDE_OPEN(const), RECALL_PRELUDE_CLOSE(const), PLUGIN_INJECTION_MARKER(const), MAX_HIT_CHARS(const), MAX_PRELUDE_CHARS(const), MAX_EXCERPT_CHARS(const), MAX_QUERY_CHARS(const), RECALL_EMPTY_HINT(const), MAX_CARD_BLOCK_CHARS(const), CARD_INSTRUCTION_HEAD(const), RecallHit(type), ChatMessage(type), HookRunState(type), HookRunStatus(type), HookFailReason(type) |
| [src/core/memagent/recallSupersede.ts](src/core/memagent/recallSupersede.ts) | 174 | REQ-014 / T1（C6-A）：合并影子的「以最新为准」补带。 | probeSupersededTargets(fn), buildSupersedeHit(fn), mergeSupersededHits(fn), supersedeNote(fn), SUPERSEDE_PROBE_MIN_SIM(const), SUPERSEDE_MAX_EXTRA_HITS(const), SupersedeProbe(type), SupersedeProbeArgs(type), SupersedeHitArgs(type) |
| [src/core/memagent/refineQueue.ts](src/core/memagent/refineQueue.ts) | 748 | 批次39：L2–L6 后台补炼队列（纯函数 + 落盘状态 + 单行补炼）。 | dayKey(fn), emptyRefineQueue(fn), clampRefineQueue(fn), refineRetryLeft(fn), addRefineRetryUsage(fn), repairJsonText(fn), loadRefineQueue(fn), saveRefineQueue(fn), hasAnyDeepLayer(fn), isRefinable(fn), enqueueRows(fn), effectiveCap(fn), dailyBudgetLeft(fn), setRefineCap(fn), mergeRefineOutcomeAfterAwait(fn), nextPending(fn), retryFailed(fn), removeRefineRows(fn), reconcileRefineQueue(fn), reconcileAndPersistRefineQueue(fn), removeRefineQueueRowAndPersist(fn), summarizeRefineQueue(fn), settleRowOutcome(fn), refineRowLayers(fn), REFINE_QUEUE_FILE(const), REFINE_MAX_ENGINES_PER_CALL(const), REFINE_MAX_ROWS_PER_DAY(const), REFINE_RETRY_MAX_PER_ROW(const), REFINE_RETRY_DAILY_CAP(const), LAYER_STOP_CODES(const), markRefined(const), markRefineFailed(const), markRefineSkipped(const), RefineQueueItem(type), RefineQueueState(type), EnqueueReport(type), RefineQueueSummary(type), RefineRowCtx(type), RefineRowResult(type), RefineRetryInfo(type), RefineItemState(type), RefineStopCode(type) |
| [src/core/memagent/reflectContract.ts](src/core/memagent/reflectContract.ts) | 102 | — | reflectBudget(fn), parseReflectInput(fn) |
| [src/core/memagent/reflectDirectives.ts](src/core/memagent/reflectDirectives.ts) | 201 | S5-H14（2026-12-08）：项目级反思指令（Directives）——编辑、版本历史、只作约束不作证据。 | loadDirective(fn), listDirectiveHistory(fn), saveDirective(fn), DIRECTIVE_PREFIX(const), DIRECTIVE_HISTORY_PREFIX(const), DIRECTIVE_MAX_CHARS(const), DirectiveRecord(type), DirectiveHistoryItem(type), SaveDirectiveInput(type), SaveDirectiveResult(type) |
| [src/core/memagent/reflectTypes.ts](src/core/memagent/reflectTypes.ts) | 163 | — | ReflectError(class), ReflectInput(type), ReflectBudget(type), ReflectEvidence(type), ReflectConclusion(type), ReflectConflict(type), ReflectRoundUsage(type), ReflectUsage(type), ReflectDerivedUsed(type), ReflectResult(type), ReflectAuditRecord(type), ReflectionModelOutput(type), ReflectionProvider(type), ReflectBudgetLevel(type), ReflectWritePolicy(type), ReflectAnswerStyle(type), ReflectErrorCode(type) |
| [src/core/memagent/reflectionApproval.ts](src/core/memagent/reflectionApproval.ts) | 195 | S2-2（2026-12-08）：Reflect 写回审批（规格 G05 / §11 S2-2，复用 lifecycleApproval 的 HMAC 威胁模型）。 | signReflectApproval(fn), judgeReflectApproval(fn), REFLECT_APPROVAL_ALG(const), REFLECT_APPROVAL_TTL_MS(const), REFLECT_APPROVAL_DDL(const), ReflectApprovalRecord(type), ReflectWriteLedgerRecord(type), ReflectApprovalStore(type), ReflectApprovalVerdict(type) |
| [src/core/memagent/reflectionApprovalSqlite.ts](src/core/memagent/reflectionApprovalSqlite.ts) | 103 | S2-2（2026-12-08）：Reflect 写回审批的 SQLite 实现（规格 §6.4 两张表）。 | SqliteReflectApprovalStore(class) |
| [src/core/memagent/reflectionDerivedSqlite.ts](src/core/memagent/reflectionDerivedSqlite.ts) | 335 | S1-B（2026-12-07）：派生知识四表的 SQLite 实现（规格 REFLECT-HINDSIGHT-ALIGN §6.2 §6.3）。 | REFLECTION_DERIVED_DDL(const), SqliteReflectionDerivedStore(class) |
| [src/core/memagent/reflectionDraft.ts](src/core/memagent/reflectionDraft.ts) | 526 | OPT-4（2026-12-08）：反思草稿落库 + 证据门槛 + 本地词法检索。 | draftGate(fn), verifyDraftEvidence(fn), defaultTopicKey(fn), parsePersistDraftInput(fn), persistReflectionDraft(fn), parseSearchReflectionsInput(fn), matchTerms(fn), searchReflections(fn), EVIDENCE_MIN_FOR_DRAFT(const), WEAK_EVIDENCE_KIND(const), SEARCH_SCAN_LIMIT(const), SEARCH_EXCERPT_MAX(const), DRAFT_CONTENT_MAX(const), DRAFT_TITLE_MAX(const), DRAFT_TOPIC_KEY_MAX(const), DRAFT_KINDS(const), SEARCH_DEFAULT_STATUS(const), SEARCH_DRAFT_STATUS(const), DraftEvidenceItem(type), DraftEvidenceCheck(type), DraftGateResult(type), PersistDraftInput(type), PersistDraftOptions(type), PersistDraftResult(type), SearchReflectionsInput(type), ReflectionSearchHit(type), SearchReflectionsResult(type), ReflectionDraftKind(type), EvidenceStrength(type) |
| [src/core/memagent/reflectionEval.ts](src/core/memagent/reflectionEval.ts) | 733 | S4-1/S4-2（2026-12-08）：Reflect 评测集执行器与门槛判定。 | parseEvalCase(fn), scriptToModelOutput(fn), allowedMemIds(fn), runReflectEvalCase(fn), summarizeManualScores(fn), evaluateReflectEval(fn), runReflectEval(fn), assertEvalQuota(fn), EVAL_CATEGORY_QUOTA(const), EVAL_TOTAL_QUOTA(const), MANUAL_SCORE_MIN_SAMPLES(const), MANUAL_SCORE_TARGET(const), EvalMemory(type), EvalScriptConclusion(type), EvalScriptConflict(type), EvalScript(type), EvalExpect(type), ReflectEvalCase(type), ReflectEvalCaseResult(type), ReflectEvalGate(type), ReflectEvalMetrics(type), ManualScoreEntry(type), ManualScoreInput(type), ManualScoreSummary(type), EvalMetricInput(type), ReflectEvalCategory(type), EvalOutcome(type), EvalHit(type) |
| [src/core/memagent/reflectionFeedback.ts](src/core/memagent/reflectionFeedback.ts) | 199 | — | feedbackEventFromAudit(fn), projectFeedbackEvents(fn), projectFeedback(fn), recordFeedbackEvent(fn), FEEDBACK_POLICY_VERSION(const), ReflectionFeedbackEvent(type), FeedbackEventInput(type), FeedbackProjection(type), FeedbackSource(type), FeedbackVerdict(type), RecordFeedbackResult(type) |
| [src/core/memagent/reflectionFlags.ts](src/core/memagent/reflectionFlags.ts) | 117 | S0（2026-12-07）：Reflect 开关骨架；S4（2026-12-08）补灰度档位与 shadow 抽样。 | resolveReflectFlags(fn), DEFAULT_REFLECT_FLAGS(const), ReflectFlags(type), ReflectRing(type) |
| [src/core/memagent/reflectionNotify.ts](src/core/memagent/reflectionNotify.ts) | 52 | S5-H15（2026-12-08）：反思完成通知 —— 事件契约（纯类型 + 构造函数），投递端在 electron。 | buildReflectNotifyEvent(fn), ReflectNotifyEvent(type), ReflectNotifyPort(type) |
| [src/core/memagent/reflectionOutbox.ts](src/core/memagent/reflectionOutbox.ts) | 179 | S1-4（2026-12-07）：stale outbox —— 写路径登记「源记忆变了」，后台消费后把相关派生记录标失效。 | consumeStaleOutbox(fn), buildStaleEvent(fn), REFLECT_STALE_OUTBOX_DDL(const), STALE_OUTBOX_BATCH_MAX(const), StaleOutboxEvent(type), ReflectOutboxStore(type), OutboxConsumeResult(type), OutboxConsumeReason(type) |
| [src/core/memagent/reflectionPersist.ts](src/core/memagent/reflectionPersist.ts) | 43 | 2026-12-08：自动落派生知识（免人工审批）。 | persistDerivedReflection(fn), PersistDerivedInput(type), PersistDerivedResult(type) |
| [src/core/memagent/reflectionProposal.ts](src/core/memagent/reflectionProposal.ts) | 182 | S2-1（2026-12-08）：Reflect 写回提案生成（规格 G04 / §11 S2-1）。 | reflectionProposalHash(fn), buildReflectionProposal(fn), REFLECT_PROPOSAL_POLICY_VERSION(const), MIN_PROPOSAL_EVIDENCE(const), ReflectionProposal(type), ReflectionProposalInput(type), ReflectionProposalCode(type), ReflectionProposalResult(type) |
| [src/core/memagent/reflectionRetrieval.ts](src/core/memagent/reflectionRetrieval.ts) | 348 | S1-B（2026-12-07）：派生知识的读路径校验（规格 REFLECT-HINDSIGHT-ALIGN §6.5 / G06 / §7.3）。 | verifyReflectionEvidence(fn), sweepStaleReflections(fn), derivedItemCap(fn), queryTerms(fn), relevanceOf(fn), loadDerivedEvidence(fn), MISSING_SOURCE_HASH(const), STALE_SWEEP_MAX_ROWS(const), DERIVED_MAX_ITEMS(const), DERIVED_EXCERPT_MAX(const), DERIVED_CANDIDATE_MAX(const), EvidenceVerifyResult(type), StaleSweepResult(type), DerivedEvidence(type), DerivedSkip(type), DerivedLoadResult(type), EvidenceSourceLookup(type), DerivedSkipReason(type) |
| [src/core/memagent/reflectionService.ts](src/core/memagent/reflectionService.ts) | 944 | R1/R2：单轮 Recall → 证据白名单 → 只读综合 → 严格引用校验 → 真实审计。 | reflectMemory(fn), fitPromptBudget(fn), auditReflectParseFailure(fn), auditReflectRejection(fn), REFLECT_ENGINE_TIMEOUT_MS(const), REFLECT_ENGINE_ATTEMPTS(const), ReflectIdentity(type), ReflectionServiceOptions(type) |
| [src/core/memagent/reflectionShadow.ts](src/core/memagent/reflectionShadow.ts) | 155 | S4-4（2026-12-08）：Reflect 后台 shadow 抽样。 | shadowSampled(fn), runReflectShadowTick(fn), ShadowIdentity(type), ShadowRunInput(type), ReflectShadowDeps(type), ReflectShadowTickResult(type) |
| [src/core/memagent/reflectionSlo.ts](src/core/memagent/reflectionSlo.ts) | 325 | S6（2026-12-08）：Reflect SLO 面板与告警判定（规格 §10.3 / §12.3）。 | formatSloValue(fn), computeReflectSlo(fn), REFLECT_SLO_REQUIRED_DAYS(const), REFLECT_SLO_DEFAULT_WINDOW_DAYS(const), ReflectSloApprovalRow(type), ReflectSloSignals(type), ReflectSloInput(type), ReflectSloIndicator(type), ReflectSloObservation(type), ReflectSloReport(type), ReflectSloStatus(type), ReflectSloUnit(type) |
| [src/core/memagent/reflectionStore.ts](src/core/memagent/reflectionStore.ts) | 363 | S1-A（2026-12-07）：Reflect 运行记录（reflect_runs）持久化。 | buildReflectRunRecord(fn), persistReflectRun(fn), purgeExpiredReflectRuns(fn), filterReflectRuns(fn), reflectionContentHash(fn), filterReflections(fn), REFLECT_RUN_PROMPT_VERSION(const), REFLECT_RUN_PROMPT_VERSION_DERIVED(const), REFLECT_RUN_POLICY_VERSION(const), REFLECT_RUN_RETENTION_DAYS(const), REFLECT_RUN_QUERY_MAX(const), ReflectRunRecord(type), ReflectRunFilter(type), ReflectRunIdentity(type), ReflectRunBuildInput(type), ReflectPersistOutcome(type), ReflectionRecord(type), ReflectionVersionRecord(type), ReflectionEvidenceRecord(type), ReflectionLinkRecord(type), ReflectionBundle(type), ReflectionQueryFilter(type), ReflectionDerivedStore(type), ReflectRunStatus(type), ReflectPersistReason(type), ReflectionKind(type), ReflectionStatus(type), ReflectionLinkRelation(type), ReflectionScope(type) |
| [src/core/memagent/reflectionWriteback.ts](src/core/memagent/reflectionWriteback.ts) | 300 | S2-3（2026-12-08）：Reflect 写回协调器（规格 G04.2 / §11 S2-3）。 | writebackIdemKey(fn), deriveReflectionId(fn), buildWritebackBundle(fn), persistReflection(fn), proposalFromRun(fn), loadDuplicateGuard(fn), issueReflectApproval(fn), REFLECTION_TTL_DAYS(const), PersistReflectionOptions(type), IssueReflectApprovalOptions(type), ReflectWritebackCode(type), ReflectWritebackVerdict(type), ReflectApprovalIssueVerdict(type) |
| [src/core/memagent/regression.ts](src/core/memagent/regression.ts) | 562 | 批次48 A23.3：写入期判重决策的离线回归（用户已定 6 条定义，原方案落地）。 | suggestRecallWeights(fn), collectDedupSamples(fn), countSamples(fn), classify(fn), splitSamples(fn), evaluateRegression(fn), runGrowthRegression(fn), regressionRequestId(fn), computeDedupRollbackPlan(fn), dedupDropExceeded(fn), REGRESSION_WINDOW_DAYS(const), MIN_SAMPLES(const), MIN_NEGATIVES(const), MIN_F1_GAIN(const), MAX_PRECISION_DROP(const), THRESHOLD_MIN(const), THRESHOLD_MAX(const), RECALL_SUGGEST_WINDOW_DAYS(const), RECALL_SUGGEST_MIN_RECALLS(const), RecallSuggestionMetrics(type), RecallSuggestion(type), DedupSample(type), SampleCounts(type), ClassificationMetrics(type), MetricsBundle(type), RegressionOptions(type), RegressionRunOptions(type), DedupRollbackPlan(type), RegressionRunResult(type) |
| [src/core/memagent/rejudge.ts](src/core/memagent/rejudge.ts) | 222 | 存量「按当前规则重判」（批次36-C）：规则收紧后，已落库的行不会自己变干净——本模块把 | scanRowsForRejudge(fn), rejudgeRows(fn), RejudgeDecision(type), RejudgePreview(type), RejudgeReport(type), RejudgeCtx(type) |
| [src/core/memagent/savedPct.ts](src/core/memagent/savedPct.ts) | 21 | Token 节省率显示口径：先保留两位小数，四舍五入后若变成 100% 但真实值仍小于 100%， | computeSavedPct(fn), formatSavedPct(fn) |
| [src/core/memagent/sessionCollector.ts](src/core/memagent/sessionCollector.ts) | 1000 | 自有 Agent 会话自动采集器（§5.1 双链路补偿 · P0 自有形态，可调周期对账，预设 5min） | buildSessionKey(fn), scanSessionLogs(fn), createReconciler(fn), applyScanToStore(fn), FileCursor(type), CollectorCursor(type), CollectedItem(type), ScanResult(type), ScanOptions(type), ReconcileOptions(type), Reconciler(type), CollectorBridgeOpts(type), ApplyScanResult(type) |
| [src/core/memagent/sessionHandoff.ts](src/core/memagent/sessionHandoff.ts) | 762 | 交接包（跨 Agent 会话共享 Phase 2） | buildProjectBackground(fn), buildHandoffPack(fn), HANDOFF_DEFAULT_BUDGET(const), HANDOFF_MAX_BUDGET(const), HANDOFF_BACKGROUND_MAX_ITEMS(const), HANDOFF_BACKGROUND_MAX_TOKENS(const), HandoffBackgroundItem(type), HandoffSessionRef(type), HandoffDecision(type), HandoffAction(type), HandoffKeyFile(type), HandoffEvidence(type), HandoffOmitted(type), HandoffWarning(type), HandoffPack(type), HandoffArgs(type), HandoffOptions(type) |
| [src/core/memagent/sessionParsers.ts](src/core/memagent/sessionParsers.ts) | 611 | 会话日志解析器（批次159 QUAL-07：从 sessionCollector.ts 抽出，仍由 sessionCollector.ts 原样 re-export） | stripPluginInjection(fn), isPluginInjected(fn), parseClaudeJsonl(fn), parseCodexJsonl(fn), parseScnetJsonl(fn), readHermesSessions(fn), findHermesCnDb(fn), readZcodeSessions(fn), parseWorkbuddyMd(fn), parseWorkbuddyJsonl(fn), parseDshProjcache(fn), parseWebchatMd(fn), ParsedMessage(type), ZcodeSession(type), LineParser(type), BlockParser(type) |
| [src/core/memagent/sessionSniff.ts](src/core/memagent/sessionSniff.ts) | 94 | 会话库「结构嗅探」（2026-12-13）：只凭结构识别目录里有没有会话记录，不看品牌。 | looksLikeJsonlTurns(fn), looksLikeMarkdownTurns(fn), sniffSessionStore(fn), genericSessionDirs(fn), genericSessionSourceName(fn) |
| [src/core/memagent/sessionSources.ts](src/core/memagent/sessionSources.ts) | 471 | 内置采集源目录探测与 Agent 会话归口（批次160 QUAL-07 第二批：从 sessionCollector.ts 抽出， | normalizeAgentName(fn), unsupportedAgentSessionSources(fn), agentSessionInventory(fn), buildAgentCoverage(fn), defaultAgentSources(fn), webchatSiteOf(fn), agentFor(fn), webchatExportSource(fn), SessionLogSource(type), DefaultSourcesOpts(type), UnsupportedSessionSource(type), AgentSessionBinding(type), AgentSessionBindingState(type) |
| [src/core/memagent/sessionStore.ts](src/core/memagent/sessionStore.ts) | 1144 | SessionStore（跨 Agent 会话共享 Phase 1）：与 memories/audit 同库的 sessions + session_turns。 | sessionStatusOf(fn), SessionStore(class), SessionListOptions(type), SessionStoreOptions(type), SessionDb(type) |
| [src/core/memagent/sessionStoreRows.ts](src/core/memagent/sessionStoreRows.ts) | 157 | SessionStore 的行类型与行→领域对象映射（批次159 QUAL-07：从 sessionStore.ts 抽出，纯函数无副作用） | finiteNumber(fn), clampInt(fn), escapeLike(fn), rowToSession(fn), rowToTurn(fn), rowToHandoffOffer(fn), FALLBACK_TITLE(const), SessionRow(type), TurnRow(type), HandoffOfferRow(type) |
| [src/core/memagent/sessionStoreSchema.ts](src/core/memagent/sessionStoreSchema.ts) | 118 | SessionStore 的表结构与就地迁移（批次160 QUAL-07 第二批：从 sessionStore.ts 构造函数抽出） | ensureSessionSchema(fn), SESSION_SCHEMA_SQL(const), SessionSchemaDb(type) |
| [src/core/memagent/sessionSummary.ts](src/core/memagent/sessionSummary.ts) | 413 | 会话摘要（跨 Agent 会话共享 Phase 2） | buildHeuristicSummary(fn), renderSummaryText(fn), parseStoredSummary(fn), summarizeSession(fn), summaryExcerpt(fn), summarizeStaleSessions(fn), SessionSummaryAuditEvent(type), SessionSummaryResult(type), SessionSummaryOptions(type) |
| [src/core/memagent/sessionTransfer.ts](src/core/memagent/sessionTransfer.ts) | 347 | 跨设备会话包（P2）：只导出摘要 + 脱敏 L1 轮次，不导出 L0 密文。 | exportSessionPack(fn), importSessionPack(fn), SESSION_TRANSFER_LIMITS(const), TransferTurn(type), TransferSession(type), SessionTransferPlain(type), SessionExportResult(type), SessionImportResult(type) |
| [src/core/memagent/sessionTypes.ts](src/core/memagent/sessionTypes.ts) | 495 | 会话层类型（跨 Agent 会话共享 Phase 1） | isSessionVisibility(fn), isSessionStatus(fn), isSessionSummarySource(fn), normalizeSessionTitle(fn), resolveDefaultSessionVisibility(fn), validateSessionSummary(fn), SESSION_SUMMARY_SCHEMA_VERSION(const), SESSION_VISIBILITIES(const), SESSION_STATUSES(const), SESSION_SUMMARY_SOURCES(const), SESSION_TURN_MAX_CHARS(const), SESSION_TITLE_MAX_CHARS(const), SESSION_RETENTION_DEFAULTS(const), SessionTurnInput(type), SessionRecord(type), SessionTurn(type), SessionListFilter(type), SessionSharePatch(type), SessionListPage(type), HandoffOffer(type), HandoffOfferInput(type), SessionRef(type), SessionLegacyBackfillResult(type), SessionTurnLinkResult(type), SessionAppendResult(type), SessionHealth(type), SessionSourceHealth(type), SessionSourceScanStat(type), SessionForgetResult(type), SessionRetentionResult(type), SessionAgentCoverage(type), SessionSummaryDecision(type), SessionSummaryAction(type), SessionSummaryKeyFile(type), SessionSummary(type), SessionVisibility(type), SessionStatus(type), SessionRole(type), SessionSummarySource(type), SessionAgentState(type), SessionSummaryValidation(type) |
| [src/core/memagent/share/config.ts](src/core/memagent/share/config.ts) | 159 | share-config.json 的读写与校验。 | shareConfigPath(fn), defaultShareConfig(fn), normalizeShareConfig(fn), validateShareConfig(fn), loadShareConfig(fn), saveShareConfig(fn), LoadedShareConfig(type) |
| [src/core/memagent/share/derive.ts](src/core/memagent/share/derive.ts) | 221 | 派生层：把内核数据整理成 13 类投影的输入。 | stabilityOf(fn), deriveFacts(fn), deriveKb(fn), deriveTools(fn), deriveProjects(fn), derivePrefs(fn), deriveEpisodes(fn), findConflicts(fn) |
| [src/core/memagent/share/guard.ts](src/core/memagent/share/guard.ts) | 275 | 三道闸：脱敏（复用内核 sanitizeL1）→ 密钥/私钥/令牌 → 用户绝对路径 → 提示注入。 | normalizeForScan(fn), scanSecrets(fn), scanPersonalPaths(fn), scanInjection(fn), guardItem(fn), guardFile(fn), redactItem(fn), GuardOk(type), GuardBlocked(type), InjectionScan(type), GuardFileResult(type), RedactResult(type), GuardResult(type) |
| [src/core/memagent/share/import.ts](src/core/memagent/share/import.ts) | 336 | 迁移包：校验 → 预演 → 回流。默认 dry_run；即使传 false 也要求显式 resolve。 | verifyBundle(fn), planImport(fn), applyImport(fn), createMigrationBundle(fn), BUNDLE_SCHEMA(const), BundleRecord(type), BundleManifest(type), ImportPlan(type), BundleVerifyResult(type) |
| [src/core/memagent/share/index.ts](src/core/memagent/share/index.ts) | 629 | 共享投影门面：status / export / read / write / import。 | getShareStatus(fn), exportShare(fn), readShare(fn), writeShare(fn), importShare(fn), ShareWriteInput(type), ShareDeps(type) |
| [src/core/memagent/share/mcp.ts](src/core/memagent/share/mcp.ts) | 100 | MCP 五个共享工具的共用实现：HTTP 8204 与 stdio 8202 同参同回执。 | buildShareDeps(fn), dispatchShareTool(fn), ShareToolDeps(type) |
| [src/core/memagent/share/policy.ts](src/core/memagent/share/policy.ts) | 74 | 准入判定：决定「这一条能不能进投影」。 | decideMemory(fn), decideSession(fn), decidePersonal(fn), shouldInclude(fn), MemoryPolicyCtx(type) |
| [src/core/memagent/share/prelude.ts](src/core/memagent/share/prelude.ts) | 77 | 通道④（二期 S7）：召回前注入共享摘要。 | renderSharePrelude(fn), readSharePrelude(fn), SHARE_PRELUDE_MAX_CHARS(const), SharePreludeInput(type), SharePreludeReadOptions(type) |
| [src/core/memagent/share/render.ts](src/core/memagent/share/render.ts) | 195 | 13 类目标文件的渲染。全部确定性：排序固定、无时间随机、同输入同字节。 | oneLine(fn), safeProjectFile(fn), renderFactMd(fn), renderUserMd(fn), renderProjectsMd(fn), renderKbMd(fn), renderToolsMd(fn), renderBootstrapMd(fn), renderEpisodicMd(fn), renderStructured(fn), renderRewriteBriefs(fn), renderExpiredMd(fn), renderExcludedMd(fn), RenderInput(type) |
| [src/core/memagent/share/rules.ts](src/core/memagent/share/rules.ts) | 176 | AGENTS.md 托管规则块：标记区整段替换、幂等、可 undo。 | buildRuleBlock(fn), blockHash(fn), planApply(fn), applyRuleBlock(fn), undoRuleBlock(fn), detectRuleDrift(fn), RuleBlockInput(type), RuleApplyResult(type) |
| [src/core/memagent/share/state.ts](src/core/memagent/share/state.ts) | 89 | share-state.json 读写。状态可丢：丢了由 manifest + 现有文件重建； | shareStatePath(fn), emptyShareState(fn), loadShareState(fn), saveShareState(fn) |
| [src/core/memagent/share/store.ts](src/core/memagent/share/store.ts) | 285 | 投影落盘与提交点。写顺序固定： | shareRoot(fn), sha256(fn), assertSafeRel(fn), ensureDirs(fn), writeShareFile(fn), readShareFile(fn), renderManifestYaml(fn), commitManifest(fn), readManifest(fn), snapshotRev(fn), pruneArchive(fn), detectDrift(fn), appendJournal(fn), pruneGenerated(fn), listReadableFiles(fn), relOf(fn), MANIFEST_FILE(const), MANIFEST_YAML_FILE(const), JOURNAL_FILE(const), DriftReport(type) |
| [src/core/memagent/share/types.ts](src/core/memagent/share/types.ts) | 353 | 跨 Agent 共享投影（agent-memory-share）的契约类型。 | SHARE_SCHEMA(const), SHARE_ERROR_CODES(const), SHARE_LIMITS(const), DEFAULT_SHARE_CONFIG(const), ShareRetentionConfig(type), ShareLimitsConfig(type), ShareRuleTarget(type), ShareRulesConfig(type), ShareImportConfig(type), ShareConfig(type), ShareFileState(type), ShareRuleState(type), ShareState(type), ShareFileReceipt(type), ShareManifest(type), ShareStatus(type), ShareExportResult(type), ShareReadResult(type), ShareWriteArgs(type), ShareWriteResult(type), ShareImportResult(type), ShareSessionLike(type), SharePersonalLike(type), FactEntry(type), KbEntry(type), ProjectEntry(type), PrefEntry(type), ToolEntry(type), EpisodeEntry(type), EpisodeDay(type), ConflictPair(type), ShareSessionSource(type), SharePersonalSource(type), ShareJournalEvent(type), ShareSensitivity(type), ShareTarget(type), ShareExcludeReason(type), ShareDecision(type), ShareErrorCode(type), ShareWriteMode(type), ShareGateState(type), ShareWriteScope(type), ShareWriteAction(type), ShareResolve(type) |
| [src/core/memagent/sleepCycle.ts](src/core/memagent/sleepCycle.ts) | 552 | 睡眠闭环（ECHO-LOOP v2 · E5，specs/tasks/ECHO-LOOP-V2.md §7.1/§7.3）： | lexicalOverlap(fn), detectResurrectionCandidates(fn), decideResurrection(fn), runSleepCycle(fn), SLEEP_RECEIPT_WINDOW_MS(const), SLEEP_MAX_GAPS_PER_RUN(const), RESURRECT_MIN_SIM(const), RESURRECT_MIN_OVERLAP(const), RESURRECT_MAX_PER_RUN(const), RESURRECT_OBSERVE_MS(const), RESURRECT_FLAP_WINDOW_MS(const), RESURRECT_FLAP_COUNT(const), RESURRECT_REARCHIVE_COOLDOWN_MS(const), CONFLICT_CANDIDATE_MAX(const), CONFLICT_CANDIDATE_DEDUP_MS(const), SleepCycleInput(type), SleepCycleReport(type), ResurrectionCandidate(type), ResurrectionDecision(type) |
| [src/core/memagent/sqliteStorage.ts](src/core/memagent/sqliteStorage.ts) | 973 | SqliteStorage（§5.3）：桌面/CLI 本地库 = P0 主源（需求规格书 §2 端壳注入、§5.3 存储端点表）。 | SqliteStorage(class), SqliteAuditStats(type), DenseIndexHook(type), SqliteStorageOptions(type) |
| [src/core/memagent/storage.ts](src/core/memagent/storage.ts) | 468 | StorageBackend 接口实现（§5.3）：InMemoryStorage 用于测试/演示； | InMemoryReflectApprovalStore(class), InMemoryStorage(class) |
| [src/core/memagent/sync.ts](src/core/memagent/sync.ts) | 454 | REQ-008 云同步（同步机制详细设计 §1–§8）：sha256 幂等 + 向量时钟 LWW + SyncHub 中枢 + 三端引擎 | sha256hex(fn), vcCompare(fn), vcTick(fn), stampForSync(fn), syncUp(fn), syncDown(fn), reconcile(fn), filterSyncAudits(fn), SyncHub(class), SyncConflict(type), ResolveResult(type), SyncAudit(type), SyncUpReport(type), SyncHubLike(type), VClock(type), ResolveWinner(type), PushOutcome(type), AnySyncHub(type) |
| [src/core/memagent/takeoverCommand.ts](src/core/memagent/takeoverCommand.ts) | 125 | 跨 Agent 接手口令 V1.1.1：系统生成接手串 + 正则解析 + fail-closed 校验。 | takeoverFingerprint(fn), buildTakeoverCommand(fn), parseTakeoverCommand(fn), TAKEOVER_FINGERPRINT_LEN(const), TAKEOVER_TRIGGER(const), TakeoverCommand(type), TakeoverParseResult(type), TakeoverParseCode(type) |
| [src/core/memagent/tenantNormalize.ts](src/core/memagent/tenantNormalize.ts) | 182 | 批次45-A2 存量账本租户归一：把历史行的 team_id/enterprise_id 重盖成 tenant.json 规范值（user_id 保留原值）。 | scanRowsForTenantNormalize(fn), normalizeTenantFields(fn), TenantNormalizeTarget(type), TenantNormalizeDecision(type), TenantNormalizePreview(type), TenantNormalizeReport(type), TenantNormalizeCtx(type) |
| [src/core/memagent/timeIndex.ts](src/core/memagent/timeIndex.ts) | 127 | S5-H11（2026-12-08）：时间索引 —— 记忆有效期与「按时间点检索」的纯函数。 | parseTimeFilterMode(fn), parseQueryTimestampValue(fn), memoryValidity(fn), isValidAt(fn), filterAsOf(fn), timeCounterparts(fn), TimeFilterInfo(type), TimeCounterpart(type), TimeFilterMode(type) |
| [src/core/memagent/tokenStore.ts](src/core/memagent/tokenStore.ts) | 307 | 令牌代理（D6-4，方案 A1 / 子方案 §3.2）：文件化令牌库 mcp-tokens.json（0600） | resolveAccountFor(fn), InMemoryTokenStore(class), FileTokenStore(class), TokenRecord(type), MintTokenInput(type), MintedToken(type), TokenStorePort(type) |
| [src/core/memagent/traeAutoPlan.ts](src/core/memagent/traeAutoPlan.ts) | 37 | Trae 自动采集的触发判据（纯函数，便于单测与变异验证）。 | planTraeAutoRun(fn), TraeAutoState(type), TraeAutoDecision(type) |
| [src/core/memagent/traeImport.ts](src/core/memagent/traeImport.ts) | 244 | Trae 会话采集编排（密钥扫描 → 解密 → 读会话 → 转采集轮次）。 | scanTraeKey(fn), buildTraeTurns(fn), importTraeSessions(fn), TraeKeyScanResult(type), ScanKeyDeps(type), TraeImportAccount(type), TraeImportDeps(type), TraeImportResult(type) |
| [src/core/memagent/traeSessions.ts](src/core/memagent/traeSessions.ts) | 216 | Trae CN 会话读取（解密后的明文 SQLite → ParsedMessage[]）。 | readTraeSessions(fn), TraeSession(type) |
| [src/core/memagent/traeSqlcipher.ts](src/core/memagent/traeSqlcipher.ts) | 168 | Trae CN 会话库读取器（SQLCipher 4 页面级解密）。 | parseKeyFile(fn), deriveMacKey(fn), verifyPage1(fn), decryptTraeDatabase(fn), looksLikeSqlite(fn), removeDecrypted(fn), SQLCIPHER4_PAGE_SIZE(const), SQLCIPHER4_RESERVE(const), SQLCIPHER4_IV_SIZE(const), SQLCIPHER4_HMAC_SIZE(const), SQLCIPHER4_KEY_SIZE(const), SQLCIPHER4_SALT_SIZE(const), SQLITE_HEADER(const), TraeKeyFile(type), DecryptResult(type) |
| [src/core/memagent/types.ts](src/core/memagent/types.ts) | 1493 | memagent-core 契约类型（REQ-007 §1/§2/§3/§5/§6 直译，19.10/19.11） | isCategory(fn), CATEGORIES(const), Account(type), RefinedLayers(type), RecallReq(type), Hit(type), Budget(type), RecallBackgroundItem(type), RecallBackground(type), RecallSavings(type), RecallSecondaryHint(type), RecallDispatchInfo(type), RecallResult(type), MemReq(type), WriteResult(type), LayerDecision(type), GcReq(type), GcReport(type), GcFullReq(type), GcFullReport(type), ConflictPair(type), ConflictResolveReq(type), ConflictResolveResult(type), Pref(type), DiscoverReq(type), DiscoveredAgent(type), DiscoverResult(type), SyncReq(type), SyncReport(type), BrowseReq(type), BrowseRow(type), BrowseResult(type), L0Port(type), L0AccessRequest(type), L0AccessRequestResult(type), L0GrantReq(type), L0GrantView(type), L0GrantResult(type), L0RequestView(type), L0UnlockReq(type), L0UnlockResult(type), L0HeartbeatResult(type), L0VaultStatus(type), L0MigrationReport(type), L0MigrationResult(type), L0AdminPort(type), LogReq(type), LogItem(type), LogPage(type), AuditRef(type), AuditRecord(type), Memory(type), MemOpPatch(type), MemOpResult(type), FeedbackResult(type), ModelInfo(type), LlmCallCtx(type), LlmResp(type), LlmCallResponse(type), LlmProvider(type), Filter(type), Scored(type), VectorBackend(type), DenseVectorCache(type), EmbeddingProvider(type), RerankProvider(type), RerankConfig(type), SparseVector(type), HybridEmbedding(type), HybridRecallOptions(type), HybridRankConfig(type), ProjectRecord(type), CreateProjectInput(type), ListProjectsFilter(type), AuditQueryFilter(type), StorageBackend(type), MemAgentOptions(type), MemAgent(type), MemAgentSeedHooks(type), Form(type), Layer(type), DecayClass(type), Category(type), RecallMode(type), Scene(type), ErrorCode(type), ConflictVerdict(type), DiscoverSignal(type), L0GrantStatus(type), AuditAction(type), MemOp(type), FeedbackKind(type), MemoryLeanMode(type), ProjectKind(type) |
| [src/core/memagent/ulid.ts](src/core/memagent/ulid.ts) | 47 | 简易 ULID：48bit 时间戳 + 80bit 随机（crypto 级），同毫秒内单调递增（契约 §3.1） | ulid(fn) |
| [src/core/memagent/vector.ts](src/core/memagent/vector.ts) | 140 | VectorBackend（§5.2）当前唯一生产实现：JsVectorBackend（hash bag-of-words + cosine）。 | tokenize(fn), isIdentifierToken(fn), embedSync(fn), cosine(fn), createEmbeddingProvider(fn), DEFAULT_VECTOR_DIM(const), DEFAULT_RERANK_CONFIG(const), HashEmbeddingProvider(class), JsVectorBackend(class) |
| [src/core/memagent/webchatAudit.ts](src/core/memagent/webchatAudit.ts) | 320 | — | normalizeText(fn), parseExportMarkdown(fn), auditExport(fn), summarizeAudit(fn), auditCoverage(fn), AuditMessage(type), AuditOneResult(type), AuditSummary(type), CoverageAudit(type), ExportedSession(type) |
| [src/core/memagent/webchatAuditStore.ts](src/core/memagent/webchatAuditStore.ts) | 163 | 网页对话导出的完整性审计：把「原对话」与「导出文档」放在一起比，回答 | resolveAuditDir(fn), writeAuditSnapshot(fn), readAuditSnapshots(fn), runAudit(fn), formatAuditReport(fn), WebchatAuditSnapshot(type), WebchatAuditFile(type) |
| [src/core/memagent/webchatPurge.ts](src/core/memagent/webchatPurge.ts) | 170 | 按来源清理「网页导出的旧条目」（2026-11-17 用户明确）。 | isWebchatExportAgent(fn), webchatSiteFromAgent(fn), selectWebchatExportMemories(fn), purgeWebchatExports(fn), WEBCHAT_AGENT_PREFIX(const), WebchatPurgePreview(type), WebchatPurgeReport(type), WebchatPurgeCtx(type) |
| [src/core/memagent/webchatRepair.ts](src/core/memagent/webchatRepair.ts) | 201 | 网页对话导出的「真实性核对 + 修复建议」纯逻辑层（2026-12-26 用户要求）。 | conflictLedgerFile(fn), readExportConflicts(fn), appendExportConflict(fn), resolveExportConflict(fn), snapshotMissingTime(fn), deriveRepairSignals(fn), deriveRepairAdvice(fn), deriveRepairChecks(fn), ExportConflict(type), WebchatRepairSignals(type), RepairAdvice(type), RepairCheckRow(type), ConflictDecision(type), RepairKind(type), RepairAction(type) |
| [src/core/memagent/webhook.ts](src/core/memagent/webhook.ts) | 301 | Webhook 接收端（§19.3 主通道 / §5.4 SHA-256 幂等保真） | createWebhook(fn), HashIndex(class), IngestEvent(type), IngestResult(type), HashIndexSnapshotStore(type), WebhookOptions(type), WebhookServer(type) |

## src/desktop

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/desktop/hostBridge.ts](src/desktop/hostBridge.ts) | 623 | 宿主桥（iframe 场景）：把 preload 能力透传给概览页 iframe 内的子页面。 | hostLog(fn), handleBridgeMessage(fn), isEmbedded(fn), installHostBridge(fn), hostCall(fn), hostCapability(fn), HOST_ACCEPTED_ERROR_PREFIX(const), HostLogOptions(type), HostMethod(type) |
| [src/desktop/hostScan.ts](src/desktop/hostScan.ts) | 376 | 宿主真扫（discover 真实化）· 纯类型 + 纯匹配层（零 node 依赖，可安全打进浏览器包）。 | matchAgentsFromProcesses(fn), matchAgentsFromMcp(fn), matchAgentsFromConfigFiles(fn), mergeHostAgents(fn), AGENT_FINGERPRINTS(const), AgentFingerprint(type), HostAgentFound(type), HostScanResult(type), HostScanApi(type) |
| [src/desktop/ipcStorage.ts](src/desktop/ipcStorage.ts) | 216 | 桌面端存储桥接（Electron 渲染进程侧）：把内核 StorageBackend 接口经 preload 暴露的 | StorageReadCache(class), IpcStorageBackend(class), StorageIpc(type) |

## src/electron

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/electron/actionLog.ts](src/electron/actionLog.ts) | 190 | 主进程动作日志（批次7）：把 shared/actionLog 的条目追加到 <数据根>/actions.log。 | initActionLog(fn), actionLogPath(fn), actionLog(fn), actionLogError(fn), tailActionLog(fn), resetActionLog(fn), ActionLogInitOptions(type) |
| [src/electron/agentBridge.ts](src/electron/agentBridge.ts) | 192 | ── Agent 入口装配：MCP（8202/8204）+ Webhook（8203）（批次165 QUAL-07 第六批从 main.ts 抽出）── | startAgentBridges(fn), AgentBridgeDeps(type) |
| [src/electron/agentDetect.ts](src/electron/agentDetect.ts) | 815 | 本机 Agent 检测 · 后续扩展（2026-10-24）· 主进程 node 层（仅 Electron 使用） | firstExistingFile(fn), uninstallKeywords(fn), uninstallHit(fn), matchUninstallRows(fn), looksLikeAgentName(fn), installDirOfUninstallRow(fn), genericAgentsFromUninstall(fn), parseUninstallOutput(fn), parseRegQueryOutput(fn), matchNamesToAgents(fn), installRoots(fn), dirHasExecutable(fn), mergeInstallEvidence(fn), detectLocalAgents(fn), detectCliAgents(fn), hostAgentConfig(fn), UNINSTALL_KEYS(const), GENERIC_AGENT_HINTS(const), NON_AGENT_NAME_DENY(const), LocalAgentFound(type), AgentConfigSuggestion(type) |
| [src/electron/agentProbe.ts](src/electron/agentProbe.ts) | 302 | 主进程 Agent 健康定时拨测 + 真实熔断状态机 + 慢计算缓存（原子任务 B）。 | nextCircuitState(fn), classifyWriteRows(fn), checksumFailOf(fn), getMonitorStats(fn), createProbeScheduler(fn), initAgentProbe(fn), resetAgentProbeState(fn), MonitorStats(type), CircuitState(type) |
| [src/electron/appSecretStore.ts](src/electron/appSecretStore.ts) | 73 | 宿主层 · 应用级密钥（app secret）加密存储。 | saveAppSecret(fn), loadAppSecret(fn), openAppSecret(fn), AppSecretEnvelope(type) |
| [src/electron/appShell.ts](src/electron/appShell.ts) | 133 | 壳层常驻设置（阶段 A）：托盘常驻 + 开机自启的**纯逻辑**与持久化。 | appShellPath(fn), normalizeShellSettings(fn), readShellSettings(fn), writeShellSettings(fn), resolveCloseAction(fn), isHiddenLaunch(fn), loginItemArgs(fn), parseShellPatch(fn), applyShellConstraints(fn), APP_SHELL_FILE(const), HIDDEN_LAUNCH_ARG(const), DEFAULT_SHELL_SETTINGS(const), ShellSettings(type), CloseAction(type), ShellPatch(type) |
| [src/electron/auditArchiveBackup.ts](src/electron/auditArchiveBackup.ts) | 19 | 职责：审计归档备份清单。归档跟 ledgerDir 走，只复制普通文件，不递归/不跟随符号链接。 | listAuditArchiveSources(fn), AuditArchiveSource(type) |
| [src/electron/auditTick.ts](src/electron/auditTick.ts) | 44 | 审计事件广播的纯函数真源（E6 收尾）：主进程包装 storage.appendAudit 后， | buildAuditTickPayload(fn), broadcastAuditTick(fn), AUDIT_TICK_ACTIONS(const), AuditTickPayload(type) |
| [src/electron/backupFiles.ts](src/electron/backupFiles.ts) | 166 | 批次37-D：双库备份的文件配方（纯函数，主进程与单测共用同一真源）。 | groupOfKind(fn), backupTargetDir(fn), backupTargetDirs(fn), planBackupFiles(fn), kindOfBackupName(fn), tsOfBackupName(fn), isRecipeBackupName(fn), selectBackupsToDelete(fn), sortBackupsNewestFirst(fn), BACKUP_PREFIX(const), BACKUP_EXT(const), BACKUP_KINDS(const), BACKUP_GROUP(const), BackupSourceFile(type), BackupDirConfig(type), ExtraBackupSource(type), BackupKind(type), BackupGroup(type) |
| [src/electron/backupService.ts](src/electron/backupService.ts) | 337 | 备份域服务（批次159 QUAL-07：从 main.ts 抽出的「备份 / 数据根迁移 / 备份调度」域） | initBackupService(fn), resetBackupServiceForTests(fn), defaultBackupConfig(fn), scheduleRelaunch(fn), applyDataRootMigration(fn), importLegacyDbDir(fn), loadBackupConfig(fn), saveBackupConfig(fn), backupPaths(fn), auditArchiveBackupSources(fn), rotateBackups(fn), runBackupOnce(fn), storageSize(fn), listBackups(fn), ensureBackupScheduler(fn), BackupServiceDeps(type), BackupConfig(type), BackupFileReceipt(type) |
| [src/electron/bootState.ts](src/electron/bootState.ts) | 34 | 启动状态机（P2-01 修复，2026-12-18）：bootstrap 只能成功执行一次；失败后必须显式报错， | shouldRunBootstrap(fn), onReentry(fn), nextPhase(fn), BootPhase(type) |
| [src/electron/browserLaunch.ts](src/electron/browserLaunch.ts) | 198 | 浏览器扩展页启动解析（纯函数，便于单测）。 | browserInternalUrl(fn), extensionPageActivation(fn), buildExtensionPageActivationScript(fn), browserExecutableCandidates(fn), resolveBrowserExecutable(fn), BrowserLaunchOptions(type), ExtensionPageActivation(type), ActivationScriptOptions(type), SupportedBrowser(type) |
| [src/electron/chatExportsLocations.ts](src/electron/chatExportsLocations.ts) | 149 | 网页对话导出目录的「探测」：算出浏览器插件**实际会写到哪里**（纯函数，便于单测）。 | browserUserDataDirs(fn), browserPreferenceFiles(fn), downloadDirFromPreferences(fn), samePath(fn), detectDownloadDirs(fn), detectChatExportsDirs(fn), siteExportStats(fn), ChatExportsLocationOptions(type), SiteExportStat(type), SiteExportStatsOptions(type) |
| [src/electron/clientProcess.ts](src/electron/clientProcess.ts) | 138 | 客户端软件运行态探测（T6）：按真实进程可执行文件名判断客户端是否在运行。 | normalizeProcessName(fn), matchRunningClients(fn), parseTasklistCsv(fn), listProcessNames(fn), probeRunningClients(fn), resetProcessCache(fn), CLIENT_PROCESS_NAMES(const) |
| [src/electron/collectorService.ts](src/electron/collectorService.ts) | 702 | ── 会话采集服务（批次165 QUAL-07 第六批从 main.ts 抽出）───────────────────────── | validateDownloadSubdir(fn), createCollectorService(fn), COLLECTOR_INTERVAL_MS(const), COLLECTOR_MAX_PER_ROUND(const), COLLECTOR_FIRST_SCAN_DELAY_MS(const), COLLECTOR_BACKOFF_CAP_MS(const), COLLECTOR_MAX_CONSECUTIVE_FAILS(const), DOWNLOAD_SUBDIR_RE(const), CHAT_EXPORTS_DEFAULT_DIR(const), SESSION_BACKFILL_MAX_TURNS(const), SESSION_BACKFILL_MAX_ROUNDS(const), SessionBackfillState(type), CollectorServiceDeps(type), CollectorService(type) |
| [src/electron/dataRoot.ts](src/electron/dataRoot.ts) | 647 | 数据根目录（批次6）：记忆库、采集游标、日志、MCP 令牌、备份配置等全部持久数据 | defaultDataRoot(fn), dataRootPointerPath(fn), readDataRootPointer(fn), writeDataRootPointer(fn), clearDataRootMigrateFrom(fn), isLegacyLibraryDir(fn), migrateLegacyLibraryDir(fn), resolveLibraryPaths(fn), isSetupComplete(fn), wizardRequired(fn), hasLibraryDirs(fn), libraryFileState(fn), validateDataRootPath(fn), samePath(fn), ensureDirWritable(fn), hasAnyData(fn), summarizeDataDir(fn), detectDataRoots(fn), migrateDataRoot(fn), adoptLibraryDirIntoPlace(fn), DATA_ROOT_DIR_NAME(const), DATA_ROOT_POINTER_NAME(const), DATA_ROOT_POINTER_VERSION(const), DEFAULT_DATA_ROOT_DRIVE(const), LEDGER_FILE_NAME(const), L0_FILE_NAME(const), L0_KEYRING_FILE_NAME(const), DATA_ROOT_MIGRATE_FILES(const), DATA_ROOT_MIGRATE_DIRS(const), DataRootPointer(type), DataRootSummary(type), DataRootMigration(type), LibraryPaths(type), LegacyLibraryMigrateReport(type), DataRootPointerRead(type) |
| [src/electron/dataUseGate.ts](src/electron/dataUseGate.ts) | 39 | T1 数据使用门禁（管理员与成员权限设计 §2）：会话有效即放行，管理员额外打审计标。 | checkDataUse(fn), DataUseGateDeps(type), DataUseGateResult(type) |
| [src/electron/denseMemIndex.ts](src/electron/denseMemIndex.ts) | 174 | P3（2026-12-05）：dense 向量「按记忆 id 索引」的进程内矩阵——把召回粗排从 | ensureDenseMemTable(fn), createDenseMemIndex(fn), DenseMemIndex(type) |
| [src/electron/denseVectorStore.ts](src/electron/denseVectorStore.ts) | 198 | 2026-12-05：dense 向量持久缓存（召回提速的唯一结构性手段）。 | buildVectorFingerprint(fn), createDenseVectorStore(fn), DEFAULT_VECTOR_CACHE_MAX_ROWS(const), DEFAULT_VECTOR_FINGERPRINT(const), DenseVectorStore(type), VectorFingerprintParts(type) |
| [src/electron/denseWarmup.ts](src/electron/denseWarmup.ts) | 228 | P2（2026-12-05）：dense 持久向量「全量预热」——把库里每条可召回正文的 bge-m3 向量提前铺进 | runDenseWarmup(fn), DenseWarmupPageRow(type), DenseWarmupOptions(type), DenseWarmupProgress(type), DenseWarmupReport(type) |
| [src/electron/dshProfile.ts](src/electron/dshProfile.ts) | 581 | DSH（DeepSeek Harness）profile 接入 · node 层（2026-11-27 批次 B，仅 Electron 主进程使用）。 | resolveDshProfile(fn), planDshPatch(fn), planDshPackage(fn), installRecallCard(fn), resolveRecallCardSource(fn), wireDshProfile(fn), probeDshProfile(fn), DSH_PROFILE_DEFAULT(const), DSH_MCP_ROW_ID(const), DSH_MCP_SERVER_NAME(const), DSH_MCP_PLUGIN_NAME(const), DSH_RECALL_CARD_PKG(const), DSH_PLUGIN_VENDOR_REL(const), DSH_RECALL_CARD_DEP(const), DSH_PLUGIN_SOURCE_RELATIVE(const), DSH_CLIENT_HEADER(const), DSH_CLIENT_ID(const), DshProfileLocation(type), DshPatchPlan(type), DshPackagePlan(type), DshPluginInstall(type), DshWireOptions(type), DshWireResult(type), DshProfileProbe(type) |
| [src/electron/feishuClient.ts](src/electron/feishuClient.ts) | 342 | P5 宿主层 · 飞书 HTTP 传输 + 空间节点采集（KB-MOUNT v1 §6.3 / §6.5）。 | createFeishuHttp(fn), listFeishuSpaces(fn), collectFeishuSpace(fn), feishuCallOnce(fn), FeishuSpaceRef(type), FeishuCollectStats(type), FeishuCollectResult(type) |
| [src/electron/feishuOAuth.ts](src/electron/feishuOAuth.ts) | 264 | P5 宿主层 · 飞书 user OAuth（KB-MOUNT v1 §6.2）。 | makeState(fn), buildFeishuAuthorizeUrl(fn), verifyFeishuCallback(fn), parseFeishuTokenResponse(fn), exchangeFeishuCode(fn), refreshFeishuToken(fn), startFeishuLoopback(fn), FEISHU_AUTHORIZE_URL(const), FEISHU_TOKEN_URL(const), FEISHU_OAUTH_TTL_MS(const), FeishuAuthorizeInput(type), FeishuTokenResponse(type), FeishuLoopbackServer(type), FeishuCallbackCheck(type) |
| [src/electron/host-hooks/auto_feedback.mjs](src/electron/host-hooks/auto_feedback.mjs) | 460 | Stop 钩子：自动反馈采集——每轮回答结束后，检测正文 [n] 引用，提交 implicit=true 正向弱信号。 | — |
| [src/electron/host-hooks/fold_card_check.mjs](src/electron/host-hooks/fold_card_check.mjs) | 575 | Stop 钩子：召回回显合规审计（2026-11-30 根治版） | pickBlockingIssues(fn), blockedRecently(fn), sliceCurrentTurn(fn), isFeedbackTurn(fn), lastUserText(fn), findTextAfterCard(fn), longestCommonSubstringLen(fn), looksDuplicated(fn), classifyCardPlacement(fn), validateEcho(fn), parseHookEvent(fn), invokerDiag(fn), parentImage(fn), IS_MAIN(const) |
| [src/electron/host-hooks/session_handoff.mjs](src/electron/host-hooks/session_handoff.mjs) | 200 | UserPromptSubmit 钩子：仅在新会话首轮把「跨 Agent 交接包」注入上下文（WorkBuddy 已确认 hooks 协议的增强）。 | — |
| [src/electron/host-hooks/session_review.mjs](src/electron/host-hooks/session_review.mjs) | 501 | Stop 钩子：每轮回答收尾前的「复盘 + 沉淀结论」双闸门。 | IS_MAIN(const) |
| [src/electron/host-hooks/session_review_patch.mjs](src/electron/host-hooks/session_review_patch.mjs) | 486 | UserPromptSubmit 补漏钩子：检查上一条 assistant 回答是否含「复盘 + 沉淀结论」， | IS_MAIN(const) |
| [src/electron/hostHookInject.ts](src/electron/hostHookInject.ts) | 487 | 宿主钩子自动注入框架（2026-11-23 · 原子任务 24a） | probeHookHosts(fn), extractTagPath(fn), mergeAllHostHooks(fn), installedHookTags(fn), stageAllHookScripts(fn), injectHooksIntoHost(fn), HOST_HOOK_REGISTRY(const), HostHookSpec(type), HookCapableHost(type), HostProbeDeps(type), MergeResult(type), MergeHostOptions(type), StageResult(type), InjectResult(type), HookEvent(type) |
| [src/electron/hostScan.ts](src/electron/hostScan.ts) | 166 | 宿主真扫 · node IO 层（仅 Electron 主进程使用）： | parseTasklistCsv(fn), parseWmicJson(fn), listProcessNames(fn), detectMcpEntries(fn), detectConfigFiles(fn), scanHost(fn) |
| [src/electron/hybridAssembly.ts](src/electron/hybridAssembly.ts) | 148 | T4（2026-12-04）：hybrid 召回装配层——lazy 构造 bge-m3 int8 ONNX 双路 provider 并注入 MemAgent。 | createHybridRecallOptions(fn), BGE_MODEL_FILES(const), BGE_DIM(const), HybridAssemblyOptions(type) |
| [src/electron/imaCredentials.ts](src/electron/imaCredentials.ts) | 91 | P7 宿主层 · IMA 凭据落盘（KB-MOUNT v1 §13.3 / 台账 P7 第 6 条）。 | saveImaCredential(fn), loadImaEnvelope(fn), openImaCredential(fn), imaCredentialFingerprint(fn), IMA_DEFAULT_AUTH_REF(const), ImaCredentialEnvelope(type) |
| [src/electron/ipc/l0Ipc.ts](src/electron/ipc/l0Ipc.ts) | 983 | L0 密钥环 / 写密钥解锁 / 兜底队列重放 / L0 拆分与重建 / 拦截标记与恢复码 IPC | registerL0Ipc(fn), L0IpcDeps(type) |
| [src/electron/ipc/ledgerResetIpc.ts](src/electron/ipc/ledgerResetIpc.ts) | 174 | ── 批次35：记忆库清空重采 IPC（批次164 QUAL-07 第五批从 main.ts 抽出）────────────── | registerLedgerResetIpc(fn), RECOLLECT_MAX_ROUNDS(const), RECOLLECT_ROUND_GAP_MS(const), LedgerResetIpcDeps(type), LedgerResetIpcHandle(type) |
| [src/electron/ipc/mcpClientsIpc.ts](src/electron/ipc/mcpClientsIpc.ts) | 206 | MCP 客户端接入 IPC（批次160 QUAL-07 第二批：从 main.ts §6c 抽出；main.ts 里 registerMcpClientsIpc(token) 调用点未改） | registerMcpClientsIpc(fn), McpClientsIpcDeps(type) |
| [src/electron/ipc/recallHardIpc.ts](src/electron/ipc/recallHardIpc.ts) | 171 | 硬前置召回 / 阶段 A 壳层开关 / 阶段 B 网页自动采集 IPC（批次160 QUAL-07 第二批：从 main.ts 抽出） | registerRecallHardIpc(fn), RecallHardIpcDeps(type) |
| [src/electron/ipc/refineIpc.ts](src/electron/ipc/refineIpc.ts) | 100 | 补炼队列 IPC（批次160 QUAL-07 第二批：从 main.ts §6f 抽出；main.ts 里的 registerRefineIpc() 调用点未改） | registerRefineIpc(fn), RefineIpcDeps(type) |
| [src/electron/ipc/reflectWiring.ts](src/electron/ipc/reflectWiring.ts) | 162 | ── 反思（Reflect）装配（批次165 QUAL-07 第六批从 main.ts 抽出）──────────────────── | registerReflectWiring(fn), ReflectWiringDeps(type) |
| [src/electron/ipc/sessionIpc.ts](src/electron/ipc/sessionIpc.ts) | 384 | 会话域 IPC（批次165 QUAL-07 第六批从 main.ts 抽出）： | registerSessionIpc(fn), SessionIpcDeps(type) |
| [src/electron/ipc/setupIpc.ts](src/electron/ipc/setupIpc.ts) | 406 | ── §6e 首启向导 IPC（批次37-B；批次161 QUAL-07 第三批从 main.ts 抽出）──────────── | registerSetupIpc(fn), SetupIpcDeps(type) |
| [src/electron/ipc/storageMainIpc.ts](src/electron/ipc/storageMainIpc.ts) | 413 | 桌面端数据面 IPC（storage:* / host:* / tenant:* / owner-bindings:*） | registerStorageIpc(fn), StorageMainIpcDeps(type) |
| [src/electron/ipc/traeIpc.ts](src/electron/ipc/traeIpc.ts) | 275 | ── Trae CN 加密会话库采集（2026-12-10；批次164 QUAL-07 第五批从 main.ts 抽出）──────── | registerTraeIpc(fn), TraeImportOutcome(type), TraeIpcDeps(type), TraeIpcHandle(type) |
| [src/electron/ipc/webchatIpc.ts](src/electron/ipc/webchatIpc.ts) | 802 | ── 网页对话导出（Webchat）域 IPC + 接收端 + 自动采集器（批次165 QUAL-07 第六批从 main.ts 抽出）── | getWebchatAuto(fn), stopWebchatAuto(fn), registerWebchatIpc(fn), WEBCHAT_INGEST_PORT(const), WEBCHAT_INGEST_PORT_PROBE(const), WebchatIpcDeps(type) |
| [src/electron/ipcChannels.ts](src/electron/ipcChannels.ts) | 386 | preload 暴露的 IPC channel 清单（唯一真源）。 | missingChannels(fn), formatBootFailure(fn), handleBootFailure(fn), IPC(const), SHELL_SHORTCUT_CHANNEL(const), PRELOAD_CHANNELS(const), BROADCAST_CHANNELS(const), BootFailureDeps(type), ShellShortcut(type) |
| [src/electron/knowledgeIpc.ts](src/electron/knowledgeIpc.ts) | 964 | 知识库接入页的主进程桥（KB-MOUNT v1 §8 / P1–P3）。 | knowledgeInvoke(fn), KnowledgeIpcDeps(type), KnowledgeOpResult(type), KbVectorSummary(type) |
| [src/electron/knowledgeSyncIpc.ts](src/electron/knowledgeSyncIpc.ts) | 422 | P6 宿主层 · 写回接线（KB-MOUNT v1 §7.3 / §7.6）。 | resetSyncPlanCache(fn), applyMemoryBlock(fn), buildBlockFromItems(fn), syncInvoke(fn), gateMessage(fn), SyncIpcDeps(type), SyncOpResult(type) |
| [src/electron/knowledgeVector.ts](src/electron/knowledgeVector.ts) | 99 | 知识库分块向量：宿主编排层（批次124 B 接线）。 | syncKbVectors(fn), KbDenseProvider(type), KbVectorDeps(type), KbVectorSyncResult(type) |
| [src/electron/l0KeyringStore.ts](src/electron/l0KeyringStore.ts) | 92 | L0 密钥环落盘适配（§4.4.8）：l0-keyring.json 原子写（temp → fsync → rename）， | writeFileAtomic(fn), createL0KeyringStore(fn), createHomeLockStore(fn), cleanupTempFiles(fn) |
| [src/electron/l0LedgerAccess.ts](src/electron/l0LedgerAccess.ts) | 68 | 职责：L0 信封读取/解密前的账本归属校验。渲染层自报的 project/owner 一律不作为授权依据。 | authoritativeL0DecryptRequest(fn), decryptLedgerEnvelope(fn), visibleL0Envelopes(fn) |
| [src/electron/lifecycleIpc.ts](src/electron/lifecycleIpc.ts) | 48 | 生命周期执行器 · 页面入口的受信编排（2026-11-30） | createLifecycleIpcHandler(fn), LifecycleIpcDeps(type) |
| [src/electron/llmAutoProbe.ts](src/electron/llmAutoProbe.ts) | 178 | LLM 精炼引擎自动拨测：后台定期对「启用且可拨测」的引擎跑真实 testEngine， | autoProbeTargets(fn), createLlmAutoProbe(fn), startLlmAutoProbe(fn), AutoProbeResultBrief(type), AutoProbeSummary(type), LlmAutoProbeDeps(type), LlmAutoProbeRunner(type), LlmAutoProbeHandle(type), StartLlmAutoProbeOptions(type) |
| [src/electron/llmBilling.ts](src/electron/llmBilling.ts) | 407 | 批次48 A31-b：厂商余额查询适配器（主进程唯一真源）。 | billingGetJson(fn), loadBillingCredentials(fn), saveBillingCredential(fn), BILLING_CREDS_FILE(const), BILLING_TTL_MS(const), NO_ENDPOINT_VENDORS(const), LOCAL_BILLING_VENDORS(const), deepseekBilling(const), kimiBilling(const), siliconflowBilling(const), openrouterBilling(const), BILLING_ADAPTERS(const), LlmBillingService(class), BillingBalance(type), BillingFetchOutcome(type), BillingAdapter(type), BillingServiceDeps(type), EngineBillingView(type) |
| [src/electron/llmGateway.ts](src/electron/llmGateway.ts) | 907 | 批次32：LLM 精炼网关（主进程唯一真源）——通用 OpenAI 兼容**多引擎**，路由口径「哪个能用、哪个快用哪个」。 | normalizeBaseUrl(fn), defaultLlmConfig(fn), activeBlocks(fn), loadLlmConfig(fn), saveLlmConfig(fn), loadLlmKeys(fn), saveLlmKey(fn), keyExists(fn), buildLayerPrompt(fn), chatEndpoint(fn), normalizeLlmCallOptions(fn), applyProxyAccounting(fn), testEngine(fn), applyProbeResult(fn), loadLlmGateway(fn), llmEngineViews(fn), mergeLlmConfig(fn), LLM_CONFIG_FILE(const), LLM_KEYS_FILE(const), LEGACY_DEEPSEEK_KEY_FILE(const), LLM_BLOCK_TTL_MS(const), REFLECT_EXCLUDED_MODEL_PATTERN(const), LLM_PRESETS(const), LlmGatewayProvider(class), LlmBlockedEngine(type), LlmEngineConfig(type), LlmGatewayConfig(type), LlmPreset(type), LlmCallOptions(type), EngineTestResult(type), LlmGatewayView(type), LlmEnginePatch(type), LlmAddEngine(type), LlmConfigPatch(type), LlmEngineView(type) |
| [src/electron/loginVault.ts](src/electron/loginVault.ts) | 181 | 宿主层 · 登录凭据库（快速登录账号 + 自动登录会话令牌）。 | loginVaultPath(fn), loadLoginVault(fn), saveQuickAccount(fn), listQuickAccounts(fn), openQuickAccountPassword(fn), removeQuickAccount(fn), setAutoLogin(fn), openAutoLogin(fn), clearAutoLogin(fn), clearLoginVault(fn), LOGIN_VAULT_SCHEMA(const), LOGIN_VAULT_FILE(const), VaultAccountRecord(type), VaultAutoLoginRecord(type), LoginVaultFile(type), QuickAccountView(type) |
| [src/electron/loginVaultIpc.ts](src/electron/loginVaultIpc.ts) | 153 | 登录凭据库 IPC 编排（op 白名单）：渲染层只传 op + 参数，明文密码仅在 save 时进入主进程内存， | loginVaultInvoke(fn), LoginVaultDeps(type), LoginVaultOp(type), LoginAttempt(type), VaultReply(type) |
| [src/electron/main.ts](src/electron/main.ts) | 3715 | Electron 主进程入口： | — |
| [src/electron/mcpBridgeScript.ts](src/electron/mcpBridgeScript.ts) | 186 | stdio 桥接脚本（2026-11-18，用户要求「客户端配置改成 stdio launcher 现读令牌，轮换零维护」）。 | ensureMcpBridgeScript(fn), MCP_BRIDGE_SCRIPT(const) |
| [src/electron/mcpClients.ts](src/electron/mcpClients.ts) | 799 | MCP 客户端配置读写 · node 层（批次15，仅 Electron 主进程使用）。 | setAutoMcpSpecs(fn), listAutoMcpSpecs(fn), resolveMcpSpec(fn), resolveAppDataDir(fn), expandHome(fn), resolveSpecConfigPath(fn), applyRecallEvidence(fn), scanMcpClients(fn), snippetForClient(fn), inheritedHostOf(fn), readStoredToken(fn), ensureDshRecallCard(fn), wireMcpClient(fn), enableMcpClient(fn), McpClientStatus(type), McpClientsScan(type), McpWireResult(type), McpRecallEvidence(type) |
| [src/electron/mcpProbe.ts](src/electron/mcpProbe.ts) | 190 | MCP 端点实测探活（2026-11-18，用户要求「实测连通」列 + 循环检测）。 | parseToolsCount(fn), probeMcpEndpoint(fn), attachLiveProbe(fn), McpLiveProbe(type), ProbeOptions(type), LiveProbeFields(type), LiveProbeTarget(type) |
| [src/electron/mcpSniff.ts](src/electron/mcpSniff.ts) | 287 | 通用 MCP 配置嗅探（2026-12-13）：新装 Agent 没有登记配方时，不靠「猜品牌」， | detectMcpSurface(fn), candidateConfigPaths(fn), sniffMcpConfig(fn), autoSpecId(fn), autoSpecFromHit(fn), sanitizeGenericAgents(fn), genericUserDirs(fn), buildAutoMcpSpecs(fn), McpSniffHit(type), GenericAgentDirs(type) |
| [src/electron/notionCipher.ts](src/electron/notionCipher.ts) | 60 | P4 宿主层 · safeStorage 加密器适配（KB-MOUNT v1 §5A / §6.2）。 | createSafeStorageCipher(fn), cipherAvailability(fn), SAFE_STORAGE_CIPHER_ID(const), SafeStorageLike(type) |
| [src/electron/notionCollect.ts](src/electron/notionCollect.ts) | 155 | P4 宿主层 · 从 Notion MCP 拉取页面并投影（KB-MOUNT v1 §5A）。 | readSearchResults(fn), titleOf(fn), markdownOf(fn), collectNotionPages(fn), CollectOptions(type), CollectResult(type) |
| [src/electron/notionMcpClient.ts](src/electron/notionMcpClient.ts) | 217 | P4 宿主层 · 最小 MCP Streamable HTTP 客户端（KB-MOUNT v1 §5A）。 | classifyHttpStatus(fn), parseSseMessages(fn), unwrapToolResult(fn), createNotionMcpClient(fn), NotionMcpHttpClient(class), JsonRpcResponse(type), NotionMcpClientOptions(type) |
| [src/electron/notionOAuth.ts](src/electron/notionOAuth.ts) | 270 | P4 宿主层 · Notion OAuth 授权流程（KB-MOUNT v1 §5A）。 | pkcePair(fn), makeState(fn), buildAuthorizeUrl(fn), beginAuthorization(fn), verifyCallback(fn), buildTokenExchange(fn), parseTokenResponse(fn), startLoopbackServer(fn), completeAuthorization(fn), NOTION_AUTHORIZE_URL(const), NOTION_TOKEN_URL(const), OAUTH_PENDING_TTL_MS(const), PkcePair(type), BeginResult(type), TokenExchangeOutcome(type), LoopbackServer(type), CompleteResult(type), CallbackVerdict(type) |
| [src/electron/ownerBindings.ts](src/electron/ownerBindings.ts) | 104 | 个人记忆账号绑定真源（OB-1）：数据根级 personal-owner-bindings.json（0600），与 tenant.json 同级同规格。 | loadOwnerBindings(fn), normalizeOwnerBindingsInput(fn), writeOwnerBindings(fn), OWNER_BINDINGS_FILE_NAME(const), OWNER_BINDINGS_SCHEMA(const), WriteOwnerBindingsResult(type) |
| [src/electron/preload.ts](src/electron/preload.ts) | 750 | Electron preload：contextIsolation 开启下，经 contextBridge 向渲染进程暴露存储桥接面与运行标识。 | — |
| [src/electron/recallGateway.ts](src/electron/recallGateway.ts) | 190 | 批次62 UI 开关 · B：应用内置 LLM 网关（OpenAI-compatible 反向代理）。 | isLoopback(fn), rewriteRequest(fn), fetchPrelude(fn), startRecallGateway(fn), RecallGatewayOptions(type), RecallGatewayHandle(type) |
| [src/electron/recallHard.ts](src/electron/recallHard.ts) | 384 | 批次62 UI 开关 · 主进程控制器：A 宿主钩子 / B 内置网关 / C 严格门禁 三层统一编排。 | readHookRunState(fn), mergeHostHooks(fn), hostHookInstalled(fn), extractHookPathFromCommand(fn), findInstalledHookPath(fn), RECALL_HARD_HOOK_TAG(const), HOOK_STATUS_FILE(const), RecallHardController(class), RecallHardControllerOptions(type), RecallHardState(type) |
| [src/electron/recallHookScript.ts](src/electron/recallHookScript.ts) | 92 | 批次62 · A 层钩子脚本「稳定化」：把 force_recall.mjs 复制到数据根固定位置，宿主配置只指向这一份。 | stableHookScriptPath(fn), ensureStableHookScript(fn), STABLE_HOOK_REL(const), StableHookScriptResult(type), StableHookScriptDeps(type) |
| [src/electron/reflectIpc.ts](src/electron/reflectIpc.ts) | 569 | — | createReflectIpcHandlers(fn), canApproveReflectProject(fn), ReflectIpcDeps(type), ReflectHistory(type), ReflectApprovalView(type) |
| [src/electron/reflectNotify.ts](src/electron/reflectNotify.ts) | 179 | S5-H15（2026-12-08）：反思完成通知投递端 —— 本机 outbox + 可配 webhook。 | createReflectNotifier(fn), NotifyRow(type), ReflectNotifier(type), NotifyStatus(type) |
| [src/electron/reflectShadowSweep.ts](src/electron/reflectShadowSweep.ts) | 26 | S4-4（2026-12-08）：shadow 反思的 60s 后台定时器。 | runReflectShadowSweepTick(fn), startReflectShadowSweep(fn), REFLECT_SHADOW_TICK_MS(const), ReflectShadowSweepDeps(type) |
| [src/electron/reflectStaleSweep.ts](src/electron/reflectStaleSweep.ts) | 60 | S1-4（2026-12-07）：stale outbox 的 60s 后台消费。 | staleSweepEnabled(fn), runReflectStaleTick(fn), startReflectStaleSweep(fn), REFLECT_STALE_TICK_MS(const), ReflectStaleSweepDeps(type) |
| [src/electron/runHostHookAutoInject.ts](src/electron/runHostHookAutoInject.ts) | 85 | 原子任务24B · 启动时宿主钩子自动注入的编排层（main.ts bootstrap 调用）。 | resolveHostHookSourceDir(fn), runHostHookAutoInject(fn), AutoInjectDeps(type), AutoInjectSummary(type) |
| [src/electron/scheduleService.ts](src/electron/scheduleService.ts) | 423 | 统一周期调度（批次48 A23.2）：单 tick 驱动 cron 任务（decay / verdict_reminder / self_growth / archive / sleep）。 | createScheduleService(fn), SCHEDULE_HOST(const), ScheduleServiceDeps(type), ScheduleService(type), ScheduleTaskOutcome(type) |
| [src/electron/sessionAudit.ts](src/electron/sessionAudit.ts) | 57 | 会话域公共断言/审计（批次165 QUAL-07 第六批从 main.ts 抽出）： | createSessionAudit(fn), SessionAuditDeps(type), SessionAuditAction(type) |
| [src/electron/shareIpc.ts](src/electron/shareIpc.ts) | 172 | 桌面端共享 IPC：单一通道 `share:invoke` + op 白名单（与 personal 同形态）。 | runShareIpc(fn), ShareSessionCtx(type), ShareIpcDeps(type), ShareIpcResult(type) |
| [src/electron/staticServer.ts](src/electron/staticServer.ts) | 148 | ── §7 静态服务与请求来源判定（批次178 QUAL-07 第八批从 main.ts 抽出）────────── | createStaticServerApi(fn), StaticServerDeps(type), StaticServerApi(type), StaticServerMlog(type) |
| [src/electron/storageIpc.ts](src/electron/storageIpc.ts) | 187 | 批次47 P0-3：存储数据面四条「读写/审计」通道统一走登录会话闸门。 | createStorageReadWriteHandlers(fn), StorageIpcDeps(type), StorageReadWriteHandlers(type) |
| [src/electron/systemUsage.ts](src/electron/systemUsage.ts) | 136 | 首页运行状态卡的真实遥测：本软件全部进程的 CPU 与内存，不是整机。 | cpuTimesFromCpus(fn), cpuPctBetween(fn), aggregateAppMetrics(fn), sampleSystemUsage(fn), CpuTimesSample(type), AppUsageAggregate(type) |
| [src/electron/tenantSource.ts](src/electron/tenantSource.ts) | 94 | 批次45-A1 单一租户真源：数据根级 tenant.json（0600），类比 dataRoot 指针 / mcp-token.txt 的启动期指针文件。 | loadOrCreateTenant(fn), readTenantFile(fn), writeTenant(fn), TENANT_FILE_NAME(const), TENANT_SCHEMA(const), WriteTenantResult(type) |
| [src/electron/unownedSessionGate.ts](src/electron/unownedSessionGate.ts) | 74 | — | resolveHomeAccountsFile(fn), evaluateUnownedSessionHealGate(fn), HOME_ACCOUNTS_FILE(const), UnownedSessionGate(type), UnownedSessionGateReason(type) |
| [src/electron/vaultExportService.ts](src/electron/vaultExportService.ts) | 173 | 记忆库 → 知识库（Obsidian Vault）导出服务：会话读取适配 + 配置 + 审计留痕。 | siteFromAgent(fn), createVaultExportService(fn), WEBCHAT_AGENT_PREFIX(const), VAULT_EXPORT_SITE_LABELS(const), VaultExportServiceDeps(type), VaultExportService(type) |
| [src/electron/webchatAutoCollect.ts](src/electron/webchatAutoCollect.ts) | 831 | 阶段 B：网页会话无头自动采集器（Electron 侧接线）。 | createWebchatAutoCollector(fn), AUTO_FALLBACK_CONFIG(const), AutoCollectorDeps(type), AutoStateView(type), RepairProgressView(type), RepairResult(type), WebchatAutoCollector(type) |
| [src/electron/webchatAutoConfig.ts](src/electron/webchatAutoConfig.ts) | 1525 | 阶段 B（无头自动采集）的纯逻辑层：配置、采集账、去重判据、页内驱动脚本。 | normalizeCustomSite(fn), normalizeAutoConfig(fn), entryUrlFor(fn), parseAutoPatch(fn), autoDir(fn), autoConfigPath(fn), autoStatePath(fn), autoLedgerPath(fn), readAutoConfig(fn), writeAutoConfig(fn), normalizeAutoState(fn), normalizeRepairRecord(fn), readAutoState(fn), writeAutoState(fn), isAbnormalSiteStatus(fn), mergeRepairResults(fn), mergeRepairRound(fn), countAbnormal(fn), sitesToRepair(fn), clearAbnormalResults(fn), appendLedger(fn), withTimeout(fn), snapshotAfterRelease(fn), buildDriverScript(fn), isAllowedDetailUrl(fn), buildDetailExtractScript(fn), parseDriverResult(fn), formatDiag(fn), summarizeSteps(fn), pickNewChats(fn), judgeSite(fn), AUTO_DIR_NAME(const), AUTO_CONFIG_FILE(const), AUTO_STATE_FILE(const), AUTO_LEDGER_FILE(const), AUTO_MIN_INTERVAL(const), AUTO_MAX_INTERVAL(const), AUTO_DEFAULT_INTERVAL(const), AUTO_MAX_CHATS_PER_ROUND(const), AUTO_MAX_CHATS_MANUAL(const), AUTO_MAX_ATTEMPTS_ROUND(const), AUTO_MAX_ATTEMPTS_MANUAL(const), AUTO_MAX_CHATS_SWEEP(const), AUTO_MAX_ATTEMPTS_SWEEP(const), AUTO_SWEEP_MAX_BATCHES(const), AUTO_MIN_PER_ROUND(const), AUTO_MAX_PER_ROUND(const), DEFAULT_AUTO_CONFIG(const), SITE_ENTRY_URL(const), DEFAULT_AUTO_STATE(const), ABNORMAL_SITE_STATUSES(const), AUTO_SITE_BUDGET_MS(const), AUTO_LOAD_TIMEOUT_MS(const), CustomSiteDef(type), WebchatAutoConfig(type), SiteRoundResult(type), RoundSummary(type), AutoActivity(type), RepairRecord(type), AutoState(type), DriverChat(type), SidebarDiag(type), DriverStep(type), DriverResult(type), PageSnapshot(type), AutoPatch(type), SiteStatus(type), AbnormalSiteStatus(type) |
| [src/electron/webchatAutoSso.ts](src/electron/webchatAutoSso.ts) | 111 | — | isMimoSsoSite(fn), renewMimoSsoIfNeeded(fn), MIMO_SSO_SITE(const), MIMO_SSO_ENTRY(const), MIMO_STUDIO_URL(const), MIMO_PASS_TOKEN_NAME(const), MIMO_SESSION_COOKIE_NAME(const), SsoRenewReport(type), SsoWindowLike(type), SsoLog(type) |
| [src/electron/webchatAutoUa.ts](src/electron/webchatAutoUa.ts) | 24 | 内嵌浏览器 UA 的最小去标记处理（2026-11-19）。 | stripElectronUa(fn), applyCleanUserAgent(fn), UaWebContents(type) |
| [src/electron/webchatExtensionCopy.ts](src/electron/webchatExtensionCopy.ts) | 111 | 把随包下发的插件复制到数据根下的**稳定目录**，再让用户到浏览器里「加载已解压的扩展程序」指向它。 | ensureStableExtensionDir(fn), WEBCHAT_EXTENSION_FILES(const), EnsureStableExtensionOptions(type), EnsureStableExtensionResult(type) |
| [src/electron/webchatExtensionPath.ts](src/electron/webchatExtensionPath.ts) | 21 | 自研网页对话导出插件的目录解析（纯函数，便于单测）。 | resolveWebchatExtensionDir(fn), WebchatExtensionPathOptions(type) |
| [src/electron/webchatIdReconcile.ts](src/electron/webchatIdReconcile.ts) | 116 | 无状态 ID 对账：会话 ID 是唯一主键，文件名即 ID，文件系统即账本。 | conversationIdFromUrl(fn), sanitizeConversationId(fn), webchatExportFileName(fn), chatCollectedKey(fn), pickNewChatsById(fn), listCollectedIds(fn), DriverChat(type) |
| [src/electron/webchatIngest.ts](src/electron/webchatIngest.ts) | 651 | 插件导出的本机接收端：让浏览器插件不再依赖「浏览器下载目录」。 | readBody(fn), webchatExportFileName(fn), handleExportRequest(fn), handleClearRequest(fn), createWebchatIngestServer(fn), writeWebchatRuntime(fn), newWebchatIngestToken(fn), WEBCHAT_SITE_RE(const), WebchatIngestPayload(type), WebchatIngestOptions(type), WebchatIngestResult(type), WebchatClearOptions(type), WebchatClearResult(type) |
| [src/electron/webchatWindow.ts](src/electron/webchatWindow.ts) | 14 | 网页采集窗口的识别判据（2026-11-19 根因修复）。 | isWebchatStoragePath(fn) |
| [src/electron/webhookServer.ts](src/electron/webhookServer.ts) | 106 | Webhook HTTP 服务（批次26-A P0-4，从 main.ts 内联处理器抽出以便单测）： | createWebhookHttpServer(fn), WebhookServerOptions(type) |

## src/home

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/home/captchaProof.ts](src/home/captchaProof.ts) | 29 | 本机注册防脚本挑战：不再把一次性验证码回传给调用方。 | proofDigest(fn), verifyCaptchaProof(fn), solveCaptchaProof(fn), CAPTCHA_PROOF_DIFFICULTY(const) |
| [src/home/dashboard.ts](src/home/dashboard.ts) | 59 | REQ-005 T4：首页 Dashboard 数据聚合（纯函数，§0.2） | buildDashboard(fn), RawHomeFeed(type) |
| [src/home/mirrorLedger.ts](src/home/mirrorLedger.ts) | 188 | 批次48 A8：mirror 审计账本的链式签名（G6 证据账本，防静默改写）。 | canonicalJson(fn), loadOrCreateMirrorKey(fn), sealMirrorEntry(fn), verifyMirrorChain(fn), resealLegacyEntries(fn), chainAnchorAfter(fn), GENESIS_HASH(const), MIRROR_KEY_FILE(const), MIRROR_INTEGRITY_NOTE(const), MirrorAuditEntry(type), MirrorIntegrity(type) |
| [src/home/server.ts](src/home/server.ts) | 1712 | REQ-005 T10：登录后端 HTTP 服务（零依赖，可选镜像，§4.1/§4.3） | createServer(fn), ServerOptions(type), HomeServer(type) |

## src/shared

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/shared/actionLog.ts](src/shared/actionLog.ts) | 131 | 动作日志（批次7）：全链路结构化留痕的统一格式与脱敏。 | sanitizeActionDetail(fn), createActionLogEntry(fn), formatActionLine(fn), ActionLogEntry(type), ActionLogOptions(type), ActionLogTailResult(type), ActionLogLevel(type) |
| [src/shared/auditShape.ts](src/shared/auditShape.ts) | 20 | 审计写形状校验（批次26-B P1-2 建 / 批次28-A 抽共享供 HTTP 数据面复用）： | validateAuditRecord(fn) |
| [src/shared/billing.ts](src/shared/billing.ts) | 147 | 批次48 A31：余额/配额/单价的公共口径（electron 主进程与 web 模型页共用，纯函数、无 IO）。 | normalizeManualBilling(fn), manualBillingSet(fn), billingHHmm(fn), billingMinutesAgo(fn), billingProvenanceText(fn), billingAmountText(fn), estimateCallCostCny(fn), UNSET_MANUAL_BILLING(const), BillingEngineView(type), ManualBilling(type), ProvenanceInput(type), BillingProvenance(type), BillingFetchStatus(type) |
| [src/shared/cron.ts](src/shared/cron.ts) | 148 | 确定性 cron 计算（批次48 A23.2）：5 段表达式 + **固定时区偏移**，纯函数、无 I/O。 | parseCron(fn), nextDue(fn), CronSpec(type) |
| [src/shared/dataLayout.ts](src/shared/dataLayout.ts) | 143 | 数据根内的子目录归类布局（2026-11-18 用户约定「每个数据及配置按实际情况分文件夹归类」）。 | isChromiumReservedSubdir(fn), subdirForFile(fn), subdirForDir(fn), classifiedPath(fn), classifiedDir(fn), libraryDir(fn), DATA_SUBDIRS(const), FILE_PLACEMENT(const), LEGACY_LIBRARY_SUBDIR(const), DIR_PLACEMENT(const), DataSubdir(type) |
| [src/shared/denseWarmupStatus.ts](src/shared/denseWarmupStatus.ts) | 115 | P2.5（2026-12-05）：dense 全量预热的对外状态契约（主进程维护真值，参数页只读展示）。 | warmupPercent(fn), shouldShowWarmup(fn), warmupHeadline(fn), warmupDetail(fn), formatDuration(fn), EMPTY_WARMUP_STATUS(const), DenseWarmupStatus(type), DenseWarmupState(type) |
| [src/shared/desktopAppClients.ts](src/shared/desktopAppClients.ts) | 31 | 桌面聊天类 AI 应用目录（2026-12-12 用户口径：这些不是 Agent）。 | isDesktopAppClient(fn), DESKTOP_APP_CLIENTS(const), DesktopAppClient(type) |
| [src/shared/externalLink.ts](src/shared/externalLink.ts) | 45 | 外部链接判定：主进程 shell.openExternal 的唯一判据。 | classifyExternalLink(fn), ExternalLinkRejectReason(type), ExternalLinkDecision(type) |
| [src/shared/growthConfig.ts](src/shared/growthConfig.ts) | 717 | 生长配置单一真源（批次48 A23）：五维查重权重 / 逐层阈值 / 调度开关。 | validFeedbackPolicy(fn), isValidFeedbackAutoMode(fn), normalizeFeedbackPolicy(fn), validEvolutionConfig(fn), cloneDefaultEvolution(fn), normalizeEvolutionConfig(fn), minIntervalMinutes(fn), validateScheduleExpr(fn), normalizeScheduleExprs(fn), resolveScheduleExpr(fn), normalizeModeDispatch(fn), normalizeEchoLoop(fn), validWeights(fn), validRecallWeights(fn), validScoreShape(fn), validThresholds(fn), normalizeScheduleFlags(fn), normalizeGrowthConfig(fn), DIM_KEYS(const), RECALL_KEYS(const), LAYERS(const), SCHEDULE_KEYS(const), DEFAULT_WEIGHTS(const), DEFAULT_FEEDBACK_POLICY(const), DEFAULT_RECALL_WEIGHTS(const), DEFAULT_SCORE_SHAPE(const), LEGACY_SCORE_SHAPE(const), DEFAULT_THRESHOLDS(const), DEFAULT_SCHEDULE_FLAGS(const), SCHEDULE_TASKS(const), EVOLUTION_MODES(const), DEFAULT_EVOLUTION(const), DEFAULT_SCHEDULE_EXPRS(const), SCHEDULE_MIN_INTERVAL_MIN(const), MODE_DISPATCH_MODES(const), DEFAULT_ECHO_LOOP(const), FeedbackPolicy(type), ScoreShape(type), ScheduleTaskSpec(type), EvolutionWindow(type), EvolutionMinSamples(type), EvolutionRollback(type), EvolutionGuard(type), EvolutionConfig(type), ScheduleExprCheck(type), ModeDispatchFeatureWords(type), ModeDispatchWeight(type), ModeDispatchSnapshot(type), EchoLifecycleAuto(type), EchoLoopConfig(type), GrowthConfig(type), DimKey(type), DimWeights(type), RecallKey(type), RecallWeights(type), Layer(type), LayerThresholds(type), ScheduleKey(type), ScheduleFlags(type), FeedbackAutoMode(type), EvolutionMode(type), ScheduleExprs(type), ModeDispatchMode(type), EchoSwitchMode(type) |
| [src/shared/growthSchedule.ts](src/shared/growthSchedule.ts) | 58 | 调度计划纯函数（M0）：把「当前配置的表达式」与「历史 schedule_run 审计」合并成确定的下次到期。 | isAuditPlanStale(fn), planNextDue(fn), advanceNextDue(fn), SCHEDULE_FALLBACK_MS(const), SchedulePlanInput(type) |
| [src/shared/jsonl.ts](src/shared/jsonl.ts) | 59 | 追加式 JSONL 的唯一格式 / 写口 / 逐行边界遍历（QUAL-03，2026-12-20）。 | jsonlLine(fn), appendJsonlTextSync(fn), appendJsonlLineSync(fn), JsonlLineEntry(type) |
| [src/shared/llmPeakHours.ts](src/shared/llmPeakHours.ts) | 24 | 云端 LLM「高峰时段限用」口径（用户 2026-12-26：DeepSeek 高峰时段限用，默认选中「限用」）。 | isPeakHours(fn), bjtClock(fn), PEAK_WINDOWS_BJT(const), PEAK_HOURS_LABEL(const) |
| [src/shared/llmProbeSchedule.ts](src/shared/llmProbeSchedule.ts) | 6 | LLM 精炼引擎「自动拨测」的节奏常量（主进程定时器与页面说明共用同一真源）。 | LLM_AUTO_PROBE_INTERVAL_MS(const), LLM_AUTO_PROBE_FIRST_DELAY_MS(const), LLM_AUTO_PROBE_INTERVAL_MINUTES(const) |
| [src/shared/localOrigin.ts](src/shared/localOrigin.ts) | 93 | 本机 HTTP 服务的跨源闸门：只信任明确放行的页面来源。 | createOriginPolicy(fn), rejectUntrustedOrigin(fn), applyCorsHeaders(fn), rejectUntrustedHost(fn), DEV_ORIGINS(const), OriginPolicy(type), OriginPolicyOptions(type) |
| [src/shared/memoryOwnership.ts](src/shared/memoryOwnership.ts) | 246 | 批次48 A7：putMemory 归属校验（浏览器 HTTP 数据面 + Electron IPC 数据面共用同一判据）。 | isSafeMemId(fn), memoryVisibleToSession(fn), displayVisibleToSession(fn), projectVisibleToSession(fn), projectTenantMatches(fn), auditVisibleToSession(fn), sanitizeAuditForSession(fn), stampAuditTenant(fn), checkMemoryWriteOwnership(fn), findExistingMemoryRow(fn), SessionTenant(type), DisplaySession(type), OwnershipVerdict(type) |
| [src/shared/normalParams.ts](src/shared/normalParams.ts) | 27 | 批次48 A17：参数页「普通配置」折算表 —— Web 展示与内核遗忘调度共用这一份真源。 | halfLifeDaysOf(fn), autoArchiveDaysOf(fn), FORGET_SPEED_HALF_LIFE_DAYS(const), RETENTION_ARCHIVE_DAYS(const), ForgetSpeed(type), Retention(type) |
| [src/shared/passwordPolicy.ts](src/shared/passwordPolicy.ts) | 57 | 批次48 A10：密码策略（4.2）的共享真源 —— 首页后端持久化 + 注册/改密校验 + 安全页展示同一份定义。 | normalizePwdPolicy(fn), validatePasswordAgainstPolicy(fn), DEFAULT_PWD_POLICY(const), PwdPolicy(type) |
| [src/shared/pendingWritesView.ts](src/shared/pendingWritesView.ts) | 78 | 待重放写入队列的「只读摘要」口径（D6 / S5） | summarizePendingWrites(fn), PENDING_SUMMARY_LIMIT(const), PendingWriteSummary(type), PendingWritesView(type) |
| [src/shared/proxyAccounting.ts](src/shared/proxyAccounting.ts) | 90 | 批次48 A16：反代理记账单价 / 日配额。 | normalizeAccountingPrice(fn), normalizeAccountingQuota(fn), proxyModelMeta(fn), remainingText(fn), normalizeProxyCap(fn), proxyCapsFromCfg(fn), proxyCostToday(fn), UNSET_PROXY_ACCOUNTING(const), UNSET_PROXY_CAPS(const), PROXY_COST_WINDOW_MS(const), ProxyAccounting(type), ProxyCaps(type) |
| [src/shared/qualityGateConfig.ts](src/shared/qualityGateConfig.ts) | 64 | 质量门·模型判定配置（批次91，2026-12-12 用户拍板） | normalizeQualityGateConfig(fn), QUALITY_GATE_CONFIG_FILE(const), DEFAULT_QUALITY_GATE_CONFIG(const), QUALITY_GATE_MODE_ZH(const), QualityGateConfig(type), QualityGateModelMode(type) |
| [src/shared/recallHardConfig.ts](src/shared/recallHardConfig.ts) | 114 | 硬前置召回 A/B/C 三层开关的**配置单一真源**（批次62 UI 开关）。 | validRecallHardPort(fn), validRecallUpstream(fn), recallHardBaseUrl(fn), normalizeRecallHardConfig(fn), memberForbiddenFields(fn), parseRecallHardPatch(fn), RECALL_HARD_CONFIG_FILE(const), DEFAULT_RECALL_HARD_CONFIG(const), RECALL_HARD_DEFAULT_PORT(const), RECALL_HARD_MIN_PORT(const), RECALL_HARD_MAX_PORT(const), MEMBER_EDITABLE_KEYS(const), RecallHardConfig(type) |
| [src/shared/sessionKey.ts](src/shared/sessionKey.ts) | 6 | — | SESSION_STORAGE_KEY(const) |
| [src/shared/storageMutationAuth.ts](src/shared/storageMutationAuth.ts) | 198 | 统一写权限闸门（P0-1~P0-4）：HTTP /api/kernel/invoke 与 Electron IPC 的 | authorizeStorageMutation(fn), StorageMutationInput(type), StorageMutation(type), StorageMutationVerdict(type) |
| [src/shared/systemUsage.ts](src/shared/systemUsage.ts) | 30 | 运行状态卡的遥测口径（主进程采样 → 渲染层展示）。 | SystemUsageOk(type), SystemUsageFail(type), SystemUsageSnapshot(type) |
| [src/shared/tenantDefaults.ts](src/shared/tenantDefaults.ts) | 24 | 批次45-A1 单一租户真源：本机规范租户三元组的**缺省值**与**校验**。 | normalizeTenantTriple(fn), DEFAULT_TENANT(const), TenantTriple(type) |
| [src/shared/timeWindow.ts](src/shared/timeWindow.ts) | 143 | REQ-013 / C1：本地时区相对时间解析与「时间窗命中」判定（纯函数，零依赖）。 | parseRelativeTime(fn), extractQueryTimestamp(fn), hitTimeWindow(fn), DAY_MS(const), TIME_WINDOW_MARGIN_MS(const), TIME_WINDOW_BONUS(const), TimeIntent(type) |
| [src/shared/vaultArchiveMark.ts](src/shared/vaultArchiveMark.ts) | 18 | 归档导出文档的识别标记（跨 core 采集器与导出器共用）。 | isVaultArchiveMarkdown(fn), VAULT_ARCHIVE_KIND(const), VAULT_ARCHIVE_FRONTMATTER_LINE(const) |
| [src/shared/webchatSites.ts](src/shared/webchatSites.ts) | 30 | 网页对话导出支持的站点（应用侧唯一词表）。 | webchatSiteLabel(fn), WEBCHAT_SITES(const), WebchatSite(type) |

## src/types

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/types/agentOnboard.ts](src/types/agentOnboard.ts) | 309 | REQ-003 T1 交付物：Agent 接入页领域类型 / 数据契约（单一事实来源的"类型基线"） | assertShape(fn), AgentStatus(const), PriorityBadge(const), CircuitState(const), AgentCardShape(const), McpToolConfigShape(const), ChannelConfigShape(const), KeyMgmtShape(const), RecallMemoryTool(type), WriteMemoryTool(type), UserPreferencesTool(type), AgentIsolation(type), McpTools(type), Channels(type), OneClickFlags(type), DiscoverFlags(type), AgentCard(type), UiRecallTool(type), UiIso(type), UiChan(type), UiKey(type), AgentRealStats(type), UiAgentCard(type), InstalledAgent(type), DiscoveredAgent(type), Gain(type), AgentStatus(type), Priority(type), BadgeClass(type), CircuitState(type), Form(type), DeepPartial(type), AgentCardCandidate(type), AgentCardInput(type), ToolToggle(type), ToolToggleOrFalse(type), UiState(type) |
| [src/types/home.ts](src/types/home.ts) | 117 | REQ-005 首页与登录卡片：全局租户上下文 + 首页领域类型 | isAdminContext(fn), PERSPECTIVES(const), SYNC_ROLES(const), LOGIN_FAIL_REASONS(const), TenantContext(type), SyncState(type), LoginForm(type), LoginAudit(type), AnomalyItem(type), ActiveMemory(type), TodoItem(type), HomeDashboard(type), Perspective(type), AccountRole(type), SyncRole(type), LoginFailReason(type), LoginResult(type) |

## src/web

| 文件 | 行数 | 摘要 | 导出 |
|---|---|---|---|
| [src/web/AgentOnboard/AgentCard.tsx](src/web/AgentOnboard/AgentCard.tsx) | 208 | 单家宿主 Agent 接入卡片（设计稿右栏 1:1：身份 + 四块指标 + 分区配置 + 操作钮）。 | statusOf(fn), AgentCard(fn), AgentCardProps(type) |
| [src/web/AgentOnboard/AgentOnboardPage.tsx](src/web/AgentOnboard/AgentOnboardPage.tsx) | 1220 | Agent 接入页容器（REQ-003 · 批次48 起 1:1 对齐设计真源 stratum-a-full.html pg-agent 段）： | liveStatsOf(fn), AgentOnboardPage(fn) |
| [src/web/AgentOnboard/ChannelConfig.tsx](src/web/AgentOnboard/ChannelConfig.tsx) | 32 | 采集通道配置行（规格 T6 / 19.3 · R4 双通道至少开一 + SHA-256 幂等不可关） | ChannelConfig(fn) |
| [src/web/AgentOnboard/FormBadge.tsx](src/web/AgentOnboard/FormBadge.tsx) | 42 | 按端置灰徽标（规格 T10 / AC-003.10 / 19.10） | FormBadge(fn), GRAYED_BY_FORM(const) |
| [src/web/AgentOnboard/Gains.tsx](src/web/AgentOnboard/Gains.tsx) | 44 | 效果证据 · 用户可感知的「省」与「快」（19.1 / 9.x / 2.4.x / 19.8 反代理） | renderGainDesc(fn), Gains(fn) |
| [src/web/AgentOnboard/IsolationConfig.tsx](src/web/AgentOnboard/IsolationConfig.tsx) | 36 | 隔离粒度配置行（规格 19.4 · R1 project_id 共享 / user_id 偏好跨项目） | IsolationConfig(fn) |
| [src/web/AgentOnboard/KeyMgmt.tsx](src/web/AgentOnboard/KeyMgmt.tsx) | 27 | 密钥管理行（规格 T7 / §4 · R5 恒脱敏不回显 / R6 轮换宽限 24h / 超 90 天告警） | KeyMgmt(fn) |
| [src/web/AgentOnboard/McpClientsPanel.tsx](src/web/AgentOnboard/McpClientsPanel.tsx) | 1548 | MCP 客户端接入面板（批次15 建 / 批次21 交互收敛 / 批次23 一键适配全部 + 逐客户端接通指引； | McpClientsPanel(fn), McpHistoryEvent(type), McpSummary(type), McpPanelApi(type) |
| [src/web/AgentOnboard/McpToolConfig.tsx](src/web/AgentOnboard/McpToolConfig.tsx) | 57 | MCP 工具配置行（规格 T5 / 19.5 · 须带 project_id） | toolRef(fn), McpToolConfig(fn) |
| [src/web/AgentOnboard/OneClickOnboard.tsx](src/web/AgentOnboard/OneClickOnboard.tsx) | 225 | 扫描明细卡（规格 T4 / AC-003.4 / 19.9 · 批次48 起 1:1 对齐设计真源 stratum-a-full.html 的 af-panel/af-det 版式） | OneClickOnboard(fn) |
| [src/web/AgentOnboard/SessionCoverageCard.tsx](src/web/AgentOnboard/SessionCoverageCard.tsx) | 414 | 接入页的「采集覆盖」：只报真实会话库读数（来源 Agent / 会话数 / 轮次数 / 最近采集）。 | matchesCardName(fn), SessionCoverageCard(fn) |
| [src/web/AgentOnboard/TestPanel.tsx](src/web/AgentOnboard/TestPanel.tsx) | 85 | 接入测试面板（规格 T8 / AC-003.8 · R7 必记 request_id · 注入预览） | TestPanel(fn), TestEvidence(type) |
| [src/web/AgentOnboard/WebChatExportCard.tsx](src/web/AgentOnboard/WebChatExportCard.tsx) | 955 | 网页版对话接入引导卡（chat-exports）： | WebChatExportCard(fn) |
| [src/web/AgentOnboard/agentOnboardEntry.tsx](src/web/AgentOnboard/agentOnboardEntry.tsx) | 33 | REQ-003 接入页入口（原 index.html 默认页，因 REQ-005 首页路由决策迁至独立入口，保留 REQ-003 验证） | — |
| [src/web/AgentOnboard/autoDiscovery.ts](src/web/AgentOnboard/autoDiscovery.ts) | 332 | 登录自动发现链路（批次16）：三路真实信号合并 + 对可写 JSON 客户端自动写入 MCP。 | scanLocalAgents(fn), mcpSpecForAgent(fn), autoWireMcpForAgents(fn), McpClientRow(type), DiscoverSignals(type), HostInstallScan(type), LocalAgentScan(type) |
| [src/web/AgentOnboard/autoOnboard.ts](src/web/AgentOnboard/autoOnboard.ts) | 296 | 登录/手动自动接入链路（批次16）： | mcpWireNames(fn), readOnboardFailure(fn), clearOnboardFailure(fn), hasAutoScannedSession(fn), markAutoScannedSession(fn), clearAutoScannedSession(fn), runAutoOnboard(fn), runAutoOnboardOnLogin(fn), resetAutoOnboardState(fn), ONBOARD_FAILURE_KEY(const), ONBOARD_AUTOSCAN_KEY(const), OnboardFailure(type), RunAutoOnboardOptions(type), AutoOnboardOutcome(type) |
| [src/web/AgentOnboard/cards.ts](src/web/AgentOnboard/cards.ts) | 122 | 接入卡片构造与恢复：只由「真实接入过」的 agent 名单生成卡片，无任何演示卡片。 | specOf(fn), makeCard(fn), restoreCards(fn), restoreDiscovered(fn), AGENT_SPECS(const), AgentSpec(type) |
| [src/web/AgentOnboard/coreOnboard.ts](src/web/AgentOnboard/coreOnboard.ts) | 112 | AgentOnboard 接入页接真内核：一键接入第 4 段「测通并写审计」走 ma.discover | coreDiscover(fn), coreHostDiscover(fn), getOnboardGains(fn), getOnboardInjectPreview(fn), DiscoveredAgentUi(type) |
| [src/web/AgentOnboard/ledger.ts](src/web/AgentOnboard/ledger.ts) | 293 | A29：Agent 接入状态写内核账本 + 页面状态从账本重建。 | recordAgentAction(fn), rebuildAgentLedger(fn), loadAgentLedger(fn), mergeLedgerIntoCards(fn), AGENT_LEDGER_ACTIONS(const), OnboardTenant(type), AgentLedgerAgent(type), AgentLedger(type), AgentActionInput(type) |
| [src/web/AgentOnboard/onboardState.ts](src/web/AgentOnboard/onboardState.ts) | 73 | Agent 接入页「已接入」状态持久化（localStorage，跨 iframe 共享、切页/重载保持）。 | readOnboardState(fn), writeOnboardState(fn), clearOnboardState(fn), ONBOARD_STATE_KEY(const), OnboardMcpSummary(type), OnboardState(type) |
| [src/web/AgentOnboard/startupAutoOnboard.ts](src/web/AgentOnboard/startupAutoOnboard.ts) | 141 | 应用启动即自动发现并接入本机 Agent（2026-11-16 用户要求）。 | resetStartupAutoOnboardForTest(fn), runStartupAutoOnboard(fn), StartupAutoOnboardOptions(type) |
| [src/web/AgentOnboard/store.ts](src/web/AgentOnboard/store.ts) | 80 | 接入页本地持久化：用户真实接入过的 agent 名单与卡片配置快照（localStorage，跨 iframe/重载保持）。 | addAgentCard(fn), patchAgentSignals(fn), removeAgentCard(fn), listDetectedAgents(fn), DetectedCardSnapshot(type) |
| [src/web/AgentOnboard/undetectedCards.ts](src/web/AgentOnboard/undetectedCards.ts) | 53 | 「再次检测不到 → 提示删除接入卡片」（用户约定 mem_01M84EQTY5A3WENH515S6K141K）。 | findUndetectedCards(fn), findAutoPruneCards(fn), UndetectedInput(type) |
| [src/web/AgentOnboard/useBackendMirror.ts](src/web/AgentOnboard/useBackendMirror.ts) | 405 | 真实后端镜像（接T13/T14）：把 UI 动作 best-effort 打到后端，并在挂载时 GET /agents 回填、 | resolveBackendUrl(fn), createService(fn), toServiceInput(fn), configureFailureReason(fn), saveOutcomeFromConfigureResult(fn), normalizeAgentKey(fn), statsForAgent(fn), computeAgentStats(fn), useBackendMirror(fn), SaveOutcome(type), TestOutcome(type), BackendMirror(type), BackendCardEcho(type) |
| [src/web/AgentOnboard/vaultExportReceipt.ts](src/web/AgentOnboard/vaultExportReceipt.ts) | 73 | Vault 导出回执文案（网页对话导出 ⑤ 区与采集覆盖卡片 Agent 导出共用）。 | formatVaultExportReceipt(fn), VaultRunLike(type) |
| [src/web/Home/Dashboard.tsx](src/web/Home/Dashboard.tsx) | 154 | REQ-005 T7：首页 Dashboard 区块组件（功劳 + 异常 + 活跃 + 待办，§0.2） | Dashboard(fn), DashboardProps(type) |
| [src/web/Home/HomePage.tsx](src/web/Home/HomePage.tsx) | 99 | REQ-005 T9：首页装配容器（HomePage，§0.1/§0.2/§0.3 集成） | HomePage(fn), HomePageProps(type) |
| [src/web/Home/LayerGraphPanel.tsx](src/web/Home/LayerGraphPanel.tsx) | 538 | 首页 L1–L6 关系图谱交互面板（批次8-B）： | LayerGraphPanel(fn), LayerGraphPanelProps(type) |
| [src/web/Home/LoginModal.tsx](src/web/Home/LoginModal.tsx) | 426 | REQ-005 T8：登录卡片组件（§0.3 弹出子视图） | LoginModal(fn), LoginModalProps(type) |
| [src/web/Home/ProgramLogPanel.tsx](src/web/Home/ProgramLogPanel.tsx) | 264 | 程序运行日志窗口（批次17 建，批次19 从首页迁至日志记录页）：真实尾读 <数据根>/actions.log。 | ProgramLogPanel(fn), ProgramLogPanelProps(type) |
| [src/web/Home/TopBar.tsx](src/web/Home/TopBar.tsx) | 87 | REQ-005 T6：首页顶栏组件（登录态自适应，§0.2 顶栏） | TopBar(fn), TopBarProps(type) |
| [src/web/Home/coreHome.ts](src/web/Home/coreHome.ts) | 199 | REQ-005 首页（真实可算）： | coreTraceLookup(fn), getHomeFeed(fn), emptySync(fn), fetchMirrorItems(fn), AUDIT_DETAIL_WINDOW_MS(const), TraceHit(type), MirrorItem(type), GetHomeFeedOpts(type), HomeFeedResult(type) |
| [src/web/Home/crossTabAuth.ts](src/web/Home/crossTabAuth.ts) | 228 | 跨 iframe 登录态共享（会话存储）—— REQ-005 T11 补充 | getStoredSessionId(fn), storeSessionId(fn), clearStoredSessionId(fn), setTestOverride(fn), hasActiveSession(fn), useCrossTabAuth(fn), SESSION_MAX_AGE_MS(const) |
| [src/web/Home/layerGraphLayout.ts](src/web/Home/layerGraphLayout.ts) | 190 | 首页 L1–L6 关系图谱布局（批次8-A，纯函数）： | layoutLayerGraph(fn), LayoutPoint(type), PositionedHub(type), PositionedNode(type), PositionedEdge(type), LayoutSpoke(type), LayerGraphLayout(type), LayerGraphLayoutOptions(type) |
| [src/web/Home/programLog.ts](src/web/Home/programLog.ts) | 113 | 程序运行日志窗口的纯函数（批次17 建，批次19 起由日志记录页使用）：解析 actions.log 行、UTC+08:00 时间展示、诊断文本与剪贴板复制。 | parseProgramLogLine(fn), formatLogClock(fn), formatLogDate(fn), formatLocalDateTime(fn), countErrors(fn), buildDiagnostics(fn), copyText(fn), ProgramLogLine(type) |
| [src/web/Home/programLogLabels.ts](src/web/Home/programLogLabels.ts) | 296 | 程序运行日志「人话」层（批次24）：把 actions.log 的 scope:action + detail 翻成一句中文。 | detailNote(fn), actionTitle(fn), humanizeProgramLog(fn), SCOPE_LABEL(const), LEVEL_LABEL(const), HumanLogLine(type) |
| [src/web/Home/tenantContext.tsx](src/web/Home/tenantContext.tsx) | 147 | REQ-005 T5：全局租户上下文 Provider（React，§0.1 / §0.3） | TenantProvider(fn), useTenant(fn), useTenantRestoring(fn), useLogin(fn), useLogout(fn), TenantProviderProps(type), LoginFn(type), LogoutFn(type) |
| [src/web/Home/useLoginMirror.ts](src/web/Home/useLoginMirror.ts) | 130 | REQ-005 T11：前端登录 API client（镜像，§0.3 / 对齐 REQ-003 useBackendMirror） | useLoginMirror(fn), UseLoginMirrorOptions(type) |
| [src/web/audit/AuditPage.tsx](src/web/audit/AuditPage.tsx) | 390 | 审计日志页（REQ-006 / P11）· 9 列事件流 + 5 段链路 + 全量导出。 | AuditPage(fn) |
| [src/web/audit/AuditTable.tsx](src/web/audit/AuditTable.tsx) | 130 | 审计日志页（REQ-006 / P11）审计列表（T4）· 定稿 9 列 | AuditTable(fn), AuditTableProps(type) |
| [src/web/audit/ChainView.tsx](src/web/audit/ChainView.tsx) | 118 | 链路追踪（18.2-E）：5 段只连真实事件，缺失段显示「未记录」；链路事件表按时间正序。 | ChainView(fn) |
| [src/web/audit/FilterBar.tsx](src/web/audit/FilterBar.tsx) | 55 | 审计过滤栏（T3）· 批次 E 按设计稿收成一条工具栏。 | FilterBar(fn) |
| [src/web/audit/auditEntry.tsx](src/web/audit/auditEntry.tsx) | 11 | 审计日志页（REQ-011 / P11）入口：挂载 AuditPage。 | — |
| [src/web/audit/auditLink.ts](src/web/audit/auditLink.ts) | 26 | 审计行 → 检索页「链路上下文」的真实跳转契约（阶段5-A / A15）。 | retrievalContextHref(fn), readTrailRequestId(fn), trailEntries(fn), RETRIEVAL_CONTEXT_PAGE(const), RETRIEVAL_CONTEXT_PARAM(const) |
| [src/web/audit/coreAudit.ts](src/web/audit/coreAudit.ts) | 216 | 审计日志页（REQ-006 / P11）接真内核：审计流存内核 InMemoryStorage（append-only）， | coreLoadAudit(fn), coreLoadAuditPage(fn), CoreAuditPage(type) |
| [src/web/audit/logic.ts](src/web/audit/logic.ts) | 335 | 审计日志页（REQ-006 / P11）纯逻辑层 | actionLabel(fn), actionCategory(fn), resultLabel(fn), resultTone(fn), sourceLabel(fn), resourceTypeLabel(fn), objectText(fn), statusLabel(fn), durationText(fn), auditStamp(fn), auditClock(fn), auditRange(fn), initialAuditFilter(fn), initialAuditChain(fn), hasActiveFilter(fn), filterEntries(fn), localInputToIso(fn), chainByRequest(fn), exportCsv(fn), exportJson(fn), chainStages(fn), ACTION_LABEL(const), STATUS_LABEL(const), ChainStage(type) |
| [src/web/audit/types.ts](src/web/audit/types.ts) | 74 | 审计日志页（REQ-006 / P11）数据模型 | AuditEntry(type), AuditFilter(type), AuditAction(type) |
| [src/web/audit/useAuditMirror.ts](src/web/audit/useAuditMirror.ts) | 20 | 审计日志页后端镜像（T5）：沿用 ?backend= 覆盖模式。 | useAuditMirror(fn), AuditMirror(type) |
| [src/web/audit/useToast.tsx](src/web/audit/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/backend.ts](src/web/backend.ts) | 156 | 本机后端地址单一真源（与 src/electron/main.ts 的 MIRROR_PORT / AGENT_ONBOARD_PORT 对齐）。 | backendParam(fn), agentBackendParam(fn), homeBaseUrl(fn), onboardBaseUrl(fn), rememberHomeBase(fn), discoverTrustedDevBackend(fn), HOME_BASE(const), ONBOARD_BASE(const), DEV_FALLBACK_PORTS(const) |
| [src/web/dashboard/DashboardPage.tsx](src/web/dashboard/DashboardPage.tsx) | 251 | 首页「运行仪表盘」（2026-12 新增）：单屏回答四件事——现在有多少存量、今天在发生什么、 | DashboardPage(fn) |
| [src/web/dashboard/dashboardEntry.tsx](src/web/dashboard/dashboardEntry.tsx) | 19 | 运行仪表盘独立入口（dashboard.html）。直接双击/直达也能看；作为首页时把 index.html | — |
| [src/web/dashboard/dashboardModel.ts](src/web/dashboard/dashboardModel.ts) | 306 | 首页运行仪表盘的**纯派生层**：把 loadOverview() 的真实快照整理成页面模型。 | fmtCount(fn), fmtPct(fn), fmtClock(fn), buildDashboardModel(fn), sparkPoints(fn), barWidth(fn), LAYER_COLOR(const), DashKpi(type), DashAlert(type), DashLayer(type), DashRuntimeRow(type), DashRecallRow(type), DashAuditRow(type), DashboardModel(type), DashTone(type) |
| [src/web/dispute/DisputePage.tsx](src/web/dispute/DisputePage.tsx) | 511 | 冲突裁决 · 按功能重构设计稿：待裁决（队列 + 旧/新对照 + 四动作）与处理记录。 | DisputePage(fn) |
| [src/web/dispute/DisputeQueue.tsx](src/web/dispute/DisputeQueue.tsx) | 83 | P7-T3 冲突裁决队列组件（批次53-R 重做：截图目标版式 = 密集表格，非卡片堆） | DisputeQueue(fn) |
| [src/web/dispute/DisputeVerdict.tsx](src/web/dispute/DisputeVerdict.tsx) | 47 | P7-T4 裁决操作组件（批次53-R 重做：截图目标版式 = 四等宽按钮 + 按钮下各一行灰注释） | DisputeVerdict(fn), VERDICTS(const) |
| [src/web/dispute/coreDispute.ts](src/web/dispute/coreDispute.ts) | 154 | 冲突裁决页（REQ-006 / P7）接真内核：队列与裁决**全部下沉到内核原子 API**（批次46-3）。 | coreConflicts(fn), verdictNote(fn), coreConflictHistory(fn), coreVerdict(fn), DisputeCtx(type), ConflictHistoryRow(type), VerdictOutcome(type) |
| [src/web/dispute/disputeEntry.tsx](src/web/dispute/disputeEntry.tsx) | 11 | 冲突裁决页（REQ-006 / P7）入口：挂载 DisputePage（批次53 起 af 化版式，p0-pagehead 旧版式类清零）。 | — |
| [src/web/dispute/labels.ts](src/web/dispute/labels.ts) | 11 | 冲突类型 → 中文标签（规格常量）。页面数据真相 = 内核账本，无演示冲突。 | CONFIRM_TYPE_LABEL(const) |
| [src/web/dispute/logic.ts](src/web/dispute/logic.ts) | 87 | 冲突裁决页（REQ-006 / P7）纯逻辑层 | initialConflictId(fn), typeLabel(fn), overdueDays(fn), isOverdue(fn), applyVerdict(fn), auditPair(fn), queueSort(fn), VerdictResult(type) |
| [src/web/dispute/types.ts](src/web/dispute/types.ts) | 47 | 冲突裁决页（REQ-006 / P7）数据模型 | ConflictRecord(type), ConflictAudit(type), ConflictType(type), Verdict(type) |
| [src/web/dispute/useDisputeMirror.ts](src/web/dispute/useDisputeMirror.ts) | 24 | 冲突裁决页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useDisputeMirror(fn), DisputeMirror(type) |
| [src/web/dispute/useToast.tsx](src/web/dispute/useToast.tsx) | 22 | 轻量 toast hook（T5）：返回展示节点与 show(msg) | useToast(fn) |
| [src/web/feedback/FeedbackForm.tsx](src/web/feedback/FeedbackForm.tsx) | 202 | 记忆反馈表单（按设计稿重建）：选择记忆 → 判断卡 → 星级 → 原因 → 提交。 | FeedbackForm(fn) |
| [src/web/feedback/FeedbackPage.tsx](src/web/feedback/FeedbackPage.tsx) | 379 | 记忆反馈（按设计稿「反馈页_设计稿_按功能重构」重建）： | FeedbackPage(fn) |
| [src/web/feedback/StatCards.tsx](src/web/feedback/StatCards.tsx) | 38 | 反馈统计 KPI（按设计稿重建）：确认 / 拒绝 / 争议 / 信任累计 / 平均评分。 | StatCards(fn) |
| [src/web/feedback/coreFeedback.ts](src/web/feedback/coreFeedback.ts) | 187 | 用户反馈页（REQ-006 / P9）接真内核：提交走 ma._feedback（17.4 trust_delta 内核计算） | coreSubmitFeedback(fn), coreListMemoryOptions(fn), coreLoadFeedbackRecords(fn), coreLoadRecallEchoes(fn), FeedbackOutcome(type), MemoryOption(type), RecallEchoRow(type) |
| [src/web/feedback/feedbackEntry.tsx](src/web/feedback/feedbackEntry.tsx) | 13 | 用户反馈页（REQ-006 / P9）入口（T1 壳） | — |
| [src/web/feedback/logic.ts](src/web/feedback/logic.ts) | 100 | 用户反馈页（REQ-006 / P9）纯逻辑层 | trustDelta(fn), validateDraft(fn), statShare(fn), composeRecord(fn), MemoryReputation(type), FeedbackStats(type) |
| [src/web/feedback/types.ts](src/web/feedback/types.ts) | 28 | 用户反馈页（REQ-006 / P9）数据模型 | FeedbackDraft(type), InjectedContext(type), FeedbackRecord(type), FeedbackAction(type) |
| [src/web/feedback/useFeedbackMirror.ts](src/web/feedback/useFeedbackMirror.ts) | 21 | 用户反馈页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useFeedbackMirror(fn), FeedbackMirror(type) |
| [src/web/feedback/useToast.tsx](src/web/feedback/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/feedbackLoop/FeedbackLoopPage.tsx](src/web/feedbackLoop/FeedbackLoopPage.tsx) | 639 | 反馈看板 · 按功能重构设计稿：总览 / 生命周期 / 指标明细。 | FeedbackLoopPage(fn) |
| [src/web/feedbackLoop/feedbackLoopEntry.tsx](src/web/feedbackLoop/feedbackLoopEntry.tsx) | 11 | 候选明细分页用 PageNav（.p0-pager）；p0.css 的令牌只作用于未在 .p7-page 内覆写的元素 | — |
| [src/web/feedbackLoop/metrics.ts](src/web/feedbackLoop/metrics.ts) | 626 | 反馈闭环验收看板 · 真实数据聚合（只读） | buildEchoLoopBoard(fn), buildFeedbackLoopSnapshot(fn), collectFeedbackLoopSnapshot(fn), FEEDBACK_WINDOW_DAYS(const), MetricValue(type), AcceptanceMetric(type), PurificationSnapshot(type), LifecycleBoard(type), EchoActionItem(type), EchoLoopBoard(type), FeedbackLoopSnapshot(type), Quality(type) |
| [src/web/growth/DedupCards.tsx](src/web/growth/DedupCards.tsx) | 142 | P14-T3 自净化侧组件：五维评分卡 + 短路嫁接流程 + 24h 统计 + 开发者调参（6.1/6.2，G7） | DedupCard(fn), ShortCircuitFlow(fn), DevTunePanel(fn) |
| [src/web/growth/EvolutionSettingsCard.tsx](src/web/growth/EvolutionSettingsCard.tsx) | 220 | M0-5：自生长进化设置卡 —— 频率可改（周期/时间）+ 参数可配 + 可行性预测。 | EvolutionSettingsCard(fn) |
| [src/web/growth/EvolutionTimelineCard.tsx](src/web/growth/EvolutionTimelineCard.tsx) | 212 | M4：进化时间线 + 参数漂移仪表（展示层，只渲染真实审计投影）。 | EvolutionTimelineCard(fn) |
| [src/web/growth/GrowthExtraCards.tsx](src/web/growth/GrowthExtraCards.tsx) | 236 | 净化生长页 · 设计稿补齐的只读卡片（阈值 / 红线 / 漂移 / 回诊 / 约束 / 成长审计）。 | ThresholdCard(fn), RedlineCard(fn), DriftCard(fn), RollbackPlanCard(fn), RunConstraintsCard(fn), GrowthAuditTable(fn) |
| [src/web/growth/GrowthPage.tsx](src/web/growth/GrowthPage.tsx) | 841 | 自我净化与生长页（REQ-009 / P14）· 真实数据接真版 | GrowthPage(fn) |
| [src/web/growth/GrowthPanels.tsx](src/web/growth/GrowthPanels.tsx) | 950 | P14-T3 自生长侧组件：指标卡 + 五项优化 + Δ 收益曲线 + 调度时间轴（7.1/7.2/13.3） | GrowthCards(fn), OptimizationList(fn), regressionStatusText(fn), RegressionTable(fn), DeltaPanel(fn), EvolutionEffectCard(fn), ScheduleTimeline(fn), AgentUsageCard(fn), RecallWeightCard(fn), FeedbackLoopCard(fn), GROWTH_EVENT_LABEL(const) |
| [src/web/growth/coreGrowth.ts](src/web/growth/coreGrowth.ts) | 179 | 自我净化与生长页（REQ-009 / P14）接真内核：优化/调度动作审计真写 storage 账本 | coreGrowthAudit(fn), coreLoadGrowthAudit(fn), coreLoadGrowthConfig(fn), coreLoadEchoConfig(fn), coreSaveEchoConfig(fn), coreSaveGrowthConfig(fn), coreRunGrowthRegression(fn), coreRunEvolution(fn), RegressionReceipt(type), EvolutionRunReceipt(type) |
| [src/web/growth/evolutionTimeline.ts](src/web/growth/evolutionTimeline.ts) | 265 | M4（收尾）：进化时间线 + 参数漂移仪表 的纯数据层。 | evolutionTimelineFromLedger(fn), rollbackStateOf(fn), driftRows(fn), recallDrift(fn), dedupDrift(fn), thresholdDrift(fn), RECALL_LABELS(const), DEDUP_LABELS(const), THRESHOLD_LABELS(const), EvolutionTimelineEntry(type), RollbackStateView(type), DriftRow(type), TimelineDecision(type), RollbackState(type) |
| [src/web/growth/growthActivity.ts](src/web/growth/growthActivity.ts) | 120 | 净化生长页 · 概览/使用审计共用的真实活动投影（只搬运账本字段，不补零、不造事件）。 | activityRows(fn), ActivityRow(type), ActivityKind(type) |
| [src/web/growth/growthEntry.tsx](src/web/growth/growthEntry.tsx) | 11 | 自我净化与生长页（REQ-009 / P14）入口 | — |
| [src/web/growth/logic.ts](src/web/growth/logic.ts) | 139 | P14 纯逻辑（T2）：五维加权 / 逐层阈值 / 短路嫁接 / 优化评估 / Δ 收益 / 调度校验 / 审计 | weightedScore(fn), layerThresholdOf(fn), isDuplicate(fn), validateWeights(fn), validateThresholds(fn), shortCircuitPath(fn), evaluateOptimizations(fn), growthDelta(fn), appendTunedPoint(fn), validateSchedule(fn), auditOptimization(fn) |
| [src/web/growth/recallLabels.ts](src/web/growth/recallLabels.ts) | 253 | 全站 UI「人话名」唯一真源（2026-11-14 用户硬性要求：UI 不出原始字段名 / JSON / 英文枚举）。 | fmtRecallWeights(fn), monitorText(fn), monitorGroupText(fn), monitorValueText(fn), monitorMetricKeys(fn), RECALL_KEY_LABEL(const), MONITOR_METRIC_TEXT(const), MONITOR_GROUP_TEXT(const), MonitorText(type) |
| [src/web/growth/spec.ts](src/web/growth/spec.ts) | 41 | 自我净化与生长页规格常量（非演示数据）：五维默认权重 / 逐层阈值 / 标签 / 调度。 | DEFAULT_WEIGHTS(const), DEFAULT_THRESHOLDS(const), DIM_LABELS(const), LAYERS(const), OPT_CONDITIONS(const), DEFAULT_SCHEDULE(const) |
| [src/web/growth/types.ts](src/web/growth/types.ts) | 199 | P14 自我净化与生长页（REQ-009 6.1/6.2/7.1/7.2/13.3）数据模型 | DedupSample(type), ShortCircuitStep(type), GrowthMetrics(type), OptimizationItem(type), ScheduleItem(type), ScheduleRunInfo(type), RegressionOutcome(type), RegressionRecord(type), GrowthReceipt(type), DeltaPoint(type), RecallSuggestionView(type), FeedbackSignalView(type), GrowthAuditEntry(type), OptState(type), DeltaMetric(type) |
| [src/web/growth/useGrowthMirror.ts](src/web/growth/useGrowthMirror.ts) | 11 | 自我净化与生长页后端镜像：growth_op 动作审计上抛（G6 fire-and-forget）。 | useGrowthMirror(fn) |
| [src/web/growth/useGrowthReal.ts](src/web/growth/useGrowthReal.ts) | 525 | 自我净化与生长页（REQ-009 / P14）· 真实数据接真层 | samplesFromMemories(fn), metricsFromLedger(fn), dedupStatsFromLedger(fn), deltaSeriesFromLedger(fn), scheduleReal(fn), regressionOutcomeFromLedger(fn), regressionRecordsFromLedger(fn), recallSuggestionFromLedger(fn), feedbackSignalFromLedger(fn), scheduleRunsFromLedger(fn), loadRealGrowthData(fn), GROWTH_REAL_DATA_SOURCE(const), RealGrowth(type), RealStorage(type) |
| [src/web/growth/useToast.tsx](src/web/growth/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/hostLlm.ts](src/web/hostLlm.ts) | 188 | 批次31 建 / 批次32 多引擎化：渲染层 LLM Provider —— 内核写路径的逐层精炼经 llm:refine IPC 代理主进程网关。 | engineBillingOf(fn), hostLlmAvailable(fn), refreshHostLlmSnapshot(fn), refreshHostLlmSnapshotOnce(fn), applyHostLlmSnapshot(fn), getHostLlmSnapshot(fn), setHostProxyAccounting(fn), getHostProxyAccounting(fn), isLocalBase(fn), createHostLlm(fn), LlmEngineView(type), LlmPresetView(type), LlmGatewaySnapshot(type) |
| [src/web/httpStorage.ts](src/web/httpStorage.ts) | 136 | 批次28-A：浏览器内核数据面 —— StorageBackend 的 HTTP 透传实现。 | fetchKernelInfo(fn), KernelUnavailableError(class), HttpStorageBackend(class), HttpStorageOptions(type), KernelInfo(type) |
| [src/web/kernel.ts](src/web/kernel.ts) | 262 | 统一内核接入口：全部页面共用同一份账本（唯一真相源）。 | getTenant(fn), bindTenant(fn), syncTenantFromHost(fn), kernelAccount(fn), setKernelStorageForTests(fn), getKernelStorage(fn), rebuildKernelForDataPlane(fn), setKernelL0ForTests(fn), getKernelWithSeed(fn), getKernel(fn), createKernelOnSameStorage(fn), rebuildKernelFromModelConfig(fn), gateJudgeFor(fn), resetKernelForTests(fn), newRequestId(fn), KERNEL_FORM(const), KernelTenant(type), KernelOverrides(type) |
| [src/web/knowledge/CloudPanels.tsx](src/web/knowledge/CloudPanels.tsx) | 383 | 云侧接入面板（P4 Notion / P5 飞书 / P7 IMA）——全部按钮都打到真 op，取不到就显原因。 | NotionPanel(fn), FeishuPanel(fn), ImaPanel(fn) |
| [src/web/knowledge/KnowledgePage.tsx](src/web/knowledge/KnowledgePage.tsx) | 708 | 知识库接入页（KB-MOUNT v1 §8，2026-12-14 按设计稿落地真实整页）。 | KnowledgePage(fn) |
| [src/web/knowledge/SyncPanel.tsx](src/web/knowledge/SyncPanel.tsx) | 296 | P6 写回与裁决面板：plan → confirm → apply → undo 全走真 op，冲突只由人工裁决。 | SyncPanel(fn) |
| [src/web/knowledge/knowledgeApi.ts](src/web/knowledge/knowledgeApi.ts) | 120 | 知识库接入页的宿主桥类型与降级： | kbInvoke(fn), fmtTime(fn), KbSourceView(type), KbStatusView(type), KbVectorSummary(type), KbOpResult(type) |
| [src/web/knowledge/knowledgeEntry.tsx](src/web/knowledge/knowledgeEntry.tsx) | 12 | 知识库接入页独立入口（KB-MOUNT v1 §8）。 | — |
| [src/web/lifecycle/LifecycleCard.tsx](src/web/lifecycle/LifecycleCard.tsx) | 89 | 生命周期页（REQ-006 / P4）选中项详情：真实字段 + 状态迁移轨 + 回执。 | LifecycleCard(fn) |
| [src/web/lifecycle/LifecyclePage.tsx](src/web/lifecycle/LifecyclePage.tsx) | 578 | 生命周期页（REQ-006 / P4）· 2026-12-04 按设计稿四页签重排 | LifecyclePage(fn) |
| [src/web/lifecycle/LifecycleProposalPanel.tsx](src/web/lifecycle/LifecycleProposalPanel.tsx) | 431 | 生命周期执行器：候选 → 审批 → 生效 → 回滚 + outbox 队列。 | LifecycleProposalPanel(fn), GovernanceStats(type) |
| [src/web/lifecycle/ParamPanel.tsx](src/web/lifecycle/ParamPanel.tsx) | 116 | 生命周期页（REQ-006 / P4）调参面板：本地即时预览，页面层合并写入。 | ParamPanel(fn) |
| [src/web/lifecycle/constants.ts](src/web/lifecycle/constants.ts) | 4 | 生命周期阈值常量（9.10.1）。列表数据真相 = 内核账本，无演示记忆。 | N_DAYS(const), M_DAYS(const) |
| [src/web/lifecycle/coreLifecycle.ts](src/web/lifecycle/coreLifecycle.ts) | 170 | 生命周期页（REQ-006 / P4）接真内核：迁移/调参/批量统一走 ma._memoryOp | deriveStatus(fn), toLifecycleRecord(fn), coreListLifecycle(fn), coreLifeOp(fn), DECAY_TO_STATUS(const), STATUS_TO_DECAY(const) |
| [src/web/lifecycle/labels.ts](src/web/lifecycle/labels.ts) | 39 | 生命周期页中文标签：状态/温度只在一处维护，避免表格、详情、日志各写一套。 | statusLabel(fn), tempLabel(fn), isPersistedStatus(fn), STATUS_ORDER(const), PERSISTED_STATUS_ORDER(const), STATUS_LABEL(const), TEMP_LABEL(const) |
| [src/web/lifecycle/lifecycleEntry.tsx](src/web/lifecycle/lifecycleEntry.tsx) | 12 | 生命周期页（REQ-010 / P4）入口：挂载 LifecyclePage。 | — |
| [src/web/lifecycle/lifecycleFilter.ts](src/web/lifecycle/lifecycleFilter.ts) | 19 | 生命周期页（REQ-006 / P4）· 分页纯逻辑 | pagedList(fn), LIFECYCLE_DEFAULT_PAGE_SIZE(const), LIFECYCLE_PAGE_SIZES(const), LifecyclePageSize(type) |
| [src/web/lifecycle/lifecycleOpApi.ts](src/web/lifecycle/lifecycleOpApi.ts) | 113 | 生命周期页 · 执行器桥（2026-11-30） | planLifecycle(fn), approveLifecycle(fn), applyLifecycle(fn), loadLifecycleOutbox(fn), undoLifecycleAction(fn), LifecyclePlanRow(type), LifecyclePlan(type), LifecycleApproval(type), LifecycleApproveResult(type), LifecycleApplyResult(type), LifecycleOutboxPending(type), LifecycleOutboxState(type), LifecycleUndoResult(type) |
| [src/web/lifecycle/logic.ts](src/web/lifecycle/logic.ts) | 92 | 生命周期页（REQ-006 / P4）纯逻辑层 | freshnessPreview(fn), canMigrate(fn), importanceLevel(fn), staleCheck(fn), applyLifecycle(fn), STATUS_FLOW(const) |
| [src/web/lifecycle/types.ts](src/web/lifecycle/types.ts) | 59 | 生命周期页（REQ-006 / P4）数据模型 | LifecycleFieldPresence(type), LifecycleRecord(type), OpResult(type), MemoryStatus(type), DecayClass(type), LifeOp(type) |
| [src/web/lifecycle/useLifecycleMirror.ts](src/web/lifecycle/useLifecycleMirror.ts) | 14 | 生命周期页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useLifecycleMirror(fn), LifecycleMirror(type) |
| [src/web/lifecycle/useToast.tsx](src/web/lifecycle/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/login/LoginPage.tsx](src/web/login/LoginPage.tsx) | 275 | 登录页（D7）：常规桌面登录形态（应用标识 + 账号 + 密码 + 登录按钮），走真实 POST /api/login。 | LoginPage(fn) |
| [src/web/login/loginEntry.tsx](src/web/login/loginEntry.tsx) | 18 | 登录页入口（login.html）：真实 /api/login，会话写入 localStorage（session:realpage）。 | — |
| [src/web/logs/LogCards.tsx](src/web/logs/LogCards.tsx) | 552 | REQ-011 T3 日志列表（§2.2）+ 异常聚合卡（§2.3）+ 审计 modal（R-LOG6，按 request_id 真查内核账本）+ L0 授权卡（§2.4） | LogTable(fn), ErrorAggr(fn), AuditModal(fn), L0AuthCard(fn), LogTableProps(type), L0AuthCardProps(type) |
| [src/web/logs/LogFilterBar.tsx](src/web/logs/LogFilterBar.tsx) | 133 | REQ-011 T3 过滤区（§2.1 六维）：字段竖排 + 级别分段 + 动作分组弹层。 | LogFilterBar(fn) |
| [src/web/logs/LogsPage.tsx](src/web/logs/LogsPage.tsx) | 277 | 日志记录页（REQ-011 / P15）· 设计稿版式：页头元信息 + 四页签 + 事件流/异常/L0。 | LogsPage(fn) |
| [src/web/logs/coreLogs.ts](src/web/logs/coreLogs.ts) | 181 | 日志记录页（REQ-011 / P15）接真内核：审计流存内核 InMemoryStorage（append-only）， | toLogEntry(fn), coreLoadLogs(fn), coreAuditChain(fn), coreL0Browse(fn) |
| [src/web/logs/labels.ts](src/web/logs/labels.ts) | 100 | 日志页展示标签（规格常量）。日志数据真相 = 内核审计账本，无演示日志。 | actionCategory(fn), ACTION_LABEL(const), FORM_LABEL(const), LEVEL_LABEL(const), ACTION_CATEGORY(const), ACTION_GROUPS(const), ActionCategory(type) |
| [src/web/logs/logic.ts](src/web/logs/logic.ts) | 185 | 日志记录页（REQ-011 / P15）纯逻辑层 | ensureRequestId(fn), classifyError(fn), aggrErrors(fn), aggrErrorsAll(fn), unclassifiedErrors(fn), filterLogs(fn), l0Precheck(fn), l0Record(fn), canDeleteAudit(fn), ERROR_TARGET(const), ERROR_TARGET_ROUTE(const), L0_MAX_FAIL(const), L0_LOCK_MS(const), L0_MIN_LEN(const), ErrorTargetRoute(type), ErrorAggrItem(type) |
| [src/web/logs/logsEntry.tsx](src/web/logs/logsEntry.tsx) | 11 | 日志记录页（REQ-011 / P15）入口 | — |
| [src/web/logs/types.ts](src/web/logs/types.ts) | 60 | 日志记录页（REQ-011 / P15）数据模型 | LogEntry(type), LogFilter(type), L0State(type), LogLevel(type), LogForm(type), LogAction(type), ErrorKind(type) |
| [src/web/logs/useToast.tsx](src/web/logs/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/main.tsx](src/web/main.tsx) | 19 | 概览页入口（index.html）：批次57-B 按 Stratum A 版式整页重做（总览工作台），替换旧 .ovx 首页。 | — |
| [src/web/mcp/McpPage.tsx](src/web/mcp/McpPage.tsx) | 204 | MCP 接入页（2026-11-21 新增；2026-12 按设计稿收敛口径与版式） | McpPage(fn) |
| [src/web/mcp/mcpEntry.tsx](src/web/mcp/mcpEntry.tsx) | 11 | MCP 接入页入口（2026-11-21）：独立页面挂载点。 | — |
| [src/web/memory/DerivedProfileStrip.tsx](src/web/memory/DerivedProfileStrip.tsx) | 79 | 派生画像卡（ECHO-LOOP v2 · E6 §7.4）：个人记忆页顶部的只读聚合。 | DerivedProfileStrip(fn) |
| [src/web/memory/LayerFilterBar.tsx](src/web/memory/LayerFilterBar.tsx) | 112 | 层级页单层过滤条（设计稿 2026-12-04）：搜索 / 类型 / 状态 / 更新日期 / 来源。 | LayerFilterBar(fn), LayerPager(fn) |
| [src/web/memory/LayerMemoryTable.tsx](src/web/memory/LayerMemoryTable.tsx) | 102 | 层级页“单层单表”（设计稿 2026-12-04）：记忆 / 层内容 / 类型 / 重要度 / 标记 / 状态 / 更新。 | LayerMemoryTable(fn) |
| [src/web/memory/MemoryActions.tsx](src/web/memory/MemoryActions.tsx) | 80 | 记忆管理页（REQ-006 / P8）操作区（T4） | MemoryActions(fn) |
| [src/web/memory/MemoryDrawer.tsx](src/web/memory/MemoryDrawer.tsx) | 160 | 记忆管理页详情/编辑抽屉（T5） | MemoryDrawer(fn) |
| [src/web/memory/MemoryLayeredPage.tsx](src/web/memory/MemoryLayeredPage.tsx) | 892 | 记忆层级管理页（REQ-006 / P8 · 19.11） | MemoryLayeredPage(fn), LayerId(type) |
| [src/web/memory/MemoryManagementPage.tsx](src/web/memory/MemoryManagementPage.tsx) | 1406 | 记忆管理统一视图（设计稿：记忆 / 待处理 / 分层三页签）：11 列账本 + 待处理队列 + 分层卡片 + 内嵌详情。 | MemoryGrid(fn), MemoryManagementPage(fn), COL_WIDTHS_DEFAULT(const), COL_WIDTHS_KEY(const) |
| [src/web/memory/MemoryPage.tsx](src/web/memory/MemoryPage.tsx) | 177 | 记忆库管理页（REQ-006 / P8）· 完整编排（T5） | MemoryPage(fn) |
| [src/web/memory/MemoryRow.tsx](src/web/memory/MemoryRow.tsx) | 84 | 记忆管理页（REQ-006 / P8）单行（T3） | MemoryRow(fn) |
| [src/web/memory/MemoryTable.tsx](src/web/memory/MemoryTable.tsx) | 255 | 记忆管理页（REQ-006 / P8）列表（T3）+ 过滤 + 分页 + 可拖拽列宽 | MemoryTable(fn), TYPE_OPTIONS(const), STATUS_OPTIONS(const), SOURCE_OPTIONS(const), MemoryTableFilterState(type), PageSize(type) |
| [src/web/memory/PersonalMemoryPane.tsx](src/web/memory/PersonalMemoryPane.tsx) | 401 | 个人记忆双窗（第一轮本机闭环 + 第二轮跨端同步）：左「已确认」/ 右「收件箱」。 | PersonalMemoryPane(fn), PersonalPaneProps(type) |
| [src/web/memory/backup.ts](src/web/memory/backup.ts) | 115 | 记忆库管理页 · 自动备份（P8 扩展）：渲染层经 hostCall 走 preload IPC 调主进程备份能力。 | backupAvailable(fn), backupGetConfig(fn), backupSaveConfig(fn), backupChooseDir(fn), backupRunNow(fn), backupList(fn), BACKUP_KIND_LABEL(const), BackupConfigView(type), BackupItem(type), BackupRunReceipt(type), BackupKind(type), BackupOpResult(type) |
| [src/web/memory/coreMemoryOps.ts](src/web/memory/coreMemoryOps.ts) | 430 | 记忆管理页（REQ-006 / P8）接真内核：17.3 九操作统一走 ma._memoryOp。 | getStorage(fn), deriveMemoryStatus(fn), toRecord(fn), coreApplyOp(fn), storageLocation(fn), openMemoryFile(fn), coreListMemories(fn), loadAgentMemoryCandidates(fn), splitAgentIngest(fn), coreLayerPolicy(fn), coreUpdateContent(fn), coreBrowse(fn), AgentMemoryCandidate(type), AgentIngestSplit(type), LayerPolicySnapshot(type), DerivedMemoryStatus(type) |
| [src/web/memory/dataRoot.ts](src/web/memory/dataRoot.ts) | 90 | 数据存放位置（批次6）：记忆库/采集游标/日志/MCP 令牌/备份配置等全部数据挂在用户选定目录。 | dataRootAvailable(fn), getDataRoot(fn), openDataRoot(fn), changeDataRoot(fn), restoreDefaultDataRoot(fn), AuditLogInfo(type), DataRootInfo(type), DataRootChangeResult(type) |
| [src/web/memory/layerFilter.ts](src/web/memory/layerFilter.ts) | 69 | 记忆层级管理页（19.11）· 每层 L0-L6 的过滤 + 分页纯逻辑 | initialLayerSource(fn), filterLayerPaged(fn), LAYER_DEFAULT_PAGE_SIZE(const), LAYER_PAGE_SIZES(const), LAYER_DEFAULT_FILTER(const), LayerFilterState(type) |
| [src/web/memory/layerLabels.ts](src/web/memory/layerLabels.ts) | 58 | 层级页中文展示标签：只做 UI 文案映射，不改变内核真实枚举。 | typeLabel(fn), statusLabel(fn), sourceLabel(fn), TYPE_LABEL(const), STATUS_LABEL(const), STATUS_FILTER_OPTIONS(const), TYPE_FILTER_OPTIONS(const) |
| [src/web/memory/logic.ts](src/web/memory/logic.ts) | 113 | 记忆管理页（REQ-006 / P8）纯逻辑层 | decayClass(fn), sortMemories(fn), summarizeContent(fn), applyOp(fn), OP_TOAST(const) |
| [src/web/memory/memoryEntry.tsx](src/web/memory/memoryEntry.tsx) | 12 | 记忆管理页入口：六标签统一视图（全部 / 个人 / 分层 / 冲突 / 待重放 / L0）。 | — |
| [src/web/memory/memoryFilter.ts](src/web/memory/memoryFilter.ts) | 123 | 记忆管理页（REQ-006 / P8）· 过滤 + 分页纯逻辑 | parseStatusParam(fn), initialMemoryFilter(fn), isCollected(fn), filterMemories(fn), filterAndPaged(fn), MEMORY_STATUS_VALUES(const), MemoryFilter(type) |
| [src/web/memory/memoryLayeredEntry.tsx](src/web/memory/memoryLayeredEntry.tsx) | 11 | 记忆层级管理页入口（REQ-006 / P8 · 19.11） | — |
| [src/web/memory/personalEntry.tsx](src/web/memory/personalEntry.tsx) | 42 | 个人记忆独立页入口（批次57）：记忆库页签精简后 PersonalMemoryPane 的新宿主。 | PersonalMemoryStandalonePage(fn) |
| [src/web/memory/types.ts](src/web/memory/types.ts) | 104 | 记忆管理页（REQ-006 / P8）数据模型 | MemoryRecord(type), OpResult(type), MemoryStoreLocation(type), MemoryStatus(type), DecayClass(type), MemoryType(type), MemoryOp(type) |
| [src/web/memory/useMemoryMirror.ts](src/web/memory/useMemoryMirror.ts) | 19 | 记忆管理页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useMemoryMirror(fn), MemoryMirror(type) |
| [src/web/memory/useToast.tsx](src/web/memory/useToast.tsx) | 22 | 轻量 toast hook（T5）：返回展示节点与 show(msg) | useToast(fn) |
| [src/web/mirrorClient.ts](src/web/mirrorClient.ts) | 135 | REQ-006 端壳 mirror 客户端（G6 审计上抛）：fire-and-forget，失败可观测。 | mirrorBackendUrl(fn), getLastMirrorFailure(fn), resetMirrorFailures(fn), subscribeMirrorFailure(fn), mirrorReport(fn), mirrorFetch(fn) |
| [src/web/models/BillingPanel.tsx](src/web/models/BillingPanel.tsx) | 213 | 批次48 A31-c/A31-d：模型页「厂商余额与手工兜底」面板。 | BillingPanel(fn), ManualPatch(type) |
| [src/web/models/LlmUsageTable.tsx](src/web/models/LlmUsageTable.tsx) | 118 | P13-T3 LLM 四用途表：本地/网络复选 + 端点/Key 脱敏槽 + 温度 + 超时 + fallback 恒开（R1/R2/R3/R4） | LlmUsageTable(fn) |
| [src/web/models/ModelsPage.tsx](src/web/models/ModelsPage.tsx) | 495 | 大模型配置页（REQ-009 / P13）T4 编排 | ModelsPage(fn) |
| [src/web/models/ProxyPanel.tsx](src/web/models/ProxyPanel.tsx) | 180 | P13-T3 反代理面板：来源映射表 + 来源单选 + auto/manual 模式 + price_cap/cost_cap/预算条（19.8 / R7–R12） | ProxyPanel(fn), ProxyState(type) |
| [src/web/models/VectorCard.tsx](src/web/models/VectorCard.tsx) | 102 | P13-T3 向量模型卡：切换联动 dims/deploy；换维度需保存后按新维度重建（R5）。 | VectorCard(fn) |
| [src/web/models/catalog.ts](src/web/models/catalog.ts) | 37 | P13 大模型配置页：规格常量（向量模型 + 四用途默认参数）。 | defaultUsage(fn), VECTOR_MODELS(const), DEFAULT_VECTOR_KEY(const), USAGE_KEYS(const), USAGE_LABELS(const), DEFAULT_USAGES(const) |
| [src/web/models/coreModels.ts](src/web/models/coreModels.ts) | 292 | 大模型配置页（REQ-009 / P13）接真内核： | coreLoadSources(fn), coreVectorCount(fn), coreSimulateAuto(fn), coreLoadProxyCaps(fn), coreSaveProxyCaps(fn), coreSaveConfig(fn), coreVectorProbe(fn), coreAuditTail(fn), SimulateOutcome(type), SaveConfigOutcome(type), VectorProbeResult(type) |
| [src/web/models/logic.ts](src/web/models/logic.ts) | 130 | P13 纯逻辑（T2）：向量模型信息 / Key 脱敏 / 用途校验 / 反代理择优与审计 | vectorInfo(fn), maskKey(fn), rebuildEta(fn), validateUsage(fn), proxyBudgetOf(fn), remainingOf(fn), proxyEligible(fn), validatePriceCap(fn), autoPick(fn), manualPick(fn), auditProxy(fn), FALLBACK_ALWAYS_ON(const), ProxyPick(type) |
| [src/web/models/modelConfig.ts](src/web/models/modelConfig.ts) | 168 | 模型配置真落盘（Phase C3）：向量模型/维度是内核构造参数，保存后必须参与 getKernel 装配。 | tenantStorageKey(fn), readModelConfig(fn), writeModelConfig(fn), configuredVectorDim(fn), configuredUsagePolicy(fn), sanitizeUsages(fn), hydrateUsages(fn), clearModelConfig(fn), APPLIED_LLM_USAGES(const), ARCHIVED_LLM_USAGES(const), ModelConfig(type), UsageExecutionPolicy(type), PersistedUsage(type) |
| [src/web/models/modelsEntry.tsx](src/web/models/modelsEntry.tsx) | 11 | 大模型配置页（REQ-009 / P13）入口 | — |
| [src/web/models/types.ts](src/web/models/types.ts) | 71 | P13 大模型配置页（REQ-009 13.2 / 19.8）数据模型 | VectorModelInfo(type), UsageConfig(type), ProxySource(type), ProxyCallAuditEntry(type), ModelConfigAuditEntry(type), VectorModelKey(type), LlmUsage(type), ProxyTier(type), ProxySelectMode(type), ProxyAuditEntry(type) |
| [src/web/models/useToast.tsx](src/web/models/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/monitor/AlertTimeline.tsx](src/web/monitor/AlertTimeline.tsx) | 72 | P6-T3 告警时间线（设计稿 12.2：时间 / 级别 / 消息 / 来源 / 处置 / 审计） | AlertTimeline(fn) |
| [src/web/monitor/MetricGrid.tsx](src/web/monitor/MetricGrid.tsx) | 146 | P6-T3 指标表（设计稿 12.1：8 组 22 项 · 搜索 / 只看异常 / 分组 / 行展开） | MetricGrid(fn) |
| [src/web/monitor/MonitorPage.tsx](src/web/monitor/MonitorPage.tsx) | 451 | 监控告警页（REQ-006 / P6 · 设计稿 按功能重构：总览 / 指标 / 告警 / 后台任务） | MonitorPage(fn) |
| [src/web/monitor/coreMonitor.ts](src/web/monitor/coreMonitor.ts) | 39 | 监控仪表盘（REQ-006 / P6）接真内核：告警时间线读真实账本（action='monitor_alert'，只读回放，不再灌种子）。 | coreLoadAlerts(fn), coreRaiseAlert(fn) |
| [src/web/monitor/logic.ts](src/web/monitor/logic.ts) | 126 | 监控仪表盘（REQ-006 / P6）纯逻辑层 | evalLevel(fn), inWindow(fn), filterAlerts(fn), groupMetrics(fn), metricValueLabel(fn), metricStatus(fn), attentionFromMetrics(fn), alertsFromMetrics(fn), mergeAlerts(fn), percentile(fn), levelBadge(fn), MONITOR_GROUP_ORDER(const) |
| [src/web/monitor/monitorEntry.tsx](src/web/monitor/monitorEntry.tsx) | 13 | 监控仪表盘（REQ-006 / P6）入口（T1 壳） | — |
| [src/web/monitor/operationState.ts](src/web/monitor/operationState.ts) | 196 | REQ-013 / C5：异步操作真实状态机（借鉴 dsh-hindsight 的 operation 状态语义）。 | classifyOperationOutcome(fn), isTerminal(fn), shouldKeepPolling(fn), nextPollDelay(fn), operationLabel(fn), summarizeOperations(fn), operationEntriesFromAudits(fn), operationStatusFromAudits(fn), pollOperationUntilTerminal(fn), OPERATION_ACTION_SPECS(const), OperationEntry(type), OperationStatus(type) |
| [src/web/monitor/options.ts](src/web/monitor/options.ts) | 28 | 监控页宿主 Agent 筛选选项（批次48 A25：只由真实账本派生，不内置占位 agent 名）。 | agentOptionsFromLedger(fn), ALL_AGENTS_OPTION(const) |
| [src/web/monitor/types.ts](src/web/monitor/types.ts) | 61 | 监控仪表盘（REQ-006 / P6）数据模型 | MetricCard(type), AttentionItem(type), AlertItem(type), MonitorFilter(type), AlertLevel(type), AttentionTarget(type) |
| [src/web/monitor/useMonitorMirror.ts](src/web/monitor/useMonitorMirror.ts) | 13 | 监控仪表盘后端镜像：挂载视图上抛（G6 fire-and-forget，monitor_view）。 | useMonitorMirror(fn) |
| [src/web/monitor/useMonitorReal.ts](src/web/monitor/useMonitorReal.ts) | 536 | 监控仪表盘（REQ-006 / P6）· 真实数据接真层 | percentile(fn), applyMonitorStats(fn), applyMonitorOps(fn), metricsFromLedger(fn), summaryFromLedger(fn), realLoadAlerts(fn), recallActivityFromAudits(fn), loadRealMonitorData(fn), MONITOR_REAL_DATA_SOURCE(const), MonitorStats(type), MonitorOps(type), SummaryStat(type), RecallBucket(type), RecallActivity(type), RealMonitor(type), RealStorage(type) |
| [src/web/monitor/useToast.tsx](src/web/monitor/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/overview/McpSwitchAlert.tsx](src/web/overview/McpSwitchAlert.tsx) | 72 | 首页「客户端 MCP 开关」提示条（T3 展示层 · 落点①）。 | McpSwitchAlert(fn), McpSwitchAlertProps(type) |
| [src/web/overview/Overview.tsx](src/web/overview/Overview.tsx) | 136 | REQ-003 + REQ-005 配合展示（通览演示页） | Overview(fn) |
| [src/web/overview/OverviewPage.tsx](src/web/overview/OverviewPage.tsx) | 1157 | 首页总览工作台（STRATUM 1:1 复刻 · 设计真源 stratum-a-full.html pg-home）： | deriveHomeView(fn), OverviewPage(fn), HomeDerived(type) |
| [src/web/overview/overviewEntry.tsx](src/web/overview/overviewEntry.tsx) | 20 | REQ-003 + REQ-005 通览演示页入口 | — |
| [src/web/params/AppShellCard.tsx](src/web/params/AppShellCard.tsx) | 154 | 阶段 A · 参数页「后台常驻」卡片：托盘常驻 + 开机自启两个二选一开关。 | AppShellCard(fn) |
| [src/web/params/AuditSyncCard.tsx](src/web/params/AuditSyncCard.tsx) | 83 | 参数页「审计与同步」只读卡：签名封存读真实服务端 integrity，租户来自内核， | AuditSyncCard(fn) |
| [src/web/params/DevPanel.tsx](src/web/params/DevPanel.tsx) | 105 | P5-T3 开发者模式（折叠面板，暴露底层参数；2.4.3 / 2.4.1 / 15.3 / 9.10 / 15.1） | DevPanel(fn) |
| [src/web/params/EchoLoopCard.tsx](src/web/params/EchoLoopCard.tsx) | 194 | ECHO-LOOP v2 上线开关卡（E6 收尾）：把此前只存在于 growth:v1 账本里的 echo 段 | presetEcho(fn), EchoLoopCard(fn) |
| [src/web/params/KbManagementCard.tsx](src/web/params/KbManagementCard.tsx) | 277 | 全局参数页 · 数据位置 / 自动备份（可分段渲染，系统页拆成两张独立卡）。 | KbManagementCard(fn) |
| [src/web/params/KbPolicyTable.tsx](src/web/params/KbPolicyTable.tsx) | 34 | P5-T3 知识库策略表（17.6 六类）—— 阶段5-E / B9：内核 policyFor() 的只读镜像。 | KbPolicyTable(fn) |
| [src/web/params/LlmEngineCard.tsx](src/web/params/LlmEngineCard.tsx) | 356 | 全局参数页 · LLM 精炼引擎卡片（批次31 建 / 批次32 多引擎化）：任意多家 OpenAI 兼容引擎（预设快选或自定义）， | LlmEngineCard(fn) |
| [src/web/params/NormalConfigCard.tsx](src/web/params/NormalConfigCard.tsx) | 159 | P5-T3 普通配置卡（17.6 文案化，G7 不暴露参数名） | NormalConfigCard(fn) |
| [src/web/params/ParamsPage.tsx](src/web/params/ParamsPage.tsx) | 334 | 全局参数页（REQ-006 / P5）T4 编排 | ParamsPage(fn) |
| [src/web/params/RecallEnhanceCard.tsx](src/web/params/RecallEnhanceCard.tsx) | 44 | S5（2026-12-08）· 参数页「召回增强」卡片：时间索引 / 实体图扩展。 | RecallEnhanceCard(fn) |
| [src/web/params/RecallHardCard.tsx](src/web/params/RecallHardCard.tsx) | 392 | 批次62 · 参数页「硬前置召回」卡片：A 宿主钩子 / B 内置 LLM 网关 / C MCP 内核门禁。 | RecallHardCard(fn) |
| [src/web/params/RefineQueueCard.tsx](src/web/params/RefineQueueCard.tsx) | 215 | 参数页 · L2–L6 后台补炼队列卡（批次39）。 | RefineQueueCard(fn) |
| [src/web/params/ReflectFlagsCard.tsx](src/web/params/ReflectFlagsCard.tsx) | 167 | S1（2026-12-07）· 参数页「反思开关」卡片；S4（2026-12-08）补灰度档位、shadow 抽样与一键回退。 | ReflectFlagsCard(fn) |
| [src/web/params/ShareCard.tsx](src/web/params/ShareCard.tsx) | 179 | 参数页「跨 Agent 共享」卡片（不新增独立页面）。 | ShareCard(fn) |
| [src/web/params/ShareDrawer.tsx](src/web/params/ShareDrawer.tsx) | 142 | 共享投影抽屉：只读文件清单 + 规则块 diff + 导入预演。 | ShareDrawer(fn) |
| [src/web/params/SyncTeamCard.tsx](src/web/params/SyncTeamCard.tsx) | 47 | 参数页「同步与团队」只读卡（批次63）。 | SyncTeamCard(fn) |
| [src/web/params/WarmupProgress.tsx](src/web/params/WarmupProgress.tsx) | 69 | P2.5（2026-12-05）：dense 全量预热的进度条——只在「正在跑 / 已排期 / 异常停止」时出现。 | WarmupProgress(fn) |
| [src/web/params/appShell.ts](src/web/params/appShell.ts) | 65 | 阶段 A · 参数页两个开关（托盘常驻 / 开机自启）的渲染层桥。 | appShellAvailable(fn), appShellState(const), appShellSet(const), AppShellStateView(type), AppShellPatch(type), AppShellResult(type) |
| [src/web/params/coreParams.ts](src/web/params/coreParams.ts) | 151 | 全局参数页（REQ-006 / P5）接真内核：参数快照存内核 preference 记忆（params:v1: JSON， | normalizeReflectConfig(fn), coreLoadParams(fn), coreSaveParams(fn) |
| [src/web/params/defaults.ts](src/web/params/defaults.ts) | 88 | 全局参数页默认值与展示标签（规格常量；用户保存后以内核 preference 快照为真相）。 | kernelKbPolicies(fn), DEFAULT_CONFIG(const), SPEED_LABEL(const), RETENTION_LABEL(const), IMPORTANCE_LABEL(const), CATEGORY_LABEL(const), DEFAULT_KB_POLICIES(const), DEFAULT_DEV(const), LEVEL_MAPPING(const) |
| [src/web/params/echoLoopPendingSave.ts](src/web/params/echoLoopPendingSave.ts) | 32 | 2027-01-01（用户事故）：参数页有两个保存——页头全局「保存」（写 params 快照）与 | registerEchoLoopFlush(fn), hasEchoLoopPending(fn), flushEchoLoopPending(fn), EchoLoopFlushResult(type) |
| [src/web/params/llmEngine.ts](src/web/params/llmEngine.ts) | 86 | 全局参数页 · LLM 精炼引擎桥（批次31 建 / 批次32 多引擎化）：渲染层经宿主桥走 llm:* IPC 调主进程网关。 | llmEngineAvailable(fn), llmGetConfig(fn), llmSaveConfig(fn), llmTestEngine(fn), LlmEnginePatch(type), LlmConfigPatch(type), LlmTestResult(type) |
| [src/web/params/logic.ts](src/web/params/logic.ts) | 96 | 全局参数页（REQ-006 / P5）纯逻辑层 | speedToHalfLife(fn), retentionToArchive(fn), validateWeights(fn), payloadOrdered(fn), validateKbRow(fn), validateNM(fn), validateUnitPrice(fn), validateProxyQuota(fn), validateAll(fn), validateWarnings(fn), auditParams(fn) |
| [src/web/params/paramsEntry.tsx](src/web/params/paramsEntry.tsx) | 11 | 全局参数页（REQ-006 / P5）入口 | — |
| [src/web/params/recallHard.ts](src/web/params/recallHard.ts) | 83 | 批次62 · 硬前置召回 A/B/C 三层开关的渲染层桥。 | recallHardAvailable(fn), recallHardState(const), recallHardSet(const), RecallHardStateView(type), RecallHardResult(type) |
| [src/web/params/refineQueue.ts](src/web/params/refineQueue.ts) | 148 | 批次39 · L2–L6 后台补炼队列的渲染层桥：状态读（需会话）/ 开关与补炼与重试失败行（仅管理员）。 | refineStopRows(fn), refineQueueAvailable(fn), REFINE_STOP_LABELS(const), refineStopLabel(const), refineQueueState(const), refineQueueSetEnabled(const), refineQueueBackfill(const), refineQueueRetryFailed(const), refineQueueSetCap(const), RefineQueueSummary(type), RefineQueueView(type), RefineEnqueueReport(type), RefineResult(type) |
| [src/web/params/sharePort.ts](src/web/params/sharePort.ts) | 53 | 跨 Agent 共享投影的页面端口：单一 IPC 通道 share:invoke。 | sharePort(const), ShareUnavailableError(class), ShareConfigEnvelope(type), RulePreview(type) |
| [src/web/params/types.ts](src/web/params/types.ts) | 82 | 全局参数页（REQ-006 / P5）数据模型 | ReflectConfig(type), NormalConfig(type), KbPolicyRow(type), DevParams(type), ForgetSpeed(type), Retention(type), ImportanceLevel(type), ReflectRing(type) |
| [src/web/params/useParamsMirror.ts](src/web/params/useParamsMirror.ts) | 19 | 全局参数页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useParamsMirror(fn), ParamsMirror(type) |
| [src/web/params/useToast.tsx](src/web/params/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/reflect/ReflectPage.tsx](src/web/reflect/ReflectPage.tsx) | 1106 | — | ReflectPage(fn) |
| [src/web/reflect/reflectApi.ts](src/web/reflect/reflectApi.ts) | 221 | — | runReflect(fn), approveReflect(fn), loadReflectProposals(fn), executeReflectWriteback(fn), persistReflectDraft(fn), searchReflections(fn), loadReflectHistory(fn), loadReflectDirective(fn), saveReflectDirective(fn), loadReflectDirectiveHistory(fn), loadReflectSlo(fn), sendReflectFeedback(fn), ReflectHistory(type), ReflectQuery(type), ReflectApprovalIssued(type), ReflectApprovalItem(type), ReflectProposalsPayload(type), ReflectWritebackResult(type), ReflectPersistResult(type), ReflectSearchHit(type), ReflectSearchPayload(type), ReflectDirective(type), ReflectDirectiveHistoryItem(type), ReflectDirectivePayload(type), ReflectSloPayload(type), ReflectPayload(type), ReflectionDraftKind(type) |
| [src/web/reflect/reflectEntry.tsx](src/web/reflect/reflectEntry.tsx) | 11 | — | — |
| [src/web/retrieval/AuditTrailCard.tsx](src/web/retrieval/AuditTrailCard.tsx) | 63 | 检索页「审计链路上下文」卡（阶段5-A / A15 接线）。 | AuditTrailCard(fn) |
| [src/web/retrieval/BudgetPanel.tsx](src/web/retrieval/BudgetPanel.tsx) | 166 | REQ-012 T5 右侧栏三块：Token 预算（R9 三档 + 分段量表）· 召回漏斗 · 裁剪明细。 | TokenBudgetCard(fn), FunnelCard(fn), TrimCard(fn), BudgetPanel(fn) |
| [src/web/retrieval/ContextPanel.tsx](src/web/retrieval/ContextPanel.tsx) | 74 | REQ-012 T5 命中上下文（§4）：正文 → 命中原因 → 只读参数 → 查看/反馈。 | ContextPanel(fn) |
| [src/web/retrieval/ModeBanner.tsx](src/web/retrieval/ModeBanner.tsx) | 78 | REQ-012 T5 生效横幅（§2）：一条蓝色场景带 —— 场景徽标 + 该场景的硬口径（重排/预算/纪律）， | ModeBanner(fn) |
| [src/web/retrieval/ModeFeedbackCard.tsx](src/web/retrieval/ModeFeedbackCard.tsx) | 108 | P2-8 §3.4：结果页「这次模式选对了吗？」👍/👎，👎 需选原因后提交。 | ModeFeedbackCard(fn) |
| [src/web/retrieval/QueryBar.tsx](src/web/retrieval/QueryBar.tsx) | 226 | REQ-012 T3 查询条（定稿）：查询行「输入 + 场景 + 项目 + 检索」+ 模式行（§3.1 自动/手动二元分段） | QueryBar(fn), QueryBarValue(type) |
| [src/web/retrieval/RecentRecallsCard.tsx](src/web/retrieval/RecentRecallsCard.tsx) | 84 | 检索页右侧栏「最近召回」：直接读账本 recall 审计行（时间 / query 摘要 / 命中 / 注入 t）， | fmtClock(fn), RecentRecallsCard(fn), RecentPhase(type) |
| [src/web/retrieval/ResultList.tsx](src/web/retrieval/ResultList.tsx) | 61 | REQ-012 T4 结果列表（定稿结果行）：分数 + 正文/元信息 + 行内操作；Top 5 默认，加载更多至 10。 | ResultList(fn) |
| [src/web/retrieval/ResultRow.tsx](src/web/retrieval/ResultRow.tsx) | 81 | REQ-012 T4 结果行（定稿·紧凑版）：分数徽标 + 命中正文（默认一行）+ 元信息（id · 温度 · 新鲜/重要/置信） | ResultRow(fn) |
| [src/web/retrieval/RetrievalPage.tsx](src/web/retrieval/RetrievalPage.tsx) | 564 | 检索页（REQ-012）· 三标签：检索工作台 / 最近查询 / 规则 | RetrievalPage(fn) |
| [src/web/retrieval/coreEngine.ts](src/web/retrieval/coreEngine.ts) | 374 | REQ-012 接真内核引擎（T7）：与 fakeEngine 同签名（async），内部走 memagent-core ma.recall | coreReorderMemory(fn), coreEngine(fn), coreLastRecall(fn), coreRecentRecalls(fn), beijingDayStart(fn), coreRecallHistory(fn), ALL_PROJECTS_SCOPE(const), EngineResult(type), EngineOptions(type), LastRecallSnapshot(type) |
| [src/web/retrieval/coreModeFeedback.ts](src/web/retrieval/coreModeFeedback.ts) | 74 | P2-8 §3.4 模式反馈真实落盘：写内核审计 action=mode_feedback。 | normalizeExpectedMode(fn), coreSubmitModeFeedback(fn), MODE_FEEDBACK_REASONS(const), EXPECTED_MODES(const), ModeFeedbackInput(type), ModeFeedbackVerdict(type), ModeFeedbackReason(type), ModeFeedbackOutcome(type) |
| [src/web/retrieval/coreRankFeedback.ts](src/web/retrieval/coreRankFeedback.ts) | 33 | 排序反馈（2026-11-26，方案 MODE-FEEDBACK-TARGET-FIELD.md §2.2）： | coreSubmitRankFeedback(fn), RankFeedbackInput(type), RankFeedbackOutcome(type) |
| [src/web/retrieval/logic.ts](src/web/retrieval/logic.ts) | 154 | 检索页（REQ-012）纯逻辑层 | modeName(fn), sceneName(fn), sceneLabel(fn), modeLabel(fn), normalizeScene(fn), normalizeMode(fn), resolveSceneBudget(fn), resolveModeLinkage(fn), isMinimalCandidate(fn), sortHits(fn), freshness(fn), decayClass(fn), budgetUsageLevel(fn), budgetLevel(fn), approxTokens(fn), validateQuery(fn), BUDGET_SOFT(const), BUDGET_WARN(const), BUDGET_HARD(const) |
| [src/web/retrieval/retrievalEntry.tsx](src/web/retrieval/retrievalEntry.tsx) | 13 | 检索页（REQ-012）入口 | — |
| [src/web/retrieval/types.ts](src/web/retrieval/types.ts) | 132 | 检索页（REQ-012）数据模型 | RetrievalHit(type), SceneBudget(type), ModeBannerData(type), BudgetData(type), RecallHistoryRow(type), RecentRecallRow(type), Scene(type), Mode(type), ModeSel(type), PageState(type), DecayClass(type), BudgetLevel(type) |
| [src/web/retrieval/useRetrieval.ts](src/web/retrieval/useRetrieval.ts) | 77 | REQ-012 T6 状态机 hook（§0/§6）：IDLE→LOADING→RESULT/EMPTY/ERROR；二次查询保留 session，request_id 每次新生成（R7/§7.6）。 | useRetrieval(fn), RetrievalState(type), Phase(type) |
| [src/web/retrieval/useToast.tsx](src/web/retrieval/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/security/AccountAdminCard.tsx](src/web/security/AccountAdminCard.tsx) | 187 | 管理员账号卡片（批次7）：账号列表 / 角色切换 / 团队分配 / 修改我的密码。 | AdminAccountCard(fn) |
| [src/web/security/FieldBackfillCard.tsx](src/web/security/FieldBackfillCard.tsx) | 201 | 安全页 · 存量字段回填卡（批次41-T） | FieldBackfillCard(fn) |
| [src/web/security/L0AdminCard.tsx](src/web/security/L0AdminCard.tsx) | 383 | 账号与安全页 · L0 密钥环管理卡（§4.4） | L0AdminCard(fn) |
| [src/web/security/L0FilteredCard.tsx](src/web/security/L0FilteredCard.tsx) | 195 | 安全页 · L0 拦截记录卡（L0-first，2026-11-17 用户拍板） | L0FilteredCard(fn), FilteredItem(type) |
| [src/web/security/L0MigrateCard.tsx](src/web/security/L0MigrateCard.tsx) | 123 | 安全页 · L0 旧数据迁移卡（§4.4.6；从 L0AdminCard 里拆出来单独成卡） | L0MigrateCard(fn) |
| [src/web/security/L0OwnerBackfillCard.tsx](src/web/security/L0OwnerBackfillCard.tsx) | 177 | 存量 L0 归属回填卡（2026-11-17 用户拍板）：归属元数据上线前落的存量密文全部无 owner | L0OwnerBackfillCard(fn) |
| [src/web/security/L0RecoveryCard.tsx](src/web/security/L0RecoveryCard.tsx) | 218 | 安全页 · L0 恢复卡（批次37-G） | L0RecoveryCard(fn) |
| [src/web/security/L0SplitCard.tsx](src/web/security/L0SplitCard.tsx) | 182 | 安全页 · L0 存量拆分迁移卡（批次37-C） | L0SplitCard(fn) |
| [src/web/security/LedgerResetCard.tsx](src/web/security/LedgerResetCard.tsx) | 306 | 安全页 · 记忆库清空重采卡（批次35） | LedgerResetCard(fn) |
| [src/web/security/LegacyLedgerCard.tsx](src/web/security/LegacyLedgerCard.tsx) | 136 | 安全页 · 遗留账本清理卡（批次24） | LegacyLedgerCard(fn) |
| [src/web/security/MyWriteWrapCard.tsx](src/web/security/MyWriteWrapCard.tsx) | 144 | 成员端「本账号写密钥」卡（§4.4.4-B） | MyWriteWrapCard(fn) |
| [src/web/security/OwnerBindingsCard.tsx](src/web/security/OwnerBindingsCard.tsx) | 226 | 安全页 · 「个人记忆账号绑定」卡（OB-3）。 | OwnerBindingsCard(fn) |
| [src/web/security/PwdPolicyCard.tsx](src/web/security/PwdPolicyCard.tsx) | 62 | P12-T3 密码策略 + 实时校验（4.2） | PwdPolicyCard(fn) |
| [src/web/security/RebuildFromL0Card.tsx](src/web/security/RebuildFromL0Card.tsx) | 265 | 安全页 · 按 L0 原文重建 L1–L6 卡（批次37-E） | RebuildFromL0Card(fn) |
| [src/web/security/RulesRejudgeCard.tsx](src/web/security/RulesRejudgeCard.tsx) | 183 | 安全页 · 规则重判存量卡（批次36-C） | RulesRejudgeCard(fn) |
| [src/web/security/SecurityCards.tsx](src/web/security/SecurityCards.tsx) | 122 | P12-T3 角色矩阵（只读）+ 成员表（真实账号，只读）+ 密钥表（真实 /api/keys：轮换/吊销） | RoleMatrixCard(fn), MemberTable(fn), KeyTable(fn) |
| [src/web/security/SecurityPage.tsx](src/web/security/SecurityPage.tsx) | 834 | 账号与安全页（REQ-006 / P12）T4 编排 | SecurityPage(fn) |
| [src/web/security/TenantIdentityCard.tsx](src/web/security/TenantIdentityCard.tsx) | 194 | 安全页 · 「本机租户身份」卡（管理员与成员权限设计 §14.2，2026-11-15 用户确认新增； | TenantIdentityCard(fn) |
| [src/web/security/accountsClient.ts](src/web/security/accountsClient.ts) | 321 | 账号管理 API client（批次7）：走 home server 的管理员接口，权限由后端强制。 | fetchMyContext(fn), fetchAccounts(fn), updateAccount(fn), fetchApiKeys(fn), mintApiKey(fn), revokeApiKey(fn), fetchMirrorIntegrity(fn), resealMirrorAudit(fn), fetchPwdPolicy(fn), savePwdPolicy(fn), changeOwnPassword(fn), AccountView(type), TenantMigrationNotice(type), ApiKeyRecord(type), MirrorIntegrityView(type), ResealOutcome(type), ApiResult(type) |
| [src/web/security/coreSecurity.ts](src/web/security/coreSecurity.ts) | 143 | 账号与安全页（REQ-006 / P12）接真内核：安全操作真写 storage 审计账本 | coreSecurityAudit(fn), coreLoadSecurityAudit(fn), coreLoadL0Audit(fn), coreL0Status(fn), coreL0SetupAdminPassword(fn), coreL0ChangeAdminPassword(fn), coreL0ListRequests(fn), coreL0ListGrants(fn), coreL0Grant(fn), coreL0Deny(fn), coreL0Revoke(fn), coreL0UnlockWrite(fn), coreL0UnlockWriteForMember(fn), coreL0AddMemberWriteWrap(fn), coreL0RemoveMemberWriteWrap(fn), coreL0MyWriteWrap(fn), coreL0LockWrite(fn), coreL0Migrate(fn), L0AuditRow(type) |
| [src/web/security/defaults.ts](src/web/security/defaults.ts) | 17 | 账号与安全页规格常量（密码策略 / 禁用词 / 角色矩阵）。 | DEFAULT_POLICY(const), FORBIDDEN_PATTERNS(const), ROLE_MATRIX(const) |
| [src/web/security/l0Check.ts](src/web/security/l0Check.ts) | 28 | L0 密钥环在「安全检查」里的展示口径（纯函数，便于单测）。 | l0CheckTone(fn), l0ActionLabel(fn), L0CheckTone(type) |
| [src/web/security/logic.ts](src/web/security/logic.ts) | 44 | 账号与安全页（REQ-006 / P12）纯逻辑层 | validatePwd(fn), canCrossTeam(fn), rotateWarn(fn), inGrace(fn), maskKey(fn), ROTATE_GRACE_HOURS(const), ROTATE_WARN_DAYS(const) |
| [src/web/security/ownerBindingLabels.ts](src/web/security/ownerBindingLabels.ts) | 21 | 「个人记忆账号绑定」卡中文名唯一来源（OB-3）。 | BINDING_FIELD_LABELS(const), BINDING_FIELD_KEYS(const), BINDING_CONFIRM_WORD(const), BINDING_SOURCE_LABELS(const), BindingFieldKey(type) |
| [src/web/security/securityEntry.tsx](src/web/security/securityEntry.tsx) | 11 | 账号与安全页（REQ-006 / P12）入口（T1 壳） | — |
| [src/web/security/tenantLabels.ts](src/web/security/tenantLabels.ts) | 16 | 「本机租户身份」卡中文名唯一来源（管理员与成员权限设计 §14.2 / AC-11）。 | TENANT_FIELD_LABELS(const), TENANT_FIELD_KEYS(const), TENANT_CONFIRM_WORD(const), TenantFieldKey(type) |
| [src/web/security/types.ts](src/web/security/types.ts) | 24 | 账号与安全页（REQ-006 / P12）数据模型 | TeamMember(type), ApiKey(type), Scope(type) |
| [src/web/security/useSecurityMirror.ts](src/web/security/useSecurityMirror.ts) | 16 | 账号与安全页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useSecurityMirror(fn), SecurityMirror(type) |
| [src/web/security/useToast.tsx](src/web/security/useToast.tsx) | 13 | — | useToast(fn) |
| [src/web/sessions/SessionsPage.tsx](src/web/sessions/SessionsPage.tsx) | 837 | 会话交接页（Phase 3）：把「Agent A 的会话」做成一页可筛选、可预览、可复制、可共享的交接台。 | SessionsPage(fn) |
| [src/web/sessions/sessionsApi.ts](src/web/sessions/sessionsApi.ts) | 186 | 会话交接页 → 本机 IPC 的薄封装。 | hostErrorMessage(fn), listSessions(fn), getSession(fn), getCoverage(fn), startSessionBackfill(fn), getSessionBackfillStatus(fn), getHandoff(fn), shareSession(fn), summarizeSession(fn), forgetSession(fn), exportSessionPack(fn), importSessionPack(fn), SessionListResp(type), SessionDetailResp(type), SessionCoverageResp(type), SessionBackfillStatus(type), SessionBackfillResp(type), SessionHandoffResp(type), SessionShareResp(type), SessionSummarizeResp(type), SessionExportResp(type), SessionImportResp(type) |
| [src/web/sessions/sessionsEntry.tsx](src/web/sessions/sessionsEntry.tsx) | 10 | — | — |
| [src/web/setup/SetupPage.tsx](src/web/setup/SetupPage.tsx) | 702 | 首启向导（批次37-B 建；批次58 按定稿图重做版式）。 | SetupPage(fn) |
| [src/web/setup/setupEntry.tsx](src/web/setup/setupEntry.tsx) | 12 | 首启向导入口（批次37-B） | — |
| [src/web/shared/DemoBadge.tsx](src/web/shared/DemoBadge.tsx) | 51 | 批次48 A30：演示页强制标识。inline 演示页（inlineattribution.html）与悬浮覆盖层（floatattribution.html） | DemoBadge(fn), DemoBadgeProps(type) |
| [src/web/shared/L0WriteUnlock.tsx](src/web/shared/L0WriteUnlock.tsx) | 162 | 批次41-W：L0 写密钥未解锁 → 就地提示 + 就地解锁入口。 | L0WriteUnlock(fn), L0WriteUnlockProps(type) |
| [src/web/shared/PageNav.tsx](src/web/shared/PageNav.tsx) | 73 | 分页导航条（批次24 建，批次 E 起 v5 统一形态）：紧凑数字窗口（‹ 1 … 4 5 6 … 257 ›）+「第 x / y 页」。 | PageNav(fn), PageNavProps(type) |
| [src/web/shared/actionLog.ts](src/web/shared/actionLog.ts) | 106 | 渲染层动作日志（批次7）：任何页面 import 本模块即自动安装全局捕获。 | uiLog(fn), installUiActionLog(fn) |
| [src/web/shared/clientName.ts](src/web/shared/clientName.ts) | 34 | 审计「客户端」列的唯一显示口径（检索页 / 写入页 / 反思页共用，别各写一套）。 | clientName(fn), clientTitle(fn) |
| [src/web/shared/detectForm.ts](src/web/shared/detectForm.ts) | 16 | 端形态识别（19.10）：真实端壳注入，这里用 UA 粗判。 | detectForm(fn) |
| [src/web/shared/hostTheme.ts](src/web/shared/hostTheme.ts) | 42 | 中心区 iframe 跟随壳层主题（浅/深）。 | useHostTheme(fn), SHELL_THEME_KEY(const) |
| [src/web/shared/kernelLoad.tsx](src/web/shared/kernelLoad.tsx) | 159 | 内核数据加载三态（批次25 P0-7）：loading / ok / error —— 「读不到」绝不渲染成「账本为空」。 | kernelErrorRaw(fn), humanErrorText(fn), kernelErrorText(fn), useKernelLoad(fn), useRefreshAll(fn), KernelLoadError(fn), KernelLoadResult(type), KernelLoadPhase(type) |
| [src/web/shared/kernelProjects.ts](src/web/shared/kernelProjects.ts) | 18 | 项目 ID 真源（批次27 P2-7）：真实项目从内核账本派生（与 MCP list_projects 同口径）， | listProjectIds(fn), DEFAULT_PROJECT_ID(const) |
| [src/web/shared/l0BlobStore.ts](src/web/shared/l0BlobStore.ts) | 53 | 渲染层 L0 原数据库只读端口（批次37-A）：拆库后 L1–L6 行只带 has_l0，密文信封在**主进程**的 memories.l0.json。 | HostL0BlobStore(class) |
| [src/web/shared/l0Port.ts](src/web/shared/l0Port.ts) | 222 | 渲染层 L0 端口（§4.4）：把内核 L0Port / L0AdminPort 调用转发到主进程 L0Vault。 | l0HostAvailable(fn), HostL0Port(class), HostL0Admin(class) |
| [src/web/shared/l0WriteLockSignal.ts](src/web/shared/l0WriteLockSignal.ts) | 35 | L0 写锁状态信号（§4.4.4）：解锁/锁定写密钥后，让首页与壳层状态栏能立刻重读真实锁状态。 | signalL0WriteLockChanged(fn), onL0WriteLockChanged(fn), L0_WRITE_LOCK_SIGNAL_KEY(const) |
| [src/web/shared/l0WriteState.ts](src/web/shared/l0WriteState.ts) | 82 | L0 写密钥状态的**唯一读取口**（§4.4.4 写锁）。 | readL0WriteState(fn), L0WriteState(type) |
| [src/web/shared/layerTime.ts](src/web/shared/layerTime.ts) | 12 | 层级生成时间口径（批次24 拍板：一条记忆只记一个「本组层内容生成时间」，不逐层记）。 | fmtLayerGen(fn), LAYER_GEN_UNRECORDED(const) |
| [src/web/shared/mcpPending.ts](src/web/shared/mcpPending.ts) | 80 | ① 三处落点共享「一键后待生效」信号（首页 / 接入页 / 壳层同源）。 | markMcpPending(fn), clearMcpPending(fn), listMcpPending(fn), subscribeMcpPending(fn), MCP_PENDING_KEY(const), MCP_PENDING_EVENT(const), MCP_PENDING_TTL_MS(const) |
| [src/web/shared/mcpSwitch.ts](src/web/shared/mcpSwitch.ts) | 127 | 客户端 MCP 开关状态 · 三处 UI 的单一真源（T3 展示层）。 | deriveMcpSwitch(fn), requestEnableMcpSwitch(fn), MCP_SWITCH_POLL_MS(const), MCP_SWITCH_LABEL(const), MCP_MANUAL_HINT(const), MCP_LAUNCH_HINT(const), McpSwitchInput(type), McpSwitchState(type), McpSwitchView(type) |
| [src/web/shared/mirrorFailureEvent.ts](src/web/shared/mirrorFailureEvent.ts) | 10 | 阶段5-C：mirror 上抛失败事件与载荷（零依赖共享，避免 mirrorClient ↔ actionLog 循环 import）。 | MIRROR_FAILURE_EVENT(const), MirrorFailure(type) |
| [src/web/shared/mirrorFailureNotice.ts](src/web/shared/mirrorFailureNotice.ts) | 83 | 阶段5-C：镜像上抛失败的全局可见提示。 | installMirrorFailureNotice(fn), resetMirrorFailureNoticeForTests(fn) |
| [src/web/shared/navCountChannel.ts](src/web/shared/navCountChannel.ts) | 34 | 导航计数回传通道（第一轮个人记忆）：中心区页面把「真实待确认数」回传给壳层左侧导航。 | parseNavCount(fn), publishNavCount(fn), NAV_COUNT_MSG(const), NavCountPayload(type) |
| [src/web/shared/navStatusChannel.ts](src/web/shared/navStatusChannel.ts) | 181 | REQ-014 / T6（C8）：侧栏真实状态回传通道。 | parseNavStatus(fn), publishNavStatus(fn), buildNavStatus(fn), NAV_STATUS_MSG(const), NavStatusItem(type), NavStatusPayload(type), NavStatusWindowLike(type), NavStatusSource(type), NavStatusTone(type) |
| [src/web/shared/pagerWindow.ts](src/web/shared/pagerWindow.ts) | 23 | v5 pager 数字窗口（批次 B）：把「当前页 / 总页数」折叠成 ‹ 1 … 4 5 6 … 257 › 的按钮序列。 | pagerWindow(fn), PagerCell(type) |
| [src/web/shared/paginate.ts](src/web/shared/paginate.ts) | 49 | 列表分页纯函数（批次24）：记忆库 / 日志记录 / 审计日志共用同一口径。 | autoPageSize(fn), paginate(fn), PAGE_SIZES(const), DEFAULT_PAGE_SIZE(const), MIN_AUTO_PAGE_SIZE(const), PageParams(type), Paged(type) |
| [src/web/shared/personalPort.ts](src/web/shared/personalPort.ts) | 152 | 个人记忆数据面端口（第一轮本机闭环）：桌面壳 → 主进程 IPC；纯浏览器 → 登录后端 HTTP。 | createHostPersonalPort(fn), createHttpPersonalPort(fn), getPersonalPort(fn), loadPersonalSnapshot(fn), quickAddPersonal(fn), confirmPersonal(fn), rejectPersonal(fn), revokePersonal(fn), removePersonal(fn), importPersonalFromAgent(fn), rejectPersonalFromAgent(fn), pushPersonalToTeam(fn), retryPersonalSync(fn), PersonalPort(type), PersonalOpName(type) |
| [src/web/shared/selectionChannel.ts](src/web/shared/selectionChannel.ts) | 71 | 选中项回传通道（S4）：中心区真实页面把「用户当前选中的一条真实记录」回传给壳层（状态栏已选 / 底部审计 / 复制记忆 ID；属性检查器已于 2027-01-01 删除）。 | parseSelection(fn), publishSelection(fn), SELECTION_MSG(const), SelectionField(type), SelectionPayload(type) |
| [src/web/shared/session.ts](src/web/shared/session.ts) | 80 | 当前会话（批次7）：跨 iframe 共享的 sessionId + home server /api/me 的真实上下文。 | currentSessionId(fn), fetchSessionContext(fn), useSessionContext(fn), SessionState(type), SessionRole(type) |
| [src/web/shared/sessionFocus.ts](src/web/shared/sessionFocus.ts) | 21 | 记忆页 → 会话交接页的深链（同源 iframe 共享 sessionStorage，避免把查询串塞进壳层 goto 协议）。 | focusSession(fn), takeFocusedSession(fn) |
| [src/web/shared/shellNavigate.ts](src/web/shared/shellNavigate.ts) | 12 | 中心区 iframe → 壳层导航（概览页快捷胶囊 / 洞察跳转用）。 | requestShellView(fn), SHELL_GOTO_MSG(const) |
| [src/web/shared/syncHub.ts](src/web/shared/syncHub.ts) | 103 | 渲染层同步中枢代理（批次42-B）：把内核 AnySyncHub 接口转发到主进程 PgSyncHub。 | HostSyncHub(class) |
| [src/web/shared/useColWidths.tsx](src/web/shared/useColWidths.tsx) | 97 | 表头列宽拖拽与固化（批次24）：记忆库 / 日志记录 / 审计日志三张表共用同一实现。 | loadColWidths(fn), saveColWidths(fn), useColWidths(fn), ColResizeHandle(fn), MIN_COL_WIDTH(const), ColWidths(type) |
| [src/web/shared/useL0Session.ts](src/web/shared/useL0Session.ts) | 155 | 渲染层 L0 连续查阅会话（§4.4.3，日志页 / 记忆层级页共用）： | useL0Session(fn), formatRemaining(fn), L0_HEARTBEAT_MS(const), L0SessionView(type), L0SessionApi(type), L0UnlockOutcome(type), L0RequestOutcome(type) |
| [src/web/shell/AccountMenu.tsx](src/web/shell/AccountMenu.tsx) | 182 | 成员登录后的头像账号菜单（图1 / 图2）： | AccountMenu(fn), AccountMenuProps(type) |
| [src/web/shell/CommandPalette.tsx](src/web/shell/CommandPalette.tsx) | 138 | 命令面板（v5 重设计）：Ctrl+K 打开，是原菜单栏 + Ribbon 全量命令的唯一常驻入口。 | CommandPalette(fn) |
| [src/web/shell/ContextMenu.tsx](src/web/shell/ContextMenu.tsx) | 117 | 壳层右键菜单（批次49）：表格行 / 导航树 / 标签条 / 检查器共用同一个渲染器。 | ContextMenu(fn), ContextMenuItem(type), ContextMenuState(type) |
| [src/web/shell/EchoInboxPanel.tsx](src/web/shell/EchoInboxPanel.tsx) | 196 | 回执收件箱侧栏（ECHO-LOOP v2 · E6，specs/tasks/ECHO-LOOP-V2.md §4.7）： | EchoInboxPanel(fn) |
| [src/web/shell/Icons.tsx](src/web/shell/Icons.tsx) | 77 | 壳层图标：定稿里的线性图标集，按需内联渲染（不引入外部图标库、不依赖网络）。 | Icon(fn) |
| [src/web/shell/PersonalMemoryPanel.tsx](src/web/shell/PersonalMemoryPanel.tsx) | 268 | 个人记忆壳层常驻面板（N8）：点击状态栏快捷按钮展开，全局常驻， | PersonalMemoryPanel(fn), PersonalMemoryPanelProps(type) |
| [src/web/shell/ShellLoginDialog.tsx](src/web/shell/ShellLoginDialog.tsx) | 443 | 壳层登录弹窗（批次49）：菜单栏 / 快速访问工具条 / 登录状态处三处入口共用同一个实例。 | logoutCurrentSession(fn), ShellLoginDialog(fn), ShellLoginDialogProps(type) |
| [src/web/shell/ShellStatusCard.tsx](src/web/shell/ShellStatusCard.tsx) | 160 | REQ-014 / T7（C8）：系统状态条（批次58 起常驻命令条右端，原侧栏卡位已移除）。 | ShellStatusCard(fn), EndpointBrief(type) |
| [src/web/shell/StrataScale.tsx](src/web/shell/StrataScale.tsx) | 52 | 功能导航栏底部的「层级刻度」（批次53）：L0–L6 七档真实计数。 | StrataScale(fn) |
| [src/web/shell/Workspace.tsx](src/web/shell/Workspace.tsx) | 2065 | 工作台壳层（批次48 S1 建；v5 重设计改造）：36px 标题栏 + 44px 上下文命令条 + 导航树 + 标签条 | Workspace(fn), MAX_MOUNTED_TABS(const), ShellShortcutAction(type) |
| [src/web/shell/accountMenuApi.ts](src/web/shell/accountMenuApi.ts) | 75 | 快速登录凭据库的渲染层 client：壳层标题栏在顶层窗口，有 preload，直接 window.api.loginVault.invoke。 | detectForm(fn), accountMenuApi(const), QuickAccount(type), VaultResult(type) |
| [src/web/shell/dock.ts](src/web/shell/dock.ts) | 177 | 底部面板真实数据源（S6）：输出=程序动作日志尾读；问题=该日志派生的错误/警告； | loadOutputLog(fn), problemsFromLog(fn), countActionableProblems(fn), loadScheduleRuns(fn), auditMentions(fn), loadAuditForMemory(fn), OutputLogView(type), ProblemRow(type), ScheduleRun(type), AuditRow(type), DockResult(type) |
| [src/web/shell/humanLog.ts](src/web/shell/humanLog.ts) | 164 | 底部「输出 / 问题」面板的人话翻译层（2026-11-22）： | humanActionLabel(fn), humanizeLogLine(fn), problemsIntro(fn), HumanLogLine(type), HumanSeverity(type) |
| [src/web/shell/layers.ts](src/web/shell/layers.ts) | 79 | L1–L6 / L0 面板真实数据（S7）：只在中心页为「分层 L1–L6」或「L0 密文」时显示的壳层条。 | loadLayerPanel(fn), PANEL_LAYERS(const), LayerCount(type), LayerPanelView(type), PanelLayer(type) |
| [src/web/shell/navCounts.ts](src/web/shell/navCounts.ts) | 45 | 批次54：功能导航角标的真实数据加载器。 | loadNavCounts(fn), NavCountId(type), NavCounts(type) |
| [src/web/shell/overview.ts](src/web/shell/overview.ts) | 672 | 壳层「概览」数据条（批次48 S2）：只从真实链路取值，逐项标明来源与失败原因。 | auditMemo(fn), probeHealth(fn), loadMcpPanel(fn), loadSystemUsage(fn), loadOverview(fn), HEALTH_PROBE_TIMEOUT_MS(const), OverviewHealth(type), OverviewBilling(type), OverviewAuditRow(type), OverviewRecentAudits(type), OverviewConflictQueue(type), OverviewTodayPanel(type), OverviewTokenPanel(type), OverviewRefinePanel(type), OverviewMcpRow(type), OverviewMcpPanel(type), OverviewEngineRow(type), OverviewEnginePanel(type), OverviewDataRoot(type), OverviewL0Write(type), OverviewSnapshot(type), OverviewSystemUsage(type) |
| [src/web/shell/shellStatus.ts](src/web/shell/shellStatus.ts) | 210 | REQ-014 / T7（C8）：侧栏状态卡的真实数据加载器。 | loadPendingCount(fn), loadRefineBrief(fn), loadMcpSwitchBrief(fn), loadWebIssueBrief(fn), loadShellStatus(fn), toNavStatusSource(fn), SHELL_STATUS_POLL_MS(const), RefineBrief(type), McpSwitchBrief(type), WebIssueBrief(type), ShellStatusSnapshot(type) |
| [src/web/shell/statusbar.ts](src/web/shell/statusbar.ts) | 137 | 状态栏真实数据（S7）：账本位置 / L0 保险库状态 / 采集器后台状态。 | loadL0Write(fn), loadL0Status(fn), loadCollectorStatus(fn), loadStatusbar(fn), shortLocation(fn), StoragePlaceView(type), CollectorView(type), StatusSnapshot(type), L0WriteView(type), StatusbarPart(type) |
| [src/web/shell/strataScale.ts](src/web/shell/strataScale.ts) | 92 | 功能导航栏底部的「层级刻度」（批次53 定义 / 批次55 改数据源）：L0–L6 七档的真实计数。 | strataViewFromOverview(fn), STRATA_LAYERS(const), StrataLayerSpec(type), StrataRowView(type), StrataScaleView(type), StrataSnapshotLike(type), StrataLayerId(type) |
| [src/web/shell/taskpane.ts](src/web/shell/taskpane.ts) | 71 | 任务窗「待重放写入」只读视图（S5 / D6）：经 hostBridge 读 l0:pendingWrites。 | loadPendingWrites(fn), actOnPendingWrite(fn), PendingWritesResult(type), PendingActionKind(type), PendingActionResult(type) |
| [src/web/shell/views.ts](src/web/shell/views.ts) | 253 | 工作台壳层的视图映射（批次48 S1）。 | flattenNav(fn), findNav(fn), navPages(fn), PAGES(const), NAV(const), CMDS(const), QUICK_VIEWS(const), PALETTE_GROUPS(const), BOTTOM_TABS(const), NavGroup(type), NavItem(type), CmdItem(type), PaletteItem(type), BottomTab(type), PageKey(type), NavEntry(type), IconName(type), ShellAction(type), BottomTabId(type) |
| [src/web/shell/workspaceEntry.tsx](src/web/shell/workspaceEntry.tsx) | 20 | 工作台壳层入口（批次48 S1）：Electron 主窗口加载 workspace.html。 | — |
| [src/web/sync/SyncPage.tsx](src/web/sync/SyncPage.tsx) | 643 | 同步中枢页（批次42-C / 批次64）：真实 push/pull 回执 + 中枢对账 + 9.7 人工裁决 + 通道/L0。 | SyncPage(fn) |
| [src/web/sync/coreSyncPage.ts](src/web/sync/coreSyncPage.ts) | 508 | 同步与裁决页（批次42-C / 批次64）数据逻辑：内核 agent.sync 真跑 + §9.7 裁决队列经 HostSyncHub 代理。 | runSync(fn), runReconcile(fn), listSyncConflicts(fn), resolveConflict(fn), hubOverview(fn), syncChannels(fn), listResolvedConflicts(fn), rebuildMirror(fn), SyncPageHub(type), SyncPageCtx(type), SyncRunView(type), ReconcileRunView(type), HubOverviewView(type), SyncChannelRow(type), SyncNodeInfoView(type), SyncChannelsView(type), SyncRecentRow(type), ResolvedConflictView(type), ResolvedListView(type), RebuildResultView(type) |
| [src/web/sync/syncEntry.tsx](src/web/sync/syncEntry.tsx) | 12 | 同步与裁决页（批次42-C）入口：挂载 SyncPage。 | — |
| [src/web/test-setup.ts](src/web/test-setup.ts) | 14 | vmThreads 在同一个 VM 内共享模块实例。Node 的 BroadcastChannel 会把某个测试文件 | — |
| [src/web/vite-env.d.ts](src/web/vite-env.d.ts) | 2 | Vite 侧效应导入（CSS）的类型声明 | — |
| [src/web/webonboard/DesktopAppsCard.tsx](src/web/webonboard/DesktopAppsCard.tsx) | 87 | AI 助手接入页 ·「APP」页签（2026-12-12 用户口径；页面 2026-12-13 由「网页端接入」更名） | DesktopAppsCard(fn) |
| [src/web/webonboard/ExportRepairPanel.tsx](src/web/webonboard/ExportRepairPanel.tsx) | 273 | 「导出与修复」真实性核对 + 修复建议（2026-12-26 用户要求）。 | ExportRepairPanel(fn) |
| [src/web/webonboard/WebOnboardPage.tsx](src/web/webonboard/WebOnboardPage.tsx) | 151 | AI 助手接入页（2026-11-19 新增时名「网页端接入」；2026-12-13 用户要求更名「AI 助手接入」；2026-11-22 按真实使用场景重排） | WebOnboardPage(fn) |
| [src/web/webonboard/WebchatAutoCard.tsx](src/web/webonboard/WebchatAutoCard.tsx) | 720 | AI 助手接入页 ·「会话自动采集」卡（2026-11-19 自参数页迁入；页面 2026-12-13 更名） | pendingRelogin(fn), WebchatAutoCard(fn), WebchatAutoSummary(type) |
| [src/web/webonboard/webOnboardEntry.tsx](src/web/webonboard/webOnboardEntry.tsx) | 13 | AI 助手接入页入口（2026-11-19 新增，原名「网页端接入」；2026-12-13 更名） | — |
| [src/web/webonboard/webchatAuto.ts](src/web/webonboard/webchatAuto.ts) | 330 | AI 助手接入页 ·「会话自动采集」卡的渲染层桥（2026-11-19 自参数页迁入；页面 2026-12-13 更名） | fmtDuration(fn), activityText(fn), repairRecordText(fn), failureAdvice(fn), webchatAutoAvailable(fn), webchatAutoRepairIssues(fn), webchatAutoLogin(fn), webchatExportDir(fn), webchatExportOpen(fn), webchatExportSet(fn), AUTO_STATUS_LABEL(const), ACTIVITY_VERB(const), webchatAutoState(const), webchatAutoSet(const), webchatAutoRun(const), webchatAutoSweep(const), AutoCustomSite(type), AutoConfigView(type), AutoSiteResult(type), AutoRoundView(type), AutoStateView(type), AutoActivityView(type), AutoRepairRecordView(type), RepairProgressView(type), AutoFailureBrief(type), AutoResult(type), AutoPatch(type), RepairIssuesResult(type), ExportDirView(type), AutoSiteStatus(type) |
| [src/web/write/DedupCard.tsx](src/web/write/DedupCard.tsx) | 75 | 写入页右栏「查重」卡（按设计稿重建）：实时词面分 + 阈值条 + 最接近记忆。 | DedupCard(fn) |
| [src/web/write/WriteForm.tsx](src/web/write/WriteForm.tsx) | 190 | 写入表单（按设计稿「写入页_设计稿_按功能重构」重建）： | WriteForm(fn) |
| [src/web/write/WriteL0UnlockCard.tsx](src/web/write/WriteL0UnlockCard.tsx) | 160 | 写入页「就地解锁 L0 写密钥」面板（STRATUM 1:1 复刻 · 设计真源 stratum-a-full.html pg-write）： | WriteL0UnlockCard(fn), L0UnlockStatus(type) |
| [src/web/write/WritePage.tsx](src/web/write/WritePage.tsx) | 324 | 写入记忆（按设计稿「写入页_设计稿_按功能重构」重建）： | WritePage(fn) |
| [src/web/write/WriteReceiptCard.tsx](src/web/write/WriteReceiptCard.tsx) | 232 | 写入页回执与最近写入（按设计稿重建）： | fmtClock(fn), fmtHMS(fn), WriteReceiptCard(fn), WriteRefusalCard(fn), WriteRecentWritesCard(fn) |
| [src/web/write/coreWrite.ts](src/web/write/coreWrite.ts) | 211 | 写入页（REQ-006 / P2）接真内核：ma.write（六类 + 查重短路嫁接 + 审计） | coreWrite(fn), coreListExisting(fn), coreWriteStatus(fn), requestIdOfError(fn), coreWriteReceipts(fn), CoreWriteOutcome(type) |
| [src/web/write/logic.ts](src/web/write/logic.ts) | 213 | 写入页（REQ-006 / P2）纯逻辑层 | estimateTokens(fn), needsRefine(fn), validateDraft(fn), suggestTagsFromContent(fn), jaccard(fn), scoreDedup(fn), thresholdForLayer(fn), composeReceipt(fn), L1_CHAR_LIMIT(const), ReceiptOptions(type) |
| [src/web/write/spec.ts](src/web/write/spec.ts) | 42 | 写入页（REQ-006 / P2）规格常量（非演示数据） | KERNEL_CATEGORY(const), CATEGORY_PREVIEW(const), LAYER_THRESHOLDS(const) |
| [src/web/write/types.ts](src/web/write/types.ts) | 112 | 写入页（REQ-006 / P2）数据模型 | MemoryDraft(type), ExistingMemory(type), DedupResult(type), ReceiptLayer(type), WriteReceipt(type), WriteRefusal(type), WriteReceiptHistoryRow(type), ValidationResult(type), MemoryCategory(type), SourceKind(type), LayerName(type) |
| [src/web/write/useToast.tsx](src/web/write/useToast.tsx) | 22 | 轻量 toast hook（T5）：返回展示节点与 show(msg) | useToast(fn) |
| [src/web/write/useWriteMirror.ts](src/web/write/useWriteMirror.ts) | 16 | 写入页后端镜像（阶段5-C 口径统一）：真接 home server POST /api/mirror/audit。 | useWriteMirror(fn), WriteMirror(type) |
| [src/web/write/writeEntry.tsx](src/web/write/writeEntry.tsx) | 12 | 写入页（REQ-006 / P2）入口：挂载 WritePage。 | — |

## 文档

| 文件 | 行数 | 摘要 |
|---|---|---|
| [README.md](README.md) | 188 | 本项目怎么用（使用入口） |
| [specs/A31-BILLING-MATRIX.md](specs/A31-BILLING-MATRIX.md) | 63 | A31 厂商余额接口矩阵（spike 实测，2026-11-07） |
| [specs/AGENTS/召回回显契约.md](specs/AGENTS/召回回显契约.md) | 432 | title: 召回回显契约 |
| [specs/AGENTS/已知边界台账.md](specs/AGENTS/已知边界台账.md) | 948 | title: 当前已知边界台账（AGENTS §9 迁出） |
| [specs/AGENTS/开发纪律_三道闸门.md](specs/AGENTS/开发纪律_三道闸门.md) | 110 | 开发纪律：每个原子动作收尾必须过 3 道闸门 |
| [specs/AGENTS/改哪里-任务到文件速查.md](specs/AGENTS/改哪里-任务到文件速查.md) | 49 | title: 改哪里：任务 → 文件（AGENTS §3 迁出） |
| [specs/AGENTS/数据根细则.md](specs/AGENTS/数据根细则.md) | 36 | 数据根细则（AGENTS.md §6 的单一细则真源） |
| [specs/AGENTS/规则文档维护与校验方案.md](specs/AGENTS/规则文档维护与校验方案.md) | 63 | 规则文档维护与校验方案 |
| [specs/AUDIT-FULL-REVIEW-2026-10-31.md](specs/AUDIT-FULL-REVIEW-2026-10-31.md) | 213 | status: active |
| [specs/DECISION-2026-11-12-方案对比与融合自发现架构.md](specs/DECISION-2026-11-12-方案对比与融合自发现架构.md) | 258 | title: 方案对比与融合决策：分层收敛，而非互斥取舍 |
| [specs/MANUAL-TEST-BATCH-57B.md](specs/MANUAL-TEST-BATCH-57B.md) | 66 | status: pending-manual-acceptance |
| [specs/MANUAL-TEST-BATCH-57C.md](specs/MANUAL-TEST-BATCH-57C.md) | 67 | status: pending-manual-acceptance |
| [specs/MANUAL-TEST-BATCH-57D.md](specs/MANUAL-TEST-BATCH-57D.md) | 67 | status: accepted-manual |
| [specs/MANUAL-TEST-BATCH-58.md](specs/MANUAL-TEST-BATCH-58.md) | 205 | status: pending |
| [specs/MANUAL-TEST-BATCH.md](specs/MANUAL-TEST-BATCH.md) | 328 | status: archived |
| [specs/MANUAL-TEST-FIX-BATCH-1.md](specs/MANUAL-TEST-FIX-BATCH-1.md) | 97 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-10.md](specs/MANUAL-TEST-FIX-BATCH-10.md) | 160 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-11.md](specs/MANUAL-TEST-FIX-BATCH-11.md) | 151 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-12.md](specs/MANUAL-TEST-FIX-BATCH-12.md) | 122 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-13.md](specs/MANUAL-TEST-FIX-BATCH-13.md) | 151 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-14.md](specs/MANUAL-TEST-FIX-BATCH-14.md) | 123 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-15.md](specs/MANUAL-TEST-FIX-BATCH-15.md) | 169 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-16.md](specs/MANUAL-TEST-FIX-BATCH-16.md) | 218 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-17.md](specs/MANUAL-TEST-FIX-BATCH-17.md) | 325 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-18.md](specs/MANUAL-TEST-FIX-BATCH-18.md) | 247 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-19.md](specs/MANUAL-TEST-FIX-BATCH-19.md) | 281 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-2.md](specs/MANUAL-TEST-FIX-BATCH-2.md) | 167 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-20.md](specs/MANUAL-TEST-FIX-BATCH-20.md) | 169 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-21.md](specs/MANUAL-TEST-FIX-BATCH-21.md) | 214 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-22.md](specs/MANUAL-TEST-FIX-BATCH-22.md) | 256 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-23.md](specs/MANUAL-TEST-FIX-BATCH-23.md) | 283 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-24.md](specs/MANUAL-TEST-FIX-BATCH-24.md) | 224 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-25.md](specs/MANUAL-TEST-FIX-BATCH-25.md) | 198 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-26A.md](specs/MANUAL-TEST-FIX-BATCH-26A.md) | 93 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-26B.md](specs/MANUAL-TEST-FIX-BATCH-26B.md) | 129 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-27.md](specs/MANUAL-TEST-FIX-BATCH-27.md) | 101 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-28.md](specs/MANUAL-TEST-FIX-BATCH-28.md) | 115 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-29.md](specs/MANUAL-TEST-FIX-BATCH-29.md) | 72 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-3.md](specs/MANUAL-TEST-FIX-BATCH-3.md) | 130 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-30.md](specs/MANUAL-TEST-FIX-BATCH-30.md) | 62 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-31.md](specs/MANUAL-TEST-FIX-BATCH-31.md) | 72 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-32.md](specs/MANUAL-TEST-FIX-BATCH-32.md) | 104 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-33.md](specs/MANUAL-TEST-FIX-BATCH-33.md) | 111 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-34.md](specs/MANUAL-TEST-FIX-BATCH-34.md) | 95 | 批次34 手动测试报告 · 「测试连通」不再要求先勾选「启用」（拨测与启用解耦） |
| [specs/MANUAL-TEST-FIX-BATCH-35.md](specs/MANUAL-TEST-FIX-BATCH-35.md) | 91 | 批次35 手动测试报告 · 无意义会话禁止入库（质量门收紧 + 采集器只采用户 + 记忆库清空重采） |
| [specs/MANUAL-TEST-FIX-BATCH-36.md](specs/MANUAL-TEST-FIX-BATCH-36.md) | 116 | 批次36 手动测试报告 · 入库规则更新后的存量处置（规则版本戳 + 只读回放 + 存量重判） |
| [specs/MANUAL-TEST-FIX-BATCH-37.md](specs/MANUAL-TEST-FIX-BATCH-37.md) | 195 | 批次37 手动测试报告 · L0 与 L1–L6 拆成两个库文件（强制首启选位 + L0 管理密码 + 双库备份 + 恢复码找回 + 按 L0 重建） |
| [specs/MANUAL-TEST-FIX-BATCH-38.md](specs/MANUAL-TEST-FIX-BATCH-38.md) | 118 | 批次38 手动测试报告 · §4.4.6 旧数据迁移拆成独立卡片（+ 批次35/36/37 实机执行台账校正） |
| [specs/MANUAL-TEST-FIX-BATCH-39.md](specs/MANUAL-TEST-FIX-BATCH-39.md) | 138 | 批次39 手动测试报告 · 重新设计精炼器：L2–L6 由后台补炼队列真生成 |
| [specs/MANUAL-TEST-FIX-BATCH-4.md](specs/MANUAL-TEST-FIX-BATCH-4.md) | 105 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-40.md](specs/MANUAL-TEST-FIX-BATCH-40.md) | 175 | 批次40 手动测试报告 · 短料在 L0→L1 就拦下 + L2–L6 精炼逻辑重新梳理 |
| [specs/MANUAL-TEST-FIX-BATCH-41.md](specs/MANUAL-TEST-FIX-BATCH-41.md) | 421 | 批次41 手动测试报告 · 审计搬出记忆库 + 队列卫生 + 退避/退出/备份校验 + 删除如实告知（收口与首次真机执行） |
| [specs/MANUAL-TEST-FIX-BATCH-42.md](specs/MANUAL-TEST-FIX-BATCH-42.md) | 663 | 批次42 阶段2 手测报告 · 删演示注入（2026-11-04） |
| [specs/MANUAL-TEST-FIX-BATCH-43.md](specs/MANUAL-TEST-FIX-BATCH-43.md) | 114 | title: 批次43 P0 止血：WorkBuddy 新版会话日志采集恢复 |
| [specs/MANUAL-TEST-FIX-BATCH-44.md](specs/MANUAL-TEST-FIX-BATCH-44.md) | 100 | status: awaiting-manual-test |
| [specs/MANUAL-TEST-FIX-BATCH-45.md](specs/MANUAL-TEST-FIX-BATCH-45.md) | 71 | 手动测试报告 · 批次45（界面重设计 v5：批次 A 壳层 + B 页头/表底 + C 检查器快捷键 + D 全量视觉对齐） |
| [specs/MANUAL-TEST-FIX-BATCH-46.md](specs/MANUAL-TEST-FIX-BATCH-46.md) | 55 | 手动测试报告 · 批次 46：首页模板 1:1 复刻 STRATUM pg-home（S1） |
| [specs/MANUAL-TEST-FIX-BATCH-47.md](specs/MANUAL-TEST-FIX-BATCH-47.md) | 58 | 手动测试报告 · 批次 47：写入页模板 1:1 复刻 STRATUM pg-write |
| [specs/MANUAL-TEST-FIX-BATCH-48.md](specs/MANUAL-TEST-FIX-BATCH-48.md) | 59 | 手动测试报告 · 批次 48：Agent 接入页模板 1:1 复刻 STRATUM pg-agent |
| [specs/MANUAL-TEST-FIX-BATCH-49.md](specs/MANUAL-TEST-FIX-BATCH-49.md) | 56 | 手动测试报告 · 批次49-STRATUM（2026-11-21） |
| [specs/MANUAL-TEST-FIX-BATCH-5.md](specs/MANUAL-TEST-FIX-BATCH-5.md) | 98 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-50.md](specs/MANUAL-TEST-FIX-BATCH-50.md) | 50 | 手动测试报告 · 批次50（2026-11-21） |
| [specs/MANUAL-TEST-FIX-BATCH-51.md](specs/MANUAL-TEST-FIX-BATCH-51.md) | 49 | 批次51 手动测试报告：顶栏 QAT 取消 + 范围读数取消 + 首页登出按钮 + 监控卡全面统一 |
| [specs/MANUAL-TEST-FIX-BATCH-52.md](specs/MANUAL-TEST-FIX-BATCH-52.md) | 49 | 批次52 手动测试报告（2026-11-21） |
| [specs/MANUAL-TEST-FIX-BATCH-53.md](specs/MANUAL-TEST-FIX-BATCH-53.md) | 101 | 批次53 手动测试报告（2026-11-21） |
| [specs/MANUAL-TEST-FIX-BATCH-54.md](specs/MANUAL-TEST-FIX-BATCH-54.md) | 45 | 批次54 手动测试报告（2026-11-21 第三轮） |
| [specs/MANUAL-TEST-FIX-BATCH-55.md](specs/MANUAL-TEST-FIX-BATCH-55.md) | 56 | 批次55 手动测试报告（2026-11-21） |
| [specs/MANUAL-TEST-FIX-BATCH-56.md](specs/MANUAL-TEST-FIX-BATCH-56.md) | 44 | 批次56 · 手动测试报告（2026-11-21 第五轮） |
| [specs/MANUAL-TEST-FIX-BATCH-57.md](specs/MANUAL-TEST-FIX-BATCH-57.md) | 68 | 批次57 手动测试报告：记忆库页签精简 + 行右键常驻详情菜单 + 个人记忆独立页 |
| [specs/MANUAL-TEST-FIX-BATCH-58.md](specs/MANUAL-TEST-FIX-BATCH-58.md) | 88 | 批次58 手动测试报告：Qoder 召回气泡去三角 + Reflect 规划文档 |
| [specs/MANUAL-TEST-FIX-BATCH-59.md](specs/MANUAL-TEST-FIX-BATCH-59.md) | 97 | 批次59 手动测试报告：只读 Reflect、事件化反馈与生命周期核心 |
| [specs/MANUAL-TEST-FIX-BATCH-6.md](specs/MANUAL-TEST-FIX-BATCH-6.md) | 138 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-60.md](specs/MANUAL-TEST-FIX-BATCH-60.md) | 75 | 批次 60：Qoder 原生召回工具回执实机测试报告 |
| [specs/MANUAL-TEST-FIX-BATCH-61.md](specs/MANUAL-TEST-FIX-BATCH-61.md) | 81 | 批次 61：记忆反思页命名统一与全页面真实数据收口 |
| [specs/MANUAL-TEST-FIX-BATCH-62.md](specs/MANUAL-TEST-FIX-BATCH-62.md) | 93 | 批次 62：Qoder 召回回显还原与原气泡验收 |
| [specs/MANUAL-TEST-FIX-BATCH-63.md](specs/MANUAL-TEST-FIX-BATCH-63.md) | 58 | 批次 63：首页总览三处细节修正（去「省」/两组对齐） |
| [specs/MANUAL-TEST-FIX-BATCH-64.md](specs/MANUAL-TEST-FIX-BATCH-64.md) | 59 | 批次64 · 监控告警页按设计稿修复与打包 |
| [specs/MANUAL-TEST-FIX-BATCH-65.md](specs/MANUAL-TEST-FIX-BATCH-65.md) | 51 | 批次65 · OPT-6 审计索引 + 看板窗口化查询（打包） |
| [specs/MANUAL-TEST-FIX-BATCH-66.md](specs/MANUAL-TEST-FIX-BATCH-66.md) | 54 | 批次66 · Reflect S2 写回审批收口（打包，未提交） |
| [specs/MANUAL-TEST-FIX-BATCH-67.md](specs/MANUAL-TEST-FIX-BATCH-67.md) | 53 | 批次67 · Reflect S3 闭环（打包，未提交） |
| [specs/MANUAL-TEST-FIX-BATCH-68.md](specs/MANUAL-TEST-FIX-BATCH-68.md) | 40 | 批次68 · 12-07 UI 收敛（接入页/安全页/命令框/日志采集器端） |
| [specs/MANUAL-TEST-FIX-BATCH-69.md](specs/MANUAL-TEST-FIX-BATCH-69.md) | 44 | 批次69 · Reflect S4 评测、shadow 与灰度档位 |
| [specs/MANUAL-TEST-FIX-BATCH-7.md](specs/MANUAL-TEST-FIX-BATCH-7.md) | 159 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-70.md](specs/MANUAL-TEST-FIX-BATCH-70.md) | 51 | 批次 70 手动测试报告（S5 五项增强） |
| [specs/MANUAL-TEST-FIX-BATCH-71.md](specs/MANUAL-TEST-FIX-BATCH-71.md) | 47 | 批次 71 手动测试报告（S6 验收与发布闭环） |
| [specs/MANUAL-TEST-FIX-BATCH-72.md](specs/MANUAL-TEST-FIX-BATCH-72.md) | 82 | 批次 72 手动测试报告（反馈 / 生命周期 / 反思数据打通 · P0 + 模型门禁） |
| [specs/MANUAL-TEST-FIX-BATCH-73.md](specs/MANUAL-TEST-FIX-BATCH-73.md) | 54 | 批次73 · 会话假登录态修复（2026-12-09） |
| [specs/MANUAL-TEST-FIX-BATCH-8.md](specs/MANUAL-TEST-FIX-BATCH-8.md) | 143 | status: done |
| [specs/MANUAL-TEST-FIX-BATCH-9.md](specs/MANUAL-TEST-FIX-BATCH-9.md) | 211 | status: done |
| [specs/MANUAL-TEST-PHASE-A.md](specs/MANUAL-TEST-PHASE-A.md) | 126 | status: done |
| [specs/MANUAL-TEST-PHASE-B.md](specs/MANUAL-TEST-PHASE-B.md) | 95 | status: done |
| [specs/MANUAL-TEST-PHASE-C.md](specs/MANUAL-TEST-PHASE-C.md) | 108 | status: done |
| [specs/MANUAL-TEST-PHASE-D.md](specs/MANUAL-TEST-PHASE-D.md) | 165 | status: done |
| [specs/MANUAL-TEST-PHASE-E.md](specs/MANUAL-TEST-PHASE-E.md) | 129 | status: done |
| [specs/MANUAL-TEST.md](specs/MANUAL-TEST.md) | 342 | status: done |
| [specs/MCP-客户端清单口径-设计与修复.md](specs/MCP-客户端清单口径-设计与修复.md) | 178 | MCP 接入页「客户端清单口径」设计与修复（2026-11-28） |
| [specs/MCP运维与多Agent写入规范.md](specs/MCP运维与多Agent写入规范.md) | 201 | MCP 运维与多 Agent 写入规范 |
| [specs/POSTMORTEM-2026-11-11-静默失效与双通路自发现方案.md](specs/POSTMORTEM-2026-11-11-静默失效与双通路自发现方案.md) | 366 | title: 静默失效事故复盘与双通路自发现方案 |
| [specs/RECALL-HARD-PREFIX.md](specs/RECALL-HARD-PREFIX.md) | 191 | title: 硬前置召回：A 宿主钩子 / B LLM Gateway / C 内核门禁 |
| [specs/ROADMAP-批次42-未接线三件套-方案.md](specs/ROADMAP-批次42-未接线三件套-方案.md) | 52 | ROADMAP 批次42+ — 未接线三件套（云端同步 / 每日全量补齐 / 独立采集守护进程）立项方案 |
| [specs/ROADMAP-批次45-租户归一与成员密钥域模型-方案.md](specs/ROADMAP-批次45-租户归一与成员密钥域模型-方案.md) | 44 | ROADMAP 批次45+ — 令牌与租户欠账立项（MCP 作用域收紧前置 = 账本租户归一）+ 成员/API 密钥域模型 |
| [specs/ROADMAP-批次B类-远端PG与多机硬过滤-方案.md](specs/ROADMAP-批次B类-远端PG与多机硬过滤-方案.md) | 102 | 批次 B 类 · 远端 PG 中枢（B4）+ 多机硬过滤（B1）+ 真实精炼（B3）方案 |
| [specs/STRATUM-设计系统规格.md](specs/STRATUM-设计系统规格.md) | 100 | STRATUM 设计系统规格（方案A · 层析） |
| [specs/acceptance.md](specs/acceptance.md) | 80 | title: 验收标准 |
| [specs/code-map.md](specs/code-map.md) | 4280 | status: draft |
| [specs/demo-data-baseline.md](specs/demo-data-baseline.md) | 116 | 演示/种子数据基线清单（批次42 · 阶段0 冻结） |
| [specs/memory-loop-enhancement-plan.md](specs/memory-loop-enhancement-plan.md) | 118 | 记忆闭环增强方案（回显 × 进化 × 生命周期 × 画像） |
| [specs/project_id配置化_工程化落地方案.md](specs/project_id配置化_工程化落地方案.md) | 395 | project_id 配置化 · 工程化落地方案 |
| [specs/project_id零配置_详细实施方案.md](specs/project_id零配置_详细实施方案.md) | 289 | project_id 零配置 · 详细实施方案 |
| [specs/reports/BATCH48-FIX-REPORT.md](specs/reports/BATCH48-FIX-REPORT.md) | 80 | 批次48 审计修复收尾报告 |
| [specs/reports/Q-04-真实站点虚拟化矩阵实机清单.md](specs/reports/Q-04-真实站点虚拟化矩阵实机清单.md) | 91 | Q-04 真实站点虚拟化矩阵 —— 实机验证清单 |
| [specs/reports/RECALL-WEEK-1.md](specs/reports/RECALL-WEEK-1.md) | 154 | 召回 A 方案 · 一周真实数据结算报告 |
| [specs/reports/RECALL-WEEK-PLAN.md](specs/reports/RECALL-WEEK-PLAN.md) | 120 | 召回 A 方案 · 一周真实数据观察计划（2026-11-12 ~ 2026-11-19） |
| [specs/reports/SESSION-REVIEW-2026-12-11-display-layer-implementation.md](specs/reports/SESSION-REVIEW-2026-12-11-display-layer-implementation.md) | 27 | 会话复盘：展示层共享与功能权限分层（实现阶段） |
| [specs/reports/SESSION-REVIEW-2026-12-11-display-layer-sharing.md](specs/reports/SESSION-REVIEW-2026-12-11-display-layer-sharing.md) | 40 | 会话复盘 2026-12-11：展示层共享与功能权限分层（规格稿） |
| [specs/reports/SESSION-REVIEW-2026-12-11-login-freeze.md](specs/reports/SESSION-REVIEW-2026-12-11-login-freeze.md) | 137 | 复盘沉淀：登录后整页卡死（2026-12-11 · 批次75） |
| [specs/reports/SESSION-REVIEW-2026-12-12-agent-brand-dualscan.md](specs/reports/SESSION-REVIEW-2026-12-12-agent-brand-dualscan.md) | 57 | 会话复盘：Agent 品牌表补全 + PowerShell/reg.exe 双扫 + 采集覆盖一一对应（2026-12-12 批次92） |
| [specs/reports/SESSION-REVIEW-2026-12-12-agent-discovery-strict-gate.md](specs/reports/SESSION-REVIEW-2026-12-12-agent-discovery-strict-gate.md) | 68 | 会话复盘：新装 Agent 扫不到 + 方案 A（strict 门禁写入接入链路） |
| [specs/reports/SESSION-REVIEW-2026-12-12-agent-evidence-strength.md](specs/reports/SESSION-REVIEW-2026-12-12-agent-evidence-strength.md) | 64 | 会话复盘 · Agent 安装证据强度（2026-12-12 批次93） |
| [specs/reports/SESSION-REVIEW-2026-12-12-agent-false-positive.md](specs/reports/SESSION-REVIEW-2026-12-12-agent-false-positive.md) | 62 | 会话复盘：新装 Agent 假阳性（没装的 iFlow/Qwen/Gemini 冒出「已安装」） |
| [specs/reports/SESSION-REVIEW-2026-12-12-chat-app-not-agent.md](specs/reports/SESSION-REVIEW-2026-12-12-chat-app-not-agent.md) | 57 | 会话复盘：聊天类桌面端不是 Agent + 无安装证据卡片自动删除（批次94） |
| [specs/reports/SESSION-REVIEW-2026-12-12-conflict-merge-gate.md](specs/reports/SESSION-REVIEW-2026-12-12-conflict-merge-gate.md) | 43 | 会话复盘：冲突裁决合并被质量门误杀（2026-12-12） |
| [specs/reports/SESSION-REVIEW-2026-12-12-degraded-and-pipeline.md](specs/reports/SESSION-REVIEW-2026-12-12-degraded-and-pipeline.md) | 56 | 会话复盘：全部卡片「已降级」+ 四步流水线只剩 3 步（批次96） |
| [specs/reports/SESSION-REVIEW-2026-12-12-hermes-mcp.md](specs/reports/SESSION-REVIEW-2026-12-12-hermes-mcp.md) | 65 | 会话复盘 · 2026-12-12 · Hermes 接入 + 四步流水线一行 |
| [specs/reports/SESSION-REVIEW-2026-12-12-mcp-401-false-alarm.md](specs/reports/SESSION-REVIEW-2026-12-12-mcp-401-false-alarm.md) | 69 | 复盘沉淀：MCP「实测 ✗ 401」双重误报（2026-12-12 · 批次86） |
| [specs/reports/SESSION-REVIEW-2026-12-12-memory-usage.md](specs/reports/SESSION-REVIEW-2026-12-12-memory-usage.md) | 186 | 会话复盘：工作台内存持续占用高（2026-12-12） |
| [specs/reports/SESSION-REVIEW-2026-12-12-pending-verify-and-revoke.md](specs/reports/SESSION-REVIEW-2026-12-12-pending-verify-and-revoke.md) | 54 | 会话复盘：「待验证」怎么才能真正接入 + 第 4 个按钮为什么消失（批次95） |
| [specs/reports/SESSION-REVIEW-2026-12-12-quality-gate-model.md](specs/reports/SESSION-REVIEW-2026-12-12-quality-gate-model.md) | 60 | 会话复盘：L0→L1 质量门新增模型判定 + 脱敏效果确认（2026-12-12 · 批次91） |
| [specs/reports/SESSION-REVIEW-2026-12-13-four-card-metrics-honesty.md](specs/reports/SESSION-REVIEW-2026-12-13-four-card-metrics-honesty.md) | 46 | 会话复盘：首页效果证据四卡口径修正（2026-12-13 ~ 12-14，批次101） |
| [specs/reports/SESSION-REVIEW-2026-12-13-hermes-collect-opencode.md](specs/reports/SESSION-REVIEW-2026-12-13-hermes-collect-opencode.md) | 55 | 会话复盘 · 2026-12-13 · Hermes 双端接入/采集 + OpenCode 假卡清理 |
| [specs/reports/SESSION-REVIEW-2026-12-13-自动回显反馈.md](specs/reports/SESSION-REVIEW-2026-12-13-自动回显反馈.md) | 61 | SESSION-REVIEW-2026-12-13-自动回显反馈（P0–P3） |
| [specs/reports/SESSION-REVIEW-2026-12-13-通用Agent自动接入.md](specs/reports/SESSION-REVIEW-2026-12-13-通用Agent自动接入.md) | 65 | 会话复盘 · 2026-12-13 · 未登记 Agent 的通用自动接入（A/B/C 三层） |
| [specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P2实施.md](specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P2实施.md) | 41 | SESSION-REVIEW-2026-12-14 · KB-MOUNT P2 实施（全量向量化与混合检索） |
| [specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P3实施.md](specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P3实施.md) | 37 | SESSION-REVIEW-2026-12-14 · KB-MOUNT P3 实施（出站预留） |
| [specs/reports/SESSION-REVIEW-2026-12-14-P4Notion只读内核实施.md](specs/reports/SESSION-REVIEW-2026-12-14-P4Notion只读内核实施.md) | 31 | SESSION REVIEW · 2026-12-14 · P4 Notion 只读内核 + 知识库接入页导航移位 |
| [specs/reports/SESSION-REVIEW-2026-12-14-P5飞书与P4连接实施.md](specs/reports/SESSION-REVIEW-2026-12-14-P5飞书与P4连接实施.md) | 99 | SESSION REVIEW · 2026-12-14 · P4 宿主接通 + P5 飞书只读内核 |
| [specs/reports/SESSION-REVIEW-2026-12-14-P6双向与P7IMA实施.md](specs/reports/SESSION-REVIEW-2026-12-14-P6双向与P7IMA实施.md) | 67 | SESSION REVIEW · 2026-12-14 · P6 双向同步内核 + P7 IMA（证据化接入） |
| [specs/reports/SESSION-REVIEW-2026-12-14-知识库接入全部接真.md](specs/reports/SESSION-REVIEW-2026-12-14-知识库接入全部接真.md) | 72 | SESSION REVIEW · 2026-12-14 · 知识库接入全部接真（P4/P5/P6/P7 接线） |
| [specs/reports/SESSION-REVIEW-2026-12-14-知识库接入页实施.md](specs/reports/SESSION-REVIEW-2026-12-14-知识库接入页实施.md) | 27 | SESSION REVIEW · 知识库接入页实施（2026-12-14） |
| [specs/reports/T4-存量明文盘点-2026-11-12.md](specs/reports/T4-存量明文盘点-2026-11-12.md) | 51 | title: T4 存量明文盘点与不变量守卫 |
| [specs/reports/WEBCHAT-ID-RECONCILE-PLAN.md](specs/reports/WEBCHAT-ID-RECONCILE-PLAN.md) | 145 | 网页会话采集：无状态 ID 对账改造 · 详细执行方案 |
| [specs/reports/auto-mode-weights-eval-2026-11-25.md](specs/reports/auto-mode-weights-eval-2026-11-25.md) | 64 | auto 模式专属权重 vs growth:v1 固定权重 —— 离线 A/B 评估（2026-11-25，北京时间） |
| [specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md](specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md) | 115 | dsh-hindsight-local 与 MultiAgent Memory 对比与借鉴建议 |
| [specs/reports/dsh-hindsight-local-调研报告-2026-11-14.md](specs/reports/dsh-hindsight-local-调研报告-2026-11-14.md) | 266 | dsh-hindsight-local 仓库调研报告 |
| [specs/reports/hindsight-comparison-2026-11-24.md](specs/reports/hindsight-comparison-2026-11-24.md) | 131 | MultiAgent Memory vs Hindsight — 重新对比（2026-11-24） |
| [specs/reports/hindsight-comparison-and-roadmap-2026-11-21.md](specs/reports/hindsight-comparison-and-roadmap-2026-11-21.md) | 291 | MultiAgent Memory vs Hindsight 对比分析与追赶方案 |
| [specs/reports/hindsight-追赶实施方案-2026-11-22.md](specs/reports/hindsight-追赶实施方案-2026-11-22.md) | 173 | MultiAgent Memory vs Hindsight — 对比点汇总与追赶实施方案 |
| [specs/reports/p1-5-bm25-feasibility-2026-11-22.md](specs/reports/p1-5-bm25-feasibility-2026-11-22.md) | 74 | P1-5 BM25 长度归一化可行性评估（2026-11-22 北京时间） |
| [specs/reports/p1-6-7-8-reevaluation-2026-11-23.md](specs/reports/p1-6-7-8-reevaluation-2026-11-23.md) | 133 | P1-6 / P1-7 / P1-8 重新评估（摆上台面） |
| [specs/reports/p1-6-offline-eval-2026-11-23.md](specs/reports/p1-6-offline-eval-2026-11-23.md) | 108 | P1-6 离线深度评估：multilingual-e5-small 384 维 vs 现役 64 维 hash bag |
| [specs/reports/recall-quality-progress-2026-11-21.md](specs/reports/recall-quality-progress-2026-11-21.md) | 235 | 召回质量增强任务进度报告 |
| [specs/reports/recall-weights-offline-eval-2026-11-22.md](specs/reports/recall-weights-offline-eval-2026-11-22.md) | 73 | P0-3 召回权重离线评估报告（2026-11-22 北京时间） |
| [specs/reports/reflect-acceptance-20261208.md](specs/reports/reflect-acceptance-20261208.md) | 102 | Reflect 验收报告（S6 · 2026-12-08） |
| [specs/reports/reflect-eval-20261208.md](specs/reports/reflect-eval-20261208.md) | 121 | Reflect 评测报告（S4） |
| [specs/reports/召回模式全程序审查报告-2026-11-13.md](specs/reports/召回模式全程序审查报告-2026-11-13.md) | 160 | title: 召回模式全程序审查报告 |
| [specs/reports/审查-Agent侧记忆库与净化生长打通-2026-11-12.md](specs/reports/审查-Agent侧记忆库与净化生长打通-2026-11-12.md) | 111 | title: 审查报告 — Agent 侧记忆库使用与净化生长数据是否打通 |
| [specs/requirements.md](specs/requirements.md) | 88 | title: 需求规格 |
| [specs/tasks/AGENT-MEMORY-SHARE.md](specs/tasks/AGENT-MEMORY-SHARE.md) | 1060 | 跨 Agent 记忆共享（agent-memory-share）实施方案 |
| [specs/tasks/AGENT-ONBOARD.md](specs/tasks/AGENT-ONBOARD.md) | 208 | 原子任务：Agent 接入配置页（REQ-003） |
| [specs/tasks/AUDIT-LOG.md](specs/tasks/AUDIT-LOG.md) | 87 | REQ-006 / P11 审计日志页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/tasks/CODE-INDEX-EOL-FIX.md](specs/tasks/CODE-INDEX-EOL-FIX.md) | 137 | title: code:index:check 在 core.autocrlf 下永久过期 —— EOL 归一化修复（立项） |
| [specs/tasks/CONFLICT.md](specs/tasks/CONFLICT.md) | 61 | REQ-006 / P7 冲突裁决页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/tasks/CORE-AGENT.md](specs/tasks/CORE-AGENT.md) | 30 | REQ-007 memagent-core 内核 任务拆分（内核API契约 19.10/19.11） |
| [specs/tasks/ECHO-LOOP-V2.md](specs/tasks/ECHO-LOOP-V2.md) | 645 | title: 召回回显 v2 · 自动回执驱动的记忆闭环（ECHO-LOOP v2） |
| [specs/tasks/EVIDENCE-THIN-RULE-AND-TEST-NOISE.md](specs/tasks/EVIDENCE-THIN-RULE-AND-TEST-NOISE.md) | 59 | title: #46 统计口径迁移 + #47 测试噪音防复发 —— 实施记录 |
| [specs/tasks/FEEDBACK-LOOP.md](specs/tasks/FEEDBACK-LOOP.md) | 74 | FEEDBACK-LOOP · 回显反馈 → 净化 / 生长 / 生命周期闭环 |
| [specs/tasks/FEEDBACK.md](specs/tasks/FEEDBACK.md) | 28 | P9 用户反馈页 任务拆分（REQ-006 / 13.7 / 7.1 / 7.2） |
| [specs/tasks/FORGETTING.md](specs/tasks/FORGETTING.md) | 21 | REQ-010 遗忘机制后台任务 任务拆分（第十七章 17.4–17.11） |
| [specs/tasks/GLOBAL-PARAMS.md](specs/tasks/GLOBAL-PARAMS.md) | 32 | P5 全局参数页 任务拆分（REQ-006 / 17.6 / 2.4.3 / 2.4.4 / 15.1 / 15.3） |
| [specs/tasks/GROWTH-AGENT-EVOLUTION.md](specs/tasks/GROWTH-AGENT-EVOLUTION.md) | 211 | title: 净化生长 × Agent 侧进化 — 三个独立缺口任务 |
| [specs/tasks/GROWTH.md](specs/tasks/GROWTH.md) | 34 | P14 自我净化与生长页 任务拆分（REQ-009 / 6.1 / 6.2 / 7.1 / 7.2 / 13.3） |
| [specs/tasks/HOME-LOGIN.md](specs/tasks/HOME-LOGIN.md) | 244 | 原子任务：首页与登录卡片（REQ-005） |
| [specs/tasks/KB-MOUNT-v1.md](specs/tasks/KB-MOUNT-v1.md) | 1046 | 知识库接入规格 v1（KB-MOUNT v1） |
| [specs/tasks/LIFECYCLE.md](specs/tasks/LIFECYCLE.md) | 64 | REQ-006 / P4 生命周期页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/tasks/LLM-CONFIG.md](specs/tasks/LLM-CONFIG.md) | 29 | P13 大模型配置页 任务拆分（REQ-009 / 13.2 / 19.8） |
| [specs/tasks/LOGS.md](specs/tasks/LOGS.md) | 29 | REQ-011 日志记录页（P15）任务拆分 |
| [specs/tasks/MEMORY-MANAGE.md](specs/tasks/MEMORY-MANAGE.md) | 95 | REQ-006 / P8 记忆管理页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/tasks/MODE-DISPATCH-EVOLUTION.md](specs/tasks/MODE-DISPATCH-EVOLUTION.md) | 108 | title: 7.2 样本池读取侧接线（mode_feedback → 分流词表/权重回归） |
| [specs/tasks/MODE-DISPATCH-ROLLBACK.md](specs/tasks/MODE-DISPATCH-ROLLBACK.md) | 156 | title: mode_dispatch 采纳后回诊计划 —— 分流命中率基线与回滚判据（方案） |
| [specs/tasks/MODE-FEEDBACK-TARGET-FIELD.md](specs/tasks/MODE-FEEDBACK-TARGET-FIELD.md) | 123 | title: mode_feedback 增「应该是什么模式」字段 → 解锁 add_words / weight_step |
| [specs/tasks/MONITOR.md](specs/tasks/MONITOR.md) | 26 | P6 监控仪表盘 任务拆分（REQ-006 / 12.1 / 12.2） |
| [specs/tasks/RECALL-ECHO-RAG.md](specs/tasks/RECALL-ECHO-RAG.md) | 321 | title: 回显重设计 — RAG 引用锚点 + 气泡内折叠统计汇总 |
| [specs/tasks/RECALL-HIGHLIGHT.md](specs/tasks/RECALL-HIGHLIGHT.md) | 115 | REQ-004 → 回显命中片段高亮（方案 C）· AC/TC |
| [specs/tasks/RECALL-SCORE-FIX.md](specs/tasks/RECALL-SCORE-FIX.md) | 141 | 召回打分修复（批次60）：长文本被余弦系统性稀释 |
| [specs/tasks/RECALL-SHAPING-P1.md](specs/tasks/RECALL-SHAPING-P1.md) | 225 | title: P1 客户端整形改造（借鉴 dsh-hindsight 第 6/7/8 项） |
| [specs/tasks/RECALL-SHAPING.md](specs/tasks/RECALL-SHAPING.md) | 141 | title: 召回质量增强（借鉴 Hindsight 客户端整形层） |
| [specs/tasks/REFLECT-HINDSIGHT-ALIGN.md](specs/tasks/REFLECT-HINDSIGHT-ALIGN.md) | 1444 | Reflect 100% 对齐 / 超越 Hindsight 实施文档 |
| [specs/tasks/REFLECT-MEMORY.md](specs/tasks/REFLECT-MEMORY.md) | 910 | 记忆反思（Reflect）能力实施方案 |
| [specs/tasks/RETRIEVAL.md](specs/tasks/RETRIEVAL.md) | 110 | REQ-012 检索页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/tasks/SECURITY.md](specs/tasks/SECURITY.md) | 31 | P12 账号与安全页 任务拆分（REQ-006 / 4.1 / 4.2 / 3.2 / 18.2-A） |
| [specs/tasks/SELF-EVOLUTION.md](specs/tasks/SELF-EVOLUTION.md) | 394 | title: 自我进化 · 可验证的自动生长（M0–M5） |
| [specs/tasks/SETUP.md](specs/tasks/SETUP.md) | 108 | REQ-005 / 首启强制向导（setup.html）— 字段级 AC / TC |
| [specs/tasks/SYNC.md](specs/tasks/SYNC.md) | 28 | REQ-008 云同步 任务拆分（同步机制详细设计 §1–§8） |
| [specs/tasks/USER-REGISTER.md](specs/tasks/USER-REGISTER.md) | 97 | 原子任务示例：用户注册（USER-REGISTER） |
| [specs/tasks/WRITE-PAGE.md](specs/tasks/WRITE-PAGE.md) | 98 | REQ-006 / P2 写入页 — 任务拆分（原子任务 · 供 Agent 执行） |
| [specs/test-plan.md](specs/test-plan.md) | 152 | title: 测试标准 |
| [specs/topbar-consolidation-2026-11-08.md](specs/topbar-consolidation-2026-11-08.md) | 57 | 顶部三层并一条 + 删默认菜单（2026-11-08） |
| [specs/topbar-restore-compare-2026-11-08.md](specs/topbar-restore-compare-2026-11-08.md) | 96 | 顶部区逐元素比对（定稿 vs 当前实现）· 待确认 |
| [specs/working-set/agent-memory-sop.md](specs/working-set/agent-memory-sop.md) | 562 | 多 Agent 记忆读写 SOP（标准作业程序） |
| [specs/working-set/draft-tool-inventory.md](specs/working-set/draft-tool-inventory.md) | 47 | 记忆库工具清单（按 读 / 写 / 管理） |
| [specs/working-set/external-source/multiagent-memory-ops/agent-memory-sop.md](specs/working-set/external-source/multiagent-memory-ops/agent-memory-sop.md) | 562 | 多 Agent 记忆读写 SOP（标准作业程序） |
| [specs/working-set/external-source/multiagent-memory-ops/archive/draft-contract-multiuser.md](specs/working-set/external-source/multiagent-memory-ops/archive/draft-contract-multiuser.md) | 82 | 多用户隔离契约条款（草案 · 拟作为 §14） |
| [specs/working-set/external-source/multiagent-memory-ops/archive/draft-sop-multiuser.md](specs/working-set/external-source/multiagent-memory-ops/archive/draft-sop-multiuser.md) | 109 | 多用户部署设计（SOP 草案 · 拟作为 §16） |
| [specs/working-set/external-source/multiagent-memory-ops/archive/draft-tool-inventory.md](specs/working-set/external-source/multiagent-memory-ops/archive/draft-tool-inventory.md) | 47 | 记忆库工具清单（按 读 / 写 / 管理） |
| [specs/working-set/external-source/multiagent-memory-ops/mcp-extension-contract.md](specs/working-set/external-source/multiagent-memory-ops/mcp-extension-contract.md) | 514 | MultiAgent Memory — MCP 工具扩展接口契约（草案 v1.0） |
| [specs/working-set/external-source/multiagent-memory-ops/multiuser-design-status.md](specs/working-set/external-source/multiagent-memory-ops/multiuser-design-status.md) | 125 | 多用户隔离设计 · 落盘状态总览 |
| [specs/working-set/mcp-extension-contract.md](specs/working-set/mcp-extension-contract.md) | 514 | MultiAgent Memory — MCP 工具扩展接口契约（草案 v1.0） |
| [specs/working-set/multiuser-design-status.md](specs/working-set/multiuser-design-status.md) | 125 | 多用户隔离设计 · 落盘状态总览 |
| [specs/workspace-view-gap-2026-11-08.md](specs/workspace-view-gap-2026-11-08.md) | 55 | 工作台中心区 · 逐页差距清单（第 1 步） |
| [specs/优化方案_净化生长反思_六项批次_2026-12-08.md](specs/优化方案_净化生长反思_六项批次_2026-12-08.md) | 593 | 优化方案：净化 / 生长 / 反思六项，拆批落地 |
| [specs/修复方案_反馈与生命周期数据打通_2026-12-08.md](specs/修复方案_反馈与生命周期数据打通_2026-12-08.md) | 434 | 修复方案：反馈与生命周期数据打通（2026-12-08） |
| [specs/净化生长逻辑_实现说明.md](specs/净化生长逻辑_实现说明.md) | 322 | 净化生长逻辑 · 实现说明（调用链 + 审计字段 + 状态机） |
| [specs/召回模式SystemPrompt模板.md](specs/召回模式SystemPrompt模板.md) | 139 | 召回模式 System Prompt 记忆模板（含冲突约束） |
| [specs/召回模式内核增量规格条款-草案.md](specs/召回模式内核增量规格条款-草案.md) | 102 | status: 已批准（2026-11-25 用户拍板三项：①显式冲突对 ②硬下限守卫 ③growth:v1 命名空间 + 整块回退） |
| [specs/召回模式设计与实现方案.md](specs/召回模式设计与实现方案.md) | 156 | 召回模式设计与实现方案 |
| [specs/多用户三池隔离设计_D1-D25.md](specs/多用户三池隔离设计_D1-D25.md) | 183 | 多用户三池隔离设计（D1–D25） |
| [specs/批次44-D5工具面落地子方案.md](specs/批次44-D5工具面落地子方案.md) | 163 | 批次44 · D5 工具面落地子方案（A2 补 12 工具 Agent 面） |
| [specs/批次44-吸收项落地设计.md](specs/批次44-吸收项落地设计.md) | 90 | 批次44：吸收项落地设计（A1–A5 / M1 代码实现缺口） |
| [specs/批次46-D6多用户三池与create_project子方案.md](specs/批次46-D6多用户三池与create_project子方案.md) | 108 | 批次46-D6 · 多用户三池 + create_project + 令牌代理受限令牌（需求/方案定稿） |
| [specs/批次46-真正冲突裁决与摘要合并统计_落地方案.md](specs/批次46-真正冲突裁决与摘要合并统计_落地方案.md) | 206 | 批次46 · 真正冲突裁决 + 摘要合并统计 落地方案（需求定稿） |
| [specs/接入Agent行为规范.md](specs/接入Agent行为规范.md) | 217 | 接入 Agent 行为规范 |
| [specs/文档对齐确认需求稿.md](specs/文档对齐确认需求稿.md) | 124 | 文档对齐确认需求稿（批次43） |
| [specs/方案-召回门禁归因改造-2026-12-06.md](specs/方案-召回门禁归因改造-2026-12-06.md) | 160 | 方案：召回门禁归因改造（sid 隔离 → client + user + 时间窗，保持硬拦） |
| [specs/方案-根治采集utility进程常驻-2026-12-06.md](specs/方案-根治采集utility进程常驻-2026-12-06.md) | 152 | 方案：根治采集残留 utility 进程常驻（方案 C · 单实例前提） |
| [specs/方案-跨Agent会话共享与交接-2026-12-06.md](specs/方案-跨Agent会话共享与交接-2026-12-06.md) | 826 | 方案：跨 Agent 会话共享与交接（会话一等公民 + `handoff_context`） |
| [specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md](specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md) | 568 | 检索召回方案 · gpahal/bge-m3-onnx-int8（2026-12-03 · 优化版） |
| [specs/检索召回链路改造-设计方案-2026-12-02.md](specs/检索召回链路改造-设计方案-2026-12-02.md) | 191 | 检索召回链路改造 · 设计方案（2026-12-02） |
| [specs/记忆库写入分类与溯源规范.md](specs/记忆库写入分类与溯源规范.md) | 98 | 记忆库写入分类与溯源规范（草案） |
| [specs/记忆库工具能力清单.md](specs/记忆库工具能力清单.md) | 147 | 记忆库工具能力清单（读 / 写 / 管理） |
| [specs/需求规格书.md](specs/需求规格书.md) | 4503 | title: 需求规格书 |
| [specs/需求规格书_Agent接入页字段级交互规格.md](specs/需求规格书_Agent接入页字段级交互规格.md) | 188 | title: 需求规格书_Agent接入页字段级交互规格 |
| [specs/需求规格书_Agent界面内联记忆标识.md](specs/需求规格书_Agent界面内联记忆标识.md) | 101 | title: 需求规格书_Agent界面内联记忆标识 |
| [specs/需求规格书_UI页面设计.md](specs/需求规格书_UI页面设计.md) | 742 | title: 需求规格书_UI页面设计 |
| [specs/需求规格书_其余页面字段级交互规格.md](specs/需求规格书_其余页面字段级交互规格.md) | 249 | title: 需求规格书_其余页面字段级交互规格 |
| [specs/需求规格书_内核API契约.md](specs/需求规格书_内核API契约.md) | 369 | title: 需求规格书_内核API契约 |
| [specs/需求规格书_同步机制详细设计.md](specs/需求规格书_同步机制详细设计.md) | 147 | title: 需求规格书_同步机制详细设计 |
| [specs/需求规格书_大模型与净化生长页字段级交互规格.md](specs/需求规格书_大模型与净化生长页字段级交互规格.md) | 170 | title: 需求规格书_大模型与净化生长页字段级交互规格 |
| [specs/需求规格书_审查结果.md](specs/需求规格书_审查结果.md) | 326 | title: 需求规格书_审查结果 |
| [specs/需求规格书_展示层共享与功能权限分层.md](specs/需求规格书_展示层共享与功能权限分层.md) | 127 | title: 需求规格书_展示层共享与功能权限分层 |
| [specs/需求规格书_新增章节_十七_遗忘机制与用户体验设计.md](specs/需求规格书_新增章节_十七_遗忘机制与用户体验设计.md) | 289 | title: 需求规格书_新增章节_十七_遗忘机制与用户体验设计 |
| [specs/需求规格书_新增章节_十八_ID字段整理.md](specs/需求规格书_新增章节_十八_ID字段整理.md) | 237 | title: 需求规格书_新增章节_十八_ID字段整理 |
| [specs/需求规格书_无头浏览器自动采集详细设计.md](specs/需求规格书_无头浏览器自动采集详细设计.md) | 562 | title: 需求规格书_无头浏览器自动采集详细设计 |
| [specs/需求规格书_日志记录页字段级交互规格.md](specs/需求规格书_日志记录页字段级交互规格.md) | 108 | title: 需求规格书_日志记录页字段级交互规格 |
| [specs/需求规格书_检索页字段级交互规格.md](specs/需求规格书_检索页字段级交互规格.md) | 188 | title: 需求规格书_检索页字段级交互规格 |
| [specs/需求规格书_管理员与成员权限设计.md](specs/需求规格书_管理员与成员权限设计.md) | 350 | title: 需求规格书_管理员与成员权限设计 |

## 指纹（P2-18）

任一源码/文档文件内容变化都会让 --check 失败（单行改动也不例外）。

e2e/dev-server.ts d44072ee6d80
e2e/global-setup.mjs ac6a4df65136
e2e/global-teardown.mjs 517d14f4d985
e2e/harness.ts 89419d99cd6f
e2e/run.mjs 4406e30ef665
e2e/servers.ts 83cdbed7f3e9
src/agentOnboard/client.ts f8413266fa39
src/agentOnboard/formMatrix.ts e7dd02db5873
src/agentOnboard/mcpClients.ts 1251e87b4412
src/agentOnboard/probe.ts 7a489723aaf5
src/agentOnboard/server.ts d3718fec2361
src/agentOnboard/service.ts 8371d44f162d
src/agentOnboard/stateMachine.ts 8959634e14b2
src/agentOnboard/validators.ts a7372fc705a7
src/auth/hash.ts fcae7947a195
src/auth/loginService.ts 088f59676cf8
src/auth/memberSync.ts dd7d2d4ed60e
src/core/memagent/agent.ts d965607b7978
src/core/memagent/agentUsage.ts 45f387b40d1e
src/core/memagent/atomicFile.ts cc4dbe1dde9f
src/core/memagent/auditLog.ts 71993dfd0ba8
src/core/memagent/autoFeedback.ts 8c05ea0e0430
src/core/memagent/autoFeedbackPolicy.ts 222cc81e28cc
src/core/memagent/collectDaemon.ts bdcf9d6f0db9
src/core/memagent/conflict.ts 1ca9f5096550
src/core/memagent/conversationVaultExport.ts 3c2896e673ed
src/core/memagent/crypto.ts 09b3d7442ac5
src/core/memagent/dedup.ts fd60b7b2efe6
src/core/memagent/docTokenSet.ts 4d8f2800119f
src/core/memagent/echoFacts.ts 2176fa65b450
src/core/memagent/echoInbox.ts 11c76ace3598
src/core/memagent/echoProfile.ts 2f9169369ebc
src/core/memagent/echoProfileCard.ts 38282bc73263
src/core/memagent/echoReceipt.ts 88447b007384
src/core/memagent/echoUtility.ts 6726127ae84a
src/core/memagent/embedWorkerHost.ts cba943311430
src/core/memagent/embedWorkerMain.ts ccdb1ccd37f6
src/core/memagent/entityGraph.ts 54be52758697
src/core/memagent/errors.ts aa72ce6ae6b9
src/core/memagent/evidenceThin.ts 1bc15a6235ac
src/core/memagent/evolution/loop.ts a122201922ac
src/core/memagent/evolution/modeDispatchRegression.ts 7f14a61429fb
src/core/memagent/evolution/rankWeightStep.ts 7f614cdafbb0
src/core/memagent/evolution/recallEval.ts 282017c88eba
src/core/memagent/evolution/recallPreview.ts fa5446ed945a
src/core/memagent/evolution/registry.ts f052fd3ba82b
src/core/memagent/evolution/sceneProfile.ts df834140db47
src/core/memagent/evolution/versioning.ts 3770f490c0c7
src/core/memagent/feedbackLink.ts 0300363b015a
src/core/memagent/feedbackSignal.ts 2a1f8388fdd0
src/core/memagent/fieldBackfill.ts 51662cbf7677
src/core/memagent/fileStorage.ts cb36feb107ea
src/core/memagent/forgetting.ts 1103b86a227c
src/core/memagent/graftDelta.ts b585bf891e13
src/core/memagent/hitHighlight.ts cb393dd329f3
src/core/memagent/homeDigest.ts abf7a81f78b2
src/core/memagent/hybridProvider.ts d8abf1c3bfed
src/core/memagent/hybridRank.ts 750a5c7c2c1f
src/core/memagent/implicitCitation.ts 66ec6c88fb26
src/core/memagent/knowledge/bm25.ts ee9776e845a8
src/core/memagent/knowledge/chunkBridge.ts 1f3e99ef172c
src/core/memagent/knowledge/chunkStore.ts 95b65a12d4e0
src/core/memagent/knowledge/chunker.ts f053040d7db5
src/core/memagent/knowledge/classify.ts 1400e5244248
src/core/memagent/knowledge/egress.ts e5c58727abce
src/core/memagent/knowledge/egressJob.ts d26866eab358
src/core/memagent/knowledge/egressPlan.ts ff472748e998
src/core/memagent/knowledge/egressPolicy.ts 2b37d4c57e21
src/core/memagent/knowledge/embedQueue.ts 7cea65ad9104
src/core/memagent/knowledge/feishuApi.ts 1ad34133f40a
src/core/memagent/knowledge/feishuAuth.ts 2dabcb1370aa
src/core/memagent/knowledge/feishuMap.ts 3b5ce9045d06
src/core/memagent/knowledge/feishuScan.ts 9b96ebfada78
src/core/memagent/knowledge/feishuTypes.ts ceeab4f403f6
src/core/memagent/knowledge/imaApi.ts 44a0555defb9
src/core/memagent/knowledge/imaScan.ts 3cb7402824c3
src/core/memagent/knowledge/imaTypes.ts 1d045e35e59f
src/core/memagent/knowledge/index.ts 9119be288e05
src/core/memagent/knowledge/ingest.ts fa7b8e441916
src/core/memagent/knowledge/kbSearch.ts 6f44946f0dfd
src/core/memagent/knowledge/notionAuth.ts 243a202df25f
src/core/memagent/knowledge/notionMap.ts 2bdc76e91517
src/core/memagent/knowledge/notionMcp.ts bc3c6de8dc68
src/core/memagent/knowledge/notionScan.ts fbee8bc3b18a
src/core/memagent/knowledge/notionTypes.ts 71a963ccd1d8
src/core/memagent/knowledge/obsidianParse.ts 6674f2652b35
src/core/memagent/knowledge/obsidianScan.ts 3324dd94b3a6
src/core/memagent/knowledge/paths.ts 210c8bf41f4f
src/core/memagent/knowledge/pipeline.ts 2aeaf94368bb
src/core/memagent/knowledge/scanner.ts 91ed519870dd
src/core/memagent/knowledge/sourceConfig.ts 8f71ac39b855
src/core/memagent/knowledge/split.ts 5480400ec423
src/core/memagent/knowledge/store.ts e128e49b148c
src/core/memagent/knowledge/syncConflict.ts ced8c983c73c
src/core/memagent/knowledge/syncDelete.ts e730fbf483a6
src/core/memagent/knowledge/syncGate.ts 75a6c446397e
src/core/memagent/knowledge/syncLedger.ts 89bc7ce00a83
src/core/memagent/knowledge/syncMerge.ts 37ab8328bbf7
src/core/memagent/knowledge/syncTypes.ts 19ee3b3d3ebd
src/core/memagent/knowledge/syncWriteback.ts d1828c2228b0
src/core/memagent/knowledge/types.ts 67c9359aea0c
src/core/memagent/l0Recovery.ts 791fc983ab25
src/core/memagent/l0Split.ts 3ebd7be1d93f
src/core/memagent/l0Store.ts 275a81aa4dc9
src/core/memagent/l0vault.ts fb74f1bb1319
src/core/memagent/layerGraph.ts 5f8a9f7d61ea
src/core/memagent/layerRules.ts e08c452797cd
src/core/memagent/ledgerReset.ts 02fddcaebf0b
src/core/memagent/ledgerView.ts df6424e8408f
src/core/memagent/legacyLayers.ts 8f912218cef5
src/core/memagent/lifecycleApproval.ts 0f5a9c36c2c4
src/core/memagent/lifecycleAuto.ts 9cc10e641b52
src/core/memagent/lifecycleOutbox.ts 10a3acd3ad00
src/core/memagent/lifecycleProposal.ts 28ad1b6fe3d7
src/core/memagent/llm.ts 955305b12883
src/core/memagent/mcp.ts b207961d568f
src/core/memagent/mcpAccountStorage.ts 73e37e72941d
src/core/memagent/mcpAuth.ts d76b484bc4cd
src/core/memagent/mcpGcTools.ts a0088bc168b4
src/core/memagent/mcpGrowthTools.ts ccbe44981e12
src/core/memagent/mcpHookTools.ts eb1b6f902e8a
src/core/memagent/mcpHttp.ts 562aa15a8aa9
src/core/memagent/mcpLifecycleTools.ts 914c85d64918
src/core/memagent/mcpManageTools.ts 57cde00428ab
src/core/memagent/mcpProjectTools.ts 0a8a5e4f45df
src/core/memagent/mcpReadTools.ts d60c58b9e9d8
src/core/memagent/mcpRecall.ts 02ae179d6f33
src/core/memagent/mcpReflectTool.ts e400624c018f
src/core/memagent/mcpSchema.ts 670f0fe1775b
src/core/memagent/mcpSessionTools.ts 2354ae4b1b33
src/core/memagent/memberStore.ts 7e32317d359b
src/core/memagent/memories.ts 2b9756ccdaef
src/core/memagent/modelFetch.ts 25fdc9eea9af
src/core/memagent/modelGate.ts 1d4b291449cb
src/core/memagent/onboardGains.ts 21b4c8448d67
src/core/memagent/onnxEmbedding.ts 4af70aac591a
src/core/memagent/paramsSnapshot.ts 27fe583636ed
src/core/memagent/pendingCrypto.ts bda26a6a6a44
src/core/memagent/pendingStoreFile.ts 6c6d434112ac
src/core/memagent/pendingWrites.ts c33010bb52d9
src/core/memagent/personal.ts 202ed77dcbc7
src/core/memagent/personalStore.ts 97caf77bf9a2
src/core/memagent/personalStoreFile.ts d7f824809301
src/core/memagent/pgSyncHub.ts e06d166d0c31
src/core/memagent/pointerRoot.ts 1994b0e5d8b1
src/core/memagent/qualityGate.ts 9f235f1fd714
src/core/memagent/rebuild.ts d03b72b732a8
src/core/memagent/recallDetailTickets.ts ce478a4b66a1
src/core/memagent/recallEchoState.ts 7c8d71dcaa45
src/core/memagent/recallHook.ts 334f1321618b
src/core/memagent/recallHookCli.ts a4d74da7b810
src/core/memagent/recallInsight.ts cb880a0d5efe
src/core/memagent/recallModeKernel.ts 63b1b36b2fa4
src/core/memagent/recallModes.ts 21b7834418bb
src/core/memagent/recallPrelude.ts c9447d722b06
src/core/memagent/recallSupersede.ts 05474d039dbe
src/core/memagent/refineQueue.ts 2d34ba65299d
src/core/memagent/reflectContract.ts cb4a63381361
src/core/memagent/reflectDirectives.ts 5cd1eb025523
src/core/memagent/reflectTypes.ts 70749863445e
src/core/memagent/reflectionApproval.ts e59f75dc16a0
src/core/memagent/reflectionApprovalSqlite.ts f7b12f947250
src/core/memagent/reflectionDerivedSqlite.ts b8f05c35d9ec
src/core/memagent/reflectionDraft.ts c909914fb2ae
src/core/memagent/reflectionEval.ts eac0ad07935f
src/core/memagent/reflectionFeedback.ts 40c4a38274a1
src/core/memagent/reflectionFlags.ts 5dbbf1380954
src/core/memagent/reflectionNotify.ts 46db1b361444
src/core/memagent/reflectionOutbox.ts e58eb604d953
src/core/memagent/reflectionPersist.ts 27e5ecd7648f
src/core/memagent/reflectionProposal.ts d9ef9edf497e
src/core/memagent/reflectionRetrieval.ts 3f9a204b85ad
src/core/memagent/reflectionService.ts 8e9c7a21ddda
src/core/memagent/reflectionShadow.ts c9e6e7e34798
src/core/memagent/reflectionSlo.ts c924fd149f81
src/core/memagent/reflectionStore.ts 55336e860d4a
src/core/memagent/reflectionWriteback.ts 967276caec79
src/core/memagent/regression.ts 6280f37542a4
src/core/memagent/rejudge.ts fbbb37ee97b1
src/core/memagent/savedPct.ts a9216f39eec7
src/core/memagent/sessionCollector.ts 98d9d36d5018
src/core/memagent/sessionHandoff.ts ad2e788428d3
src/core/memagent/sessionParsers.ts 935d12723b38
src/core/memagent/sessionSniff.ts 365dc4183bfd
src/core/memagent/sessionSources.ts f13950086a98
src/core/memagent/sessionStore.ts 8535e2da9aed
src/core/memagent/sessionStoreRows.ts 21277dcd50c9
src/core/memagent/sessionStoreSchema.ts 86418fe592a0
src/core/memagent/sessionSummary.ts ff5070f4b7d6
src/core/memagent/sessionTransfer.ts 7ea44236a127
src/core/memagent/sessionTypes.ts c91b19ead861
src/core/memagent/share/config.ts e5a8fbe28115
src/core/memagent/share/derive.ts cadc95713732
src/core/memagent/share/guard.ts 706b91df79d3
src/core/memagent/share/import.ts cc3edf87a2c5
src/core/memagent/share/index.ts 5205df0f5314
src/core/memagent/share/mcp.ts 720154d34da7
src/core/memagent/share/policy.ts ef8366eb9b6b
src/core/memagent/share/prelude.ts 9676097bf335
src/core/memagent/share/render.ts 61a74f6949de
src/core/memagent/share/rules.ts 74d2aca61539
src/core/memagent/share/state.ts 7b09ac41e4b0
src/core/memagent/share/store.ts a16ab53a527e
src/core/memagent/share/types.ts fe0aca89ca66
src/core/memagent/sleepCycle.ts 8a1628401162
src/core/memagent/sqliteStorage.ts 1dde15d581eb
src/core/memagent/storage.ts cd591ed292f8
src/core/memagent/sync.ts 9a91ba87831a
src/core/memagent/takeoverCommand.ts aa15968528f7
src/core/memagent/tenantNormalize.ts 3cbf77699400
src/core/memagent/timeIndex.ts 7f5a01cfe309
src/core/memagent/tokenStore.ts 9db1fd3b34f4
src/core/memagent/traeAutoPlan.ts 4f2cf7acbf85
src/core/memagent/traeImport.ts 2efa772f2de6
src/core/memagent/traeSessions.ts b8e834acf7c4
src/core/memagent/traeSqlcipher.ts 2b748883ba7e
src/core/memagent/types.ts ccc62e2d0ab8
src/core/memagent/ulid.ts 634c99f1962a
src/core/memagent/vector.ts 8cbcaf05193d
src/core/memagent/webchatAudit.ts d81d76202825
src/core/memagent/webchatAuditStore.ts e3c4a0a6445e
src/core/memagent/webchatPurge.ts c03228de79fa
src/core/memagent/webchatRepair.ts bc690ce31af4
src/core/memagent/webhook.ts 1a464c0783cd
src/desktop/hostBridge.ts 133327adb935
src/desktop/hostScan.ts 627499f7eca4
src/desktop/ipcStorage.ts ec88eda928c7
src/electron/actionLog.ts 37b3c50534f6
src/electron/agentBridge.ts ed22af1b24f9
src/electron/agentDetect.ts c2a0e93c98ae
src/electron/agentProbe.ts 3279010f2b22
src/electron/appSecretStore.ts c3314c5361ad
src/electron/appShell.ts 41ae53dc8011
src/electron/auditArchiveBackup.ts c960557a92e2
src/electron/auditTick.ts 55ba5c0e50d7
src/electron/backupFiles.ts b3900087405c
src/electron/backupService.ts c3d17757c900
src/electron/bootState.ts fd91f1cc61c6
src/electron/browserLaunch.ts d7c22195566d
src/electron/chatExportsLocations.ts fb0b4e57ffd8
src/electron/clientProcess.ts ccf8b784d56a
src/electron/collectorService.ts 779a0c438b71
src/electron/dataRoot.ts 566b7f3d2794
src/electron/dataUseGate.ts 83c5c74e205a
src/electron/denseMemIndex.ts a7efe40932a9
src/electron/denseVectorStore.ts 02cd0bd5cc34
src/electron/denseWarmup.ts b0a2715058be
src/electron/dshProfile.ts e652fd89fc42
src/electron/feishuClient.ts 0ccada4a788d
src/electron/feishuOAuth.ts edd82d68d2a4
src/electron/host-hooks/auto_feedback.mjs 242c33b98d35
src/electron/host-hooks/fold_card_check.mjs d74c2f61bb32
src/electron/host-hooks/session_handoff.mjs 55134e7643ac
src/electron/host-hooks/session_review.mjs f2d74c650e48
src/electron/host-hooks/session_review_patch.mjs b085b9737da2
src/electron/hostHookInject.ts 16247870d3cd
src/electron/hostScan.ts 363833b11abf
src/electron/hybridAssembly.ts 06a2ba764eec
src/electron/imaCredentials.ts fb897cdaf330
src/electron/ipc/l0Ipc.ts 4df2b081fd3d
src/electron/ipc/ledgerResetIpc.ts aede44930e62
src/electron/ipc/mcpClientsIpc.ts 316382bb03e2
src/electron/ipc/recallHardIpc.ts be4e3209819b
src/electron/ipc/refineIpc.ts f1e858baaf30
src/electron/ipc/reflectWiring.ts 18b0f59e5c54
src/electron/ipc/sessionIpc.ts 444b339f6e40
src/electron/ipc/setupIpc.ts 44895fe05139
src/electron/ipc/storageMainIpc.ts 7852e261fa83
src/electron/ipc/traeIpc.ts d3165df646e8
src/electron/ipc/webchatIpc.ts 0ee3fc0afbe4
src/electron/ipcChannels.ts cc7db0c5657c
src/electron/knowledgeIpc.ts da5cb29cae1c
src/electron/knowledgeSyncIpc.ts 9adef69c5503
src/electron/knowledgeVector.ts 3e05d54231dc
src/electron/l0KeyringStore.ts 19646c171642
src/electron/l0LedgerAccess.ts af8c1a25e7ff
src/electron/lifecycleIpc.ts 506932539056
src/electron/llmAutoProbe.ts 1b5dcca05417
src/electron/llmBilling.ts d595849943b0
src/electron/llmGateway.ts 19c14a16e869
src/electron/loginVault.ts 18ba11989fa0
src/electron/loginVaultIpc.ts 67eef11144fd
src/electron/main.ts b0c80581be5f
src/electron/mcpBridgeScript.ts 0b97d7275a7c
src/electron/mcpClients.ts 4efafb6d3613
src/electron/mcpProbe.ts 3e135ad83259
src/electron/mcpSniff.ts 9d67e0c6ef5a
src/electron/notionCipher.ts af4d491075a8
src/electron/notionCollect.ts 0d34c1a21852
src/electron/notionMcpClient.ts c6aa33356f4e
src/electron/notionOAuth.ts e1cb64df0cb1
src/electron/ownerBindings.ts eedb9bf6c881
src/electron/preload.ts 849f92a55084
src/electron/recallGateway.ts 56c56eae9616
src/electron/recallHard.ts f3b7bd782098
src/electron/recallHookScript.ts 45175ce0c9d1
src/electron/reflectIpc.ts 804780a75dac
src/electron/reflectNotify.ts c37a0200108f
src/electron/reflectShadowSweep.ts 70b566142aa7
src/electron/reflectStaleSweep.ts cdb1445a43a8
src/electron/runHostHookAutoInject.ts ce3f4305cf54
src/electron/scheduleService.ts 9d00e43cc28f
src/electron/sessionAudit.ts fbebcbc2c72d
src/electron/shareIpc.ts 180bed117e49
src/electron/staticServer.ts 04a016c5af97
src/electron/storageIpc.ts e45b8179e874
src/electron/systemUsage.ts d7b84916a076
src/electron/tenantSource.ts 87de24ab1084
src/electron/unownedSessionGate.ts fd0ff299c830
src/electron/vaultExportService.ts 5e01223e9e68
src/electron/webchatAutoCollect.ts dad0a16aa5e5
src/electron/webchatAutoConfig.ts 32bccacf3d38
src/electron/webchatAutoSso.ts 772838bf166e
src/electron/webchatAutoUa.ts ab336c80f96d
src/electron/webchatExtensionCopy.ts 9883df1f4215
src/electron/webchatExtensionPath.ts aae6b742b167
src/electron/webchatIdReconcile.ts c59dec54d461
src/electron/webchatIngest.ts 791684008b8c
src/electron/webchatWindow.ts e17a7abfe59b
src/electron/webhookServer.ts 17060584855e
src/home/captchaProof.ts a3b1a5a76432
src/home/dashboard.ts f973b667da77
src/home/mirrorLedger.ts cd6192c41e26
src/home/server.ts 3f0b2653f780
src/shared/actionLog.ts 4183f74a0f21
src/shared/auditShape.ts 5d37cae8c5f0
src/shared/billing.ts facfb1675b7a
src/shared/cron.ts 8cd43de3e89c
src/shared/dataLayout.ts b4c2dd307f86
src/shared/denseWarmupStatus.ts 28956b3bf544
src/shared/desktopAppClients.ts f54e43211ecb
src/shared/externalLink.ts 828e1404ed85
src/shared/growthConfig.ts 6136b6fa207f
src/shared/growthSchedule.ts 7e5a8f5bc20e
src/shared/jsonl.ts 294ced3de6ef
src/shared/llmPeakHours.ts a89a679d6f0a
src/shared/llmProbeSchedule.ts 6131c3069632
src/shared/localOrigin.ts 26f99e4f1928
src/shared/memoryOwnership.ts f174f2a84d01
src/shared/normalParams.ts b76252aaf3e9
src/shared/passwordPolicy.ts b1a87dd48d23
src/shared/pendingWritesView.ts f8ce9dafd757
src/shared/proxyAccounting.ts 5af6f44a262f
src/shared/qualityGateConfig.ts 63945e47d783
src/shared/recallHardConfig.ts 6dfca4e6477d
src/shared/sessionKey.ts ab2fa7617802
src/shared/storageMutationAuth.ts 8e45e9ccc2dc
src/shared/systemUsage.ts f40b9b37074c
src/shared/tenantDefaults.ts 881e1ff9c969
src/shared/timeWindow.ts a3da99f12d96
src/shared/vaultArchiveMark.ts f5c81bf586a2
src/shared/webchatSites.ts c3c69f88cd38
src/types/agentOnboard.ts a72575b403ab
src/types/home.ts 6448fb320827
src/web/AgentOnboard/AgentCard.tsx e8c405d39976
src/web/AgentOnboard/AgentOnboardPage.tsx e80eaf8b2d29
src/web/AgentOnboard/ChannelConfig.tsx c3b26250933f
src/web/AgentOnboard/FormBadge.tsx bbaff2d72c5a
src/web/AgentOnboard/Gains.tsx 398b967a3e47
src/web/AgentOnboard/IsolationConfig.tsx 1fe026426dcb
src/web/AgentOnboard/KeyMgmt.tsx 4bd2ffc8fd90
src/web/AgentOnboard/McpClientsPanel.tsx 5909609adf8e
src/web/AgentOnboard/McpToolConfig.tsx 9c9447c5f724
src/web/AgentOnboard/OneClickOnboard.tsx 2a0928d6b71c
src/web/AgentOnboard/SessionCoverageCard.tsx 2a0e6a252966
src/web/AgentOnboard/TestPanel.tsx 757491181f7a
src/web/AgentOnboard/WebChatExportCard.tsx 7c4e34c35e15
src/web/AgentOnboard/agentOnboardEntry.tsx 84134b804309
src/web/AgentOnboard/autoDiscovery.ts eaf7a36ebd53
src/web/AgentOnboard/autoOnboard.ts b45f759dc8f7
src/web/AgentOnboard/cards.ts 1e2c7f50f0c8
src/web/AgentOnboard/coreOnboard.ts 37db37ee917c
src/web/AgentOnboard/ledger.ts b0504e3b9484
src/web/AgentOnboard/onboardState.ts 3b1368aac6d8
src/web/AgentOnboard/startupAutoOnboard.ts 77f5c9ee5c1b
src/web/AgentOnboard/store.ts 6c9aaf3ca80f
src/web/AgentOnboard/undetectedCards.ts 39bf54a8d1f0
src/web/AgentOnboard/useBackendMirror.ts dc9250e4270f
src/web/AgentOnboard/vaultExportReceipt.ts 49e20e15150f
src/web/Home/Dashboard.tsx 5b9e385ebafe
src/web/Home/HomePage.tsx 08eaf3f38b45
src/web/Home/LayerGraphPanel.tsx 70074299f2a9
src/web/Home/LoginModal.tsx cc3ff145bbcc
src/web/Home/ProgramLogPanel.tsx 2458fc569b6d
src/web/Home/TopBar.tsx 942ae5d186ec
src/web/Home/coreHome.ts 837140ee200c
src/web/Home/crossTabAuth.ts ffd9bd348d2d
src/web/Home/layerGraphLayout.ts 4eb35c056058
src/web/Home/programLog.ts 4dd7748fe50e
src/web/Home/programLogLabels.ts 18fbabdfd8a3
src/web/Home/tenantContext.tsx dca1237f1d83
src/web/Home/useLoginMirror.ts 117ba2379474
src/web/audit/AuditPage.tsx 5a37dba9a64d
src/web/audit/AuditTable.tsx 4d0dfa2c08e8
src/web/audit/ChainView.tsx 1793ebb2c718
src/web/audit/FilterBar.tsx 264b7788fb2f
src/web/audit/auditEntry.tsx c6055389d0fa
src/web/audit/auditLink.ts c202a89c574b
src/web/audit/coreAudit.ts f170098bdafa
src/web/audit/logic.ts e9e6bc9b5198
src/web/audit/types.ts 0f0225279863
src/web/audit/useAuditMirror.ts 34865de958b6
src/web/audit/useToast.tsx 85cd09d2e1f5
src/web/backend.ts 8fdc10aa241d
src/web/dashboard/DashboardPage.tsx b41fc61d1d80
src/web/dashboard/dashboardEntry.tsx c933aacb4ab4
src/web/dashboard/dashboardModel.ts bb4d4e985277
src/web/dispute/DisputePage.tsx 5235bb5c2f6b
src/web/dispute/DisputeQueue.tsx a83c8d307d7e
src/web/dispute/DisputeVerdict.tsx f8a83daa0827
src/web/dispute/coreDispute.ts 9bbaf6b37eca
src/web/dispute/disputeEntry.tsx 6326c5f2adda
src/web/dispute/labels.ts c6d8f1dcee8f
src/web/dispute/logic.ts b04da1d87595
src/web/dispute/types.ts 40691f542f42
src/web/dispute/useDisputeMirror.ts a2f4cf373f8e
src/web/dispute/useToast.tsx c650d8662672
src/web/feedback/FeedbackForm.tsx 5333749a4e87
src/web/feedback/FeedbackPage.tsx 15a985416f3e
src/web/feedback/StatCards.tsx 62abd45eb5ce
src/web/feedback/coreFeedback.ts 549db2eb4f17
src/web/feedback/feedbackEntry.tsx 5e220be682d8
src/web/feedback/logic.ts 2c28f2609d15
src/web/feedback/types.ts 938ae560ed3e
src/web/feedback/useFeedbackMirror.ts 6bd1d844d78c
src/web/feedback/useToast.tsx 85cd09d2e1f5
src/web/feedbackLoop/FeedbackLoopPage.tsx 3e9838d6cf75
src/web/feedbackLoop/feedbackLoopEntry.tsx 49749bf4135f
src/web/feedbackLoop/metrics.ts 1e3fb9f4e868
src/web/growth/DedupCards.tsx 53d73ddaa1b0
src/web/growth/EvolutionSettingsCard.tsx 29ceb7159465
src/web/growth/EvolutionTimelineCard.tsx 25a8beaa5871
src/web/growth/GrowthExtraCards.tsx 4ccf7337efe7
src/web/growth/GrowthPage.tsx 4f4609c163f0
src/web/growth/GrowthPanels.tsx ef1787f57911
src/web/growth/coreGrowth.ts 9a29609373dc
src/web/growth/evolutionTimeline.ts bf8be4ff9237
src/web/growth/growthActivity.ts f4ea0a123577
src/web/growth/growthEntry.tsx 684b095cf5a6
src/web/growth/logic.ts 53b37d83d095
src/web/growth/recallLabels.ts b8398ce7354c
src/web/growth/spec.ts 7d2587e30f46
src/web/growth/types.ts d79b54017af6
src/web/growth/useGrowthMirror.ts f485e5b5dae2
src/web/growth/useGrowthReal.ts 1daa46488585
src/web/growth/useToast.tsx 85cd09d2e1f5
src/web/hostLlm.ts 87cf6d3b6b9e
src/web/httpStorage.ts 99fe53a95961
src/web/kernel.ts fa84b1fba6f9
src/web/knowledge/CloudPanels.tsx 3477a9dac35f
src/web/knowledge/KnowledgePage.tsx f468553e79c4
src/web/knowledge/SyncPanel.tsx d6fcd53c3974
src/web/knowledge/knowledgeApi.ts 61234776b5b0
src/web/knowledge/knowledgeEntry.tsx 18f2fe18ce0e
src/web/lifecycle/LifecycleCard.tsx 70bddb3467a4
src/web/lifecycle/LifecyclePage.tsx 7e57c653af67
src/web/lifecycle/LifecycleProposalPanel.tsx 1ea3eb7bfec7
src/web/lifecycle/ParamPanel.tsx d7ae2a197658
src/web/lifecycle/constants.ts 4bbab102ec8b
src/web/lifecycle/coreLifecycle.ts 292d5f82abee
src/web/lifecycle/labels.ts f09f722ef335
src/web/lifecycle/lifecycleEntry.tsx 225990005638
src/web/lifecycle/lifecycleFilter.ts cbb3033fb339
src/web/lifecycle/lifecycleOpApi.ts 07a23502679d
src/web/lifecycle/logic.ts 7574f2b0fe12
src/web/lifecycle/types.ts b7ae30ae3bc8
src/web/lifecycle/useLifecycleMirror.ts 99f7105a6f07
src/web/lifecycle/useToast.tsx 85cd09d2e1f5
src/web/login/LoginPage.tsx ab7ef832b9a9
src/web/login/loginEntry.tsx 9855ac21b42f
src/web/logs/LogCards.tsx 5381f41357ab
src/web/logs/LogFilterBar.tsx 496b8ed7ebe5
src/web/logs/LogsPage.tsx a5fd3c80c7b9
src/web/logs/coreLogs.ts 52c5c7411db4
src/web/logs/labels.ts 185b1744951f
src/web/logs/logic.ts ecea5c648edc
src/web/logs/logsEntry.tsx e9e70ec7c1d4
src/web/logs/types.ts 799fdfa352a6
src/web/logs/useToast.tsx 85cd09d2e1f5
src/web/main.tsx c3a2e36cac32
src/web/mcp/McpPage.tsx 801e93543a9f
src/web/mcp/mcpEntry.tsx 94cd27be0cf2
src/web/memory/DerivedProfileStrip.tsx e0e2d1f4053e
src/web/memory/LayerFilterBar.tsx ebcaa511e749
src/web/memory/LayerMemoryTable.tsx 7386b63d6f2d
src/web/memory/MemoryActions.tsx 9983e64102b0
src/web/memory/MemoryDrawer.tsx 1f27cb176c93
src/web/memory/MemoryLayeredPage.tsx b7a84f78061e
src/web/memory/MemoryManagementPage.tsx a8fbac3067dc
src/web/memory/MemoryPage.tsx b25dd3b23ed0
src/web/memory/MemoryRow.tsx 31db3d819e21
src/web/memory/MemoryTable.tsx d0e26f9d929e
src/web/memory/PersonalMemoryPane.tsx e0ade1334748
src/web/memory/backup.ts 81c9bc257c46
src/web/memory/coreMemoryOps.ts b79a4b2c49ea
src/web/memory/dataRoot.ts 4e8f93476f1b
src/web/memory/layerFilter.ts 0a446ca1f157
src/web/memory/layerLabels.ts cd121b108094
src/web/memory/logic.ts 7fbd4d78de46
src/web/memory/memoryEntry.tsx e0b230a3bf8e
src/web/memory/memoryFilter.ts 7c550e44a191
src/web/memory/memoryLayeredEntry.tsx e4330788466f
src/web/memory/personalEntry.tsx 0d8878ef4b2a
src/web/memory/types.ts d01476f29580
src/web/memory/useMemoryMirror.ts 50fcdb730ba3
src/web/memory/useToast.tsx c650d8662672
src/web/mirrorClient.ts 488965e9d920
src/web/models/BillingPanel.tsx 210d508d3a0d
src/web/models/LlmUsageTable.tsx dbad2b37bdc4
src/web/models/ModelsPage.tsx db971dcab887
src/web/models/ProxyPanel.tsx f9838b3a668c
src/web/models/VectorCard.tsx 407905b8af24
src/web/models/catalog.ts 7dcdc6cc0097
src/web/models/coreModels.ts 011b08fb69f9
src/web/models/logic.ts 43f521568beb
src/web/models/modelConfig.ts ef0de7365612
src/web/models/modelsEntry.tsx 3ddbadcf3a9e
src/web/models/types.ts 973af42c99c1
src/web/models/useToast.tsx 85cd09d2e1f5
src/web/monitor/AlertTimeline.tsx 91535b3c4f0c
src/web/monitor/MetricGrid.tsx 188bbcd540cb
src/web/monitor/MonitorPage.tsx bd486b03ba1a
src/web/monitor/coreMonitor.ts 6b0c29922b63
src/web/monitor/logic.ts 0881fff2ddc1
src/web/monitor/monitorEntry.tsx 4de3333a378e
src/web/monitor/operationState.ts 6a00ebdc7ede
src/web/monitor/options.ts 59d853ad7cd4
src/web/monitor/types.ts 3f12a7faacde
src/web/monitor/useMonitorMirror.ts 9e87dd8cc071
src/web/monitor/useMonitorReal.ts 9dfcbe1eacd8
src/web/monitor/useToast.tsx 85cd09d2e1f5
src/web/overview/McpSwitchAlert.tsx 01f5b284ed95
src/web/overview/Overview.tsx af714c83cbf8
src/web/overview/OverviewPage.tsx 89769775f101
src/web/overview/overviewEntry.tsx 5f4488678cc7
src/web/params/AppShellCard.tsx 5665b8dc7275
src/web/params/AuditSyncCard.tsx 98ac84aa206f
src/web/params/DevPanel.tsx be453afb3276
src/web/params/EchoLoopCard.tsx 24faae9e2e4e
src/web/params/KbManagementCard.tsx a56a7dd00b04
src/web/params/KbPolicyTable.tsx 3b8c7dbec20c
src/web/params/LlmEngineCard.tsx 192c4057ac7b
src/web/params/NormalConfigCard.tsx 9f4c17242439
src/web/params/ParamsPage.tsx e8981049a2ad
src/web/params/RecallEnhanceCard.tsx 954ba39680e3
src/web/params/RecallHardCard.tsx 3584b0c52eb1
src/web/params/RefineQueueCard.tsx f97c64eb7f79
src/web/params/ReflectFlagsCard.tsx d958445c6ec3
src/web/params/ShareCard.tsx fdb8b914010c
src/web/params/ShareDrawer.tsx bd8279a5e488
src/web/params/SyncTeamCard.tsx 6ce379eeccf5
src/web/params/WarmupProgress.tsx 2ab4374bbcd8
src/web/params/appShell.ts f1156dbde1da
src/web/params/coreParams.ts 4b0592a7239a
src/web/params/defaults.ts a3e2245db31c
src/web/params/echoLoopPendingSave.ts 7bc1ffc3e23d
src/web/params/llmEngine.ts ae62ed8882fe
src/web/params/logic.ts cdafd55bd051
src/web/params/paramsEntry.tsx b515fd3e8d65
src/web/params/recallHard.ts dacad0e8891c
src/web/params/refineQueue.ts 81c02b33a2eb
src/web/params/sharePort.ts 4c86dbb30237
src/web/params/types.ts fc7fe399deb9
src/web/params/useParamsMirror.ts 5529b48cfccc
src/web/params/useToast.tsx 85cd09d2e1f5
src/web/reflect/ReflectPage.tsx f1a3ad39d925
src/web/reflect/reflectApi.ts 47b6beebf638
src/web/reflect/reflectEntry.tsx 6d0a7e931d92
src/web/retrieval/AuditTrailCard.tsx 46883d01beea
src/web/retrieval/BudgetPanel.tsx 8bb032c4cd03
src/web/retrieval/ContextPanel.tsx f7c75a6a4377
src/web/retrieval/ModeBanner.tsx 68b813e7dcc7
src/web/retrieval/ModeFeedbackCard.tsx 6f09bbc25808
src/web/retrieval/QueryBar.tsx 79972f63e3ba
src/web/retrieval/RecentRecallsCard.tsx 26f215cc2f63
src/web/retrieval/ResultList.tsx 2dfe13104117
src/web/retrieval/ResultRow.tsx 378c437e65b0
src/web/retrieval/RetrievalPage.tsx 2591a9888070
src/web/retrieval/coreEngine.ts bbaa6ed92235
src/web/retrieval/coreModeFeedback.ts 170075b06e40
src/web/retrieval/coreRankFeedback.ts f0c55c7874b0
src/web/retrieval/logic.ts b88902e3ccd8
src/web/retrieval/retrievalEntry.tsx d2e44afc193c
src/web/retrieval/types.ts 7c57473b1775
src/web/retrieval/useRetrieval.ts 0fbca13bc355
src/web/retrieval/useToast.tsx 85cd09d2e1f5
src/web/security/AccountAdminCard.tsx 56f242184f7f
src/web/security/FieldBackfillCard.tsx 9bd77be69c8a
src/web/security/L0AdminCard.tsx 2ff1838b78a5
src/web/security/L0FilteredCard.tsx be195da88d39
src/web/security/L0MigrateCard.tsx b0d7ec8cb632
src/web/security/L0OwnerBackfillCard.tsx 84efc9546471
src/web/security/L0RecoveryCard.tsx 7c3efd0e8c25
src/web/security/L0SplitCard.tsx 2ba6ba506b3b
src/web/security/LedgerResetCard.tsx 8bb180999fba
src/web/security/LegacyLedgerCard.tsx 1abc7960538e
src/web/security/MyWriteWrapCard.tsx 3ae1ab34b223
src/web/security/OwnerBindingsCard.tsx 8a3b629e7f78
src/web/security/PwdPolicyCard.tsx 40f24aab852f
src/web/security/RebuildFromL0Card.tsx 3c9d97ea2504
src/web/security/RulesRejudgeCard.tsx 60d6f8ac9d2e
src/web/security/SecurityCards.tsx bcda9baacd8d
src/web/security/SecurityPage.tsx 908e8c833b13
src/web/security/TenantIdentityCard.tsx 728b3fd15237
src/web/security/accountsClient.ts d4fa8ed7329d
src/web/security/coreSecurity.ts 4b2ac8aa123a
src/web/security/defaults.ts e5b4b56b9629
src/web/security/l0Check.ts 70206cc4a503
src/web/security/logic.ts 8b9c8e8ce379
src/web/security/ownerBindingLabels.ts 34b45cbb4187
src/web/security/securityEntry.tsx 2e5268781ae1
src/web/security/tenantLabels.ts fa5d04b2399c
src/web/security/types.ts 7a4d935eaa18
src/web/security/useSecurityMirror.ts 26ac38844bbb
src/web/security/useToast.tsx 85cd09d2e1f5
src/web/sessions/SessionsPage.tsx e6a21bd370c0
src/web/sessions/sessionsApi.ts 9be1908268fa
src/web/sessions/sessionsEntry.tsx 82f92948ab2b
src/web/setup/SetupPage.tsx f608d7dba6a8
src/web/setup/setupEntry.tsx 4da0cba9fe95
src/web/shared/DemoBadge.tsx 29e08265f189
src/web/shared/L0WriteUnlock.tsx ece1e8216bfa
src/web/shared/PageNav.tsx 9af59ab9c456
src/web/shared/actionLog.ts f21305492f55
src/web/shared/clientName.ts c6aa51b9cec2
src/web/shared/detectForm.ts 9e5c1e8c8423
src/web/shared/hostTheme.ts a9c462fce846
src/web/shared/kernelLoad.tsx efab48d8a198
src/web/shared/kernelProjects.ts e204655f0df7
src/web/shared/l0BlobStore.ts a7ae63e8ff9b
src/web/shared/l0Port.ts dd2e0406ab65
src/web/shared/l0WriteLockSignal.ts 57f703202bc8
src/web/shared/l0WriteState.ts 2f64d98ff997
src/web/shared/layerTime.ts 6c21b4d94211
src/web/shared/mcpPending.ts 34a40dcaa3b7
src/web/shared/mcpSwitch.ts 45fa0118c1cb
src/web/shared/mirrorFailureEvent.ts b3b97ae09cd1
src/web/shared/mirrorFailureNotice.ts 3683dec956b0
src/web/shared/navCountChannel.ts 2ff74d708920
src/web/shared/navStatusChannel.ts 22391850745b
src/web/shared/pagerWindow.ts 7a7f654d9236
src/web/shared/paginate.ts 2d638d875228
src/web/shared/personalPort.ts 8a4f39b09c7a
src/web/shared/selectionChannel.ts 59f5d578184f
src/web/shared/session.ts d1ed2a9ff4ff
src/web/shared/sessionFocus.ts 376e02255999
src/web/shared/shellNavigate.ts b8b75188302d
src/web/shared/syncHub.ts 743347fff9db
src/web/shared/useColWidths.tsx a6e14931a82b
src/web/shared/useL0Session.ts c917a61c99d9
src/web/shell/AccountMenu.tsx e9447e53a7c8
src/web/shell/CommandPalette.tsx 2c96d2eb4d53
src/web/shell/ContextMenu.tsx e2dcb1ea4ce9
src/web/shell/EchoInboxPanel.tsx 4714eed4e7d9
src/web/shell/Icons.tsx 38755d330ebc
src/web/shell/PersonalMemoryPanel.tsx cc61ed8a26d6
src/web/shell/ShellLoginDialog.tsx c8596515eed7
src/web/shell/ShellStatusCard.tsx e2fd6d445d05
src/web/shell/StrataScale.tsx bdbf17e3ce0e
src/web/shell/Workspace.tsx 7479ab4edb70
src/web/shell/accountMenuApi.ts df5e3eba0e87
src/web/shell/dock.ts ef9dface9fb6
src/web/shell/humanLog.ts 961e90e0e45a
src/web/shell/layers.ts 94fb183fba90
src/web/shell/navCounts.ts 29d436b7129f
src/web/shell/overview.ts a066e62343dd
src/web/shell/shellStatus.ts ee5172427949
src/web/shell/statusbar.ts 7d12ffcd8319
src/web/shell/strataScale.ts 1f27d6bde9d4
src/web/shell/taskpane.ts d3e79bc112b8
src/web/shell/views.ts 890547f34b5b
src/web/shell/workspaceEntry.tsx d81475dafbfc
src/web/sync/SyncPage.tsx 8ea1825c8c48
src/web/sync/coreSyncPage.ts f27ea066b8e7
src/web/sync/syncEntry.tsx bec16a8ef35b
src/web/test-setup.ts 739284ec43b7
src/web/vite-env.d.ts 191b7a12f3de
src/web/webonboard/DesktopAppsCard.tsx 36cfcb3db51d
src/web/webonboard/ExportRepairPanel.tsx 3455cd010995
src/web/webonboard/WebOnboardPage.tsx f2ec883bba6b
src/web/webonboard/WebchatAutoCard.tsx 5a74a44ffe55
src/web/webonboard/webOnboardEntry.tsx bc01c5d194fa
src/web/webonboard/webchatAuto.ts defdcb65086d
src/web/write/DedupCard.tsx 4708c88e7605
src/web/write/WriteForm.tsx 28bc4f385fdf
src/web/write/WriteL0UnlockCard.tsx dd4fec27f44a
src/web/write/WritePage.tsx 80f44230ddbe
src/web/write/WriteReceiptCard.tsx fc1a5cad4d5f
src/web/write/coreWrite.ts 2611c6bae093
src/web/write/logic.ts 75ce486fced8
src/web/write/spec.ts 005b81ee6d61
src/web/write/types.ts cc5fb8ee2db6
src/web/write/useToast.tsx c650d8662672
src/web/write/useWriteMirror.ts 699df53d6c7c
src/web/write/writeEntry.tsx a6d8e3282ed4
README.md 2e5193d45468
specs/A31-BILLING-MATRIX.md adf99c88971d
specs/AGENTS/召回回显契约.md c95a7acb7215
specs/AGENTS/已知边界台账.md 493906d3197c
specs/AGENTS/开发纪律_三道闸门.md ea820954c463
specs/AGENTS/改哪里-任务到文件速查.md 7cc5e89ae169
specs/AGENTS/数据根细则.md ff6cdb387817
specs/AGENTS/规则文档维护与校验方案.md 3b3e1e9faa5e
specs/AUDIT-FULL-REVIEW-2026-10-31.md 9b268c1a3db7
specs/DECISION-2026-11-12-方案对比与融合自发现架构.md eab4f0c03c80
specs/MANUAL-TEST-BATCH-57B.md 5f53fa04493b
specs/MANUAL-TEST-BATCH-57C.md 6244ef645fb7
specs/MANUAL-TEST-BATCH-57D.md 99d361d7397f
specs/MANUAL-TEST-BATCH-58.md 221b531b7b8b
specs/MANUAL-TEST-BATCH.md c5b9d5e11090
specs/MANUAL-TEST-FIX-BATCH-1.md 3ca0e503a7c8
specs/MANUAL-TEST-FIX-BATCH-10.md 732e0ba3e5ef
specs/MANUAL-TEST-FIX-BATCH-11.md b5b379760c89
specs/MANUAL-TEST-FIX-BATCH-12.md 693eb203323a
specs/MANUAL-TEST-FIX-BATCH-13.md a5b9803ccdb4
specs/MANUAL-TEST-FIX-BATCH-14.md a8997589569e
specs/MANUAL-TEST-FIX-BATCH-15.md ced4f05fd684
specs/MANUAL-TEST-FIX-BATCH-16.md 8aca9af34a09
specs/MANUAL-TEST-FIX-BATCH-17.md 127b9a39b75a
specs/MANUAL-TEST-FIX-BATCH-18.md d6d3ec740f55
specs/MANUAL-TEST-FIX-BATCH-19.md 24b180f5bc30
specs/MANUAL-TEST-FIX-BATCH-2.md f45a00ea96d8
specs/MANUAL-TEST-FIX-BATCH-20.md 9239bf954d03
specs/MANUAL-TEST-FIX-BATCH-21.md 26076c8a9d12
specs/MANUAL-TEST-FIX-BATCH-22.md 50fb0613fe6b
specs/MANUAL-TEST-FIX-BATCH-23.md 767ed17c6c8f
specs/MANUAL-TEST-FIX-BATCH-24.md 1f96cdd40d00
specs/MANUAL-TEST-FIX-BATCH-25.md 8bd6f9ec8f79
specs/MANUAL-TEST-FIX-BATCH-26A.md cb245dc919d5
specs/MANUAL-TEST-FIX-BATCH-26B.md 115044019eb8
specs/MANUAL-TEST-FIX-BATCH-27.md 4efe12417a3e
specs/MANUAL-TEST-FIX-BATCH-28.md e58374122ea6
specs/MANUAL-TEST-FIX-BATCH-29.md 1bcd9a770476
specs/MANUAL-TEST-FIX-BATCH-3.md 573b2a46ac68
specs/MANUAL-TEST-FIX-BATCH-30.md 1a738fe7ff44
specs/MANUAL-TEST-FIX-BATCH-31.md 514c24dde81c
specs/MANUAL-TEST-FIX-BATCH-32.md ab363a88a15f
specs/MANUAL-TEST-FIX-BATCH-33.md 22e822a48607
specs/MANUAL-TEST-FIX-BATCH-34.md 9d39a2dda854
specs/MANUAL-TEST-FIX-BATCH-35.md bc952f6ab346
specs/MANUAL-TEST-FIX-BATCH-36.md 1f94a0619368
specs/MANUAL-TEST-FIX-BATCH-37.md 43e129a6d272
specs/MANUAL-TEST-FIX-BATCH-38.md 0ac0217b0860
specs/MANUAL-TEST-FIX-BATCH-39.md b9c1ca54f67a
specs/MANUAL-TEST-FIX-BATCH-4.md 1faff2c94003
specs/MANUAL-TEST-FIX-BATCH-40.md 1112c8867cc2
specs/MANUAL-TEST-FIX-BATCH-41.md c6f643fb39e4
specs/MANUAL-TEST-FIX-BATCH-42.md a18f57451cf9
specs/MANUAL-TEST-FIX-BATCH-43.md 2dedbd589804
specs/MANUAL-TEST-FIX-BATCH-44.md 0489c4609c36
specs/MANUAL-TEST-FIX-BATCH-45.md 73811ac13df3
specs/MANUAL-TEST-FIX-BATCH-46.md 38b448c7148f
specs/MANUAL-TEST-FIX-BATCH-47.md 48d33e1a2de5
specs/MANUAL-TEST-FIX-BATCH-48.md 01807e7b7faf
specs/MANUAL-TEST-FIX-BATCH-49.md ac995c6fffda
specs/MANUAL-TEST-FIX-BATCH-5.md 7620dff494e4
specs/MANUAL-TEST-FIX-BATCH-50.md 1a50a72bcc39
specs/MANUAL-TEST-FIX-BATCH-51.md 01f3f853d0ff
specs/MANUAL-TEST-FIX-BATCH-52.md ad9982e829ad
specs/MANUAL-TEST-FIX-BATCH-53.md aeb6849babfa
specs/MANUAL-TEST-FIX-BATCH-54.md 4c6f55df0afa
specs/MANUAL-TEST-FIX-BATCH-55.md 4b2bce6a3069
specs/MANUAL-TEST-FIX-BATCH-56.md d8d8e5827554
specs/MANUAL-TEST-FIX-BATCH-57.md 0b5ef1fa5210
specs/MANUAL-TEST-FIX-BATCH-58.md 66c2a5eb859b
specs/MANUAL-TEST-FIX-BATCH-59.md 8ed50adc67de
specs/MANUAL-TEST-FIX-BATCH-6.md c54de515c35c
specs/MANUAL-TEST-FIX-BATCH-60.md 7792bbbb3767
specs/MANUAL-TEST-FIX-BATCH-61.md 72a79627d562
specs/MANUAL-TEST-FIX-BATCH-62.md 386e58b20ca1
specs/MANUAL-TEST-FIX-BATCH-63.md d9bb4c448e5b
specs/MANUAL-TEST-FIX-BATCH-64.md bbee33e11ca4
specs/MANUAL-TEST-FIX-BATCH-65.md f4361310af32
specs/MANUAL-TEST-FIX-BATCH-66.md 97781417e11b
specs/MANUAL-TEST-FIX-BATCH-67.md 445a7c4fe28f
specs/MANUAL-TEST-FIX-BATCH-68.md b3cf6c8002d6
specs/MANUAL-TEST-FIX-BATCH-69.md f882fbd814fe
specs/MANUAL-TEST-FIX-BATCH-7.md ae151c45c321
specs/MANUAL-TEST-FIX-BATCH-70.md be9e8025c014
specs/MANUAL-TEST-FIX-BATCH-71.md 1c9cb5788a23
specs/MANUAL-TEST-FIX-BATCH-72.md 5fbeaeb9b187
specs/MANUAL-TEST-FIX-BATCH-73.md fe5e58984fdf
specs/MANUAL-TEST-FIX-BATCH-8.md 486d92ec3ba0
specs/MANUAL-TEST-FIX-BATCH-9.md 447ad4b41a67
specs/MANUAL-TEST-PHASE-A.md 0bf20313dd75
specs/MANUAL-TEST-PHASE-B.md 9134fcd5168d
specs/MANUAL-TEST-PHASE-C.md 9de54526de41
specs/MANUAL-TEST-PHASE-D.md 0393a1f055b1
specs/MANUAL-TEST-PHASE-E.md b4da1f2f1a2e
specs/MANUAL-TEST.md 2ef42f4e03b2
specs/MCP-客户端清单口径-设计与修复.md 0d09ca5685b4
specs/MCP运维与多Agent写入规范.md 752368c085eb
specs/POSTMORTEM-2026-11-11-静默失效与双通路自发现方案.md 4578ad1a2c7a
specs/RECALL-HARD-PREFIX.md 3024848d7a9e
specs/ROADMAP-批次42-未接线三件套-方案.md df1a6f9d6ed5
specs/ROADMAP-批次45-租户归一与成员密钥域模型-方案.md 633abaaaad54
specs/ROADMAP-批次B类-远端PG与多机硬过滤-方案.md 0c7857454a7d
specs/STRATUM-设计系统规格.md 375da8d11302
specs/acceptance.md 22e711c8939c
specs/code-map.md 4259eebb8b14
specs/demo-data-baseline.md 1d9af215ac78
specs/memory-loop-enhancement-plan.md f47ac02bca3d
specs/project_id配置化_工程化落地方案.md aecc14b503c9
specs/project_id零配置_详细实施方案.md 688c791a22bb
specs/reports/BATCH48-FIX-REPORT.md 7d62836888ad
specs/reports/Q-04-真实站点虚拟化矩阵实机清单.md 03f75bf11c3e
specs/reports/RECALL-WEEK-1.md ad04e9d9f41a
specs/reports/RECALL-WEEK-PLAN.md 9747f8a52112
specs/reports/SESSION-REVIEW-2026-12-11-display-layer-implementation.md 7e47f85d2734
specs/reports/SESSION-REVIEW-2026-12-11-display-layer-sharing.md d90288e1f641
specs/reports/SESSION-REVIEW-2026-12-11-login-freeze.md aa1d75752892
specs/reports/SESSION-REVIEW-2026-12-12-agent-brand-dualscan.md c7cfe4859a63
specs/reports/SESSION-REVIEW-2026-12-12-agent-discovery-strict-gate.md 59866a088552
specs/reports/SESSION-REVIEW-2026-12-12-agent-evidence-strength.md a97f8754fd58
specs/reports/SESSION-REVIEW-2026-12-12-agent-false-positive.md 3758320c4e69
specs/reports/SESSION-REVIEW-2026-12-12-chat-app-not-agent.md abe70f11edb0
specs/reports/SESSION-REVIEW-2026-12-12-conflict-merge-gate.md c7d589633a54
specs/reports/SESSION-REVIEW-2026-12-12-degraded-and-pipeline.md 15c3b499ce2c
specs/reports/SESSION-REVIEW-2026-12-12-hermes-mcp.md 59f64dd017de
specs/reports/SESSION-REVIEW-2026-12-12-mcp-401-false-alarm.md 3f652239ba16
specs/reports/SESSION-REVIEW-2026-12-12-memory-usage.md a0d68b671b33
specs/reports/SESSION-REVIEW-2026-12-12-pending-verify-and-revoke.md 78553c013c62
specs/reports/SESSION-REVIEW-2026-12-12-quality-gate-model.md 918106c3b105
specs/reports/SESSION-REVIEW-2026-12-13-four-card-metrics-honesty.md e44b608001d1
specs/reports/SESSION-REVIEW-2026-12-13-hermes-collect-opencode.md a77a67a5d4ad
specs/reports/SESSION-REVIEW-2026-12-13-自动回显反馈.md a29debd16e2b
specs/reports/SESSION-REVIEW-2026-12-13-通用Agent自动接入.md cef35d2eb774
specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P2实施.md 151d631081e3
specs/reports/SESSION-REVIEW-2026-12-14-KB-MOUNT-P3实施.md bd7377b06f9c
specs/reports/SESSION-REVIEW-2026-12-14-P4Notion只读内核实施.md c997a3c89a3d
specs/reports/SESSION-REVIEW-2026-12-14-P5飞书与P4连接实施.md 58f7c9566682
specs/reports/SESSION-REVIEW-2026-12-14-P6双向与P7IMA实施.md 2d649ced86ea
specs/reports/SESSION-REVIEW-2026-12-14-知识库接入全部接真.md f3c9bb42fd7f
specs/reports/SESSION-REVIEW-2026-12-14-知识库接入页实施.md 6a1dbb304d1b
specs/reports/T4-存量明文盘点-2026-11-12.md eee0fc6d0727
specs/reports/WEBCHAT-ID-RECONCILE-PLAN.md 64327356860c
specs/reports/auto-mode-weights-eval-2026-11-25.md 645c996432db
specs/reports/dsh-hindsight-local-对比与借鉴-2026-11-14.md 505ceb6e31e6
specs/reports/dsh-hindsight-local-调研报告-2026-11-14.md 6a90063ae5da
specs/reports/hindsight-comparison-2026-11-24.md 977e25f5adb2
specs/reports/hindsight-comparison-and-roadmap-2026-11-21.md 1742b549d768
specs/reports/hindsight-追赶实施方案-2026-11-22.md 2e60acc36f91
specs/reports/p1-5-bm25-feasibility-2026-11-22.md 2512e3d88715
specs/reports/p1-6-7-8-reevaluation-2026-11-23.md e594da80c4b9
specs/reports/p1-6-offline-eval-2026-11-23.md bc1714b1260d
specs/reports/recall-quality-progress-2026-11-21.md de336dc45bf1
specs/reports/recall-weights-offline-eval-2026-11-22.md 7cb99bd074b3
specs/reports/reflect-acceptance-20261208.md cd6c367d0e40
specs/reports/reflect-eval-20261208.md 2c6b9abe0395
specs/reports/召回模式全程序审查报告-2026-11-13.md e91202c37a63
specs/reports/审查-Agent侧记忆库与净化生长打通-2026-11-12.md 9e5a939cb1c6
specs/requirements.md 9128c1587f76
specs/tasks/AGENT-MEMORY-SHARE.md 3f8c7524cc9a
specs/tasks/AGENT-ONBOARD.md 94b996132239
specs/tasks/AUDIT-LOG.md b778c455d43d
specs/tasks/CODE-INDEX-EOL-FIX.md af6282f70e43
specs/tasks/CONFLICT.md c894269434e1
specs/tasks/CORE-AGENT.md 7987b75fbe3a
specs/tasks/ECHO-LOOP-V2.md 6c2cd6137340
specs/tasks/EVIDENCE-THIN-RULE-AND-TEST-NOISE.md 49fe26dd8889
specs/tasks/FEEDBACK-LOOP.md 7d56f31cf822
specs/tasks/FEEDBACK.md 31eb401168c3
specs/tasks/FORGETTING.md ffeae5ece068
specs/tasks/GLOBAL-PARAMS.md edd78e0bf912
specs/tasks/GROWTH-AGENT-EVOLUTION.md cb089a0b73a1
specs/tasks/GROWTH.md 658ccf9fc2e8
specs/tasks/HOME-LOGIN.md 5df367226812
specs/tasks/KB-MOUNT-v1.md a20891def126
specs/tasks/LIFECYCLE.md 9c03e85fc540
specs/tasks/LLM-CONFIG.md 40b08d305f08
specs/tasks/LOGS.md a6eaff19bc00
specs/tasks/MEMORY-MANAGE.md a586bcf0d38c
specs/tasks/MODE-DISPATCH-EVOLUTION.md c93ca73d0b1c
specs/tasks/MODE-DISPATCH-ROLLBACK.md 8dc19890515f
specs/tasks/MODE-FEEDBACK-TARGET-FIELD.md 9acade257e7c
specs/tasks/MONITOR.md d37cef8d352e
specs/tasks/RECALL-ECHO-RAG.md 6ae68f505fd2
specs/tasks/RECALL-HIGHLIGHT.md ed83180a0849
specs/tasks/RECALL-SCORE-FIX.md 60241239cf8f
specs/tasks/RECALL-SHAPING-P1.md 95d36635f6b1
specs/tasks/RECALL-SHAPING.md ea503c66775f
specs/tasks/REFLECT-HINDSIGHT-ALIGN.md 9d989394a306
specs/tasks/REFLECT-MEMORY.md f50b601bdaf9
specs/tasks/RETRIEVAL.md c9a2b6c83a87
specs/tasks/SECURITY.md 8a4a4441bc8f
specs/tasks/SELF-EVOLUTION.md 0c8859348583
specs/tasks/SETUP.md 21f41f4ab238
specs/tasks/SYNC.md 6271b8a85d1e
specs/tasks/USER-REGISTER.md 2c4bdb921f96
specs/tasks/WRITE-PAGE.md 0062573b1e9f
specs/test-plan.md d478bcfa10a3
specs/topbar-consolidation-2026-11-08.md 3765d20edef7
specs/topbar-restore-compare-2026-11-08.md 65bdc9089a21
specs/working-set/agent-memory-sop.md bb07201d464d
specs/working-set/draft-tool-inventory.md 1a5a8399465d
specs/working-set/external-source/multiagent-memory-ops/agent-memory-sop.md a321ec2970eb
specs/working-set/external-source/multiagent-memory-ops/archive/draft-contract-multiuser.md 3f3f59e02765
specs/working-set/external-source/multiagent-memory-ops/archive/draft-sop-multiuser.md 11dc8d52dbf7
specs/working-set/external-source/multiagent-memory-ops/archive/draft-tool-inventory.md 1a5a8399465d
specs/working-set/external-source/multiagent-memory-ops/mcp-extension-contract.md 3c44fec7f85b
specs/working-set/external-source/multiagent-memory-ops/multiuser-design-status.md 55c32084c05f
specs/working-set/mcp-extension-contract.md 3c44fec7f85b
specs/working-set/multiuser-design-status.md 55c32084c05f
specs/workspace-view-gap-2026-11-08.md 05e258838ea9
specs/优化方案_净化生长反思_六项批次_2026-12-08.md 0c88ccc5db37
specs/修复方案_反馈与生命周期数据打通_2026-12-08.md c42cedf236c9
specs/净化生长逻辑_实现说明.md 2099c8a36d7e
specs/召回模式SystemPrompt模板.md f4a10a6f2d6c
specs/召回模式内核增量规格条款-草案.md c819be244e2b
specs/召回模式设计与实现方案.md 36beb430649c
specs/多用户三池隔离设计_D1-D25.md d0fc00a9fade
specs/批次44-D5工具面落地子方案.md 01cc6b6cc89d
specs/批次44-吸收项落地设计.md 2ced9348f942
specs/批次46-D6多用户三池与create_project子方案.md 17236628021f
specs/批次46-真正冲突裁决与摘要合并统计_落地方案.md 30403514d0a1
specs/接入Agent行为规范.md 139dc4fa2e97
specs/文档对齐确认需求稿.md 5da42259c355
specs/方案-召回门禁归因改造-2026-12-06.md 4c8b16988176
specs/方案-根治采集utility进程常驻-2026-12-06.md ee9160a9a0fd
specs/方案-跨Agent会话共享与交接-2026-12-06.md d869d70caec3
specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md 11ed5b5432ee
specs/检索召回链路改造-设计方案-2026-12-02.md 125ee1483d13
specs/记忆库写入分类与溯源规范.md 2fb0f14ebadc
specs/记忆库工具能力清单.md 776b09549335
specs/需求规格书.md 54af62ac6132
specs/需求规格书_Agent接入页字段级交互规格.md 82b58862d8ab
specs/需求规格书_Agent界面内联记忆标识.md 30fb7a62df34
specs/需求规格书_UI页面设计.md 5eb3b29ea0bd
specs/需求规格书_其余页面字段级交互规格.md f4d1e312571c
specs/需求规格书_内核API契约.md 9edbac7615e0
specs/需求规格书_同步机制详细设计.md 0206037eb85a
specs/需求规格书_大模型与净化生长页字段级交互规格.md fd3399d207f7
specs/需求规格书_审查结果.md 97febfef3b50
specs/需求规格书_展示层共享与功能权限分层.md bcf9d3db7506
specs/需求规格书_新增章节_十七_遗忘机制与用户体验设计.md 44f236199e3b
specs/需求规格书_新增章节_十八_ID字段整理.md ed6b1146166c
specs/需求规格书_无头浏览器自动采集详细设计.md 5e3135ac60e7
specs/需求规格书_日志记录页字段级交互规格.md 51af9ec91af6
specs/需求规格书_检索页字段级交互规格.md 5e68717ea11d
specs/需求规格书_管理员与成员权限设计.md 5a6a81f5f6be
