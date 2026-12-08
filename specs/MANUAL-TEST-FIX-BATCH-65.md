# 批次65 · OPT-6 审计索引 + 看板窗口化查询（打包）

日期：2026-12-08

## 交付物

- 安装包：`release/installer/MultiAgent Memory-0.1.0-setup.exe`
- 大小：642,833,491 字节
- SHA256：`ED0A4B40E3F096E84C3CA63DCF0D758C981CF35C86DE073A8418E5F328DC7EBD`
- 主进程：`release/installer/win-unpacked/resources/app.asar.unpacked/dist-electron/main.cjs` 与仓库 `dist-electron/main.cjs` 逐字节一致（SHA256 相同），且含本轮标记 `idx_audit_action_ts`
- `package.json` 打包后 `git diff` 为空（electron-builder 未残留改动）

## 改动清单

1. **审计索引（仅索引，不改表结构）**
   - `sqliteStorage.ts` DDL 新增 `idx_audit_action_ts ON audit (action, ts DESC)` 与 `idx_audit_ts ON audit (ts DESC)`，均 `IF NOT EXISTS`，旧库启动自动补；原 `idx_audit_query` 保留。
2. **看板窗口下推**
   - `metrics.ts` 导出 `FEEDBACK_WINDOW_DAYS = 30`（与生长窗口同源）；`buildFeedbackLoopSnapshot` 缺省窗口 7 → 30；`collectFeedbackLoopSnapshot` 把 `since` 下推到 `queryAuditLite`，不再全量拉取后内存过滤。
3. **页面文案同源**
   - `FeedbackLoopPage.tsx` 三处「近 N 天」取 `snap.windowDays ?? FEEDBACK_WINDOW_DAYS`；口径弹层补「与生长窗口同源」。

## 验证

- `npm run verify:fast`：typecheck / oxlint / test:tools / 索引新鲜度 / 覆盖率全通过（436 文件 / 5501 例；lines 83.69%）。
- `npm run test:gate`：4 分片全过（436 文件 / 5501 例 / 失败 0；片 2、4 首次原生崩溃 0xC0000409，按口径重试一次后通过）。
- `node e2e/run.mjs e2e/feedback.spec.ts --workers=1`：4 例通过。
- C 闸变异：M-OPT6-3（索引左列改 `request_id`）→ AC-OPT6-2 红；M-OPT6-2（`ts >= ?` 改 `ts > ?`）→ AC-OPT6-3 边界红；均还原后转绿。
- AC-OPT6-5 性能（真实账本副本，97,836 行审计、窗口内 80,359 行，5 次中位数）：214.7ms → 87.9ms，下降 59.1%，结果一致。

## 运行态核对（新端 PID 32088）

- `main.log` 新轮 `bootstrap:done`（2026-12-08T10:18:36Z）；8200–8204、8206 LISTENING。
- 真实旧库启动后索引已补：`idx_audit_action_ts / idx_audit_query / idx_audit_ts`；
  - `WHERE ts >= ?` → `SEARCH audit USING INDEX idx_audit_ts (ts>?)`
  - `action IN (...) AND ts >= ?` → `SEARCH audit USING INDEX idx_audit_action_ts (action=? AND ts>?)`
  - `ORDER BY ts DESC` → `SCAN audit USING INDEX idx_audit_ts`（无临时 B-TREE）

## 追加：OPT-4 页面层补齐（同日第二次打包）

- 比对方案 §4 时发现 OPT-4 核心/IPC 已就绪但页面未接线，已补齐：运行详情「存为反思草稿」（类型可选、非管理员/非成功运行禁用并写明原因、服务端拒绝原样展示）、记录页第三签「反思库」检索（项目/关键词/含草稿、草稿与弱证据标签、证据数徽标、扫描/命中/展示三计数）。
- 测试：`ReflectPage.test.tsx` 新增 5 例；C 闸变异 M-OPT4-1（`role !== 'admin'` 极性改错）→ 3 例红，还原后 30 例绿；全量 `test:gate` 436 文件 / 5509 例 / 0 失败。
- 顺带修正他人未提交的 S3-1 用例与实现缺口：`reflectIpc.feedback` 现在要求 `evidence_ref` 为字符串，并把 `supersedes_event_id` 类型校验提前到「撤销必须携带」之前（两处均有对应用例锁定）；`ReflectPage` 未登录禁用态与 `lifecycleIpc` 期望同步。
- 第二次产物：大小 642,834,832 字节，SHA256 `DFDD1448A0B730CD578A66C287D2FCC8FF29A912089E5E540363D03F50639922`；`app.asar.unpacked/dist-electron/main.cjs` 逐字节一致；`app.asar` 内含渲染层 `存为反思草稿` 标记。
- 运行态：新端 PID 8384，`bootstrap:done` 2026-12-08T10:54:26Z，6 个 820x 端口 LISTENING。

## 未做 / 已知边界

- 未新增 `tools/audit-query-bench.mjs`：AC-OPT6-5 用一次性测量留证，不为单次证据加常驻脚本。
- 账本达百万行后索引创建将变为启动耗时项，本批未做后台建索引（与方案 §6.6 一致）。
- 工作树混有其它未提交工作（REQ-015 / S3 等）；本批只动了上表文件 + `reflectionFeedback.test.ts` 一处自相矛盾用例（隐式 withdraw 违反 `feedbackEventFromAudit` L68-69 的既有规则，改为显式撤销/显式改判并同步投影期望），未改其生产代码。
