# 复盘沉淀：MCP「实测 ✗ 401」双重误报（2026-12-12 · 批次86）

> 一句话结论：**MCP 服务一直是通的（现役令牌调 tools/list = HTTP 200 / 26 工具）；两个独立缺陷让面板误报 401，且用户找不到修复入口。**
> 截图里的「MCP 未连通」「实测 ✗ 401」「一键适配无需改动」都是**修复前旧构建**的行为，不代表当前源码。

## 1. 现象（用户原话与截图）

- 用户反馈「MCP未连通怎么处理」；截图：deepseek harness 卡片 `MCP 未连通`，右侧 `MCP 实测未连通: unauthorized: 缺少或无效的 MCP token`；其余 8 个 Agent 全绿，顶栏 `在线 · HTTP 200 · mcp 8202/8204`。
- 管理员登录后找不到「补齐令牌 / 一键接入」按钮；点「⚡ 一键适配待处理」返回 `⚡ 一键适配完成：所有已安装客户端均已接入，无需改动`。
- MCP 接入页 deepseek harness 行 `实测 ✗ 401`，操作列只有「详情 / 复制片段 / 复测」；其余 8 行 `实测 ✓ 26 工具`。
- 截图时间戳（12-10 的 12:38 / 22:16，第 337/401 版）早于源码修复与打包重启，属旧构建。

## 2. 误判路径（最有价值：下次别再走）

| 轮次 | 判断 | 为什么无效 |
|---|---|---|
| 1 | 令牌缺失/过期，去补齐令牌 | 其余 8 客户端全绿；现役令牌 initialize=200，不带令牌才 401 → 服务健康 |
| 2 | 数据根指针错了 | 指针 `root=D:\MultiAgent Memory`，令牌真实在 `D:\MultiAgent Memory\keys\mcp-token.txt`（64 字符），带它调 8204=200 |
| 3 | 面板探测读错配置（bug A） | 属实，修复打包重启后用户截图仍报 401 → 还有第二个缺陷 |
| 4 | 权限不足所以没按钮 | admin 登录截图同样没按钮；`primaryAction` 首行 `if (!writable || !canWire) return null` → 是门控不是权限 |

**教训**：「已接入但实测失败」读起来像配置/令牌问题，实际一个是探测取令牌的取值 bug，另一个是 UI 可修复性判定 bug；靠读真实源码 + 端到端实测才定位。

## 3. 真因（必须有运行时证据）

### Bug A：探测取错令牌
- `src/electron/mcpClients.ts` 的 `extractStoredBearer` YAML 分支用全文正则 `/Authorization:\s*Bearer\s+([^\s#]+)/` 抓 `cordis.patch.yml` **全文第一枚** Bearer。
- 第一枚是 oc-ferry provider 的 API key（`ecf460…7882`，非 MCP 令牌）；memagent-mcp 块内正确令牌（`57997c…f446` = 当前 `keys/mcp-token.txt`）排在后面。
- 判定「已接入」的 `probeYamlConfig`（`src/agentOnboard/mcpClients.ts`）先定位 memagent-mcp 块、块内取值（正确）→ 两处口径不一致才「已接入却实测 401」。
- 端到端实测（修复后新端）：旧逻辑取错令牌 → HTTP **401** `unauthorized: 缺少或无效的 MCP token`；新逻辑块内取值 → HTTP **200 / 26 工具**。

### Bug B：UI 门控只看静态 state，忽略实测 live
- `McpClientsPanel.tsx` 的 `canWire` = `writable && state!=='conflict' && state!=='invalid' && (state!=='wired' || needsClientId || repairable)`。
- deepseek harness：`state=wired`、身份头正确（`needsClientId=false`）、无 BOM（`repairable=false`）→ `canWire=false` → `primaryAction()` 返回 `null` → 按钮不渲染。
- `wireAll()`：`targets=0`、`pending=0` → 「所有已安装客户端均已接入，无需改动」。全程不检查 `live.status===401`。
- 红灯证据：`expected true to be false`（按钮 disabled）、`expected '⚡ 一键适配全部（生成 1 份片段）' to contain '一键适配全部（自动 1 + 片段 1）'`。

## 4. 修复（改动 — 性质 — 效果）

| 缺陷 | 改动 | 性质 | 效果 |
|---|---|---|---|
| Bug A | `extractStoredBearer` YAML 分支：先定位 `- id: memagent(-mcp)?` 块、块内取 Bearer，找不到块才退回全文 | 等价改写（与 probeYamlConfig 统一口径） | 401 → HTTP 200 / 26 工具 |
| Bug B | `McpClientsPanel.tsx` 新增 `liveFailed(row)=row.live?.ok===false`，接入 `canWire`/`guideFor`/`primaryAction`/按钮文案样式标题/写入回执共 8 处 | 有意取舍（实测失败行视为可修复） | 出现「重写配置」按钮；一键适配纳入自动写入 |

> 源码改动已随 HEAD 提交：`git show HEAD:src/web/AgentOnboard/McpClientsPanel.tsx` 中 `liveFailed` 计数 = 8；`src/electron/mcpClients.ts` 含 `idRe`/`scoped` 块定位。

## 5. 三道闸门证据

| 闸门 | Bug A | Bug B |
|---|---|---|
| B·效果 | 旧码红灯 `expected 'oc-ferry-api-key-0001' to be 'memagent-current-token-0002'`；改后 57 项全过 | 2 项红灯（按钮 disabled / 一键适配文案）；改后 34 项全过 |
| C·变异 | 旧逻辑全文正则 → 401；新逻辑块内定位 → 200/26 工具（运行时对照实测） | 去掉 `liveFailed` 判定即红灯，还原即绿灯 |
| A·回归 | typecheck、lint（9 个既有 react-hooks 警告）、索引重建均过 | `verify:fast` EXIT=0，**455 文件 / 5674 用例全绿**；覆盖率 Statements 80.34% / Branches 72.35% / Functions 77.12% / Lines 84.19% |

## 6. 遗留与边界（含 AI 侧没验证到的部分）

- **AI 侧没验证到**：打包重启后未在真机 GUI 目视确认刷新结果——需用户按「重读 F5」让面板用新主进程重新扫描；预期 deepseek harness 由 `实测 ✗ 401` 变 `实测 ✓ 26 工具`、`需处理 1 → 0`。若刷新后仍 401，请回复「刷新后还是 401」，需再抓当前扫描结果排查另一处令牌源是否未同步。
- **有意降级**：deepseek harness 是插件式 YAML（`cordis.patch.yml`），不支持改成 stdio 免令牌形态，面板显示「免令牌不适用」徽标；令牌轮换仍需重写该块（「重写配置」按钮即此入口）。
- **口径**：「已接入 = 配置有条目」与「实测 ✓ N 工具 = 真能调通」是两件事，不可互相替代。
- **截图时效**：旧构建截图不能作为当前状态依据，须以打包重启后的 GUI 为准。
- 手动验收：① 确认 8202/8204 在线；② GUI 重读 F5；③ 看 deepseek harness 行实测徽标与「重写配置」按钮；④ 点「一键适配待处理」确认不再提示「无需改动」。

## 7. 可复用教训

1. **同一配置文件有多枚同类凭据（多个 Bearer）时，必须按语义块定位取值，不能用全文正则取第一枚**；判定与探测两处口径必须一致，否则「已接入却实测失败」。
2. **UI 门控不能只看静态配置状态（state），必须把实测结果（live.ok / status）纳入可修复判定**，否则「配置看着全、实测失败」的行既无按钮也被一键适配跳过。
3. 排查 MCP 401 先分三层：服务是否通（端口 + initialize）、令牌是否对（现役 vs 配置）、面板是否误报（探测取值逻辑）；端到端实测优先于静态读码猜测。
4. 截图/界面状态必须核对构建时间戳与源码/提交状态；旧构建的行为不能作为当前结论依据。
