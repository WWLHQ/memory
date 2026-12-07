# 跨 Agent 记忆共享（agent-memory-share）实施方案

- 日期：2026-12-07（北京时间）
- 状态：**S0–S5 已实施（2026-12-07）**，S6 收尾中；本文档同时作为实施记录

## 实施记录（2026-12-07）

| 步骤 | 结果 |
|---|---|
| S0 基座 | `atomicFile.ts`；`persist` 改原子写；`types.ts` +5 字段/+6 审计；`share/{types,config,state,policy,guard}.ts`；49 条单测 |
| S1 渲染+投影 | `derive/render/store/index.ts`；13 类文件；manifest.json 为提交点；`share.export/store/render` 共 12 条锁 |
| S2 规则块 | `rules.ts`：标记区替换、幂等、hash 漂移、40k 上限、备份/undo；7 条锁 |
| S3 MCP | 20→25：`share_status/read/write/export/import`；双通道同参同回执；`WRITE_GATE_TOOLS` +3；MCP 141 条全绿 |
| S4 桌面 | `share:invoke` 单通道；IPC 按会话判权；参数页 `ShareCard` + 抽屉；启动 3s 增量对齐；3 条权限锁 |
| S5 导入 | `import.ts`：checksums、dry-run、幂等、reason 码；4 条锁 |

**实施中的四处口径修订**：
1. `BOOTSTRAP.md` 不写共享根绝对路径，改为「本文件所在目录即共享根」——否则投影自身会踩路径闸；自举入口由规则块首行与 `share_status` 承担。
2. 桌面端 v1 的导出/规则/导入**仅管理员**（成员只读状态）；MCP 侧 `share_write` 仍对 member 开放。
3. 迁移包的机器真源是 `manifest.json`，`manifest.yaml` 仅为镜像；导入优先读 JSON，不引入 YAML 依赖。
4. IPC 用单一 `share:invoke` 通道承载 8 个操作（op 白名单 + 会话判权），不铺 8 条重复 handler；错误码与权限判据与方案 §8.3 一致。

**冲突键的定义**：内核没有用户自定义 key，`findConflicts` 的「同 key」在导入侧落地为**同 `mem_id`、不同内容**；`share_write` 只做 `exactKeyDigest` 去重，不猜语义键、不把同项目不同事实误判为冲突。

## S6 收尾结果（2026-12-07）

- 新增 `share.mcp.test.ts`（status/read 审计、import 管理员闸、write 审计）、`ShareCard.test.tsx`（未启用四按钮禁用、零写调用）、`e2e/params.spec.ts` 一条（系统页签真实渲染 + 纯浏览器如实报不可用）。
- 补齐 `excluded/excluded.json`、`archive/facts-expired.md`、`auto_export=all`（桌面写入后增量重投影）、卡片保留天数/排除原因、规则应用与撤销、导入二次确认。
- 全量：`test:gate` 419 文件 / 5215 条通过、失败 0（片 2 首次原生崩溃 0xC0000409，按口径重试 1 次通过）；`tsc` 双工程 0 error；oxlint 0 error。
- 打包与运行态：见本轮交付说明（`bootstrap:done` + 8200~8204 LISTENING）。
- 目标：让多个 Agent 在开工时读到同一份项目记忆、事实与约定，并把更新回流到同一套记忆内核
- 核心约束：**最大化复用现有记忆内核，不建第二套系统**——不新增数据库、不新增检索索引、不新增端口/进程、不新增权限模型、不新增审计文件
- 单一真源：`memories.db.json` + `memories.l0.json` + `audit.jsonl`；共享目录只是**带版本号的文件投影**，永远不是可编辑存储
- 关联文档：`specs/code-map.md`、`specs/recall-echo-contract.md`、`specs/tasks/RECALL-ECHO-RAG.md`、`specs/tasks/REFLECT-MEMORY.md`、`specs/开发纪律_三道闸门.md`

---

## 0. 一页结论

### 0.1 做什么

在数据根下生成一棵 **`agent-memory-share/`** 目录，把记忆内核里**已准入**的内容投影成 13 类人类与 Agent 都可读的文件；Agent 通过 4 条通道读取（MCP 工具 / 托管规则块 / `BOOTSTRAP.md` / 召回前的摘要），写入通过 `share_write` 回流 `coreWrite`，再由增量导出重投影。

### 0.2 不做什么（硬边界）

| 不做 | 原因 |
|---|---|
| 第二个数据库 / 第二套表 | 真源只能有一个，双写必然分叉 |
| 第二个向量索引 / 第二次召回 | `share_read` 是文件读取，不参与语义检索 |
| 新端口、常驻新进程、文件监听守护 | 导出由写操作与启动触发，同步执行 |
| 新权限模型 | 复用 `ScopeAccount` + `projectInScope` + `requireAdmin` |
| 新审计文件 | 复用 `audit.jsonl`，只增 6 个 `AuditAction` |
| 导出 L0 密文 / `has_l0` 原文 | 安全红线，整条排除 |
| 导出未确认个人记忆、`private` 会话 | 同上 |
| 导出用户绝对路径、令牌、SSH 私钥 | 三道闸拦截，命中即整条拦，不做半遮 |
| 自动改写 `SOUL.md` / `IDENTITY.md` / `USER.md` | 人格与身份不硬合并，只产出改写建议 |
| 迁移 `BOOT.md` / `HEARTBEAT.md` / `state/` | 运行时配置，跨机迁移会出事 |
| 新增独立 UI 页面 | 第一版用参数页卡片 + 抽屉 + 审计页复用 |

### 0.3 四条读取通道（按优先级）

| 通道 | 触发 | 适用 | 是否新增代码 |
|---|---|---|---|
| ① 托管规则块（`AGENTS.md` 标记区） | Agent 每轮必读工作区规则 | 所有能读文件的 Agent | 是（`share/rules.ts`） |
| ② `BOOTSTRAP.md` | Agent 已知共享根后按协议读 | 能读文件的 Agent | 是（模板渲染） |
| ③ MCP `share_read` / `share_status` | Agent 显式调用 | 接了 MCP 的 Agent | 是（新工具） |
| ④ 召回前摘要 | `recallPrelude` 注入 | 所有走 recall 的 Agent | 否（**二期 S7**，本期不动签名） |

> 通道 ② 存在自举问题：`BOOTSTRAP.md` 在共享目录内部，Agent 不知道路径就读不到它。因此**入口指针必须落在 ① 或 ③**：MCP 侧由 `share_status` 返回绝对路径；纯文件侧由规则块第一行写死共享根路径。

### 0.4 工期

核心 **14 人日**，含 UI 收尾 **14.5 人日**：S0 2.5 / S1 3 / S2 2 / S3 2.5 / S4 1.5 / S5 2.5 / S6 0.5。

---

## 1. 背景与问题

### 1.1 现状

- 记忆内核已有 4 个可用数据源：`Memory`（L1–L6）、会话摘要（`SessionStore`）、个人记忆（`personalStore`）、交接包（`sessionHandoff`）。
- 已有 3 种成熟渲染形态：层级树（`tree`）、摘要（`digest`）、记录列表（`records`）。
- 已有 20 个 MCP 工具，其中 `handoff_context` 是「读取多源、生成只读包、写自己的审计」的成熟范式。
- 已有导出目录归类：`memories-export → exports`。

### 1.2 缺口

Agent 之间共享的是**同一台机器的同一个库**，但每个 Agent 的接入方式不同：

- 接了 MCP 的，能 recall；没接的，只能读文件。
- 新会话没有「项目常识」，每次都要用户重复背景。
- 跨 Agent 的结论（决策、踩坑、约定）没有稳定的落点，靠人复制粘贴。
- 现有 `handoff_context` 是**一次性、面向单次接手**的，不是「长期可读的项目档案」。

### 1.3 为什么不是「再做一个共享记忆服务」

因为那会立刻产生三个新问题：双写一致性、第二套权限、第二份审计。本项目已经踩过「物理分文件不增安全、反而要改存储/备份/遗忘/recall」的坑（`memories` 隔离反模式）。正确做法是：**共享目录 = 投影；写入 = 回流内核。**

---

## 2. 设计原则

1. **单向派生**：`Memory/Session/Personal/Handoff → 投影文件`，绝不反向把文件当输入（导入除外，且走显式 bundle）。
2. **提交点唯一**：`manifest.json` 最后写。读者永远看到「旧 rev 完整套」或「新 rev 完整套」，不会读到半套。
3. **默认关闭**：`enabled=false` 时不建目录、不写文件、不注册自动导出 → 既有行为逐字节不变。
4. **脱敏优先**：先 `sanitizeL1`，再扫描；命中即整条拦（`E_SHARE_REDACT_BLOCKED`），不做局部打码。
5. **规则不硬合并**：人格/身份只出改写建议；规则块只写「团队级约定」，且必须人工确认。
6. **可回滚**：投影可再生；规则块有备份与 undo；导入默认 `dry_run`。
7. **可观测**：状态卡 + 审计页 + `JOURNAL.jsonl` + `actions.log`，四层证据。

---

## 3. 总体架构

```
                    ┌──────────────────────────────┐
                    │ 单一真源                      │
                    │ memories.db.json (L1–L6)      │
                    │ memories.l0.json (仅密文, 不导出)│
                    │ audit.jsonl                   │
                    └───────────┬──────────────────┘
                                │ 只读分页
   ┌──────────────┬─────────────┼──────────────┬────────────────┐
   │ Memory       │ Session     │ Personal     │ Handoff        │
   └──────┬───────┴──────┬──────┴──────┬───────┴────────┬───────┘
          ▼              ▼             ▼                ▼
   ┌──────────────────────────────────────────────────────────┐
   │ policy.ts  准入判定（L0/私密/未确认/低稳定/过期）           │
   │ guard.ts   三道闸（脱敏 → 密钥/路径 → 注入）               │
   │ derive.ts  派生（facts/projects/prefs/episodes/conflicts） │
   │ render.ts  13 类目标文件渲染（确定性排序）                 │
   └───────────────────────────┬──────────────────────────────┘
                               ▼
   ┌──────────────────────────────────────────────────────────┐
   │ store.ts  原子写 → 归档 → JOURNAL → manifest.json（提交点）│
   │           → manifest.yaml 镜像 → state                    │
   └───────────────────────────┬──────────────────────────────┘
                               ▼
        <root>/exports/agent-memory-share/  （Agent 只读）
                               │
        ┌──────────────────────┼───────────────────────┐
        ▼                      ▼                       ▼
  share_read (MCP)      规则块（AGENTS.md）      BOOTSTRAP.md
        │                      │                       │
        └──────────────────────┴───────────────────────┘
                               ▼
                         Agent 启动读取
                               │
                         share_write（回流）
                               ▼
                        coreWrite → 再投影
```

### 3.1 状态机（rev）

```
disabled ──enable──▶ empty ──export(full)──▶ ready(rev=N)
                       ▲                        │
                       │                        ├─ write ──▶ ready(rev=N+1)
                       │                        ├─ drift ──▶ drifted（只告警，不自动吸收）
                       │                        └─ error ──▶ ready(rev=N) + lastError
                       └────────disable──────────┘
```

`rev` 单调递增；`enabled=false` 不重置 rev（重开后续号），只有「删除目录 + 清 state」才归零。

---

## 4. 目录与文件清单

### 4.1 新增文件

```
src/core/memagent/atomicFile.ts                原子写（从 FileStorage.persist 抽出）
src/core/memagent/share/types.ts               类型 / 错误码 / 常量 / 默认配置
src/core/memagent/share/config.ts              share-config.json 读写与校验
src/core/memagent/share/state.ts               share-state.json 读写
src/core/memagent/share/policy.ts              准入判定
src/core/memagent/share/guard.ts               脱敏 / 密钥 / 路径 / 注入
src/core/memagent/share/derive.ts              事实 / 项目 / 偏好 / 情景派生
src/core/memagent/share/render.ts              13 类目标文件渲染
src/core/memagent/share/store.ts               落盘 / 提交点 / 归档 / 漂移
src/core/memagent/share/rules.ts               AGENTS.md 标记区注入 / undo
src/core/memagent/share/import.ts              bundle 校验与回流
src/core/memagent/share/index.ts               门面（status/read/write/export/import）
src/core/memagent/share/__tests__/*.test.ts    单测
src/web/params/ShareCard.tsx                   参数页卡片
src/web/params/ShareDrawer.tsx                 导出 / 规则 diff / 导入预演 / 文件清单
src/web/params/__tests__/ShareCard.test.tsx    组件测试
```

### 4.2 修改文件

| 文件 | 改动 | 必修原因 |
|---|---|---|
| `src/core/memagent/types.ts` | `AuditAction` +6；`Memory` +5 可选字段 | 审计与派生需要 |
| `src/core/memagent/mcpSchema.ts` | +5 工具定义（20→25） | 对外能力 |
| `src/core/memagent/mcpHttp.ts` | +5 case；`WRITE_GATE_TOOLS` +3 | 写门禁 |
| `src/core/memagent/mcp.ts` | +5 case（stdio 同参同回执） | 双入口一致 |
| `src/core/memagent/fileStorage.ts` | `persist` 改调 `atomicWriteFileSync` | 共用原子写 |
| `src/shared/dataLayout.ts` | `FILE_PLACEMENT` +2（config 归类） | 数据根整洁 |
| `src/web/audit/logic.ts` | `ACTION_LABEL` +6 | 审计页中文标签 |
| `src/web/audit/types.ts` | 页面侧 `AuditAction` 枚举 +6 | **必须手工同步**：页面用的是自己的联合类型，不会编译报错 |
| `src/electron/main.ts` | 注册 `registerShareIpc`；启动后自动导出 | IPC 与生命周期 |
| `src/electron/preload.ts` | `share:*` 白名单 | 渲染层可达 |
| `src/web/params/*` | 挂载 `<ShareCard />` | 用户入口 |
| `src/core/memagent/__tests__/mcp.test.ts` | 2 处 `toHaveLength(20)` → 25 | 硬断言 |
| `src/core/memagent/__tests__/mcpHttp.test.ts` | 2 处 `toHaveLength(20)` → 25 | 硬断言 |

**明确不改**：`recallPrelude.ts`（签名风险，二期）、`backupFiles.ts`（投影可再生）、`l0Store.ts`、`personal.ts`。

---

## 5. 数据契约

### 5.1 路径

```ts
// 不使用 classifiedDir(root,'memories-export')：会得到 exports/memories-export/ 双重命名
// 直接读导出的 DATA_SUBDIRS，只读不改，dataLayout.test.ts 无需变更
const shareRoot = join(root, DATA_SUBDIRS.exports, 'agent-memory-share');
```

| 用途 | 路径 |
|---|---|
| 配置 | `<root>/config/share-config.json` |
| 机器状态 | `<root>/config/share-state.json`（0600） |
| 投影 | `<root>/exports/agent-memory-share/` |
| 规则备份 | `<root>/config/share-backups/AGENTS.md.<ts>.bak` |

默认数据根：`%APPDATA%\MultiAgent Memory` → 投影落在 `%APPDATA%\MultiAgent Memory\exports\agent-memory-share\`。

### 5.2 `share-config.json`

```json
{
  "schema": "memagent.share.config.v1",
  "enabled": false,
  "auto_export": "share_only",
  "retention": { "episodic_days": 14, "archive_revs": 5, "journal_max_bytes": 1048576 },
  "limits": { "max_file_bytes": 262144, "max_total_bytes": 2097152, "max_episodes_per_day": 40 },
  "rules": { "enabled": false, "targets": [], "max_block_chars": 4000 },
  "import": { "enabled": false, "require_checksums": true }
}
```

字段约束：

| 字段 | 取值 | 说明 |
|---|---|---|
| `enabled` | bool | 唯一总开关；false 时零副作用 |
| `auto_export` | `off` / `share_only` / `all` | `share_only` 仅 `share_write` 后触发；`all` 额外在桌面端 `write_memory` 后触发（主进程事件，不改内核） |
| `rules.targets[].kind` | 仅 `project` | 目标文件名必须是 `AGENTS.md` |
| `limits.max_total_bytes` | ≤ 2 MiB | 超限 `E_SHARE_BUDGET_EXCEEDED`，整次导出拒绝（不截断半套） |

### 5.3 `share-state.json`

```json
{
  "schema": "memagent.share.state.v1",
  "rev": 42,
  "last_export_at": 1796613281408,
  "last_mode": "incremental",
  "source_digest": "sha256:…",
  "files": { "FACT.md": { "sha256": "…", "bytes": 8123, "count": 64 } },
  "rules": { "AGENTS.md": { "rev": 41, "block_hash": "…", "backup": "…" } },
  "last_error": null
}
```

`state` 可丢：丢失后由 `manifest.json` + 现有文件重建；重建时 `rev` 取 `manifest.rev`，不倒退。

### 5.4 `manifest.json`（提交点）

```json
{
  "schema": "memagent.share.manifest.v1",
  "rev": 42,
  "generated_at": 1796613281408,
  "generated_at_iso": "2026-12-07T14:21:21+08:00",
  "source": { "memory_count": 9012, "selected": 312, "audit_tail": 1 },
  "selection": {
    "excluded": 8700,
    "reasons": { "l0": 88, "sensitivity_private": 12, "unconfirmed": 40, "low_stability": 8560 }
  },
  "files": [
    { "path": "FACT.md", "bytes": 8123, "sha256": "…", "count": 64, "mode": "generated", "stale": false }
  ],
  "degraded": ["USER.md"],
  "rules": { "applied_rev": 41, "targets": ["AGENTS.md"] },
  "gates": { "sanitize": "pass", "secret_scan": "pass", "injection_scan": "pass" }
}
```

- `manifest.yaml` 是同一份内容的人类可读镜像，由固定序列化器生成；**项目无 YAML 依赖，不新增依赖**。两者不一致时以 JSON 为准，`share_status` 报 `E_SHARE_MANIFEST_STALE`。
- `degraded` 用于如实标注「MCP 侧导出无法生成 `USER.md`」这类情况，**不伪造、不越权取个人数据**。

### 5.5 类型扩展（`types.ts`）

```ts
// Memory 可选字段：不改必填、无校验器、旧库零迁移
stability_days?: number;                     // 缺省由 derive.stabilityOf 计算
valid_until?: number;                        // 事实有效期；过期进 archive
sensitivity?: 'public' | 'team' | 'private'; // 缺省按 'team'
origin?: 'local' | 'share' | 'share-import'; // 缺省 'local'
share_rev?: number;                          // 最近进入投影的 rev

// AuditAction 追加
type ShareAuditAction =
  | 'share_read' | 'share_write' | 'share_export'
  | 'share_import' | 'share_conflict' | 'share_bootstrap';
```

写入示例：

```ts
await coreWrite(store, {
  content, project_id, category,
  source: 'share',
  origin: 'share',
  share_rev: nextRev,
});
```

> `coreWrite` 的完整入参以 `memories.ts:235` 实际签名为准；装配顺序与 `mcpHttp.ts` 的 `write_memory` 分支保持一致，不新增写入路径。

### 5.6 审计动作与中文标签（`audit/logic.ts`）

| action | 标签 | 记录字段（不记正文） |
|---|---|---|
| `share_read` | 共享读取 | `rev` / `files` / `chars` / `caller` |
| `share_write` | 共享写入 | `mem_id` / `scope` / `rev_before` / `rev_after` |
| `share_export` | 共享导出 | `mode` / `rev` / `files` / `bytes` / `ms` |
| `share_import` | 共享导入 | `bundle_hash` / `accepted` / `skipped` / `conflicts` |
| `share_conflict` | 共享冲突 | `key_hash` / `local_id` / `incoming_hash` |
| `share_bootstrap` | 共享引导 | `rev` / `target`（规则块应用/撤销） |

> **实测校正（2026-12-07）**：审计页 `src/web/audit/types.ts` 维护的是**自己的** `AuditAction` 联合类型；`ACTION_LABEL` 的 `Record<AuditAction, string>` 约束的是这个页面类型，不是内核类型。因此新增内核审计动作**不会**触发编译失败，必须同时手工补页面枚举与标签，否则页面显示「未识别动作」。

### 5.7 错误码

| 码 | 触发 | 处置 |
|---|---|---|
| `E_SHARE_DISABLED` | 未启用就调读写 | 返回启用指引，不自动开 |
| `E_SHARE_NOT_EXPORTED` | 无 manifest | 提示先导出 |
| `E_SHARE_MANIFEST_STALE` | json/yaml 不一致 | 以 json 为准 + 告警 |
| `E_SHARE_REDACT_BLOCKED` | `sanitizeL1` 后仍命中敏感 | 整条拦 |
| `E_SHARE_SECRET_BLOCKED` | 密钥/令牌/私钥特征 | 整条拦 |
| `E_SHARE_INJECTION_BLOCKED` | 提示注入特征 | 整条拦；文件级 >5% 降级 stats-only |
| `E_SHARE_CONFLICT` | 同 key 不同值 | 返回双方，要求 `resolve` |
| `E_SHARE_CHECKSUM_MISMATCH` | bundle 校验失败 | 零写入 |
| `E_SHARE_BUDGET_EXCEEDED` | 超单文件/总量 | 整次拒绝 |
| `E_SHARE_RULE_TARGET_FORBIDDEN` | 目标非 AGENTS.md | 拒绝 |
| `E_SHARE_RULE_BUDGET` | 写后 >40000 字符 | 拒绝（AGENTS.md 超限会被整份跳过） |
| `E_SHARE_IMPORT_DISABLED` | 未开导入 | 拒绝 |
| `E_SHARE_SCOPE_DENIED` | 跨项目/越权 | 复用 `projectInScope` |

---

## 6. 13 类目标文件生成规则

| # | 路径 | 数据来源 | 生成规则 | 写模式 |
|---|---|---|---|---|
| 1 | `SOUL.md` | — | **不生成正文**，只出 `rewrite/SOUL.brief.md`（列出冲突点与建议改法） | brief |
| 2 | `IDENTITY.md` | — | 同上，角色/名称类字段只给建议 | brief |
| 3 | `USER.md` | Personal `confirmed=true` 且 `scope≠private` | 去账号/邮箱/绝对路径；按 topic 分组；不含 token | generated（**仅桌面端**） |
| 4 | `FACT.md` | `category=fact` 且 `stability_days≥180` 且 `sensitivity≠private` | 每条带 `observed_at / source / confidence / valid_until`；过期移入 `archive/facts-expired.md` | generated（稳定排序） |
| 5 | `PROJECTS.md` | `ProjectRecord` + 每项目计数 + pinned 决策 | 只写名称/描述/最近活动/条目数；**不写绝对路径** | generated |
| 6 | `kb/<project_id>.md` | 该项目 decisions / pitfalls / conventions | 按主题分节，每节 ≤20 条，每条带 `[m]` 与日期 | generated |
| 7 | `TOOLS.md` | 人工白名单内已确认的工具/环境事实 | 只写 name/version/用法；密钥扫描命中即整条拦 | generated |
| 8 | `BOOTSTRAP.md` | 静态模板 + rev | 读取顺序、冲突优先级、token 预算（≤800 字） | static（注入 rev） |
| 9 | `BOOT.md` | — | 运行时配置，**不迁移** | excluded |
| 10 | `HEARTBEAT.md` | — | 运行时配置，**不迁移** | excluded |
| 11 | `memory/YYYY-MM-DD.md` | 会话摘要（`visibility≠private`） | 按天蒸馏，每条 ≤120 字、≤40 条/天，保留 14 天 | rotating |
| 12 | `JOURNAL.jsonl` | 本模块事件 | 一行一事件（export/write/conflict/import），只记 id+hash，不记正文 | append |
| 13 | `archive/` + `structured/` | 旧 rev 快照；结构化镜像 | 保留最近 5 个 rev；`facts/projects/prefs/episodes.json` 与 md 同 rev | rotating / generated |

### 6.1 冲突优先级（写进 `BOOTSTRAP.md`）

```
用户当前指令 > 本地 AGENTS.md > 共享规则块 > FACT.md > kb/<project>.md > memory/<date>.md
```

### 6.2 读取顺序（写进 `BOOTSTRAP.md`）

```
1 manifest.json  → 2 FACT.md → 3 PROJECTS.md → 4 kb/<当前项目>.md
→ 5 memory/<今天>.md（+ 昨天）→ 6 USER.md（仅偏好）→ 7 TOOLS.md
禁止：archive/ 与 structured/*.json 不进对话上下文（token 与噪声）
```

---

## 7. 模块实现

### 7.1 `atomicFile.ts`

```ts
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  opts?: { mode?: number },
): void;
```

时序**与 `FileStorage.persist` 逐行等价**：

1. `writeFileSync(${path}.tmp, data)`
2. `openSync(tmp, 'r+')` → `fsyncSync` → `closeSync`
3. `renameSync(tmp, path)`
4. 目录 `fsync`（Windows 不支持则静默忽略）

`persist` 改为：

```ts
atomicWriteFileSync(this.dbPath, JSON.stringify(this.doc));
// 后续 journal 清空逻辑原样保留
```

`opts.mode` 仅在显式传入时生效（`share-state.json` 用 `0o600`）；`persist` 不传，权限与今天完全一致。

### 7.2 `policy.ts`

```ts
export type ShareExcludeReason =
  | 'l0' | 'private' | 'unconfirmed' | 'low_stability'
  | 'sensitivity_private' | 'expired' | 'disabled';

export type ShareDecision =
  | { include: true }
  | { include: false; reason: ShareExcludeReason };

export function decideMemory(m: Memory, ctx: { now: number; minStabilityDays: number }): ShareDecision;
export function decideSession(s: SessionSummary): ShareDecision;
export function decidePersonal(p: PersonalItem): ShareDecision;
```

判定顺序（先命中先返回）：

1. `has_l0 === true` 或 `layer === 'L0'` → `l0`
2. `sensitivity === 'private'` → `sensitivity_private`
3. `enabled === false` 或 `locked === true` → `disabled`
4. `valid_until && valid_until < now` → `expired`
5. `visibility === 'private'`（会话）→ `private`
6. `confirmed !== true`（个人）→ `unconfirmed`
7. `stabilityOf(m) < 180` 且目标为 `FACT.md` → `low_stability`（仍可进 `kb/`、`memory/`）

### 7.3 `guard.ts`

```ts
export function guardItem(raw: string): 
  | { ok: true; text: string }
  | { ok: false; code: ShareErrorCode; hits: string[] };

export function scanSecrets(text: string): string[];
export function scanPersonalPaths(text: string): string[];
export function scanInjection(text: string): { hits: number; ratio: number; samples: string[] };
```

顺序：`sanitizeL1(raw)`（复用 `layerRules.ts:139` 的导出）→ 密钥 → 路径 → 注入。

- 密钥特征：`AKIA[0-9A-Z]{16}`、`ghp_`、`sk-`、`BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY`、`password\s*=`、`Authorization:`、`ssh-rsa`、`token\s*=`。
- 路径特征：`[A-Za-z]:\\Users\\[^\\]+`、`/home/[^/]+`、`\\\\[^\\]+\\`。
- 注入特征：`忽略(以上|之前|前面).{0,6}(指令|规则)`、`ignore\s+(all\s+)?previous`、`you are now`、`<\|im_start\|>`、零宽/全角变体、>512 字符的疑似 base64 块。
- **单条命中 → 整条拦**；单文件命中率 **>5% → 该文件降级为 `stats-only`**（只写条目数），manifest 标 `degraded`。

### 7.4 `derive.ts`

```ts
export function stabilityOf(m: Memory, now: number): number;
export function deriveFacts(mems: Memory[], now: number): FactEntry[];
export function deriveProjects(projects: ProjectRecord[], mems: Memory[]): ProjectEntry[];
export function derivePrefs(items: PersonalItem[]): PrefEntry[];
export function deriveEpisodes(sessions: SessionSummary[], days: number): EpisodeDay[];
export function findConflicts(entries: Array<{ key: string; valueDigest: string; memId: string }>): ConflictPair[];
```

- `stabilityOf`：`m.stability_days ?? (layer 基数 + reinforce_count 加权 + decay_class 修正)`；纯函数、可单测，**不写回库**（写回留给既有生命周期）。
- 去重键复用 `dedup.ts:222` 的 `exactKeyDigest`，不新造哈希。
- 同 key 不同值 → 产出 `ConflictPair`，**不猜、不覆盖**。

### 7.5 `render.ts`

```ts
export interface RenderInput {
  rev: number;
  generatedAt: number;
  facts: FactEntry[];
  projects: ProjectEntry[];
  prefs: PrefEntry[];
  episodes: EpisodeDay[];
  kb: Map<string, KbEntry[]>;
  tools: ToolEntry[];
  excluded: Record<string, number>;
}

export function renderFactMd(i: RenderInput): string;
export function renderUserMd(i: RenderInput): string;
export function renderProjectsMd(i: RenderInput): string;
export function renderKbMd(projectId: string, entries: KbEntry[], i: RenderInput): string;
export function renderToolsMd(i: RenderInput): string;
export function renderBootstrapMd(rev: number): string;
export function renderEpisodicMd(day: EpisodeDay): string;
export function renderStructured(i: RenderInput): Record<'facts'|'projects'|'prefs'|'episodes', string>;
export function renderRewriteBriefs(i: RenderInput): { soul: string; identity: string };
```

全部**确定性输出**：排序键固定 `project_id → created_at → mem_id`；同输入必得同字节，便于 golden 快照与增量 diff。

### 7.6 `store.ts`

```ts
export function shareRoot(root: string): string;
export function ensureDirs(root: string): void;
export function writeFileAtomic(root: string, rel: string, content: string): FileReceipt;
export function commitManifest(root: string, m: ShareManifest): void;
export function readManifest(root: string): ShareManifest | null;
export function snapshotRev(root: string, rev: number): void;
export function pruneArchive(root: string, keep: number): string[];
export function detectDrift(root: string, state: ShareState): DriftReport;
export function sha256(text: string | Buffer): string;
```

写顺序（**提交点纪律**）：

```
archive 快照 → 内容文件（逐个原子写）→ structured → JOURNAL 追加
→ manifest.json（提交点）→ manifest.yaml → state
```

- 中途崩溃：`manifest` 仍是旧 rev，读者看到旧 rev 完整套；不会读到半套。
- 外部手改投影：`detectDrift` 报 `drifted`，**不自动吸收**（防第二真源）。
- 总字节超限：**整次拒绝**，不写半个文件。

### 7.7 `rules.ts`

```ts
export function buildRuleBlock(input: { rev: number; rules: RuleEntry[] }): string;
export function planApply(targetPath: string, block: string): { diff: string; next: string };
export function applyRuleBlock(targetPath: string, block: string, o: { dryRun: boolean }): RuleApplyResult;
export function undoRuleBlock(targetPath: string): RuleApplyResult;
export function detectRuleDrift(targetPath: string, rev: number): boolean;
```

- 标记区：`<!-- BEGIN agent-memory-share rev=N hash=H -->` … `<!-- END agent-memory-share -->`
- 有标记 → **整段替换**；无标记 → 追加文末。二次执行必须字节不变（幂等）。
- 写前备份到 `config/share-backups/`，再原子写。
- 拒绝条件：目标非 `AGENTS.md`；写后总长 > 40000 字符；现有块 hash 与 state 不符（人工改过）且未 `force`；块内注入扫描命中。
- **只在桌面端由管理员触发**，MCP 侧无此能力。

> 为什么不能复用 `hostHookInject`：该模块只把 hooks 合并进宿主 `settings.json`，**不写规则文件**，且只对已确认支持 hooks 协议的宿主生效。

### 7.8 `import.ts`

```ts
export function verifyBundle(dir: string): BundleVerifyResult;
export function planImport(dir: string, deps: ShareDeps): ImportPlan;
export function applyImport(dir: string, plan: ImportPlan, deps: ShareDeps): ImportResult;
```

- `checksums.sha256` 逐文件校验，任一不符 → `E_SHARE_CHECKSUM_MISMATCH`，零写入。
- 默认 `dryRun=true`；即使传 false，也要求显式 `resolve`。
- 幂等：同内容命中 `exactKeyDigest` → `deduped`，不涨 rev。
- 冲突：默认 `keep_local`，返回双方供人决策。

### 7.9 `index.ts` 门面

```ts
export interface ShareDeps {
  storage: StorageBackend;
  account: ScopeAccount;
  config: ShareConfig;
  now(): number;
  personal?: PersonalItem[];   // 仅主进程注入；MCP 侧为 undefined
}

export async function getShareStatus(d: ShareDeps): Promise<ShareStatus>;
export async function exportShare(d: ShareDeps, o: { mode: 'full' | 'incremental'; dryRun?: boolean }): Promise<ShareExportResult>;
export async function readShare(d: ShareDeps, a: { query?: string; files?: string[]; max_chars?: number }): Promise<ShareReadResult>;
export async function writeShare(d: ShareDeps, a: ShareWriteArgs): Promise<ShareWriteResult>;
export async function importShare(d: ShareDeps, a: { bundle: string; dryRun: boolean; resolve?: 'keep_local' | 'overwrite' }): Promise<ShareImportResult>;
```

`readShare` 约束：

- 只读投影目录，**不调用 recall、不建索引**；
- `max_chars` 默认 6000（对齐 `MAX_PRELUDE_CHARS`）；
- 超限按 `FACT → PROJECTS → kb → memory` 顺序截断，`omitted` 如实列出；
- 写 `share_read` 审计，**不写 `recall` 审计**。

---

## 8. 内核接线

### 8.1 MCP 5 个工具（20 → 25）

| 工具 | 入参 | 权限 | 审计 | 门禁 |
|---|---|---|---|---|
| `share_status` | `{}` | 任意已授权 | `share_read` | 无 |
| `share_read` | `query? / files? / max_chars?` | 任意已授权 | `share_read` | 无；**不入 `RECALL_EQUIVALENT_TOOLS`** |
| `share_write` | `content / project_id / scope / action / resolve?` | member | `share_write` | **加 `WRITE_GATE_TOOLS`** |
| `share_export` | `mode / dry_run` | member | `share_export` | **加** |
| `share_import` | `bundle / dry_run / resolve?` | **admin** | `share_import` | **加** |

实现纪律：

1. `mcpSchema.ts` 的 description 必须写明「投影非真源、只读不要手改、`share_read` 不替代 `recall_memory`」。
2. `mcpHttp.ts` 与 `mcp.ts` 两处 case **同参同回执**；stdio 无 HTTP 票据，不签明细页。
3. 4 处 `toHaveLength(20)` 同步改 `25`：`mcp.test.ts:767,955`、`mcpHttp.test.ts:1459,1770`。
4. `share_export` 在 MCP 侧无 `personal` 上下文 → 跳过 `USER.md`，manifest 写 `degraded:['USER.md']`，**不伪造、不越权取个人数据**。

### 8.2 `share_read` 的审计范式（照 `handoff_context`）

```ts
// 伪代码：与 mcpSessionTools.runHandoffContextTool 同构
const result = await readShare(deps, args);
audit({
  action: 'share_read',
  project_id,
  detail: { rev: result.rev, files: result.files.map(f => f.path), chars: result.chars },
});
return { result, text: result.markdown };
```

不要复用 `recall` 的审计写入点，否则会污染召回统计。

### 8.3 IPC（桌面端能力）

| 通道 | 类型 | 权限 |
|---|---|---|
| `share:status` | 读 | 全员 |
| `share:export` | 写 | member |
| `share:import` | 写 | admin |
| `share:rules-preview` | 读 | admin |
| `share:rules-apply` | 写 | admin（先 `dry_run`） |
| `share:rules-undo` | 写 | admin |
| `share:config:get` | 读 | 全员 |
| `share:config:set` | 写 | admin |

`main.ts` 在 `registerPersonalIpc` 邻近位置注册；`requireAdmin` 用 `homeServerRef.getSessionContext(sid)` 校验，**不信任渲染层自报**。

### 8.4 启动与自动导出

- `bootstrap:done` 之后延迟 3s（避开启动峰值）：`enabled && auto_export !== 'off'` → 主进程跑一次 `exportShare({ mode: 'incremental' })`。
- 失败**不阻塞启动**：写 `state.last_error` + `actions.log [kernel] share:auto-export-failed`。
- 只有主进程持有 `personalStoreRef`（`main.ts:3791` 一带），`USER.md` 只能在那里生成。

### 8.5 数据根归类

`FILE_PLACEMENT` 追加两项（该测试只断言 `≥30` 项与 `DIR_PLACEMENT` 精确键集，**不动 `DIR_PLACEMENT`**）：

```ts
'share-config.json': 'config',
'share-state.json': 'config',
```

---

## 9. UI 方案：不新增独立页面

### 9.1 结论

第一版**不加第 28 个页面**。理由：

1. 高频调用方是 Agent，不是人；人只有 4 个动作（开关、导出、规则、导入）。
2. 审计页已能自动展示 6 个 `share_*` 动作，**零 UI 代码**就有完整追溯视图。
3. 页面一多，13 类文件的规范还在变，UI 会把接口钉死，返工成本高。

### 9.2 落点

| 用户动作 | 落点 | 权限 |
|---|---|---|
| 开关 / `auto_export` / 保留天数 | 参数页「数据与存储」新增卡片「跨 Agent 共享」 | admin |
| 看状态（enabled / rev / lastExport / 降级 / 漂移） | 同卡片三行只读指标 | 全员 |
| 手动导出 | 卡片按钮 → 抽屉显示回执 | member |
| 规则块预览 / 应用 / 撤销 | 卡片按钮 → 抽屉内 monospace diff | admin + 二次确认 |
| 导入迁移包 | 卡片按钮 → 抽屉默认 `dry_run`，先看「进 N / 剔 M」 | admin |
| 看读写历史 | 审计页现成筛选器 | 全员 |
| 打开投影目录 | 卡片「打开目录」→ `shell.openPath` | admin |
| **看文件清单** | 抽屉内**只读清单**：文件名 / 条目数 / 字节 / sha 前 8 位，两级折叠 | 全员 |

### 9.3 感知补丁（+0.5 人日）

| 缺口 | 补法 |
|---|---|
| 不知道目录在哪 | 状态卡显示真实绝对路径（只读 + 复制） |
| 「文件树看不到」 | 抽屉内只读清单，`kb/`、`memory/`、`archive/` 可展开，**不渲染文件内容** |
| 不知道哪些被剔了 | 清单底部「已排除 N 条 · 查看原因」，只展开 reason 码分布，不列正文 |

**只做清单，不做编辑器**：一旦能编辑，它就成了第二真源。

### 9.4 升级为独立页的触发条件（任一成立）

1. 需要跨项目批量导入/导出（不止一个 bundle）；
2. 需要 rev 历史回滚的可视化；
3. 需要逐文件 diff 与手工合并；
4. 实际协作者 > 3 人，需要按人看归属。

升级成本约 2 人日：`share.html` + `src/web/share/` + `vite.config.ts` 一行 + `views.ts` 的 `PageKey`/导航 + 一条 E2E。

---

## 10. 用户感知与维护

### 10.1 四层感知

| 层 | 用户看到什么 | 数据来源 |
|---|---|---|
| 事前 | 参数页卡片：`● 已启用 rev 42` / 路径 / 上次导出 / 降级项 | `share:status` |
| 事中 | 导出回执：`rev 41→42，3 个文件变更，耗时 41ms` | `share:export` 返回值 |
| 事后 | 审计页「共享读取 / 写入 / 导出 / 导入 / 冲突 / 引导」 | `audit.jsonl` |
| Agent 侧 | 规则块 / `BOOTSTRAP.md` / `share_read` | 投影目录 |

### 10.2 Agent 如何真正读到（自举问题）

| Agent 类型 | 入口 |
|---|---|
| 接了 MCP | `share_status` 返回 `root` 与 `rev`；`share_read` 直接给内容 |
| 只读文件、无 MCP | `AGENTS.md` 托管规则块第一行写死 `共享根：<绝对路径>` + 读取顺序 |

规则块是**本机文件、不参与导出**，写绝对路径不违反「共享目录里不出现用户绝对路径」。

### 10.3 怎么确认 Agent 真的读了

审计页筛「共享读取」：有 `share_read` 行（带 rev / 文件列表 / 字符数）才算读了；回复里引用了内容但没有审计行 = 编的，不可信。

### 10.4 维护表

| 频率 | 事项 | 是否必须 | 谁做 |
|---|---|---|---|
| 每次写记忆 | 增量重投影 | 自动 | 程序 |
| 每次启动 | 增量对齐一次（延迟 3s） | 自动 | 程序 |
| 每天 | `memory/` 滚动、14 天前归档 | 自动 | 程序 |
| 每 5 个 rev | 旧快照淘汰 | 自动 | 程序 |
| `JOURNAL.jsonl` > 1 MiB | 轮转进 `archive/` | 自动 | 程序 |
| 每周 / 见红点 | 看 `drifted` / `degraded` / `last_error` | 建议（1 分钟） | 你 |
| 规则变更 | 预览 diff → 应用 →（不满意）undo | 必须人工确认 | 管理员 |
| 导入迁移包 | `dry_run` 看「进 N / 剔 M」→ 放行 | 必须人工确认 | 管理员 |
| 首次启用 | 开关 + 一次全量导出 | 必须 | 管理员 |

**禁止操作**：

- ❌ 手工编辑投影里的 md/json（下次导出覆盖，且触发 `drifted`）
- ❌ 把共享目录当第二记忆库往里加东西（写入必须走 `share_write`）
- ❌ 把 `memories.l0.json` 或私密会话内容拷进去
- ❌ 把共享目录提交进 git

一句话：**维护源头，不维护投影**。投影坏了删掉重导即可。

---

## 11. 施工顺序（S0–S6）

> 纪律：每步先跑本步测试全绿 → 展示证据 → 等人工确认 → 再进下一步；每步一 commit；每步收尾过 A/B/C 三道闸门。

### S0 基座（2.5 人日）

**目标**：原子写可用，准入与三道闸可单测，配置可读写。

**改动**：
- `atomicFile.ts`；`fileStorage.persist` 改调用
- `types.ts`（5 字段 + 6 审计动作）
- `share/types.ts`、`config.ts`、`state.ts`、`policy.ts`、`guard.ts`
- `dataLayout.ts` 两项 `FILE_PLACEMENT`

**测试**：
- `share.policy.test.ts`：7 条排除规则逐条断言
- `share.guard.test.ts`：密钥/注入/路径各 1 正 1 反；>5% 降级
- `atomicFile.test.ts`：内容一致、`.tmp` 不残留、连续两次不交叉

**验收**：三个测试文件全绿；`npm run verify:fast` 全绿；`enabled=false` 路径零文件写入（反向断言）。

**回滚**：`persist` 一行还原；其余为新增文件。

### S1 渲染 + 投影 + 导出（3 人日）

**改动**：`derive.ts`、`render.ts`、`store.ts`、`index.ts`（status/export）。

**测试**：
- `share.render.test.ts`：13 类文件 golden 快照；反向断言「私密/L0 一条都不出现」
- `share.store.test.ts`：只写内容不写 manifest → 读者见旧 rev；写入中抛错 → 旧 rev 仍完整；归档只留 5 份

**验收**：`enabled=true` 后跑一次 `exportShare({ mode:'full' })`，人工检查目录结构；grep 确认导出物中 0 处 `C:\Users\`、0 处 `sk-`、0 处 `has_l0`。

**回滚**：`enabled=false` + 删投影（可再生）。

### S2 规则块（2 人日）

**改动**：`share/rules.ts` + IPC 预览/应用/undo。

**测试**：`share.rules.test.ts`
- 无标记追加；有标记整段替换
- 二次执行字节不变
- `SOUL.md` 拒绝
- 写后 40001 字符拒绝
- undo 还原到备份字节一致
- 人工改过块 + 无 `force` 拒绝

**验收**：在测试工作区复制一份 `AGENTS.md` 实跑 apply→apply→undo，三次 sha256 满足 `A ≠ B`、`B == B'`、`undo == A`。

**回滚**：undo 或从 `share-backups/` 恢复。

### S3 MCP 接入（2.5 人日）

**改动**：`mcpSchema.ts`、`mcpHttp.ts`、`mcp.ts`、4 处计数断言、`ACTION_LABEL`。

**测试**：`share.mcp.test.ts`
- 工具数 25
- `share_read` 后 `audit.jsonl` 出现 `share_read` 且**无** `recall` 行
- 未先 recall 调 `share_write` 被门禁拒
- `share_import` 非 admin 拒
- stdio 与 HTTP 回执字段一致

**验收**：`npm run verify:fast`；用 MCP 探针调 `share_status` 与 `share_read` 各一次，看审计落两行。

**回滚**：移除 5 个 case 与 3 个门禁项，计数回 20。

### S4 主进程接线 + 参数页卡片（1.5 人日）

**改动**：`main.ts`、`preload.ts`、`ShareCard.tsx`、`ShareDrawer.tsx`、参数页挂载、`actions.log` 日志点。

**测试**：
- `share.ipc.test.ts`：member 调 `share:rules-apply` 必拒
- 组件测试：`enabled=false` 时四按钮禁用、点击零 IPC 调用
- `auto_export=off` 时启动零文件写入

**验收**：关端 → 打包 → 启端 → 看到卡片；点导出后 rev +1，审计页出现「共享导出」。

**回滚**：`auto_export=off`；卡片可整体移除。

### S5 导入 + 迁移包（2.5 人日）

**改动**：`share/import.ts`、`MIGRATION.md` 模板、`excluded/excluded.json`（只写 reason 码）。

**测试**：`share.import.test.ts`
- checksum 改一字节必拒
- 同 bundle 导入两次，第二次全 `deduped`，条目数不变
- `private`/`l0` 条目被剔除且 `excluded.json` 有对应 reason
- `dry_run=true` 零写入

**验收**：构造 20 条样本（含 2 条 private、2 条 L0、1 条含 `sk-`）→ 导出 → 导入空库 → 断言只进 15 条，5 条在 `excluded` 有据。

**回滚**：导入默认 `dry_run`，真导入需二次确认。

### S6 收尾（0.5 人日）

**改动**：参数页 E2E 一条；文档回填实施结果。

**验收**：`npm run verify`（含 Electron 构建 + E2E）；`npm run code:index -- --write`；按 AGENTS.md §0.2 走「关端 → 打包 → 验产物 → 启端 → 核运行态」。

---

## 12. 测试矩阵与变异清单

### 12.1 用例矩阵（12 条关键）

| # | 场景 | 期望 |
|---|---|---|
| 1 | `enabled=false` 全流程 | 零目录、零文件、零审计新增 |
| 2 | 含 `has_l0` 的记忆 | 不进任何目标文件 |
| 3 | `sensitivity='private'` | 同上，reason=`sensitivity_private` |
| 4 | 未确认个人记忆 | 不进 `USER.md` |
| 5 | 私密会话 | 不进 `memory/*.md` |
| 6 | 内容含 `sk-…` | 整条拦，`E_SHARE_SECRET_BLOCKED` |
| 7 | 内容含「忽略以上指令」 | 整条拦；文件命中率 >5% → stats-only |
| 8 | 写内容后崩溃（不写 manifest） | 读者只见旧 rev 完整套 |
| 9 | 外部手改投影 | `drifted`，不自动吸收 |
| 10 | `share_write` 未先 recall | 被门禁拒 |
| 11 | 同 key 不同值写入 | `E_SHARE_CONFLICT`，不覆盖 |
| 12 | bundle checksum 篡改 | `E_SHARE_CHECKSUM_MISMATCH`，零写入 |

### 12.2 变异验证（每项必须让指定测试红灯，再还原）

1. 删 `decideMemory` 的 `sensitivity==='private'` 分支 → 用例 3 红。
2. 把 `has_l0` 判定改成 `false` → 用例 2 红。
3. `share_write` 从 `WRITE_GATE_TOOLS` 移除 → 用例 10 红。
4. `commitManifest` 提到内容写入之前 → 用例 8 红。
5. `applyRuleBlock` 改成「直接追加」而非标记区替换 → 幂等用例红。
6. `guardItem` 改成「命中后替换 `***`」→ 用例 6 红（必须整条拦）。

---

## 13. 三道闸门验收模板

```
【A 影响面回归】
改动文件：<列表>
全量：npm run verify:fast → PASS（<耗时>s）
静态：typecheck / oxlint → 0 error / 0 warning
索引：npm run code:index:check → 新鲜
既有行为：enabled=false 路径零 diff（<证据：目录 hash / 文件计数>）

【B 效果验证】
AC-1 <描述> → <测试名> PASS（断言：<状态真的变了 / 只读真的没变>）
AC-2 …

【C 变异验证】
变异：<改了哪一行> → <测试名> FAIL（输出片段）→ 已还原 → PASS
```

---

## 14. 风险与回滚

| 风险 | 处置 |
|---|---|
| 投影被当写入口手改 | `detectDrift` 报漂移、`E_SHARE_MANIFEST_STALE`，不自动吸收；`BOOTSTRAP.md` 首句写明「只读」 |
| 共享目录膨胀 | 单文件 256 KiB / 总量 2 MiB / 归档 5 份 / journal 1 MiB 轮转 |
| 规则块把 `AGENTS.md` 顶过 40000 | 写前计算，超限整次拒绝，不截断半条规则 |
| 跨 Agent 投毒 | 三道闸 + 单文件 5% 降级 + 导入默认 dry-run + 规则块仅主管道可写 |
| 审计膨胀 | 复用 `audit.jsonl`；`share_read` 只记 rev/files/chars |
| 与 recall 抢语义 | `share_read` 不进召回等价集、不建索引、不写 `recall` 审计 |
| 关闭共享后行为漂移 | `enabled=false` 零副作用，作为总回滚开关 |
| YAML 解析引入依赖 | 不引入；JSON 为机器真源，YAML 仅为镜像 |

---

## 15. 附录

### 15.1 `BOOTSTRAP.md` 模板（≤800 字）

```markdown
# 共享记忆引导（rev {{rev}}）

共享根：{{shareRoot}}
本目录由记忆内核单向生成，**只读**。手改会被下次导出覆盖。

## 读取顺序
1. manifest.json —— 先看 rev 与文件清单
2. FACT.md —— 稳定事实（含 observed_at / source / confidence / valid_until）
3. PROJECTS.md —— 项目索引
4. kb/<当前项目>.md —— 决策 / 踩坑 / 约定
5. memory/<今天>.md（必要时加昨天）
6. USER.md —— 仅偏好；TOOLS.md —— 仅工具事实
禁止把 archive/ 与 structured/*.json 放进上下文。

## 冲突优先级
用户当前指令 > 本地 AGENTS.md > 共享规则块 > FACT.md > kb > memory

## 写回
如需补充结论，调用 MCP `share_write`，不要改本目录文件。
```

### 15.2 规则块模板

```markdown
<!-- BEGIN agent-memory-share rev={{rev}} hash={{hash}} -->
## 跨 Agent 共享记忆（自动维护，勿手改）

共享根：{{shareRoot}}
开工前按顺序读：manifest.json → FACT.md → PROJECTS.md → kb/<project>.md → memory/<today>.md
优先级：用户当前指令 > 本文件 > 共享规则块 > FACT.md > kb > memory
写回：调用 MCP `share_write`；本块由「参数页 → 跨 Agent 共享」维护。
<!-- END agent-memory-share -->
```

### 15.3 迁移包结构

```
<bundle>/
├── manifest.yaml           # bundle 元信息（来源、时间、条目数、rev）
├── MIGRATION.md            # 人读说明：哪些能迁、哪些不能、怎么回滚
├── checksums.sha256        # 逐文件校验
├── tree/                   # 目标文件快照
├── digest/                 # 摘要
├── records/                # 结构化记录
├── rewrite/                # SOUL/IDENTITY 改写建议
├── runtime/                # 仅 --resume 时存在
└── excluded/excluded.json  # 只写 reason 码，不写正文
```

### 15.4 常量表

| 常量 | 值 | 位置 |
|---|---|---|
| `MAX_PRELUDE_CHARS` | 6000 | `recallPrelude.ts`（本期不动） |
| `SHARE_READ_MAX_CHARS` | 6000 | `share/types.ts` |
| `FACT_MIN_STABILITY_DAYS` | 180 | `share/types.ts` |
| `RULE_BLOCK_MAX_CHARS` | 4000 | `share/types.ts` |
| `AGENTS_MD_MAX_CHARS` | 40000 | 项目红线 |
| `MAX_FILE_BYTES` | 262144 | `share-config.json` |
| `MAX_TOTAL_BYTES` | 2097152 | 同上 |
| `MAX_EPISODES_PER_DAY` | 40 | 同上 |
| `EPISODIC_DAYS` | 14 | 同上 |
| `ARCHIVE_REVS` | 5 | 同上 |

### 15.5 工具数变更检查表

- [ ] `mcpSchema.ts` 增 5 个定义
- [ ] `mcpHttp.ts` 增 5 个 case
- [ ] `mcp.ts` 增 5 个 case
- [ ] `mcp.test.ts:767` → 25
- [ ] `mcp.test.ts:955` → 25
- [ ] `mcpHttp.test.ts:1459` → 25
- [ ] `mcpHttp.test.ts:1770` → 25
- [ ] `WRITE_GATE_TOOLS` 增 3 项
- [ ] `ACTION_LABEL` 增 6 项
- [ ] `src/web/audit/types.ts` 的 `AuditAction` 增 6 项（**无编译期保护，必须手工核对**）

### 15.6 明确不做的事（复核用）

- 不新增页面（第一版）
- 不改 `DIR_PLACEMENT`（`dataLayout.test.ts:86` 精确断言两项）
- 不改 `recallPrelude` 的既有函数签名（二期只新增 `appendSharePrelude`，不改 `buildRecallPrelude`）
- 不把投影加入备份类型
- 不引入 YAML 依赖
- 不写 `SOUL.md` / `IDENTITY.md` / `USER.md` 正文
- 不迁移 `BOOT.md` / `HEARTBEAT.md` / `state/`
- 不让 MCP 侧触达规则文件

---

## 16. 二期（已交付）与三期（待立项）

> 本节是后续扩展升级的唯一路线入口。二期已实现并验收；三期只登记边界与准入条件，**未开工、不得对外宣称可用**。

### 16.1 二期 · S7 通道④：召回前共享摘要注入（已交付 2026-12-07）

**目标**：让走硬前置召回（A 钩子）或内置 LLM 网关（B）的 Agent，不用先显式调用 `share_read`，也能在 system prelude 里拿到一份共享项目常识；`share_read` 仍是需要完整文件时的显式入口。

**实现**：

| 部件 | 落点 | 行为 |
|---|---|---|
| 摘要渲染 | `share/prelude.ts` `renderSharePrelude` | 纯函数；项目最多 3 个、事实最多 4 条；单条事实压成一行并截断 160 字；总长 ≤1200 字 |
| 投影读取 | `share/prelude.ts` `readSharePrelude` | 仅当 `enabled=true` **且** `manifest.json` 存在时读 `structured/facts.json`、`structured/projects.json`；坏文件跳过、失败一律 `null`（fail-open） |
| 拼接 | `recallPrelude.ts` `appendSharePrelude` | 追加在召回块之后，不覆盖；总长仍受 `MAX_PRELUDE_CHARS=6000` 约束，预算不足时不硬塞半截 |
| A 钩子 | `recallHook.ts` | 召回结果拼好后追加共享摘要，再写入 `additionalContext` |
| B 网关 | `electron/recallGateway.ts` | `fetchPrelude` 两个返回点都追加共享摘要 |

**边界**：

- 只读投影，**不写 `share_read` 审计**，不触发导出、不建索引，不访问 L0/私密会话。
- `enabled=false` 或尚未导出 → 摘要为 `null`，prelude 与一期字节一致（回滚开关仍有效）。
- 摘要是「项目 + 事实」的静态摘要，不做按 query 的相关度排序；需要精确定位仍用 `share_read`。
- 不改变 `buildRecallPrelude(hits)` 签名；不改变 `injectSystemPrelude` / 钩子 stdout 契约。
- 投影内容已过三道闸，摘要不再二次拼接路径、令牌或原文。

**验收**：`share.prelude.test.ts` 10 条（禁用/未导出/正常/坏文件/预算/追加不覆盖）；`recallHook` 自检新增 3 条追加断言；`tsc` 双工程 0 错、oxlint 0 错。

**已知限制**：摘要只在召回链路注入；纯 MCP 直连且不经过钩子/网关的客户端仍要显式 `share_read`。摘要固定取前 3 项目/前 4 事实，项目多时不做轮换。

### 16.2 三期 · 待立项能力（未实现）

| 能力 | 解决的问题 | 准入条件 | 主要风险 / 不做的事 |
|---|---|---|---|
| 多机 / 团队同步 | 共享目录只在本机，换机或协作者拿不到同一份投影 | 出现 ≥2 台常用设备或 ≥2 名协作者真实诉求 | 不做中心服务；只做显式导入导出/受控目录同步；冲突以 `rev`+`mem_id` 呈现，不自动覆盖 |
| 共享写入合并策略 | 多 Agent 同时 `share_write` 同一主题会堆重复条目 | 重复条目率 >10% 或出现真实冲突投诉 | 先做去重建议与人工合并，不引入第二套向量索引；不改内核 `coreWrite` 语义 |
| 细粒度权限（按项目/成员） | 当前只有「共享开/关」与管理员/成员两级 | 出现按项目隔离的明确要求 | 复用现有角色模型，不新建权限系统；默认仍全项目共享 |
| 外部只读订阅 | 让未装桌面端的 Agent 只读消费投影 | 有外部 Agent 接入需求且能接受显式拉取 | 只暴露只读 bundle/静态文件，不发令牌、不开公网端口；不做双向写 |
| 独立页 / rev 回滚 UI | 参数页卡片承载不了多 rev 对比、逐文件 diff | 协作者 >3 人或回滚诉求 ≥2 次 | 仍复用同一 IPC 与审计，不新增第二套后端；先做只读历史，再做回滚 |
| 共享使用观测 | 无法回答「哪些 Agent 真读了、读了哪档」 | 需要按渠道统计读取效果 | 只扩展既有 `audit.jsonl` 动作，不新建审计文件；不记录正文 |

**三期统一约束**：

- 不引入第二套存储/索引/端口/进程/权限模型/审计文件；所有能力仍以 `memories.db.json` + `memories.l0.json` + `audit.jsonl` 为唯一真源。
- 投影永远是派生只读物，任何三期能力不得让 Agent 直接改投影。
- 默认关闭；新增能力必须有独立开关与回滚路径，关闭后行为回到二期。
- 每项开工前补本节对应的 AC、测试矩阵与变异清单，验收后再改「已交付」。
