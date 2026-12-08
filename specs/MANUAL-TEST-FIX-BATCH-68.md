# 批次68 · 12-07 UI 收敛（接入页/安全页/命令框/日志采集器端）

日期：2026-12-08 收口（改动标注日期 2026-12-07）

## 交付物

- 安装包：`release/installer/MultiAgent Memory-0.1.0-setup.exe`
- 大小：642,835,486 字节
- SHA256：`77BE6DD33F56B5A67559C8839B3C13E8B78704D08EEF87E5E4E2F53BE6989FD7`
- 说明：本批改动在 2026-12-08 13:00 打包前已存在同一工作树，因此该产物已包含本批 UI；`dist/assets` 可查到 `210px`（壳层命令框）与「采集器」（日志端）字样。本轮未再改源码，故未重复打包。

## 改动清单

| # | 改动 | 代码落点 | 测试 |
|---|---|---|---|
| 1 | 接入页取消每行「优先 P0/P1/P2/P3」徽标；取消「MCP 入口已迁移」整张卡（MCP 客户端面板顶部 tab 与侧栏入口仍在） | `web/AgentOnboard/views.tsx`（`AgentCard` 去 `a.badge`、去 `mcp-moved` 卡）、`AgentOnboardPage.tsx` | `components.test.tsx`（徽标/入口卡零 DOM）、`AgentOnboardPage.test.tsx`（tab 仍在） |
| 2 | 安全页取消顶部「快捷入口」卡（5 按钮 + 维护任务数），左/右列改为等高（右列单卡拉伸） | `web/security/SecurityPage.tsx`（去 `sec-shortcuts` / `jumpToTab` / `MAINT_TASK_COUNT`）、`securityWorkspace.css` | `SecurityPage.test.tsx`、`batch82Layout.test.ts`（等高断言） |
| 3 | 标题栏命令框宽度 420px → 210px | `web/shell/theme.css` `.cmd-entry` | `ribbonLayout.test.ts` |
| 4 | 日志页新增「采集器」端分类：`sourceForm` 读 `detail.source` 兜底，真有来源才归采集器，不猜 | `web/logs/coreLogs.ts`、`types.ts`、`web/Home/programLogLabels.ts` | `coreLogs.test.ts` |

## 验证

- 定向 7 文件 **86 用例全绿**（接入/安全/日志/壳层/版式）。
- A 闸引用同一工作树的最近一次全量：`verify:fast` EXIT=0，**436 文件 / 5,513 用例全绿**（79.92/71.94/76.39/83.68）；no-demo / test-noise 0。
- C 闸变异：把 `.cmd-entry` 的 `flex: 0 1 210px` 临时改回 `420px` → `ribbonLayout.test.ts` 1 例红灯；原样还原后 9/9 绿。
- 运行态：当前桌面端由含本批改动的产物启动（4 进程、8200–8204 LISTENING、`bootstrap:done`）。

## 手测步骤（视觉验收待人工）

1. 接入页：客户端列表每行不再有「优先 Pn」徽标；页面不再出现「MCP 入口已迁移」卡片；「MCP 客户端」tab 仍可切换。
2. 安全页：顶部无「快捷入口」卡；左列与右列卡片底边对齐（窗口拉宽/变窄都不出现右列留白）。
3. 标题栏：命令框明显变窄（210px），长命令输入仍可滚动，不挤掉主题/向导/头像。
4. 日志页：「端」筛选出现「采集器」；采集器日志只在 `detail.source` 存在时归类，普通 IPC 日志不误入。

## 未做 / 已知边界

- 未做截图级视觉验收；以组件测试 + CSS 契约测试为证。
- 本轮未提交（等确认）；工作树仅剩本批 19 项与 `.workbuddy/memory/MEMORY.md`。
- 未推送（用户 2026-12-08 明确）。
