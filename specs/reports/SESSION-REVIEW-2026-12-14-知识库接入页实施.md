# SESSION REVIEW · 知识库接入页实施（2026-12-14）

## ① 现象与真正根因
用户要求「按照设计稿开始设计知识库接入页」。设计稿 `design/ui/知识库接入页_设计稿_按功能重构.html` 是静态 HTML，含五页签与一段演示脚本：点「试扫」把文档数写成 3。若照搬脚本，页面会出现演示数据，违反壳层「全站零演示数据」与 KB-MOUNT v1 的只读真值口径。真正根因不是样式缺什么，而是**设计稿与运行时的数据契约不同**：设计稿用硬编码演示值证明版式，运行时必须从 `kb:invoke(status)` 旁表真值取数，缺值写「未取数」。

## ② 走过的弯路
- 第一次把 IPC 的 `sessionId` 作为 handler 第四参但没并入 payload，typecheck 报 TS6133 未使用；表面是参数清理，实质是写操作会话闸门拿不到会话，必须把 `sessionId` 合进 payload 再交给 `knowledgeInvoke`。
- `ingest` 起初在「确认提炼」时重新扫描；P1 快路径使重扫 `pending=0`，测试报「新写 0 条」。根因是把已扫出的待写当作可重算数据，而快路径本就设计为不产条目。
- `vi.fn(async (op: string) => …)` 只声明一个参数，后续断言 `call[1]` 触发 TS2493 元组越界；是测试桩签名错，不是实现错。
- 壳层导航数量硬编码 24 项，`views.test.ts` 与 `workspace.test.tsx` 两处都要同步改 25，漏一处就红灯。

## ③ 修复点与防复发
- 页面五页签全部落地为真实 React 整页：清单只列四家知识库软件、IMA 恒「待复核」；冲突区明示 P6 未启用，不显示设计稿示例两条；无宿主时所有读数写「未取数」。
- 新增单一通道 `kb:invoke`：`status` 只读开放且零写入（文件不存在不建空库），`pickDir/sourceCreate/sourcePolicy/scan/ingest` 全过会话闸门；只读锁与 egress deny 由内核强制。
- 真扫产出的 `pending` 暂存在主进程 `Map<sourceId, PendingItem[]>`，`ingest` 消费后清空；避免快路径重扫丢待写，也避免缓存重放。
- 三道闸门：双 tsconfig 0 error；新增 30 例全绿（页面 5 + IPC 5 + views 12 + ipcChannels 8），受影响壳层 101 例全绿；C 变异三处（IMA 改「可接入」/ 去 pending 缓存 / 删 NAV 项）均红灯→还原绿灯，diff 全空。
- 防复发已固化：测试里直接断言「IMA 待复核」「冲突不显示示例」「试扫提示未写旁表」，变异一改就红；设计稿演示脚本没有进入运行时代码。

## ④ 遗留项与下一步
- 全量 `npm test` 12 failed / 5965 passed（修复前），其中 1 例是本次导航 24→25 未同步，已改；其余 11 例属既有在途 web 模块（Home / overview / AgentOnboard 等），本轮零触碰。
- P4 Notion、P5 飞书仍需用户 OAuth 授权；P6 冲突与写回待策略拍板；P7 IMA 接口与配额未验证。页面只展示这些阶段事实，不宣称已接入。
- 出站 P3 内核已支持 preview/confirm/undo，但本页只展示规则，未做任务列表与令牌确认面板。
- L2–L6 无真实 LLM 时不补炼；`write_memory` 回执已核验（transcript line 2266：`function_call_result`、`dedup.action=new`、`content_l1` 完整非空），mem_id `mem_01M9T4YHMABFAH2FGMYFJBCDJW`（L1 stub，L2 跳过）；非空头声明。
- 打包闭环：关端（PID 19076 释放 8200–8204）→ `npm run package` 成功（EPERM 改目录 `installer-20261214-112852` 后收口）→ 验产物通过（安装包 642,925,770 B / sha256 `7b30af4e…`；`package.json` 指纹 `21efa5a3…` 未变；`main.cjs` 与包内逐字节一致）→ 启端后台任务 `Dd5MAj` 在 334 ms 退出、stdout/stderr 全空、8200–8204 未监听，与 P2/P3 同一非交互会话现象；**运行态未核实**，按既有口径不判产物损坏，需桌面会话手工复核。

沉淀：设计稿演示值只能是版式证据，不能成为运行时真值；当读路径有快路径时，「待处理项」必须作为显式状态传递，不能依赖重扫重建。
