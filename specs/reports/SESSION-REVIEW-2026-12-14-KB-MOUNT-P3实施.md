# SESSION-REVIEW-2026-12-14 · KB-MOUNT P3 实施（出站预留）

真源：`specs/tasks/KB-MOUNT-v1.md` §5 / §2.1 / §2.4-5；批次117（`specs/code-map.md`）。

## 现象与真正根因

- 用户指令「继续P3」，承接已交付的 P1（只读内核）、P2（向量+混合检索），按 §13.3 顺序推进出站预留。
- 一眼看 P3 像是「把笔记写回去」的功能，但**真正根因是风险而非能力**：规格 §5 用一整章讲「默认关、永不出口、先确认、可撤销」，说明 P3 的交付物是**一套能被审计、能被撤销、默认不动外部系统的出站闸门**，写回只是闸门后的一个 POC 动作。因此实现顺序是「策略闸 → 令牌 → 快照 → 审计 → 最后才是写回」，不是反过来。
- 上一轮 P2 复盘沉淀行曾写「已写 mem」但无真实回执：本轮核对 transcript，两次 `write_memory` 分别失败于 `MCP error -32603: Private Executor operation failed` 与 `HTTP 500`，无合法 mem_id；已按 hook 要求把那行改写为「记忆写回挂起（未落账）」，不冒充已落账。

## 排查弯路

1. `egressPolicy.ts` 首版把 `require_confirm` 写成 `raw.require_confirm !== false`，测试传入 `false` 后 C1 用例失败。起初想改测试断言，但核对 §5.5「P3 只做 preview + confirm」后确认是**实现缺陷**：允许关确认等于「无 token 也能 apply」，直接违反 §2.4 不变量 5。改为恒 `true`，测试不动。
2. L0 密文拦截用例首版假信封缺 `alg: 'AES-256-GCM'`，`isSealedL0` 判非法而放行。补字段后通过——不是实现问题，是不能凭「长得像密文」就当密文，必须满足真信封格式。
3. `egress.test.ts` 的能力矩阵用例给 feishu 传了 obsidian 的启用配置，preview 直接 DISABLED 拒绝。改为显式给 feishu 开配置，才真正测到「preview 允许、apply 被能力闸拒」。
4. 类型检查报 `EgressMode` 含 `auto` 不能赋给 `'preview'|'confirm'`：不是加类型断言绕过，而是在 `previewEgress` 里显式把 auto 降级为 preview（§5.5 的真实业务规则），与 `normalizeEgressConfig` 口径一致。

## 修复与防复发

- **新增 4 个源文件**（`egressPolicy.ts` / `egressPlan.ts` / `egressJob.ts` / `egress.ts`）+ 2 个测试文件；既有文件仅 3 处纯追加：4 个 `kb.egress.*` 审计动作枚举、1 个 `egress.json` 旁表文件名、4 行 P3 导出。Memory 主表与既有旁表零改动。
- **A 闸门**：双 tsconfig 0 error；知识库 12 测试文件 149 例全绿（P1 73 + P2 52 + P3 24）。
- **B 闸门**：C1 新装四目标全关 / auto 降级 / 关确认被拒；C2 private、L0 信封、令牌/密钥、绝对路径、类别白名单逐条拦且 hits 不含原文；C3 preview 零 `readNote`/`writeNote`、目标内容不变；C4 无/错/过期/一次性 token 全拒；C5 apply 只追加标记块不覆盖、undo 恢复原文、快照恒 ≤5 版；C6 四类审计进 audit 且 detail 不含正文；能力矩阵挡住飞书/Notion/IMA 的 apply。
- **C 闸门**：三处变异均实测「红灯 → 还原绿灯」，`diff` 全空——① 默认 `enabled=true` → C1 三例红灯；② 去掉 token 过期校验 → C4 过期例红灯；③ undo 不写回原文 → C5 恢复例红灯。
- **防复发**：默认关与确认闸写死在归一化函数里（不信任外部配置）；L0 密文在三道闸之前扫原文（防被脱敏掩码后漏判）；token 校验即消费（防重放）；审计只记 id/计数/哈希/路径（防正文经审计泄漏）；P3 不接 auto（防止「预览」被静默升级成「自动写回」）。

## 遗留与下一步

- **P3 未闭环项**：真 Obsidian 写回需主进程按 vault 路径装配 `readNote`/`writeNote`，内核只留接口；未装配时 apply 走能力闸拒绝，不会静默写内存假装成功。IPC 与知识库页面仍未接（出站卡片在设计稿、运行时未落地）。P3 只做 Obsidian 标记块 POC，不改 frontmatter、不整篇覆盖。
- **P4/P5/P6 需人工闸门**：Notion OAuth 同意、飞书 user OAuth + 租户授权、前 10 次写回人工确认与冲突裁决口径——方案明确不能全自动实施。
- **P7（IMA）** 接口与配额未验证，方案明确不排工期承诺。
- **打包闭环**：关端（PID 16844，8200–8204 全部释放）→ `npm run package` 成功（EPERM 自动改目录再收口到固定 `release/installer`）→ 验产物通过（安装包 642,902,355 B / sha256 `606c41f9…`；`package.json` 指纹 `21efa5a3…` 未变；`main.cjs` 与包内 `9a1ca6fd…` 逐字节一致）→ **启端失败**：打包后的 GUI 进程在非交互会话中退出、8200–8204 未监听、`/api/health` 无回包，进程查询为 `NO_APP_PROCESS`；后台启端任务 `RXsjHC` 最终回执为 322 ms、exit 0、stdout/stderr 全空，进一步确认 GUI 在非交互会话静默退出。与上一轮 P2 同一现象，按既有口径判为会话形态限制，不判产物损坏；运行态本轮**未核实**，需在有桌面会话的环境手工启动复核。
- 本轮 commit/push 按历史约定需用户明确确认，尚未执行。

沉淀：**记忆写回挂起（未落账）** —— 本轮两次 `write_memory` 回执均为失败：第一次 `MCP error -32603: Private Executor operation failed`，第二次 `Failed connecting via streamable-http (HTTP 500)`；无合法 `mem_id`，不予验真，待服务恢复后补写。

经验教训（待落账内容）：出站能力的交付物是「默认关、可审计、可撤销」的闸门，写回只是闸门后的 POC 动作；默认关与确认闸必须写死在归一化层而不信任外部配置，否则「关确认」等于绕过不变量；token 校验即消费、审计只记 id/计数/哈希/路径，是防重放与防正文泄漏的两条底线。
