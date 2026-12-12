# 会话复盘：新装 Agent 扫不到 + 方案 A（strict 门禁写入接入链路）

- 时间：2026-12-12 17:37 北京时间（P1）
- 用户原话：「我电脑上新安装了agent的为什么就是扫不到？使用方案A」

## 1. 现象

用户新装 Agent 后，接入页自动发现没有出现该 Agent；同时要求把上一轮选定的方案 A（把 `x-memagent-recall-gate: strict` 写进一键接入）落地。

## 2. 误判路径

- 第一反应是 24h 新鲜窗缓存和手动检测入口，但这只能解释“启动不重扫”，解释不了“手动检测也扫不到”。
- 直接调用项目现查函数 `detectLocalAgents()` 后看到 `probes.uninstall=注册表卸载项扫描失败: Command failed: powershell ...`，才定位到卸载项整路探测失效。
- 初修只把 `HKLM\SOFTWARE` 改成 `HKLM:\SOFTWARE`，复测仍为 `0 个（已扫描）`；再查才发现第二段真因是按 `null` 切 JSON，把 `"InstallLocation":null` 这类字段全切碎。该早点用真实 `probes` 输出，而不是靠代码审读猜。

## 3. 真因

运行时证据（现查，2026-12-12）：

| 时点 | 证据 |
|---|---|
| 修复前 | `detectLocalAgents().probes.uninstall = "注册表卸载项扫描失败: Command failed: powershell -NoProfile -Command Get-ItemProperty -Path \"HKLM\\SOFTWARE\\...\""` |
| 只改冒号后 | `probes.uninstall = "注册表卸载项 0 个（已扫描）"`，但仍无 uninstall 命中；PowerShell 直接查同键有 410 行 |
| 两处都修后 | `probes.uninstall = "注册表卸载项 410 个（已扫描）"`；`Gemini CLI / Qwen Code / iFlow CLI` 均由 `via=uninstall` 真命中 |

根因两条叠加：
1. `UNINSTALL_KEYS` 写成 `HKLM\SOFTWARE\...`（缺 PSDrive 冒号），PowerShell 视作相对路径；
2. 三段 JSON 输出用 `out.split('null')` 切段，而卸载项 JSON 中大量字段值就是 JSON `null`，每段都 `JSON.parse` 失败 → 静默归零。

方案 A 侧另有两处隐蔽断点（现查源码）：
- `mcpHeaderPairs` 只写 Authorization + 身份头，没有 strict 门禁头；
- 服务端 strict 门禁只在 `reliable = Boolean(incomingSid)` 时硬拦；stdio 桥接脚本既不发门禁头，也不保存/复用 `Mcp-Session-Id`，且多条消息并发处理，即使补了会话头也会被下一条抢先发出。

## 4. 修复

| 改动 | 性质 | 效果 |
|---|---|---|
| `UNINSTALL_KEYS` 加 `HKLM:/HKCU:` 冒号；三段查询并成 PowerShell 数组一次 `ConvertTo-Json`；新增 `parseUninstallOutput` | 等价改写 + bug 修复 | 卸载项从 0 行变 410 行，新装 Agent 可凭卸载项被发现 |
| `mcpHeaderPairs` 增第三头；JSON/TOML/YAML/片段四条写入路径共用；`probe*Config.hasStrictGate` 识别老配置 | 有意新增 | 新写入配置默认声明严格门禁，老配置被如实标 `hasStrictGate=false` |
| 桥接脚本固定带 strict 头，记住 `Mcp-Session-Id`，消息串行化 | 有意新增 | stdio 形态零配置升级，严格门禁在可靠会话上真的生效 |
| `autoWireMcpForAgents`：wired 但缺门禁头仍调用 wire；`wireMcpRow`：已 stdio 不降级回 HTTP | bug 修复 | 老配置一次一键接入即可迁移；自动适配不再把免令牌配置改回抄令牌 |

未做：未把 24h 新鲜窗取消，未把门禁改成全局强开——分别属于缓存策略与客户端兼容性取舍，见边界台账。

## 5. 三道闸门证据

- **A 影响面回归**：`npm run verify:fast` EXIT=0，456 文件 / 5,698 用例全绿，覆盖率 Lines 84.35%；`npm run build:electron`、`python tools/validate_project.py`（失败 0 / 既有警告 280）、`python tools/generate.py && python tools/generate.py --check` 全过。
- **B 效果验证**：新增/更新 6 个测试文件共 161 例 targeted 全绿；运行时 `detectLocalAgents()` 实测 uninstall 路 0 → 410 行并新增 3 个 uninstall 命中；桥接脚本真跑子进程断言 strict 头与会话头复用。
- **C 变异验证**（全部 `cp` 备份 → 改错 → 见红 → 还原 → 复绿）：
  1. `parseUninstallOutput` 改 `return []` → `agentDetect.test.ts` 2 例失败；
  2. `mcpHeaderPairs` 删除门禁头 → `mcpClients.test.ts` 4 例失败；
  3. 桥接脚本不发 `Mcp-Session-Id` → `mcpBridgeScript.test.ts` 1 例失败。

## 6. 遗留与边界

- 24h 启动新鲜窗仍在：新装 Agent 要立刻出现，必须点「手动检测」。
- 绿色版 Agent 若五类安装痕迹全无，仍发现不了（有意口径）。
- 老 HTTP 配置需要管理员点一次「一键接入」才补上门禁头；不带头的老客户端行为不变。
- 未开 `roundScopedRecall` 时门禁按会话级判，一次召回解锁整会话。
- 本轮改了运行时源码，按 §0.2 还需关端 → 重打包 → 验产物 → 启端 → 核运行态；尚未 commit/push，等用户明确确认。

## 7. 可复用教训

1. 排查“扫描不到”先打印 `probes` 原始结果，不要先猜缓存/UI；`probes` 里的失败串是最短路径。
2. PowerShell 注册表 PSDrive 必须写 `HKLM:\`/`HKCU:\`；多段 JSON 输出先并成数组一次序列化，绝不能按 `null` 文本切段。
3. 服务端“严格门禁”若依赖可靠会话，任何 stdio 桥接都必须回传并复用 `Mcp-Session-Id`，且消息要串行；否则声明头形同虚设。
4. 给已配置客户端新增请求头时，必须同时改“写入函数”和“已 wired 的迁移短路条件”，否则老配置永远拿不到新头。
