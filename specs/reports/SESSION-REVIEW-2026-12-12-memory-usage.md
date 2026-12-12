# 会话复盘：工作台内存持续占用高（2026-12-12）

## 1. 现象

用户问「请检查任务进程，为什么内存持续占用这么高？」。实测（11:37–11:40 北京时间，`Get-Process` 取样）：

- 本应用共 6 个进程，合计约 **5.1GB 工作集**：主进程 2.0–2.4GB（私有 1.85–2.23GB）、唯一渲染进程 2.33–2.70GB（私有 2.2–2.6GB）、GPU 0.16GB、utility video/audio/network 0.08–0.17GB。
- 整机 31.82GB 仅剩 4.05GB 空闲；同期 node 4.4GB、llama-server 3.1GB、sqlservr 1.4GB 亦在占用。
- `actions.log` 当天实际导航点击 13+ 个页面（write/retrieval/agent/mcp/setup/lifecycle/memory-layered/growth/sessions/dispute/feedback-loop/webonboard/models），无任何关闭标签记录。

## 2. 误判路径

1. **先怀疑 2026-12-01 的旧真因（7 个隐藏采集窗口）**：当时 13 个进程 5.64GB，真因是 `webchatAutoCollect` 对 7 个站点各建一个 `show:false` 且 `backgroundThrottling:false` 的常驻窗口。本次只有 **1 个 renderer**，且代码里采集窗口在轮次结束会 `destroy()`，该路径**不成立**。
2. **怀疑数据体积**：`memories.sqlite.db` 324MB、`mamories.l0.json` 35MB、`audit.jsonl` 6MB——磁盘大不等于内存大，且 SQLite 默认页缓存很小，**不是主因**。
3. **怀疑 llama-server 3.1GB 属于本应用**：其父进程已退出、命令行指向 `D:\llama.cpp`，不在本应用进程树，**不计入**（但会推高整机压力）。
4. **怀疑主进程在持续泄漏**：40 秒采样显示 1836→1863→1852MB 的锯齿，属 GC 波动；重启后 1 个页签时主进程仍为 2083MB，证明它是**常驻基线**而非线性泄漏。

## 3. 真因（运行时证据）

- **渲染进程**：壳层把 `openTabs` 中**每个页签都渲染成一个同源 iframe**，只有 `.active` 控制显隐，切走不销毁；点一次导航就追加一个页签且无上限（`Workspace.tsx` 旧实现 `openTabs.map → iframe`）。当天 13+ 个重页面（生命周期 2535 条治理队列、9209 条记忆浏览等）全部常驻。
  - **对照实测**：重启后新实例只有 1 个页签时 renderer = **122MB**；修复前多页签实例 renderer = **2.3–2.6GB**。
- **主进程**：重启后 1 个页签时已达 **2083MB**，构成为常驻 bge-m3-int8 ONNX（随包模型 570MB，worker 不主动退出）、进程内 PGlite 同步中枢、全库 dense 索引与 1 万条混合向量缓存；日志显示编码时还会瞬时上冲。
- **持续性**：默认 `keepInTray=true`，点关闭只隐藏到托盘，内核/定时器继续跑；`hybrid:embed-stats` 每秒数条、`system:usage` 每 5s、shadow 反思每 60s（当天 87 轮，每轮全表 `listMemories` + 3 次 LLM）。

## 4. 修复

1. `src/web/shell/Workspace.tsx` 新增 `export const MAX_MOUNTED_TABS = 3` 与 `mountedIds`（按最近使用排序的 LRU）。
2. 新增同步 effect：按 `openTabs` 剔除已关闭页签、把 `activeId` 移到末尾、`slice(-MAX_MOUNTED_TABS)`；数组未变化时返回原引用，避免额外渲染。
3. 渲染改为 `mounted && <iframe>`：未挂载页签保留 `.page-pane` 与标签，但文档被卸载；`data-tab-id` 便于测试与排查。
4. F5 刷新文案改为「已刷新**已挂载**的真实页面（未挂载的页签切换到时会重新加载）」，与真实行为对齐，不再谎称整页重挂。
5. 性质：**有意取舍**（卸载换内存），不是等价改写。

## 5. 三道闸门证据

- **A 影响面**：改动 2 个文件（`Workspace.tsx`、`workspace.test.tsx`）+ 3 份文档（code-map / 已知边界 / 索引）。`npm run verify:fast` EXIT=0（typecheck → oxlint → test:tools → code:index:check → check:no-demo → check:test-noise → test:coverage 全链通过）；`code:index --write` 后 `--check` 返回「已是最新（576 源码 / 218 文档）」。
- **B 效果**：新增用例「页签懒挂载：iframe 常驻数封顶，切走的历史页签卸载、切回时重新挂载」——开 5 个页签断言 iframe=3、`home`/`retrieval` 无 iframe、激活页仍指向 `memory-layered.html`、切回检索后重新挂载且总数仍为 3；连同 `workspaceAdminConsole.test.tsx` 共 **73 项全绿**。
- **C 变异**：把 `MAX_MOUNTED_TABS` 由 3 改为 99 → 新用例红灯（`expected 5 to be 99`，证明上限真在生效）→ 还原为 3 → 73 项复绿。

## 6. 遗留与边界

- **未挂载页签切回是整页重新加载**：页内筛选、滚动位置、未提交输入会重置；页面内正在执行的长任务（导入/导出/批量预览）会被中断。属有意取舍，已写入 `specs/已知边界台账.md`。
- `MAX_MOUNTED_TABS = 3` 写死在源码，**未做成参数页开关**（无需求，不引入额外配置面）。
- **主进程侧本轮未动**：ONNX 常驻、PGlite 同步中枢、1 万条向量缓存仍是 ~2.08GB 基线；若要继续降，需另批做「embed worker 空闲超时卸载 / 同步中枢按需启动 / shadow 降频」。
- **AI 侧未验证**：没有在真实 GUI 中连开 14 个页面后再量测渲染进程回落幅度；已量测的是「新实例 1 页签 122MB」与「修复前多页签 2.3–2.6GB」。多页签场景的收益需用户实操复测（预期 close 其它标签或刷新后回落）。
- 重启后 L0 写密钥默认 `write_unlocked:false`，需在安全页重新解锁；网页自动采集仍为开启（7 站点，每小时一轮，按轮建窗/销毁），本轮未改。

## 7. 可复用教训

1. **先按进程类型拆账**（main / renderer / gpu / utility），再谈「哪个进程高」；同一份总量在单 renderer 与多 renderer 下语义完全不同。
2. **区分「常驻基线」与「累积增长」**：重启后 1 页签即有 2GB 的项属基线（模型/中枢），40 秒锯齿不是泄漏；页签数量驱动的增长才是可回收部分。
3. **多页签 iframe 架构必须做挂载上限**：只要「切走不销毁」，内存就与当天浏览过的页面数成正比；懒挂载是低风险、收益确定的第一刀。
4. **从 Agent Shell 启动桌面端要脱离作业对象**：直接 `Start-Process` 会被命令结束时连带结束（表现为 bootstrap 完成后立即消失）；用 `explorer.exe` 代启可跨命令存活，再按端口与 `bootstrap:done` 核运行态。
