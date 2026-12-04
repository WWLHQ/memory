# 批次 63：首页总览三处细节修正（去「省」/两组对齐）

- 日期：2026-12-04（北京时间）
- 触发：用户对首页总览提出 3 项修正——模型成本卡去掉「省」字；「需要处理 / 近 1 小时召回」与最近审计对齐；「运行状态 / 快捷入口」与引擎延迟排行对齐。
- 结论：已完成，typecheck / 全量单测 / no-demo / 首页 E2E 全绿；已打包并在真实桌面端运行。
- 提交状态：未 commit、未 push。

## 1. 改动清单

1. **去掉「省」字**
   - `src/web/AgentOnboard/coreOnboard.ts`：模型成本卡 `big` 由 `省 ${...}` 改为直接输出数值/单位。
   - 同步 3 处测试期望：`src/web/Home/__tests__/coreHome.test.ts`、`src/web/AgentOnboard/__tests__/coreReal.test.ts`、`src/web/overview/__tests__/overviewCards.test.tsx`。
2. **统一为单一栅格**
   - `src/web/overview/OverviewPage.tsx`：`.ov-module` 增加 `home-grid`，左列 `home-main` 承载「最近审计 / 需要处理 / 近 1 小时召回」；右列 `home-rail` 承载「引擎延迟排行 / 运行状态 / 快捷入口」。
   - `src/web/overview/homePage.css`：`--rail-w: 318px`（≤1100px 为 300px）；列内统一 `gap: 10px`；清零 `.ov-module` 各区块外边距，移除 `layer-card` 的 `mt10`。
   - 断点只改 `--rail-w`，避免两套栅格宽度漂移；保留 `home-grid / home-main / home-rail` 类名供 E2E 选择器使用。
3. **会话存储口径**
   - `src/web/Home/crossTabAuth.ts` 会话以 `sessionStorage` 为准（localStorage 仅一次性迁移）；`e2e/home.spec.ts` ④ 改为断言 `sessionStorage.getItem('session:realpage')`。

## 2. 验证结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型 | `npm run typecheck` | 通过 |
| 单测 | `npx vitest run` | 373 文件 / 4761 用例全过 |
| 反伪数据 | `npm run check:no-demo` | 通过（488 文件、判据 26 条） |
| 首页 E2E | `node e2e/run.mjs e2e/home.spec.ts --workers=1` | 14 passed |

实测列宽/间距（临时 spec 量取后已删除）：

- 1440px：左列 `x=20 w=1070`，右列 `x=1102 w=318`，列内间距 10px，「近 1 小时召回」到「引擎延迟排行」纵向间距 10px。
- 1050px：左列 `20/698`，右列 `730/300`，间距均 10px。
- 702px：单列 662px，卡片间距 10px。

## 3. 安装包

- 路径：`release/installer/MultiAgent Memory-0.1.0-setup.exe`
- 大小：642,676,992 字节
- SHA256：`E55AE443F8F9C771393837B1B83B2FFD8F01B962A9AFEF70E6064783058FEF18`
- 构建时间：2026-12-04 12:00:55（`release/installer-20261204-040006` 内同文件逐字节一致）
- 已核对 asar：`main-S5pd32QY.css` 含 `--rail-w:318px` / `300px`，`main-QkvgzD63.js` 含 `ov-module home-grid`；`coreOnboard-*.js` 的模型成本卡标题为「模型成本节省」且 `big` 不再带「省 」前缀。

## 4. 手工验收步骤

1. 用安装包安装后启动，登录进入「首页」。
2. 1440px 宽：
   - 左列从上到下为「最近审计 / 需要处理 / 近 1 小时召回」；
   - 右列从上到下为「引擎延迟排行 / 运行状态 / 快捷入口」；
   - 「需要处理」与「最近审计」左右边缘对齐；「运行状态」「快捷入口」与「引擎延迟排行」左右边缘对齐；卡片间距均为 10px。
3. 模型成本卡：大数字只显示数值/单位（如「1.2t（未设单价）」），不再出现「省 」。
4. 1050px：仍为两栏，右列 300px，列内间距 10px。
5. ≤700px：合为单列，卡片间距 10px，无横向滚动。

## 5. 已知限制

- 本机首次触发 `recall_memory` 会加载随包 bge-m3 并做混合召回编码，主进程 CPU 会持续满载数分钟；本次核验触发后已重启桌面端回收，不影响首页展示。
- 当前 L0 写入密钥未解锁，采集器按设计跳过 L0 条目（`collector:cursor-hold / l0_locked`），不是首页缺陷。
