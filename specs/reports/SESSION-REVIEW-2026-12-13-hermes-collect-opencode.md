# 会话复盘 · 2026-12-13 · Hermes 双端接入/采集 + OpenCode 假卡清理

## 1. 现象

- 用户原话（本轮）：「将此对话沉淀入库，做Hermes 采集」「agent接入 怎么又检测到opencode，你怎么改的？没有安装的就不要显示直接删除」。
- 前序现象：Hermes Agent CN Desktop 接入后「还是没有连通」；商店版重启后「还是检测不到」；MCP 面板两行显示「不可测」；采集覆盖里两个 Hermes 都只是「尚未登记会话适配器」。

## 2. 误判路径（下次别再走）

1. 把 `Hermes Agent` 与 `Hermes Agent CN Desktop` 当**别名**合并 —— 用户明确指出「是 2 个 agent」。别名化导致只写一份配置、只出一行。
2. 以为 `%LOCALAPPDATA%\hermes` 目录存在就能建卡：`sessions` 通道产出 `via:'config'`，而 `mergeInstallEvidence` 只放行 `cli/app/startmenu/uninstall`，软证据一律进 `softFound` → **永远不成卡**。
3. 把「不可测」当成「没启动」：它其实只表示 `CLIENT_PROCESS_NAMES` 里没有该客户端的进程名。
4. 以为「采集覆盖没加」是清单漏项：清单本身有行，只是状态 `no_store` / 原因太笼统，且没有适配器。

## 3. 真因（运行时证据）

- 商店版是 MSIX：进程 `Hermes Agent.exe` 来自 `C:\Program Files\WindowsApps\NousResearchInc.HermesAgent_2026.8261.190.0_x64__sznbd6dv1j3v4`，exe 不可枚举；数据根 `%LOCALAPPDATA%\hermes`（`state.db` 540 KB、`config.yaml` 含 `mcp_servers: {}`）。
- CN 桌面端：`D:\Programs\Hermes Agent CN Desktop`，HERMES_HOME = `<安装目录>\data\hermes-home`；运行时 `_internal/tools/mcp_tool.py` 明写「read from config.yaml under the `mcp_servers` key」。
- 真机探测输出（临时探针，已删）：`HARD=[Hermes Agent(app, state.db), Hermes Agent CN Desktop(app, exe)]`、`SOFT=[]`。
- 覆盖清单复算：两行都在，但旧口径是通用「尚未登记适配器」。
- `state.db` 真实 schema：`sessions(id,title,started_at,last_activity_at,hidden,…)`、`messages(session_id,role,content,timestamp,active,compacted,tool_name,…)`；本机 2 会话 / 22 条消息。
- OpenCode：`where opencode` 为空、`~/.opencode` 不存在，但 `agent-onboard.json` 里仍有历史卡 —— 属于「未登录时清理逻辑不跑」导致挂着的旧卡，不是本轮扫描新增。

## 4. 修复（改动 — 性质 — 效果）

| 改动 | 性质 | 效果 |
|---|---|---|
| 拆成 `hermes`（CN）与 `hermes-agent`（商店版）两份配方 | 纠正 | 各写各的 config.yaml，各出一行 |
| `mergeMcpYamlMapConfig` 支持 `mcp_servers: {}`：先展开成块写法再插子键 | 缺陷修复 | 不再产生非法 YAML |
| `APP_PROBES` 增 `hardFiles`，商店版用 `state.db` 作硬证据 | 有意取舍 | 进 `found`、可建卡；空目录仍只算软痕迹 |
| `CLIENT_PROCESS_NAMES` 补 `hermes-agent`/`hermes` | 补齐 | 面板显示已启动/未启动，不再「不可测」 |
| 新增 `readHermesSessions` + `hermes-sqlite` parser + `SESSION_SOURCES['Hermes Agent']` | 新能力 | 采集覆盖从 unsupported 变真有 source；只取 user/assistant 正文 |
| 卡片清理去掉登录前置（只判 `session.loading`） | 有意取舍 | 未登录也删无安装证据的卡（OpenCode）；`found` 为空仍不删 |

## 5. 三道闸门证据

- A 影响面：`tsc --noEmit` 通过；`vitest` 定向 174 → 68 → 45 例全绿；`npm run test:gate` 出现过 3/5 例失败，逐个单跑全绿（`coreHome` 32/32、`storageIpc` 10/10、`SessionsPage` 7/7、`sqliteStorage` 45/45），确认是并发下的既有偶发（含 0xC0000409 原生崩溃），与本次改动无关。
- B 效果：真机 `state.db` 可读（2 会话 / 22 条）；`hermes-agent` 与 `hermes` 两份配置探测 `state=wired`、令牌与 `keys/mcp-token.txt` 一致；`HARD` 含两个 Hermes。
- C 变异：①去掉 `coalesce(compacted,0)=0` → Hermes 读取用例红灯；②`firstExistingFile` 恒返回 null → 安装证据用例红灯；③`hermes-agent` 进程名改错 → 运行态用例红灯；三次均还原后绿。

## 6. 遗留与边界

- **采集需要登录会话**：重启后 `ipc:collector:status` 报 `no_session`，Hermes 采集不会跑，必须登录。
- **CN 桌面端仍无采集**：库在安装目录、无稳定可推导路径，如实「未发现会话」，不硬扫盘符。
- **OpenCode 卡**：代码已改为挂载即清理，但需打开接入页触发；未打开页面前 `agent-onboard.json` 里仍留着那条，属预期。
- **记忆写入**：`write_memory` 因 L0 未解锁返回 pending（`pend_01M9PFNQBY7FC7MWVFC3RHWM5Z`），解锁后自动重放，不算已落库。
- 并发下 `test:gate` 仍有偶发失败（每次换不同用例），单跑全绿；未做进一步隔离改造。

## 7. 可复用教训

1. **「证据等级」比「路径存在」重要**：能建卡的是 `via:app/cli/startmenu/uninstall`，`config` 只是软痕迹；MSIX 这类不可枚举安装，就用运行时产物（`state.db`）当硬证据。
2. **同一个品牌可能是多个产品**：接入前先确认「是几个 agent」，别名合并是最容易犯且用户一眼能看出的错。
3. **「不可测」要能自解释**：UI 文案应直接指向缺失的映射（进程名表），否则会被误解为「没启动」。
4. **未登录态也是运行态**：任何「清理/纠错」逻辑若绑在登录会话上，未登录时就会留下脏数据（OpenCode 卡即例）。
