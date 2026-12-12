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

---

## 追加（2026-12-12 16:00–16:15）：页签钉住 + 「成员」入口

### 现象与真因（CDP 实测）

用户反馈两件事：① 每次切换页面都重渲染、卡 1–2s；② 点顶栏「成员」按钮不出登录界面。

用 `--remote-debugging-port=9222` + Playwright `connectOverCDP` 实测打包后的真实窗口：

| 操作 | 实测 |
|---|---|
| 打开「写入」 | 86ms |
| 打开「检索」 | **1493ms** |
| 打开「Agent 接入」 | 87ms |
| 打开「MCP 接入」 | **12212ms**（每次挂载都真探测客户端） |
| 切回已卸载的「写入」 | **709ms** |
| 点头像 | 登录弹窗正常（z-index 9100、命中密码框） |
| 点「member · 成员」文字 | **无反应**（`cursor:auto`、纯 span、无 handler，title 却写「点击查看 / 登出」） |

结论：切换卡顿=被淘汰页签整页重载（页面启动 + 数据拉取），不是“每次切换都重渲染”；登录弹窗没坏，是文字入口没接点击。

### 修复

1. 页签右键新增「钉住此标签 / 取消钉住」：`OpenTab.pinned` 的页面永久保留 iframe，不参与 3 个上限淘汰；取消钉住立即回到淘汰范围。页签显示钉图标（新增 `pin` 图标）。
2. 顶栏「member · 成员」文字改为可点入口（`role=button`、Enter/Space、`cursor:pointer`），与头像共用同一个登录弹窗实例。

### 三道闸门

- A：`npm run verify:fast` EXIT=0；索引 `--write` 后 `--check` 通过。
- B：壳层 75 项单测全绿；CDP 端到端验证：点文字 `roleOpened=true`；钉住首页后再开 4 个页面，首页 iframe 仍在（iframe 总数 4=pinned+3）；取消钉住后首页 iframe 被卸载（总数 3）。`app.asar` 含「钉住此标签」「取消钉住」「打开登录与会话弹窗」三个新标记，`main.cjs` 与构建产物哈希一致。
- C：把 `pinnedIds` 临时改为 `[]` → 钉住用例红灯（`expected null to be truthy`）→ 还原后 75 项复绿。

### 新发现（未修，下一批候选）

重启后**未登录**只有首页时 renderer 约 119MB；用户登录后同样只有首页，renderer 升到 **2.0–2.1GB**。说明多页签只是乘数，**登录后的首页/概览数据装载本身就是大头**；切页慢也与此相关（重载要重新拉这批数据）。下一批应先定位 index.html 登录态下的数据装载与 DOM 规模，而不是继续调页签上限。

### 边界

- 钉住的页面**不回收**（用户显式选择），钉得越多渲染内存越高；取消钉住立即恢复淘汰。
- 切回已卸载页签仍是整页重载（普通页 0.7–1.5s，MCP 页 12s），本轮不改变；要根治需降低页面启动/数据装载成本。
- CDP 探针脚本只在 `%TEMP%` 临时使用，验证后已删除；打包端不带调试端口启动。

---

## 第三轮（2026-12-12 17:00–17:40）：登录态首页装载 + 点「成员」像刷新

### 现象

1. 用户要求接着查「登录态首页的数据装载」。
2. 截图实测：点顶栏「成员」后弹窗一闪即关、背景页面像刷新了一次（用户原话「相当于刷新界面」）。

### 运行时证据（CDP + HeapProfiler）

逐页隔离测量（每次 reload 后只开一个页面，避免页签乘法干扰）：

| 状态 | usedJSHeap | 激活页 DOM 节点 |
|---|---|---|
| 未登录首页 | 5–12MB | 415 |
| 登录后首页（强制 GC 后） | **485MB** | 415 |
| 登录后 reload 首页 | 550MB，再 GC 719MB | 415 |
| 打开「冲突裁决」（登录瞬间） | 1060MB | 155 |

分配采样（`HeapProfiler.startSampling`，reload 首页 4s）：`(V8 API)` 413.7MB + `crossTabAuth-*.js` 162.9MB + `add` 85.5MB。DOM 只有 415 个节点 → 不是 DOM 膨胀，是 **JS 里整份账本数组**。

真因：`src/desktop/ipcStorage.ts` 的 `StorageReadCache.read` 只判 TTL，**过期条目从不删除**。`listMemories`/`listMemoriesLean`/`queryAudit` 的全量结果（几十 MB/份）在顶层窗口和每个 iframe 各挂一份，永不释放；登录后首页首次拉全量账本就把它留在渲染进程里。点「成员」时弹窗做 `/api/me` 复核 → 旧 `onLoginSession` 把它当成登录成功 → 关弹窗 + `reloadNonce++` → 所有已挂载 iframe 重挂 → 再拉一份全量账本，于是“像刷新”且内存继续涨。

### 修复

1. `ShellLoginDialog` 的 `onSession` 增加 `reason: 'check' | 'login' | 'logout'`；`Workspace.onLoginSession` 只有 `reason==='login'` 才关弹窗并重挂 iframe。打开弹窗时的会话复核只更新身份，不再触发重挂。
2. `StorageReadCache.read`：过期命中先 `delete`，写入缓存时挂一个 `setTimeout(TTL)` 到点自删（即使之后没人再读同一 filter 也会释放）。
3. 回归用例：`workspace.test.tsx`「已登录时点『成员』只展示会话弹窗，不再关弹窗+整页重挂」（mock `/api/me` 返回已登录上下文，断言弹窗保留 + 首页 iframe 是同一节点）；`ipcStorage.test.ts`「TTL 到期后缓存条目必须被真正删除」。

### 闸门

- A：`verify:fast` 待跑；索引重建后 `--check` 通过。
- B：壳层 + 读缓存用例全绿；打包后用 CDP 复测「点成员弹窗保留 + 首页 heap 回落」。
- C：把 `StorageReadCache` 的到期 `delete` 临时去掉 → 新用例红灯（`expected 1 to be 0`）；还原后复绿。

### 边界

- 1.2s 窗口内的并发合流保留（多个 iframe 同时首读仍会出现瞬时峰值），不能为了省内存取消合流。
- 读缓存是每渲染上下文一份，不跨 frame 共享；写入仍立即 invalidate。
- 首页装载本身仍是“把全量 lean 账本拉到渲染进程算聚合”，485MB 只是把“永久驻留”改成“瞬时后释放”；要再降需要把聚合下沉到主进程（下一批候选，未做）。

---

## 第四轮：首页数据装载下沉主进程（批次88，2026-12-12）

### 现象

- 登录态首页仍会 `listMemoriesLean({})` 拉全量 9,209 行记忆，在渲染层算四卡 / 图谱 / 层级刻度 / 最近入库 / 效果四卡；`loadAuditPanels` 也仍 `queryAudit({})` 拉全本 88k 行审计只为 3 个数字 + 8 行明细。
- 用户要求「继续优化首页数据装载，迁移到 AuditDigest 聚合」——即把剩余的全量读口也换成主进程聚合。

### 真因

全量读口在渲染层：记忆侧没有等价聚合入口（只有 `listMemoriesLean`），审计侧 digest 虽有但缺当日明细（今日入库/拦截/召回 token 序列/最近 N 行），所以首页只能整本搬。

### 修复

1. 新增内核纯函数 `buildHomeDigest`（`src/core/memagent/homeDigest.ts`）：一次算好四卡 / 异常 / 活跃记忆 Top3 / 待办 / 图谱 / L0–L6 刻度 / 效果四卡 / 最近召回与最近入库 / 待回传计数 / 最近同步时间；主进程与内存后端共用同一份。
2. `AuditDigest` 扩展 `today`（write/filtered/recall/graft/sampled*/recallPayloadSeries）与 `recent`（`recentLimit>0` 才下发，列表投影），首页三面板改由它派生。
3. 存储层新增可选 `queryHomeDigest`：types → HostBridgeStorage → hostBridge 白名单 → preload → `IPC.storageHomeDigest` → storageIpc（会话可见性过滤）→ main 注册；InMemoryStorage 就地实现供测试。
4. 纯函数下沉内核以避开浏览器依赖：`layerGraph.ts`、`savedPct.ts`、`computeOnboardGains`/`emptyOnboardGains`/`RecallAggregate` 迁到 `core/memagent/`。
5. `getHomeFeed` 优先走快路径；无能力时回退「读账本 + 同一份内核纯函数」，镜像异常合并与 `sync` 组装仍在渲染层（`wired:false` 不变）。

### 三道闸门证据

- A：`npm run verify:fast` EXIT=0，455 文件 / 5,685 用例，Lines 84.32%；索引 `--write` 后 `--check` 通过。
- B：新增 6 例——快路径「只走一次聚合」（计数器断言 digest=1、list/lean/audit=0）、「快路径与回退路径数字逐项一致」、digest 今日明细口径、`recentLimit` 下发与截断、`homeDigest` 会话可见性 + 无会话拒绝。
- C：① `buildHomeDigest` 去掉内部配置行过滤 → 首页「内部配置不参与读数」红；② 快路径临时改走回退 → 「只走一次聚合」「失败明示」红；两处均还原后复绿。

### 复测（2026-12-12 09:0x，打包重启 + CDP 9222）

- 登录态首页 reload 后未 GC：`performance.memory.totalJSHeapSize` **125.2MB**（这是瞬时垃圾，不是常驻）。
- 强制 GC（`HeapProfiler.collectGarbage` ×3）后稳态：`Runtime.getHeapUsage.usedSize` **7.5MB**、`performance.memory` used 8.5MB / total 9.3MB；同口径下批次87 结束时的登录态基线是 **168MB** → 约 **-95%**。
- 首页确实装载完成（不是空页）：画面内可见「累计 15039 次命中 / 本机账本 9209 条·1 域 / 估算 ¥7806.05 / L1–L6 图谱」。
- 主进程聚合耗时（`actions.log`）：`ipc:storage:homeDigest {"ms":40}`、`ipc:storage:auditDigest {"ms":12–18}`；登录后首个桥接调用有一次 2,113ms 的冷启尖峰（首次全量读账本），之后 38–48ms。
- 进程工作集：两个渲染进程 143MB / 138MB，主进程 1,761MB（批次87 记录的主进程基线 1.85–2.4GB，本轮未变差）。

### 遗留与边界

- 纯浏览器 HTTP 后端没有 `queryHomeDigest`，仍走回退（渲染层全量读），桌面端才是收益路径。
- 主进程仍一次读全量（峰值移到主进程），渲染层只收数字 + ≤120 图谱节点。
- 异常主进程先收口 50 条，渲染层合并 mirror 后取 8；`recallPayloadSeries` 保持旧顺序口径。
- 本轮只量了首页与稳态；「切到重型页（MCP 接入页）再切回」的耗时与峰值未逐项测，沿用批次87 的结论。

### 可复用教训

1. 迁聚合前先确认「要用到的每个字段能否在纯函数里算」——`coreHome` 头部混着 `mirrorClient`/React 依赖是最大阻塞，抽纯函数比整体搬运安全。
2. 回退路径必须复用同一份内核纯函数，否则快慢两路数字会悄悄分叉；用「两路逐项相等」用例锁死。
3. 移动纯函数模块时优先 `git mv` + 编译器找引用；批量改引用不要用会重写编码的脚本（本轮踩到 PowerShell `Set-Content` 把单引号写坏，靠 HEAD + 归一化 LCS 还原）。
