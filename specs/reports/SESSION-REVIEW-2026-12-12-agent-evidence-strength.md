# 会话复盘 · Agent 安装证据强度（2026-12-12 批次93）

## 1. 现象

用户连续第三次贴 Agent 接入页截图（19:51），红框圈住 6 张「已装 连通未验证」卡：GitHub Copilot、腾讯 ima、豆包、千问、Hermes Agent CN Desktop、CodeBuddy CN，原话：

> 「为什么还是没有安装怎么就检测到了？」

上一轮（批次92）刚补完 46 条品牌表 + PowerShell/reg.exe 双扫，用户的质疑点从「扫不到已装」变成「扫出了没装的」——假阳性方向。

## 2. 误判路径

- **第一反应「注册表双扫是不是又在扫垃圾」**：不对。`probes.uninstall` 实机 410 行、命中 10 个，每条都能对上「程序和功能」里的真实卸载项（`千问 (C:\Program Files\QianwenApp\)`、`豆包`、`ima (D:\Program Files\ima\ima.copilot)`、`Hermes Agent CN Desktop (D:\Programs\...)`）。这批不是误报。
- **第二反应「品牌表词太宽」**：也不对。`ima.copilot` 撞 `copilot` 早有 `denyPatterns` 挡住，实机 GitHub Copilot 的 `via` 是 `config`，不是 `uninstall`。
- **真正该早点看的证据**：`detectLocalAgents()` 每条结果的 `via` + `source`。一打印就分清了两种假阳性：
  - `GitHub Copilot | config | config:c:/users/lhq/.copilot` —— 只有配置/日志目录（`config.json` 里只有 `firstLaunchAt`，`logs/` 是 Copilot CLI 的运行日志，程序早已不在 PATH）；
  - `CodeBuddy CN | app | app:C:\Users\LHQ\AppData\Local\CodeBuddyExtension` —— 目录名含 `codebuddy`，内容是 `Cache/Data/Logs`（IDE 扩展缓存），没有任何 exe。
- 弯路代价：先在「品牌词/反证词」上找了两轮，实际根因在**证据强度分级缺失**，和词表无关。

## 3. 真因（运行时证据）

本机探针（esbuild 直跑 `detectLocalAgents()`，`MS 2921`）：

```
GitHub Copilot | config | config:c:/users/lhq/.copilot          ← 软证据单独成卡
CodeBuddy CN   | app    | app:C:\...\AppData\Local\CodeBuddyExtension  ← 目录名匹配，无 exe
Hermes Agent.. | app    | app:C:\...\cn.org.hermesagent.desktop ← 0 字节空目录
deepseek harn. | app    | app:C:\...\@deepseek-aidsh-desktop-updater   ← 证据指到更新器缓存
installdirs = 安装目录 428 个（命中 13 个 Agent）
```

两条判据缺失：

1. `probeConfigs` 把「home 下有配置目录/会话日志」当成安装证据，且参与并集 → `~/.copilot` 直接出卡。
2. `probeInstallDirs` 只比一级目录名（`matchNamesToAgents`），**不校验目录里有没有程序** → 缓存目录、空目录、只有 `resources/` 的目录全部算「已装」，`via` 还统一记成 `app`（最强证据档）。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| 新增 `HARD_EVIDENCE = {cli, app, startmenu, uninstall}` + `mergeInstallEvidence()`，`config` 不单独成卡 | 语义收紧 | GitHub Copilot 消失（软证据只留 `probes`） |
| 新增 `dirHasExecutable(dir, depth=3)`：递归找 `.exe`，排除 `unins*/updater/setup/install/crashpad` | 新增校验 | `CodeBuddyExtension`、`cn.org.hermesagent.desktop`、`D:\Programs\CodeBuddy CN\resources` 全部不再算已装 |
| 新增 `JUNK_DIR`：`updater/update/installer/extension/cache/crashpad` 目录不进候选 | 新增过滤 | `@deepseek-aidsh-desktop-updater` 不再抢走 deepseek harness 的证据 |
| `expandInstallDir`：`Program Files` 与 `Programs` 前缀按 C/D/E/F/G 展开；`APP_PROBES` 补 D 盘路径与 `hermes-agent-cn-desktop.exe` | 等价扩展（提高准确度） | 证据指向真实 exe：`D:\Programs\DeepSeek Harness\DeepSeek Harness.exe`、`D:\Programs\Hermes Agent CN Desktop\...exe` |

## 5. 三道闸门证据

- **A 影响面**：`src/electron/agentDetect.ts`（检测内核）+ `specs/code-index.generated.md`。下游 `autoDiscovery` / `autoOnboard` / `AgentOnboardPage` 的数据结构未变，只少了 `found` 条目。`npm run verify:fast` EXIT=0：**459 文件 / 5741 例全绿，Lines 84.33%**；`npm run typecheck` EXIT=0；`code:index:check` 通过（580 源 / 224 文档）。
- **B 效果**：本机探针 **14 → 12**，剔除 GitHub Copilot、CodeBuddy CN；`installdirs` 命中同 12 个 Agent，另记录「23 个同名目录无程序已排除」；`uninstall` 仍 410 行/命中 10 个；`startmenu` 42 个快捷方式/命中 12 个。
- **C 变异**：① `dirHasExecutable` 首行插 `if (depth >= 0) return true;` → 「空目录/只有缓存」与「只有 uninstaller」2 例红灯；② `HARD_EVIDENCE` 加入 `'config'` → 「config 不单独成卡」1 例红灯。`cp` 备份还原后 16/16 绿（**未用 `git checkout --`**，避免回滚同文件其他未提交改动）。

## 6. 遗留与边界

1. **卸载残留仍显示「已装」**：千问 / 豆包 / 腾讯 ima / Hermes 在注册表里仍有卸载项（「程序和功能」里能看见），按定义就是已登记程序；UI 未区分「装好能用」与「卸载残留登记」。要区分需读 `InstallLocation` 下 exe 并请用户确认，本轮未做。
2. **AI 侧没验证到的**：桌面端真实卡片是否同步从 14 降到 12，需打包重启后目视确认（本轮只到探针 + 单测）。`reg.exe` 在代理沙箱被列黑名单（`PROGRAM BLOCKED BY SECURITY POLICY`），reg 路恒 0 行，双扫的 reg 分支只在桌面端进程里生效。
3. 垃圾目录规则会误伤品牌名含 `update/extension/cache` 的产品（目前无）；`dirHasExecutable` 拒收 `.bat/.cmd`，纯脚本型 Agent 会漏。

## 7. 可复用教训

1. **「已装/未装」必须按证据分级，而不是按证据是否出现**：配置目录=用过，目录名=像，exe/卸载项/快捷方式/PATH=装着。把 soft evidence 和 hard evidence 混进一个并集，必然在「卸载残留多、缓存目录多」的机器上翻车。
2. **目录名匹配必须跟一次「里面有没有真程序」的校验**，否则 `*Extension`、`*-updater`、空目录会稳定冒充安装。
3. 排查这类问题**第一件事是打印每条的 `via` + `source`**，比读代码猜词表快一个数量级；`probes` 里的计数（`N 个同名目录无程序已排除`）要写进 UI 可见处，用户才有得核对。
4. 变异验证仍坚持 `cp` 备份 → `cp` 还原，不用 `git checkout --`（上一轮因此回滚过整份未提交修复）。
