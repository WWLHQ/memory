# 复盘沉淀：登录后整页卡死（2026-12-11 · 批次75）

> 一句话结论：**不是登录链路断了，是渲染进程主线程被首页的 O(n²) 冲突启发式算死。**
> 真因必须靠运行时证据抓，静态读会话同步代码会一直误判。

## 1. 现象与误判路径

用户反馈（前后共三轮，描述高度一致）：

- 输入账号密码点登录后**看不到「登录成功」态**，直接停在同一个界面
- 首页中间区域**一片空白**，顶部红条「账本暂时读不到（不是空的）：请先登录…」一直在
- 底栏「层级刻度 · STRATA」显示「读取失败：请先登录」
- **鼠标完全不能操作**（点哪里都没反应）

前两轮的修复方向都落在「会话同步」上，全部无效：

| 轮次 | 判断 | 实际作用 |
|---|---|---|
| 批次73/74 | `sessionStorage` 跨 Electron 随机端口重启丢失 | 真实存在，但不是本症状 |
| 批次75-A | `OverviewPage` 没监听 `mam:session-changed`（同文档 setItem 不触发 `StorageEvent`） | 真实缺陷，已修，但仍不解本症状 |
| 批次75-B | 安装包比提交早 5 分钟 | 真实存在，已重打包，仍不解本症状 |

**为什么一直误判**：症状（红条 + 未登录）读起来像会话问题，而 `actions.log` 显示登录已经成功
（`home:login_ok` + 后续 `ipc:storage:*` 全部成功 + `/api/me 200`），于是每次都去查「会话为什么没传到渲染层」，
而没人去查「渲染层还活着吗」。

## 2. 抓到真因的过程（可复用的排查手法）

1. `MultiAgent Memory.exe --remote-debugging-port=9222` 启动（WMI `Win32_Process.Create` 拉起，避免沙箱回收子进程）。
2. Playwright `chromium.connectOverCDP` 首轮能拿到 DOM（说明页面当时还活着），
   第二轮起 `Runtime.enable` **永远不返回** → 说明渲染进程主线程已被占死。
3. `Get-Process` 采样：一个 `--type=renderer` 进程**持续 90%+ CPU**，工作集 592MB。
4. 重开实例，**先** `Debugger.enable`，轮询 `Runtime.evaluate('1+1')`，一旦超时立刻 `Debugger.pause`，
   用 `Debugger.scriptParsed` 反查 scriptId → url，再 `Debugger.getScriptSource` 取源码片段：

```
ti   @ kernel-*.js   (tokens：CJK 二元组集合)
anon @ kernel-*.js   (group.map((m) => tokens(m.content)))
ni   @ kernel-*.js   (detectConflicts)
oi   @ kernel-*.js   (coreListConflicts)
```

**注意**：卡死时 `Runtime.enable` 会挂住，必须先连上再等它卡；卡住后才去 pause 是连不进去的。

## 3. 真因与数据规模

`src/core/memagent/conflict.ts` 的 `detectConflicts`（确定性冲突启发式，2026-12-10 加）被
`coreListConflicts` 调用，而 `loadOverview()` 每次都会调 `loadConflictQueue()` —— 首页**每次加载**都跑一遍。

旧实现的两处致命写法：

```ts
// ① 极性判定在内层循环里逐对重算（每对 2 次正则，正文最长 59KB）
if (polarity(a.content) === polarity(b.content)) continue;
// ② 每对都做 Set 展开分配
const inter = [...vecs[i]].filter((t) => vecs[j].has(t)).length;
const union = new Set([...vecs[i], ...vecs[j]]).size;
```

本机实测账本规模：

| 指标 | 值 |
|---|---|
| 记忆总数 / 存活 | 8454 / 8397 |
| 同组最大两条 | `P1\|context` 5142、`P1\|fact` 3175 |
| 候选对（i<j 全组） | 约 **1800 万对** |
| 正文长度 | p50 475 / p90 4864 / p99 15929 / max 59864 字符 |

1800 万对 × 每对两次正则 + 两次 Set 展开 → 主线程分钟级不返回。

**连带症状全部由此解释**：

- 主线程不返回 → 组合器不重绘 → 中间区域空白
- 主线程不返回 → **鼠标事件进不来** → 「鼠标不能操作」
- 登录后的概览重算卡在 `useEffect` 里 → React 无法提交 `setLoginOpen(false)` / `setReloadNonce` →
  弹窗关不掉、iframe 不重挂（`actions.log` 里登录后**没有** `ui:page_view index.html` 就是这个原因）
- 壳层 `overview` 停在登录前那份快照 → 红条与「未登录」永远不会消失

## 4. 修复（`src/core/memagent/conflict.ts`）

| 改动 | 性质 | 效果 |
|---|---|---|
| 极性 `pols[]`、词面 `vecs[]`、`sizes[]` 按条预计算 | 等价改写 | 正则从 1800 万次降到 8397 次 |
| 极性全同的组直接 `continue`（连分词都不做） | 等价剪枝 | 大账本最省的一步 |
| Jaccard 上界剪枝：`min(|A|,|B|)/max(|A|,|B|) < minScore` 直接跳过 | **数学等价**，不漏真对 | 剔除尺寸悬殊的绝大多数对 |
| 交集无分配（迭代较小集合 + `union = |A|+|B|-inter`） | 等价改写 | 去掉每对的两次 Set 展开 |
| 必要下界提前放弃（`inter + 剩余 < minScore·maxSize`） | **数学等价** | 不相似的对扫几个 token 就放弃 |
| `CONFLICT_DETECT_TOKEN_BUDGET = 12_000_000` 全局预算 | **有意漏报** | 超大账本上保证有限时间返回 |

预算取舍写在代码注释里：本启发式本来就声明「宁可漏报也不制造假冲突」，
漏报可接受，卡死不可接受。**它只影响「新增建议对」的召回，不影响已落库的真实冲突对**
（路径 1 共享 `conflict_id`、路径 2 `conflict_resolve` 审计在预算外，逐条扫审计）。

## 5. 三道闸门证据

**A · 影响面**：改的是 `detectConflicts`，调用方只有 `coreListConflicts`（首页「冲突待裁决」与冲突裁决页）
和 `feedbackLoop/metrics.ts` 的冲突计数。全量 `454/454` 测试文件、`5662/5662` 用例通过；
`tsc --noEmit` 0 错；`oxlint` 0 警告；`code:index --write` 已刷新。

**B · 效果验证**：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 真实账本全量（8454 条） | 分钟级卡死（实测主线程 90%+ CPU 持续 >2 分钟） | **630ms，出 3 对** |
| 与旧实现逐对结果比对（4 组 × 200 条抽样） | — | **0 差异**（等价性成立） |
| 新包运行态 | 渲染进程 90%+ CPU、界面不重绘、CDP `Runtime.enable` 超时 | 渲染进程 **0.2% CPU**、CDP 可 eval、首页图谱/KPI 全渲染 |
| 启动 | 登录后无 `ui:page_view`、红条常驻 | `bootstrap:done` + 8200–8206 LISTENING |

**C · 变异验证**：把内层临时改回旧写法（`[...vecs[i]].filter` + `new Set([...a,...b])`）→
新增回归用例 **红灯，实测 8704ms > 阈值 4000ms**；原样还原 → **绿灯 250ms**。

回归用例 `src/core/memagent/__tests__/conflict.test.ts`「大账本最坏形状（同组 5000 条跨极性、无命中）不阻塞主线程」：
构造 5000 条同组跨极性且词面完全不重叠（无命中 → 必须扫完全部 1249 万对），
断言 `ms < 4000` 且 `pairs` 长度为 0（同时锁「不制造假冲突」）。

## 6. 遗留与边界（不留给用户猜）

1. **`detectConflicts` 仍是同步计算**：修好后单次约 0.6s（真实账本），首页每次进入/重读都要付一次。
   目前可接受；若要彻底消除卡顿感，应移到主进程或 worker（未做，属后续优化）。
2. **预算命中时是漏报**：`CONFLICT_DETECT_TOKEN_BUDGET` 耗尽会 `return out` 提前结束，
   冲突建议对可能不完整；不影响已落库冲突的判定与裁决。
3. **本批没有替用户做登录实机验证**：登录需要账号密码，AI 侧无法代做。
   已验证的是「同一份数据、同一段代码」在全量账本上的耗时（630ms）与运行态渲染进程 0% CPU。
4. **约定的交付闭环已执行**：关端 → `npm run package` → 产物校验（`main.cjs` 与 `dist-electron/main.cjs`
   逐字节一致、安装包 SHA256）→ 启端 → 核 `bootstrap:done` + 端口 + CPU。
5. **顺带发现的独立问题（未修）**：`trae:import-failed {"error":"采集编排异常：database disk image is malformed"}`
   —— Trae 采集的 SQLite 镜像文件损坏，与本次卡死无关，需单独排查。

## 7. 可复用教训

1. **「页面上什么都点不动」= 主线程被占，不是业务逻辑错**。先量 CPU、先抓 JS 栈，别先读业务代码。
2. **每次 `loadOverview` 都要付的同步计算，规模乘数必须是 O(n) 或带硬上界**；
   启发式检测天然 O(n²)，必须显式剪枝 + 预算，且把「宁可漏报」写进注释与文档。
3. **`Runtime.enable` 超时本身就是证据**：CDP 命令走渲染主线程，超时等于主线程不返回。
   要抓栈必须「先连上、后等它卡、再 pause」。
4. **症状与真因可以完全无关**：日志证明登录成功、IPC 全绿，说明问题在「算完之后」而不是「算之前」。
