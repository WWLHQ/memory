# 项目长期记忆（MEMORY.md）

> 精简版（2026-12-07 二次压缩，target ≤8k）。只留「下次还会用到的判据 / 路径 / 坑」；被删的叙事与逐条证据见 `ARCHIVE-2026-11-full.md` 与各日 `YYYY-MM-DD.md`。

## 0. 日期/时间口径
一律北京时间（Asia/Shanghai，UTC+08:00）：展示、日志、报告、文件名、周几、截止日期、「今天/昨天」判断。UTC 先换算再写。用户级 `MEMORY.md` 与记忆库 `mem_01M7PAKDYJ0YAWDBK7JX774BY9` 为长期真源。

## 1. 提交 / 打包纪律（最高优先）
- 远端 `github.com/WWLHQ/memory`(main)。CI：`npm test` → `validate_project.py` → `generate.py --check`；`build/` gitignored，CI 须先 generate 再 check。推含 `.github/workflows` 的提交 PAT 需 `workflow` 作用域。
- **打包 → 等实测 → 等明确确认 → 才 commit/push**。门禁全绿不算自动提交理由。
- **需要打包时 assistant 直接关端 → 打包 → 验产物 → 启端 → 核运行态，一气呵成不等确认**（2026-11-19）；关端仍须核实进程 0 + 8200~8204 无 LISTENING。此条只免「打包前确认等待」；commit/push 仍单独等明确确认。
- **不要无条件 `git checkout -- package.json`**：工作区该文件本就有未提交改动。正确做法=打包前后各记 sha256，一致就不动；真被清空才从备份还原。
- 纯文档/规格改动走「重建索引 + 三道闸门」，不触发重新打包；**本轮有源码改动即必须走完整打包闭环**。
- 提交前展示改动清单 + 门禁输出 + 拟用信息；在途改动单列，禁 `git add .`；conventional commit + `Co-Authored-By: CodeBuddy Code`。
- 纯净度（AGENTS.md §0.1）：下一个任务不会再用的就是临时物；收尾五步 跑验→扫→清→核→报。Bash `rm -rf` 被 genie-trash 接管、多文件目录拒删；`CODEBUDDY_SAFE_DELETE_ENABLED=0` 只对 Node `fs.rm` 生效。删不掉如实说 + 给命令。

## 2. 首步强制召回 · 三道锁
- 任何回复第一步必须 `recall_memory(project_id='P1', …)`，之后才推理/调其它工具。
- **触发锁**：`UserPromptSubmit` 钩子（`~/.workbuddy/settings.json`；项目级真源 `.codebuddy/settings.json` → `$CODEBUDDY_PROJECT_DIR/.codebuddy/hooks/force_recall.mjs`）。改后必须 `--self-test` 见 `SELFTEST_OK n/n`。
- **凭证锁**：`🔎 本轮召回：<request_id>`；零命中/失败写 `⚠ 本轮召回零命中 / 失败：<原因>，已回退现查`。回显走 show_widget 折叠卡：**show_widget 前零可见正文 → 每轮恰好调用一次 show_widget（固定模板原样传）→ 工具返回后只输出一条最终正文（唯一主要回答 / 凭证 / 复盘 / 沉淀）**；`display.markdown` 与卡二选一。命中事实就地标 `[n]`。
- **失败锁**：召回失败必须显式声明原因，禁止静默跳过。不用 `conversation_search`/`knowledge_search` 冒充记忆库。
- **「召回失败」≠「钩子未生效」**：工具报错=服务侧；`recall_hook_status` 报 `failed`/`never_ran`/`stale`=钩子侧没跑，须告知用户核对安装态。
- 真源：`recallPrelude.ts` + `recallHook.ts`；UI 读口 `electron/recallHard.ts#readHookRunState()` → `web/params/RecallHardCard.tsx#lastRunBadge()`；失败原因中文唯一表 = `FAIL_REASON_ZH`。
- `recall_hook_status` 的 `verdict`：`ok`/`empty`/`failed`/`stale`(>12h)/`never_ran`。真源 `mcpHookTools.ts#runHookStatusTool`；两处 dispatch `mcp.ts`(8202) / `mcpHttp.ts`(8204)；主进程必须传 `join(USER_DATA, HOOK_STATUS_FILE)`，漏传误报 `never_ran`。
- **判「A 是否真通」只看状态文件**：`%APPDATA%\MultiAgent Memory\recall-hook-status.json` 有 `{"status":"ok"|"empty"}` 即真跑（`empty` 是健康值）；文件不存在才是 `never_ran`。
- 复盘补漏钩子 `recall-hard/session_review_patch.mjs`（2026-12-29 起默认只审计不注入，只有显式 `--patch` 才输出 additionalContext；Fail-open，审计 `session-review-patch-audit.jsonl`）；**catch 要区分「令牌文件真缺」与「代码错误」**（曾未 import `readFile` 被误判成全放行）。钩子不热加载，改完须重启 WorkBuddy。

## 3. A 层钩子脚本路径（2026-11-16 事故）
- 禁止把 `…\resources\app.asar\…` 写进宿主 settings.json：asar 系统 node 看不见 → `ERR_MODULE_NOT_FOUND` → fail-open 静默，UI 却全绿。
- 也禁止写 `__dirname` 解析的打包路径（换包即失效）。
- **唯一正确做法**：`electron/recallHookScript.ts#ensureStableHookScript()` 复制到 `<数据根>/recall-hard/force_recall.mjs`。
- **写盘成功 ≠ 内容还在**（宿主内存旧配置会盖掉）：必须回读（`recall-hard:a-hook-not-landed`）；`state.a.overwritten` 为真时话术是「先完全退出宿主再保存」。
- 解析钩子路径取引号内整段（`extractHookPathFromCommand`）：路径含空格时旧正则截断 → 误报「路径不符」。路径解析测试必须至少一例带空格。

## 4. 硬前置召回 A/B/C 权限边界
- 真源 `src/shared/recallHardConfig.ts`：`MEMBER_EDITABLE_KEYS = ['a_hook','c_strict_gate']` + `memberForbiddenFields(patch)`；主进程与 UI 共用。
- `recallHardSet` 用 `requireSession` 按字段细分，**不要退回 `requireAdmin`**；碰 `b_gateway`/`b_upstream`/`b_port` → 整单拒绝 + `E_AUTH_FORBIDDEN`。**B 不下放**（安全边界）。
- 测试坑：`useSessionContext` 口径「context 存在且非 admin 一律 member」→ 测未登录须让 fetch 返 `context: null`；`hostCall` 附 sessionId → 断言只校验 `calls[0][0]`。

## 5. UI 铁律
- 原始 JSON / payload / `JSON.stringify` 禁止进 UI 渲染；整页人话（中文名 + 一句摘要），不给「展开原文排查」。
- 字段名、英文事件名、枚举值一律译中文；中文名唯一来源 `web/growth/recallLabels.ts`。不可翻译写「没有可翻译的明细」。

## 6. L0 写锁 / 日志定位
- 两把锁互不替代：写锁 `write_unlocked` · 查阅锁 `active_sessions`。渲染层唯一读取口 `shared/l0WriteState.ts`，读不到回 null 不冒充 false。
- **首页「解锁后仍报未解锁」真因**：`coreHome.deriveKernelAnomalies` 把近 30 分钟 `E_L0_LOCKED` 聚合成 error。修法：只统计最后一次 `l0_write_unlock(_member)` 之后的被挡 + `deriveHomeView` 加 `l0WriteResolved`。
- 跨文档刷新：信号键 `memdesk.l0.writeLockSignal.v1` + focus/visibilitychange 补读。进库分流只认 `session_id`。
- 工具会话起不了 Electron（退出 0、1s 结束、main.log 零新增）→ 启新端须用户双击，不得断言崩了。
- 事实源 `%APPDATA%/MultiAgent Memory/`：`actions.log`（`[host:通道]`/`[ipc:通道]`）、`audit.jsonl`（业务事实）、`main.log`（bootstrap）。`host:l0:writeUnlocked` 后紧跟 `l0:myWriteWrap` 回退 = 端口返 false。

## 7. 召回模式 / 回显
- 分流真源 `core/memagent/recallModes.ts`（`RECALL_MODE_SPECS` + `resolveMode`）；Web 与回显只读内核。`RecallResult.dispatch` 与 `mode_dispatch` 审计同源；`⚙ 模式：…` 由 `recallInsight.buildRecallModeLine()` 出。
- 手动模式才启用 权重(A3)/分层(A4)/次模式(A5)；自动分流到极简是**只观测**；`scope=session` 的 `dispatch` 恒 `null`。
- 回显判档：`X-Memagent-Render: fold` > qoder 白名单 > detail。`workbuddy` 判档恒 `markdown-compact`，但**客户端回显不受判档限制**：必须 show_widget 出卡。
- **「卡片后又重复输出」真因在下发指令与钩子边界互相叠加**：旧指令同时写「卡后零文字」和「先出卡再写正文」，agent loop 在 show_widget 返回后必然再要一条 assistant 消息 → 模型重写整条；旧钩子又只解析顶层 JSONL、把卡前正文与卡后正文拼接，掩盖了位置违规。2026-12-29 统一为 `WORKBUDDY_WIDGET_FLOW`（三处同源）：show_widget 前零可见正文、每轮恰好一次、工具返回后只输出一条最终正文（唯一复盘/凭证/沉淀）；hooks 只审计不回灌、有界递归解析嵌套/字符串化 JSON、以最后一张卡后的正文为最终正文、默认不注入 `--patch`。判据：`mcpHttp.test` 三处同源 + `foldCardCheck.test` / `sessionReviewFeedback.test` / `sessionReviewPatch.test`。
- 摘要恒一整行：行首 `▶ ⚙ 模式：…` → `💠 Memory ｜ 命中 N 条 (Nt) ｜ 🔑 背景 …` ；三档 markdown 零 HTML 标签；改回显须同步 `recallInsight.ts` / `mcpHttp.ts#recallEchoNote` / `mcpSchema.ts`。
- 批次61：召回权重真源 `shared/growthConfig.ts`（0.35/0.30/0.15/0.20），`forgetting.ts` 只转发；`hardFilter` 先排 `deleted`/`merged_into`。

## 8. 壳层 / 页面
- 刷新三层：F5=全站重挂；`useRefreshAll` 只重取本页；卡片刷新只重取该卡。
- 配色用 `memoryManagement.css` 变量（浅色默认 + dark），别用 `shared/theme.css`。导航折叠=44px。记忆助手=`assistant.html`；个人记忆 `memory.html?tab=personal`。入口 html 全小写。

## 9. Reflect（对齐 Hindsight）进度
- 规格真源 `specs/tasks/REFLECT-HINDSIGHT-ALIGN.md`（§11 任务表）。S1 全链已落地：A 运行记录 → B1 四表 → B2 注入（默认关）→ B2.1 `derived_used_json` → B2.2 四开关 → B3 自动复活 → S1-4 outbox+60s sweep → S1-5 记录页读 `reflect_runs`。
- 判据：写路径同事务登记（正文未变不登记）；同批同 `mem_id` 折叠为最后事件；`COALESCE` 保幂等；复活只 `stale_pending→active`；`runs=null` 才降级审计。
- **S2-1~S2-4 已全部落地（2026-12-08）**：提案门槛（≥2 独立证据/无冲突/主题不重复/正文非空/`inference_marked`→`risk:high`）；审批五类拒绝码 + TTL 15min + HMAC `hmac-sha256:<hash>:<subject>:<issued_at>` + 原子消费 `UPDATE ... WHERE consumed_at IS NULL` + `unclaimApproval` 补偿；幂等键 `approval_id + proposal_hash + target_reflection_id`；页面三条 IPC `reflect:approve`/`reflect:writeback`/`reflect:proposals`。
- 证明文件：`__tests__/reflectionProposal.test.ts` / `reflectionApproval.test.ts` / `reflectionWriteback.test.ts` / `src/electron/__tests__/reflectIpc.test.ts`(13 例) / `src/web/reflect/__tests__/ReflectPage.test.tsx`(24 例)。
- **S2-4 关键架构决策**：执行写回**不能重跑 `reflect:run`**（hash 含 `source_run_id`，重跑必 `PROPOSAL_HASH_MISMATCH`）→ 新增独立 `reflect:writeback`：从 `reflect_approvals.payload_json` 取 `source_run_id` → `getReflectRun` → `proposalFromRun` 精确重建同一提案 → `persistReflection` 原子落库。
- 越权单一判据 `canApproveReflectProject(ctx, project)`：admin 全放行；`kind==='user'` 需 `owner_user_id === ctx.user_id`；共享/general/archive 对成员拒绝；项目未登记 fail-closed。`approve` 与 `writeback` 共用。
- 坑：StatusView「审批/执行」行未登录时成员列渲染「需登录」、管理员列「可用」，测试别写死「管理员」。页面 `canApprove` 只是禁用提示，真实判定在主进程。
- 仍缺：`refresh/supersede/revoke` 在 `lifecycleProposal.ts:163` 无条件返回 `reflection_store_not_available`（S3）。
- 事故教训：**变异验证禁用 `git checkout -- <file>` 还原**（会回滚该文件本轮全部未提交改动）→ 一律 `cp` 备份 + `cp` 还原。
- 门禁：`npx tsc -p tsconfig.json` 不够，必须 `npm run typecheck`（含 `tsconfig.electron.json`）。

## 10. 质量门·模型判定层（批次91，2026-12-12）
- 真源 `src/core/memagent/modelGate.ts`（`MODEL_GATE_VERSION=1`，三态 keep/drop/unavailable）+ `src/shared/qualityGateConfig.ts`（配置 `%APPDATA%/MultiAgent Memory/quality-gate.json`：block / 0.7 / 6000ms→9000 / sensitive_scan）。
- 铁律：解析失败绝不当 drop；超时/429/未接入一律 `unavailable` → **fail-open**（否则上游限流会连坐整批写入）。规则门先跑，`!ok` 不送模型。
- `QUALITY_GATE_VERSION` 6→7，阻断码 `model_meaningless`；人工重判路径**只跑规则门**，不让模型再挡人的决定。
- **用户 2026-12-12 18:42 拍板：不做 N 天观察期、不加观察期界面**，判无意义即拦；`review_days`/`model_blocked_count`/`l0-filtered-model-hint` 已移除，原文仍密文留 L0 可随时查看/重判。`qualityGateConfig.test.ts` 钉住「配置不再含观察期字段」。
- 脱敏顺序坑：`sanitizeL1` 里**环境变量式密钥规则必须排在 `api_key=` 键值规则之前**，否则 `OPENAI_API_KEY=x` 被切成 `OPENAI_[API_KEY]`。
