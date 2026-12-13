# 会话复盘：聊天类桌面端不是 Agent + 无安装证据卡片自动删除（批次94）

日期：2026-12-12　主题：Agent 接入页误接入（腾讯 ima / 豆包 / 千问 / 腾讯元宝 / Kimi）+ Cursor 幽灵卡

## 1. 现象

用户截图「Agent 接入」页：13 张 Agent 卡片、安装命中 12；「腾讯 ima」卡片显示「已接入 · 连通未验证」，右侧配置面板给出 100% / 第 4 版。用户原话：

> 腾讯IMA不是agent的怎么也接入到agent内了？cursor没有安装怎么也接入了？

数据侧同口径证据：`<数据根>/config/agent-onboard.json` 启动前有 17 张后端卡片，含 `千问 | 豆包 | 腾讯 ima`；同目录备份 `agent-onboard.json.bak-cursor-20261211` 里还有 `Cursor` 卡。

## 2. 误判路径

1. 先怀疑 MCP 客户端面板（`mcp:clients`）把 Cursor 判成已安装：逐项查 `~/.cursor`、`~/.cursor/mcp.json`、`%APPDATA%\Cursor`、`where cursor`、开始菜单、卸载注册表——**全部不存在**。
2. 再读 `McpClientsPanel` 行构造：未安装客户端不占位，Cursor 不可能来自这里。
3. 检查渲染层 `Local Storage` 原始字节：LevelDB 块被 snappy 压缩，ASCII/UTF-16 双对齐都搜不到 `cursor`——本地缓存不能作为判据，改读代码来源。
4. 最终定位：Agent 卡片来自「本地持久化名单 + 内核账本回放 + 后端 CONNECTED 状态」，与 MCP 客户端面板无关。

## 3. 真因（有运行时证据）

- **腾讯 ima 类**：批次92「补全市场品牌」把腾讯 ima / 豆包 / 千问 / 元宝 / Kimi 写进 `AGENT_FINGERPRINTS`；批次93 台账已记录本机 `probes.uninstall` 里是**卸载残留登记**（程序和功能还能看到）。扫描命中 → `auto_bind` 写 `CONNECTED` → 建卡。它们没有 MCP 客户端配置面，本质不是 Agent。
- **Cursor 类**：本机已无任何安装痕迹；页面挂载时 `mergeLedgerIntoCards` 按内核账本的历史 `auto_bind` 记录补卡，`makeCard(state='connected')` 同时把 `installHit` 置真；且 `hasAutoScannedSession(sid)` 命中时不再重扫，`installed` 用的是持久化旧快照 → 「再次检测不到」提示永远不出现，卡片长期显示「已接入」。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| 新增 `src/shared/desktopAppClients.ts`，五个聊天端移出 Agent 指纹表 | 口径收紧（有意取舍） | 扫描不再把它们当 Agent；`denyPatterns` 等既有反证逻辑不动 |
| `autoDiscovery` / `restoreCards` / `mergeLedgerIntoCards` 按名字过滤 | 等价补齐 | 历史名单、账本回放都不能再产生/保留这些卡片 |
| 网页端接入页新增第 6 个页签「APP」，真实调用 `hostAgentDetect:run` | 新增展示 | 只显示「已安装/未检测到 + 网页版入口」，不伪造接入状态 |
| `AgentOnboardPage#onAutoPrune` + `findAutoPruneCards`：挂载后单跑一次安装证据扫描，硬/软证据都没有的「已接入」卡直接删除（本地快照 + 持久化 + 后端卡 + `unbound(auto_prune)` 审计） | 行为变更（用户明确「直接自动删除」） | Cursor 类幽灵卡消失且不会被账本复活 |
| `detectLocalAgents` 增 `softFound`（config / sessions） | 防误删 | `~/.dsh/sessions`、`~/.workbuddy` 这类「只留配置」的真客户端不被误删 |

## 5. 三道闸门证据

- **A 影响面**：18 个文件（6 源 + 1 新源 + 1 新组件 + 8 测试 + 索引/文档）；`npm run typecheck` EXIT=0；定向 4 文件 49 例全绿；`verify:fast` 首轮 EXIT=0（459 文件全绿、覆盖率阈值通过），复跑遇 0xC0000409 原生崩溃后改用 `npm run test:gate`：片1/片3 通过、片2 重试通过（1389 例）、片4 两次原生崩溃但**单独复跑 `--shard=4/4` 114 文件 / 1443 例全绿**（判定为环境级原生崩溃，非本轮用例失败）；`code:index --write` → `--check` 通过（582 源 / 225 文档）。
- **B 效果**：`autoDiscovery.test.ts`「腾讯 ima / 豆包不算 Agent」、`undetectedCards.test.ts` 4 例（Cursor 删 / 聊天端删 / 软证据保留 / 手动卡不删）、`a29Ledger.test.ts`「历史 auto_bind 不能补卡」、`WebOnboardPage.test.tsx`「APP 页签浏览器模式如实显示未取数」。
- **C 变异**：① `findAutoPruneCards` 去掉软证据判断 → 「软证据保留」1 例红灯；② `isDesktopAppClient` 恒返 `false` → 聊天端过滤/删卡 2 例红灯；两处 `cp` 还原后 49/49 绿。

打包与运行态：`release/installer/MultiAgent Memory-0.1.0-setup.exe` 642,886,539 字节，SHA256 `933C28AA2600EE289D691E418FFE799F55D5EB2079ED38BE1A03EE9554034864`；`app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` 同哈希且含 `softFound` 标记；重启后 `main.log` 有 `bootstrap:done`，8200–8204 全部 LISTENING。

## 6. 遗留与边界

1. **未取得 GUI 目视证据**：桌面端重启后会话失效，Agent 接入页显示「请先登录」；Computer Use 对 Electron 主窗口报 `STALE_OBSERVATION / INVALID_TARGET`，两次后停止。页面清理逻辑只有单测 + 变异 + CDP 到登录门为止的证据，**未目视确认卡片列表**，需用户登录后打开该页确认（预期：6 个名称消失）。
2. 清理发生在页面挂载；常驻托盘、未进页面期间后端卡片仍保留（不是没删）。
3. APP 页签只做安装状态展示，不提供也不应提供 MCP 一键接入；元宝 / ima 无网页采集支持，页面如实写「暂无网页采集支持」。
4. CLI-only 且 PATH 探测失败的真客户端，存在被自动删卡的残留风险（换「不留幽灵卡」的代价）。
5. 本轮为运行态核验临时用过 `--remote-debugging-port=9222`，收尾已按正常参数重启（无调试端口）。

## 7. 可复用教训

1. **卡片来源要追到账本，不要只看当前扫描**：`mergeLedgerIntoCards` 会用历史 `auto_bind` 复活卡片，UI 的「已接入」可能比本机现状旧几个月。
2. **「已接入」与「已安装」必须分别有证据**：后端 `CONNECTED` 是历史动作，不是本机安装证据；本次把二者拆开，并把软证据只用于「防误删」而非「判定已装」。
3. **同名品牌要先问「它有没有 MCP 配置面」**：补全品牌表时，聊天桌面端与编码 Agent 必须分流，否则扫到即建卡就是必然误报。
4. **自动删除要写审计**：只删 UI 不写 `unbound`，账本回放会把卡片再补回来；删除 + 审计 + 过滤三处缺一不可。
