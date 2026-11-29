# 批次58 手动测试报告：Qoder 召回气泡去三角 + Reflect 规划文档

- **日期**：2026-11-28（北京时间）
- **安装包**：`release/installer/MultiAgent Memory-0.1.0-setup.exe`
- **大小**：129,480,237 B（约 129.5 MB）
- **SHA256**：`318B9645E980F7903B26C657AF729F8AC7AEE6C416BD0D5E50DBEC693E94A9C2`
- **产物一致性**：`dist-electron/main.cjs` 与安装目录内 `resources/app.asar.unpacked/dist-electron/main.cjs` 的 SHA256 均为 `776EE1D301B24B1BD118E620591ACB544DFC19678869655084015E1B7F4EEB97`，逐字节一致；主进程含 `buildRecallBubbleSummary` 与 Reflect 规划边界标记；`git diff -- package.json` 为空。
- **运行态**：2026-11-28 22:29（北京时间）启动新端，`main.log` 出现 `bootstrap:done`；8200/8201/8202/8203/8204 全部 LISTENING。`get_write_status` 返回 `l0_unlocked:false`、`writeDek_present:false`、`pending_count:0`，符合重启后默认锁定的安全预期。

## 用户需求 → 落地

| # | 需求 | 落地 |
|---|------|------|
| 1 | Qoder 回显为默认收起的气泡折叠卡 | Qoder 系及 `X-Memagent-Render: fold` 客户端直接进入 `bubble-details`，返回真 `<details>/<summary>`；`display.card=null`，不依赖 `show_widget` |
| 2 | 摘要左侧黑色三角去掉 | 气泡 summary 以 `🧠 Memory` 开头，不含 `▶`；纯文本兜底 `display.line` 保持不变，避免误伤其它客户端 |
| 3 | 摘要数据接真实数据 | 新增 `buildRecallBubbleSummary()`：命中/背景/省量取 `RecallResult`，金额取 `RecallHint.money`，今日/全部次数取 `rollup`，告警取 `recallWarnings()` |
| 4 | 分析 Hindsight 式 Reflect | 核对当前能力边界：仓库没有跨记忆 Reflect 运行时；单条精炼、策略进化、Stop 复盘钩子均不等于 Reflect |
| 5 | 把 Reflect 补进召回工具文档并给详细方案 | 更新 `recall_memory` 工具描述与 `specs/recall-echo-contract.md` §0.1；新增 `specs/tasks/REFLECT-MEMORY.md`（输入输出、多轮检索、证据白名单、冲突处理、安全、预算、审计、R0-T 全真回显、R0–R11、反馈/净化/生长/生命周期闭环、测试评估与回滚） |
| 6 | 重新打包 | 关旧端 → NSIS 打包 → 校验安装包与主进程产物 → 启动新端 → 核对端口、日志与真实 MCP 召回 |

## 改动清单

- [recallInsight.ts](../src/core/memagent/recallInsight.ts)：新增真实摘要构建函数，气泡 summary 改用该结果。
- [mcpRecall.ts](../src/core/memagent/mcpRecall.ts)：Qoder/fold 客户端直接路由到 `bubble-details`，legacy 档保留。
- [mcpHttp.ts](../src/core/memagent/mcpHttp.ts)：同步气泡回显指令，富媒体卡契约不变。
- [mcpSchema.ts](../src/core/memagent/mcpSchema.ts)：召回工具说明增加 Reflect 规划边界，禁止声称已调用未注册工具。
- [recallInsight.test.ts](../src/core/memagent/__tests__/recallInsight.test.ts)：真实摘要、无三角、零命中、未设单价、告警与输入变异。
- [mcpHttp.test.ts](../src/core/memagent/__tests__/mcpHttp.test.ts)：Qoder/qoder-cn/fold 身份进入真气泡档。
- [recall-echo-contract.md](../specs/recall-echo-contract.md)：Recall/Reflect 边界、判档链与回显契约。
- [REFLECT-MEMORY.md](../specs/tasks/REFLECT-MEMORY.md)：详细实施方案，仅规划，不注册可执行工具。
- [AGENTS.md](../AGENTS.md) / [code-map.md](../specs/code-map.md)：维护指针、边界与验证证据。

## 三道闸门证据

| 闸门 | 证据 |
|------|------|
| A 影响面回归 | typecheck 通过；oxlint 全仓 0 errors（2 个既有 Workspace.tsx warnings），受影响 6 文件单独检查 0 warnings/0 errors；test:tools 17/17；索引新鲜；no-demo 与 test-noise 通过。8 分片串行全量回归 **343 文件 / 4392 例 / 0 失败 / 0 重试**。单 worker 覆盖率复跑 **343 文件 / 4392 例全绿**，Statements 81.63%、Branches 74.21%、Functions 78.77%、Lines 84.86%。Vite 与 Electron 构建通过。 |
| B 效果验证 | 气泡 summary 命中数、背景数、省量、金额、今日/全部次数均与本次返回一致；正常命中、零命中、未设单价、真实告警均覆盖；Qoder/qoder-cn/fold 请求均断言 `<summary>🧠 Memory` 且不含 `▶`。新端真实 MCP 调用返回 `display.mode=bubble-details`，摘要无 `▶`，数字与当次 `RecallResult`/`RecallHint` 对齐。 |
| C 变异验证 | C1：临时把气泡 summary 从真实函数改为 `hint.line` → 指定测试 3 失败 / 165 通过 → 原样恢复 → 168 通过，文件 SHA256 恢复一致。C2：输入/状态矩阵覆盖 2 条命中、0 命中、无单价、有单价、告警、次数变化。C3：把文档「未注册 reflect_memory」反改为「已注册」→ 反向核对按预期报错 → 恢复后核对与索引检查通过。 |

## 手动验证步骤

1. 静默安装后启动桌面端，确认 `main.log` 有 `bootstrap:done`，8200–8204 全部监听。
2. 在 Qoder 中发起一次记忆召回，确认回答末尾只有一张默认收起的气泡卡，卡片之后无正文。
3. 确认摘要以 `🧠 Memory` 开头，左侧无 `▶`；展开后可见统计汇总、依据与四段明细，数字与本次召回一致。
4. 检查纯文本客户端仍走原 `markdown-compact` 契约；WorkBuddy/CodeBuddy 富媒体卡契约未改。
5. 查看 `recall_memory` 工具说明：明确 Reflect 仅为规划能力，当前未注册 `reflect_memory`。
6. 阅读 `specs/tasks/REFLECT-MEMORY.md`，按 R0-T → R0–R3 → R8 的顺序推进；本轮不得把规划文档当作已实现能力。

## 已知边界与未完成项

- Reflect **尚未实现为可执行 MCP 工具**；本轮只补文档与实施方案。
- `npm run verify:fast` / `npm run verify` 与首次覆盖率运行曾 exit 127，未产生正常断言摘要，不能冒充通过；全量功能断言由 8 分片门禁独立验证。
- 单 worker 覆盖率复跑已通过（343 文件 / 4392 例，Lines 84.86%）；E2E 仍因浏览器下载失败未执行。
- E2E **未执行**：Playwright 所需 Chromium v1255 下载连续出现 `server closed connection` 与 30 秒超时；期间还遇到既有 `ms-playwright/__dirlock`。检测到仍有安装进程在工作，未强删活动锁；最终停止本会话启动的停滞安装进程。此项是环境阻塞，不是用例通过。
- Playwright 安装器在下载前自动清理了它判定为「未使用」的旧版 `chromium-1234`、`chromium_headless_shell-1234` 与 `ffmpeg-1011`；本会话未手动删除这些浏览器，若其它项目依赖旧版需重新安装。
- `release/installer` 打包时曾被旧进程短暂占用，构建脚本已自动收口到固定路径；最终安装包与主进程产物校验通过。
- 未提交、未推送；等待用户明确授权。

## 最终验证补充

- 覆盖率：`npm run test:coverage -- --maxWorkers=1` exit 0；343 文件 / 4392 例通过；Statements 81.63%、Branches 74.21%、Functions 78.77%、Lines 84.86%。
- E2E：未执行，所需 Chromium v1255 下载失败（连接中断/超时），不计为通过。
- 清理：验证完成后删除本次 `test-results/`、`coverage/` 以及仓库根目录旧构建残留 `main.cjs`；保留 `dist/`、`dist-electron/`、`release/installer/` 与本报告。未触碰 `design-mockups/`。

## 第二阶段：全真回显与反馈生命周期方案（2026-11-28，仅文档）

用户追加要求：“回显数据全部接真，回显反馈净化生长和记忆生命周期”。本轮只修订规划文档，不改变运行时，因此不触发重新打包。

### 方案补充

- 新增 `EchoFact<T>` 与质量分型：`actual` / `provider_reported` / `derived` / `estimated` / `unavailable` / `stale` / `not_applicable`。
- 明确 Recall 当前 token 仍为字符启发式、金额为估算，不得改称真实账单；无单价必须 `null`，不得补 ¥0。
- 明确 Reflect 不套用 Recall 省量；provider usage、缓存/降级、单价版本、币种与审计 ID 必须独立记录。
- 新增反馈事件模型：显式/隐式隔离、幂等、撤销、证据版本校验、locked/pinned 护栏。
- 新增 `observed→candidate→planned→approved→applied→verified` 生命周期状态机；高风险动作人工批准，物理删除/清 L0/解锁绝不自动执行。
- 实施顺序增加 R0-T（全真回显）与 R8–R11（反馈、净化生长、生命周期执行、端到端验收）。

### 验证证据

| 闸门 | 证据 |
|------|------|
| A 影响面 | 仅修改 `specs/tasks/REFLECT-MEMORY.md`、`specs/recall-echo-contract.md`、`specs/code-map.md`、`specs/code-index.generated.md` 与本报告；`npm run code:index -- --write` 成功，`npm run code:index:check` 通过；`git diff --check` 无空白错误。 |
| B 效果 | Reflect 响应 JSON 示例通过 `JSON.parse`；文档包含全真数据真源表、缺失规则、反馈闭环、人工边界、测试/变异矩阵与回滚开关。 |
| C 变异 | 内存声明变异 2/2 被杀死：把“无单价金额 null”改为 0、把“implicit 仅弱标签”改为强标签，不变量检查均按预期失败；原始 4 条核心不变量全部存在。未修改源码。 |

独立 fresh-reader 测试：首轮 8 个问题中 5 个已回答、3 个部分回答；发现的 2 个高严重度问题（纯 Reflection 写回误探 L0 锁、显式反馈是否直接改 trust）已修正，幂等键、撤销/改判、混合 usage 汇总、审批凭证与 stale 传播规则已补全。复审剩余的审批执行者约束与写回幂等键已补齐；`stale_pending` 已加入 `ReflectionRecord.status`。最终审阅又指出隐式升级显式、审批 subject/actor 与写回前后快照哈希三处边界，均已补齐。
