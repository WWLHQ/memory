# 会话复盘：Agent 品牌表补全 + PowerShell/reg.exe 双扫 + 采集覆盖一一对应（2026-12-12 批次92）

## 1. 现象

用户原话（配截图）：

> agent接入卡片删掉采集卡片也要删掉 / 扫描逻辑还是不对，扫描不到我电脑安装的agent，请补全目前市场上所有agent品牌条目，另外增加powershell+reg.exe双扫

截图可见：接入页「采集覆盖」卡里 Gemini CLI / Qwen Code / iFlow CLI 三行标红（`未发现会话`），而这三张 Agent 在接入卡片区已不存在——覆盖卡与卡片区**不是一一对应**。
另：本机实装 13 个 AI 客户端，检测只报 11 个（漏 CodeBuddy CN / Hermes Agent CN Desktop / 千问 / 豆包 / 腾讯 ima 等）。

## 2. 误判路径（本轮真实走过的弯路）

1. **把「扫描不到」当成探测失败**：先怀疑五路探测没跑，实际 `probes.uninstall` 显示扫了 410 条——是**识别表里没有那个品牌**，不是没扫。判据错位一次。
2. **先按目录名回查证据路径**：`matchNamesToAgents` 只回名字，再拿名字去 `dirs.find()` 找完整路径，重名目录（`AppData\Local\copilot` 与 `Programs\copilot`）会认错盘符/错目录。正确做法是入参直接传完整路径、匹配只看最后一段。
3. **连吃两次共用词假阳性**：`github` 命中 `com.github.wasilibs`（判成 GitHub Copilot）；`copilot` 命中腾讯 ima 的安装目录 `ima.copilot`。前者靠厂商名黑名单解决，后者靠新加的 `denyPatterns` 反证词解决——说明「加品牌」必须同时加「反证」。
4. **旧代码里还留着一处更松的匹配**：`probeApps` 按「exe 名前缀」匹配开始菜单，把 `GitHub, Inc` 文件夹判成 Copilot。新写的全量菜单扫描本来更严，但旧分支还在生效，两套口径并存 → 去掉旧分支。

## 3. 真因（有运行时证据）

- `AGENT_FINGERPRINTS` 是**品牌白名单**，13 条封顶；白名单外的品牌即使装了也永远扫不到（设计口径问题，不是扫描没跑）。
- 采集覆盖卡直接消费 `session:coverage` 的**全量来源列表**，与本页 `agents` 无任何交集运算 → 没有接入卡片的 Agent 也会列出来（历史假阳性残留在会话库里，于是长期显示）。
- 注册表只有 PowerShell 一路：单点故障（企业策略/杀软拦 `powershell` 即整路失效），且本会话沙箱连 `reg.exe` 都封，验证时暴露「single path 就是 single point」。

## 4. 修复（改动 — 性质 — 效果）

| 改动 | 性质 | 效果（实机现查） |
|---|---|---|
| 品牌表 13 → **46** 条，含中文品牌与国内厂商 | 有意的口径扩张 | 检测 11 → **14**；新增 CodeBuddy CN / Hermes Agent CN Desktop / 千问 / 豆包 / 腾讯 ima / GitHub Copilot |
| `denyPatterns` 反证词 + 厂商名黑名单（腾讯/讯飞/jetbrains/factory/github…） | 新增防线 | `ima.copilot` 不再判成 Copilot；`com.github.wasilibs` 不再判成 Copilot |
| `minKeywordLen`：中文 2 字、ASCII 3 字 | 等价改写（放宽）+ 收紧并存 | `千问`/`豆包` 能认出；`code`/`cli` 仍被黑名单挡 |
| 注册表 **PowerShell + reg.exe 双扫**，按「显示名+安装位置」去重；中文控制台先 `chcp 65001` | 新增第二路 | `probes.uninstall` 写明两路各自行数与失败条数，不静默 |
| 新增 ⑥ 开始菜单全量 `.lnk`、⑦ 各安装根一级目录（C/D/E/F 盘） | 新增两路 | 装在 `D:\Programs`、`C:\Program Files\QianwenApp` 都能认到；`installdirs` 扫 428 个目录 |
| 去掉 `probeApps` 的开始菜单前缀分支 | 删除冗余口径 | 消除 `GitHub, Inc` 类误报 |
| 采集覆盖按接入卡片过滤（`matchesCardName`，名称归一） | UI 层过滤 | Qwen Code / iFlow CLI 僵尸行消失；`deepseek-harness` ↔ `deepseek harness` 仍算同一张卡 |

## 5. 三道闸门证据

- **A 影响面**：改动集中在 `src/desktop/hostScan.ts`、`src/electron/agentDetect.ts`、`src/web/AgentOnboard/{SessionCoverageCard,AgentOnboardPage}.tsx`；回归 `agentDetect` / `hostScan` / `SessionCoverageCard` 三文件；全量 `verify:fast` **EXIT=0，459 文件全绿，Lines 84.34%**。
- **B 效果**：实机 `detectLocalAgents()` 输出 14 条，每条带真实路径证据（`app:C:\Users\LHQ\AppData\Local\Doubao`、`cli:C:\Users\LHQ\AppData\Roaming\npm\claude`…）；`probes.startmenu` 42 个快捷方式命中 12 个；`probes.installdirs` 428 个目录命中 14 个 Agent。
- **C 变异**：① `minKeywordLen` 恒返 3 → 中文品牌用例红灯；② 采集覆盖过滤条件改 `false` → 一一对应用例红灯；合计 **4 例红**，`cp` 还原后 **32/32 绿**。

## 6. 遗留与边界

1. 品牌表仍是白名单：**没列的品牌扫不到**，只能按名字补条目（有意取舍，防假阳性）。
2. 沙箱封 `reg.exe`（本会话实测，拦截会杀调用树），所以 **reg.exe 这一路只能在桌面端实跑验证**；本轮用纯函数 fixture 钉住解析格式，端上 `probes.uninstall` 的 `reg.exe N` 需用户实测确认 > 0。
3. 装在深层目录（一级目录名不含品牌词）仍认不到；服务端类 agent（纯 HTTP 无本地痕迹）仍不覆盖。
4. 采集覆盖过滤在 UI 层：会话库里仍保留全部来源读数，删卡不同步删会话数据。
5. 老 HTTP 客户端配置需点一次「一键接入」才补 `x-memagent-recall-gate: strict`（批次90 遗留，未变）。

## 7. 可复用教训

1. **「扫不到」先分两种**：探测没跑 vs 识别表没列。前者的证据是 `probes.*` 计数为 0/失败，后者的证据是计数正常但目标品牌不在白名单——判错一次就会去改根本没坏的代码。
2. **凡是「加识别」的改动，必须同时加「反证」**：白名单加宽必然带来共用词撞车（`copilot` / `github`），只加正面词不加反证词，假阳性一定回来。
3. **证据要保留入参原貌**：纯匹配函数只回名字、调用方再拿名字回查路径，是隐形 bug 温床（重名即认错），应直接传完整路径、匹配看 basename。
4. **单路采集就是单点故障**：注册表这种「多工具可查」的资源，一开始就该双路 + 去重 + 在探针里写明各自贡献，而不是等被拦了再加。
