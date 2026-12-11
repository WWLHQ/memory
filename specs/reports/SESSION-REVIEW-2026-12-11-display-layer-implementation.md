# 会话复盘：展示层共享与功能权限分层（实现阶段）

- 日期：2026-12-11（北京时间）
- 触发：用户审完 `需求规格书_展示层共享与功能权限分层.md` 后回复「确认，开始实施」
- 范围：批次85 规格落地（展示层换尺，写权限不动）

## 1. 现象与真正根因
表层：member 登录反思页 0/空、反馈页查询列 `[已脱敏]`、会话覆盖计数偏小。
真根因：展示层读口复用了写权限归属尺（`memoryVisibleToSession` / `auditVisibleToSession` / `auditInAccountScope`），凡 `user_id !== 当前用户` 即挡掉或脱敏；而产品定义里成员是日常账号，团队/项目级展示数据应为同一份全量集合。不是"没数据"也不是"没接通"——真库里 11 条反思运行（u1/admin）、全部 e1/t1，只是被归属尺过滤成 0。

## 2. 走过的弯路
- 上一轮曾建议"切 admin 账号看反思"，被用户纠正——那是把展示层读口径与后台权限归属混为一把尺。
- 本轮实施前先直查真库：反思审计/runs 全带 e1/t1 → 换尺后可放行；会话 2148 条 visibility=project + 1279 条 private（owner=u1）→ 私人池必须保留隔离；记忆全在 P1/P_SYSTEM（团队池）→ 展示尺不需要按 project_id 二次判池。
- reflectIpc 的 run fixture 原先缺 `enterprise_id/team_id`（真实 run 都带），换尺后 fail-closed 全挡；定位为测试数据不真实，补字段而非放宽尺。

## 3. 修复点与防复发
- 新增 `displayVisibleToSession`（`src/shared/memoryOwnership.ts`）：租户边界 fail-closed + 私人池（kind=user / visibility=private 他人）隔离 + 其余放行；接口 `DisplaySession` 同时兼容 `SessionTenant`/`ScopeAccount`。
- 展示层读口换尺：reflectIpc history/slo/proposals、storageIpc queryAudit 系列/listMemories 系列（去 sanitize）、home/server.ts queryAudit/listMemories/countAudit、sessionStore coverage/projects/health；写侧 approve/writeback/persist/L0/生命周期 apply 一律不动。
- 防复发：原 `memoryVisibleToSession` / `auditVisibleToSession` / `sanitizeAuditForSession` 语义保留给非展示层；展示层用独立函数，杜绝"改展示权限顺手放开写权限"。AC-3/AC-4 反向断言 + 变异验证钉住边界。

## 4. 遗留项与下一步
- 本轮未提交（用户只说"开始实施"，未说提交推送）；等实测确认后再 commit/push。
- 成员写权限未放开（approve/L0/参数等仍 admin），符合规格；若后续要放开执行权需另开规格修订旧稿 §1.1。
- 交付闭环已完成：关端→重打包→验产物→启端→核运行态全过；L0 重启默认锁定属预期安全行为。

沉淀：展示层读权限与写权限必须分两把尺——展示可共享、私人池与租户仍隔离，写权不动；换尺用独立纯函数而非修改原归属函数。
