# SESSION REVIEW · 2026-12-14 · 知识库接入全部接真（P4/P5/P6/P7 接线）

> 范围：把 P4（Notion）、P5（飞书）、P6（写回与裁决）、P7（IMA）从「内核有、界面没有」接到「按钮能点、点击有真回执」。
> 批次 122。前置：批次 121（P6/P7 内核，255 例）已交付。

## 1. 现象与真正根因

用户上一轮结束时的原话是「先做第 1 条，接线，将知识库接入全部接真」。上一轮我自己写的下一步第一条就是「接线：`kb:invoke` 加 sync 的 plan/confirm/apply/undo 与冲突列表/裁决 op，页面加写回面板」。

现象很清楚：知识库接入页上，Notion/飞书/IMA 三张卡片全是「本版未接」，Tab 4 的「待裁决冲突」写着「P6 未启用」，`kb:invoke` 的 op 白名单里没有 `feishuScan` / `imaScan` / `syncPlan` 任何一个。内核测试是绿的，用户点不到——**绿的是代码，不是能力**。

真正根因有三层，不是「少写几个 op」：

1. **内核与宿主的分层缺口被内核测试掩盖了**。内核（`feishuScan` / `imaScan` / `syncWriteback`）全部是注入式接口：节点列表、笔记列表、读写目标都由调用方给。因此单测绿不代表能真跑——真跑缺的不是判定，是**谁来拉网络、谁来读写文件、谁持有凭据**。这一层没有测试会提醒你，只能靠「从 UI 反推」。
2. **凭据生命周期没有落点**。飞书 refresh 必须带 `app_secret`；如果只把它留在内存（P4 Notion 的做法），进程一重启、2 小时一过，token 就再也刷不动，用户每次开应用都要重授权。这不是「体验问题」，而是**接线后必然会暴露的功能缺口**，必须在接线这一轮解决。
3. **写回缺少可信的人工确认位置**。内核的 `confirmWriteback` 要求 `plan.gate.allow`，而 gate 的 `E_CONFIRM_REQUIRED` 又要求 `humanConfirmed`。如果宿主把 `humanConfirmed` 从渲染层传进来，UI 传个 `true` 就绕过了「前 10 次人工确认」；如果不传，`confirm` 永远被自己的闸门拒死。**唯一自洽的解释是：那次点击就是确认**——闸门在 `syncConfirm` 里用 `humanConfirmed=true` 重算，`apply` 只信任务记录。

## 2. 排查路径与弯路

- **`confirm` 的自锁**：第一版 `syncConfirm` 直接把 `plan` 原样交给 `confirmWriteback`，而 plan 是在 `syncPlan` 时按 `humanConfirmed:false` 算的，`gate.allow=false` → 每次确认都回 `E_CONFIRM_REQUIRED`，按钮永远点不通。测试一开始也照这个错误语义写，是「开 egress 后可写回」这条用例把矛盾逼出来的。修法：`syncConfirm` 用 `checkWritebackGate({humanConfirmed:true})` 重算，并把计划时的 `whitelisted` 一起缓存在 CachedPlan 里复核（防止「计划后改策略」绕过）。
- **`apply` 把确认又要求了一遍**：修完 confirm 后，`apply` 仍传 `body.humanConfirmed === true`，测试立刻在 `E_TARGET_CHANGED` 那条用例上炸出 `E_CONFIRM_REQUIRED`——因为它没传这个字段。真正的语义是：人工确认发生在 confirm，apply 只信 `job.human_confirmed`。改完后这条用例才真的在测「目标被改」而不是「确认丢了」。
- **`egress` 传不进策略**：`sourcePolicy` 的分支只把 `classes`/`includeTxt` 递给 `updateSourcePolicy`，页面上加了「允许写回」按钮也改不动白名单，`plan.whitelisted` 恒 false。这是「页面看着能点、后端没接」的典型；靠测试里断言 `plan.whitelisted === true` 才暴露。
- **测试文件里的 `files` 字段类型漏声明**（批次 121 遗留）：`deps()` 的返回类型是 `WritebackDeps & {audits}`，实现里多塞了 `files`，用的时候 `d.files` 直接 TS2339。上一轮「双 tsconfig 0 error」是在加这段用例之前跑的，属于**收尾顺序错误**，本轮补上并把顺序固定为「最后一条用例落地后再跑一次双 tsc」。
- **假加密器把明文留在了「密文」里**：第一版 fake cipher 是 `enc:${plain}`，文件里当然还搜得到 `k-123`，测试红。这不是实现错，是**测试替身太假**——改成 base64 后才真正验证「文件里没有明文」这件事。

## 3. 修复点与防复发

### 宿主层（5 个新文件）

| 文件 | 职责 | 关键防线 |
|---|---|---|
| `electron/feishuOAuth.ts` | state/URL/回调校验/响应解析 + 回环服务器 + 换 token + 刷新 | 授权 URL 无 secret；state 一次性 10 分钟；只监听 127.0.0.1 |
| `electron/feishuClient.ts` | fetch 版 `FeishuHttp` + 空间/节点/docx 采集 | BFS 深度 20 + node_token 去重；403 → `permission_denied`；分页封顶 |
| `electron/appSecretStore.ts` | 应用级密钥密文存储 | safeStorage 加密、0600、回执不回显 |
| `electron/imaCredentials.ts` | IMA Client ID + API Key 密文存储 | 无加密器 fail-closed；指纹只给 client_id 尾 4 位 |
| `electron/knowledgeSyncIpc.ts` | 写回接线：计划缓存 / vault 读写 / 标记块 / 冲突 | 正文只在内存；apply 信 `job.human_confirmed`；畸形块即登记冲突 |

### 新增 12 个 op（`kb:invoke`）

`docs`（只读）、`feishuStatus` / `feishuAuthBegin` / `feishuAuthComplete` / `feishuScan`、`imaStatus` / `imaKeySave` / `imaScan`、`syncStatus`（只读）/ `syncPlan` / `syncConfirm` / `syncApply` / `syncUndo` / `conflictResolve`。
口径不变：只读 op 不过会话闸门，其余逐 op 过；异常一律收敛成 `{ok:false, code, error}`，不回栈。

### 页面（2 个新组件 + 3 处接线）

- `CloudPanels.tsx`：三家云面板，凭据表单 + 开始授权/我已完成 + 扫描 + 真实回执；密钥环不可用时**不显示授权按钮**，只说明原因。
- `SyncPanel.tsx`：选文档 → 生成计划 → 确认 → 执行 → 撤销，冲突四选一，任务与补偿列表。
- `KnowledgePage.tsx`：四卡换成真面板、Tab 4 换成写回面板、出站卡片加「按源开启写回」开关；文案里三处「本版未接」全部删掉。

### 防复发

- **双 tsconfig 放到最后跑**：本轮把 `tsc × 2 → 定向测试 → 变异 → 全量` 的顺序写在复盘里，避免再出现「最后加的用例没进类型检查」。
- **测试替身要能证明结论**：假加密器改成不可见明文，否则「无明文落盘」这类断言永远为假绿。
- **页面测试断言 op 载荷**：`syncPlan` 必须收到 `{docId, blockText}`，不能只断言「被调用过」——这轮 `egress` 漏接就是靠载荷断言抓的。

## 4. 遗留项与下一步

1. **三家真账号端到端未跑**：Notion 需用户建集成拿 client_id/secret；飞书需自建应用并被加入知识空间；IMA 需在 `agent-interface` 生成 Key。本轮全部用注入 fetch 的假服务验证，`getaddrinfo`/代理/证书只能在用户机器上暴露。
2. **写回只开 Obsidian 标记块**：Notion/飞书/IMA 的 doc 一律 `not_writable_target`。云侧写回要做「先 diff、再确认、后写」的第二套闸门，属下一阶段。
3. **飞书不带增量游标**：`last_edit_time` 未使用，每轮全量拉；大空间受 `maxNodes=2000` 限制，会标 `truncated`。
4. **`auto` 档未开**：即使 egress=auto，仍走人工确认与节流，没做无人值守调度。
5. **commit/push 仍待用户确认**（连续多轮未执行）。

## 5. 验证与收尾

- **A**：双 tsconfig 0 error；知识库+宿主+页面 **1168 例 / 73 文件全绿**；索引 642 源码 / 240 文档 check 通过；全量 `npm test` 见 §6。
- **B**：飞书授权-扫描-刷新-403-401 五条链路、IMA 无凭据/200002/正文不可读/请求头四条、P6 白名单/写回/撤销/并发/失效/冲突六条，逐条断言见代码地图批次 122。
- **C**：三处变异（白名单恒真、回调不校验 state、IMA key 明文落盘）均「变异红灯 → 还原绿灯」，`diff` 空。

## 6. 收尾实况

- 全量 `npm test` 结果、打包产物大小与哈希、沉淀回执见 `.workbuddy/memory/2026-12-14.md` 对应条目。
