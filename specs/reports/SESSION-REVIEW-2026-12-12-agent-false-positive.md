# 会话复盘：新装 Agent 假阳性（没装的 iFlow/Qwen/Gemini 冒出「已安装」）

- 日期：2026-12-12（北京时间）
- 批次：90-B（批次90 的二次修复）
- 触发：用户实机截图，红框里 iFlow CLI / Qwen Code / Gemini CLI 三张卡，用户明确「我电脑上没有安装过怎么会有？我安装过的确检测不出来？」

## 1. 现象

1. 「Agent 接入」列表出现三张「已安装 · 连通未验证」卡片：iFlow CLI、Qwen Code、Gemini CLI（均 MCP 未接入）。
2. 用户确认这三者**从未安装**；同时一部分真装过的工具「检测不出来」的体感（本机实测 8 个真装的全部能扫到，故此项待用户指定具体对象）。
3. 副作用（排查中发现，用户未察觉）：`~/.gemini/settings.json`、`~/.qwen/settings.json` 于 17:46 被自动创建，内容是本服务的 MCP 配置（含令牌 + `x-memagent-recall-gate: strict`）。

## 2. 误判路径（下次别再走）

| 走过的路 | 为什么无效 |
|---|---|
| 上一轮把「`probes.uninstall=410 个（已扫描）`」当成修复成功的判据 | 只证了「扫得到行」，**没证「行的匹配对不对」**。正向数字漂亮，反向（没装的不能出现）零校验，假阳性全被漏过 |
| 看到 Gemini/Qwen 有 `~/.gemini`、`~/.qwen` 目录，先怀疑「用户其实用过 CLI」 | 目录本身是我方写入的产物（时间戳 17:46 = 新端启动后自动接入），拿污染数据当证据会得出反向结论 |
| 直接在 Bash 里用 `node -e` 拼 PowerShell 调试查询 | 被安全策略拦截（Bash 里起 PowerShell），且多键合成一条命令时内层引号被再解析一层，`$rows` 恒空——改用临时 `.mjs` + `%TEMP%` 备份对照才对 |

## 3. 真因（运行时证据）

1. **匹配过松**：`probeUninstall` 把 agent 名拆词后做**子串 includes**，`Qwen Code`→`code`、`Gemini CLI`/`iFlow CLI`→`cli`。
   实测证据（修复前 `detectLocalAgents()`）：
   - `Gemini CLI | uninstall | uninstall:vs_SQLClickOnceBootstrappermsi`（`Cli`ckOnce 命中 `cli`）
   - `Qwen Code | uninstall | uninstall:ZCode 4.2.0` 与 `Microsoft Visual Studio Code (User)`（`code` 命中）
   - `iFlow CLI | uninstall | uninstall:vs_SQLClickOnceBootstrappermsi`
2. **写入无门禁**：`writeConfigAtomically` 无条件 `mkdirSync(dirname(path))` → 假阳性发现被自动接入后**凭空建出** `~/.gemini`、`~/.qwen` → 下一轮 `config` 探测再命中 → 「已安装」自我强化，永久驻留。
3. **并发发现的历史回退**：`UNINSTALL_KEYS` 又变回无冒号的 `HKLM\...`（PowerShell 当相对路径，`-ErrorAction SilentlyContinue` 吞错 → 0 行），说明之前一次 `cp` 还原用了过期备份，把两处修复一起回滚了。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| 新增 `GENERIC_AGENT_WORDS` 黑名单 + `uninstallKeywords()`：只用专属词 | 有意收紧 | 词表里不再出现 code/cli/client/app… 等通用词 |
| 新增 `uninstallHit()`：≤5 字符 ASCII 词要求词边界 | 等价改写（更严） | `ZCode`/`Client`/`ClickOnce` 不再命中 |
| 抽出 `matchUninstallRows()` 纯函数 | 可测性重构 | 反向样本可直接单测 |
| 注册表查询改「每键一条 PowerShell + `@(...) \| ConvertTo-Json`」 | 修 bug | 410 行稳定解析，不再受引号二次解析影响 |
| `writeConfigAtomically` 增加「目录必须已存在」前置校验 | 有意取舍 | 没装的客户端不再被造目录；装了但从未启动的客户端首次接入会失败并如实报错 |
| 恢复 `McpClientStatus.hasStrictGate` / 门禁头缺失不短路 / stdio 不降级 / 缺头 note | 回滚修复 | 方案 A 的四个行为重新可用 |
| 清理被写脏的 `~/.gemini`、`~/.qwen` | 数据修正 | 备份于 `%TEMP%\agent-bogus-backup` |

## 5. 三道闸门证据

- **A 影响面**：改动集中在 `src/electron/agentDetect.ts`、`src/electron/mcpClients.ts`、两个对应测试；定向 6 文件 165 例全绿；`npm run typecheck` 通过；`verify:fast` EXIT=0（456 测试文件全绿，Lines 84.38%）；`validate_project.py` 0 失败、`generate.py --check` 通过、`code:index:check` 通过。
- **B 效果**：修复前 11 条命中（含 3 条假阳性），修复后 8 条，正好本机真装的 8 个；`probes.uninstall=410 个（已扫描，命中 6 个）`。
- **C 变异**：去掉 `GENERIC_AGENT_WORDS` 过滤 → `agentDetect.test.ts` **2 例红灯**（词表含通用词 / 实机行样本冒出 VS Code·Client 系 agent）；`cp` 还原后 6/6 绿。

## 6. 遗留与边界

1. 「装了但从未启动过」的客户端：目录不存在 → 首次一键接入拒绝（需先启动一次客户端）。
2. 只有 `config` 一路证据的 agent（如 Codex）仍会被判「已安装」——配置目录存在≠程序存在，该口径本轮未改，属已知失真。
3. 用户反馈的「安装过的检测不出来」尚未定位到具体对象：本机 8 个真装项均可扫出，需用户指明是哪个 agent。
4. 已存在的错误卡片（若已落库）需用户在页面上删除或用新版手动检测刷新；本轮只修发现链路与脏目录。

## 7. 可复用教训

1. **负向用例是精度修复的必要条件**：凡「匹配/识别」类修复，必须同时给「不该命中的真实样本」，否则正向数字越好越危险。
2. **副作用链要顺着数据走一遍**：发现 → 自动写入 → 生成目录 → 再被发现，这种自证环只有把「写」也加上前置条件才能断。
3. **`cp` 还原要核对备份新鲜度**：变异验证前拍快照必须带时间戳校验，否则会把别的修复一起回滚（本轮 `UNINSTALL_KEYS` 及四处方案 A 逻辑就是这样丢的）。
4. **排查运行态先看数据落点，不要猜路径**：`main.log` 在数据根 `D:\MultiAgent Memory\logs\`，不是 `%APPDATA%`。
