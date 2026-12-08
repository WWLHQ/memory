# 批次 70 手动测试报告（S5 五项增强）

- 日期：2026-12-08（北京时间）
- 范围：H11 时间索引 / H12 实体图扩展 / H14 项目指令 / H15 完成通知 / H20 回答风格
- 上位规格：`specs/tasks/REFLECT-HINDSIGHT-ALIGN.md` §S5、§0.1.12、§0.1.13

## 1. 安装包产物

| 项 | 值 |
|---|---|
| 路径 | `release/installer/MultiAgent Memory-0.1.0-setup.exe` |
| 大小 | 642,847,090 字节 |
| SHA256 | `13EA431916D06279E03594A8E91AC3AB286B482B3AB7324AFC4A4D82986D17A0` |
| 主进程一致性 | `app.asar.unpacked/dist-electron/main.cjs` 与 `dist-electron/main.cjs` SHA256 均为 `A7A9C2A1…7962A` |
| 产物标记 | 主进程含 `reflect_notify`、`reflect-notify-outbox` |

## 2. 改动清单（用户可感知）

1. **时间索引**：`recall_memory` 新增可选参数 `time_filter='as_of'` 与 `query_timestamp`（ISO/毫秒）。按时间点过滤已失效记忆，并把同冲突对/同合并血缘的另一版本以 `historical`/`future` 并列返回。参数页「召回增强 → 时间索引」可关闭；关闭时请求被忽略并在审计记 `time_index_skip='disabled'`。
2. **实体图扩展**：写入时同事务维护 `memory_links`（标签/L6 关键词/拉丁词/中文二元组，≤12）；召回可从前 3 条命中补 ≤2 条共享实体邻居（0.6 折算，带 `graph_expanded_from/graph_via`）。参数页「召回增强 → 实体图扩展」默认关，`recall_memory` 的 `graph_expand` 可显式覆盖。
3. **项目指令**：反思页新增「项目指令」页签，可编辑当前指令并查看只增的版本历史；反思时把指令作为 `DIRECTIVES` 约束注入（不是证据、不得进 `evidence_refs`）。保存写 `param_save` 审计（长度/哈希/120 字预览）。保存权限：管理员或私有项目 owner。
4. **完成通知**：反思成功后在 `config/reflect-notify-outbox.jsonl` 幂等入队（只含计数与项目，不含回答/证据正文）；参数页配置 `webhook_url` 后由 60s sweep 投递，失败指数退避 ≤5 次，终态 failed 仍可查；审计 action `reflect_notify`。
5. **回答风格**：`reflect_memory` 新增 `answer_style=neutral/concise/detailed`，参数页可设默认；只改文风，不改事实、证据与引用校验；neutral 不新增 prompt 行。

## 3. 验证步骤（手动）

1. 安装/启动后确认 4 个进程、8200–8204 全部 LISTENING，`data/logs/main.log` 出现 `bootstrap:done`。
2. 打开「参数 → 反思」：能看到「回答风格」「项目指令」「完成通知」三项；下方「召回增强」卡片含时间索引（默认开）与实体图扩展（默认关）。
3. 完成通知填 `https://example.com/hook` 保存 → 再改回空：前者应保存成功，非法值（如 `ftp://`）应提示并拒绝保存。
4. 「记忆反思 → 项目指令」：填项目 ID → 写一句指令保存 → 版本历史出现旧版；清空后再看当前为空、历史仍保留。
5. 用管理员会话调 `recall_memory`：带 `time_filter='as_of'` + `query_timestamp` 时返回 JSON 含 `time_filter`；不带时返回体与旧版一致。把「时间索引」关掉再试：结果不再含 `time_filter`，`audit.jsonl` 的 recall 行含 `time_index_skip:'disabled'`。
6. 开关「实体图扩展」打开（或请求 `graph_expand:true`）：有共享标签的记忆会以低分邻居出现，`graph_expansion.expanded > 0`。
7. 通知排查：`data/config/reflect-notify-outbox.jsonl` 可看到 pending/delivered/failed 行；`audit.jsonl` 过滤 `reflect_notify` 可看到每次投递结果。
8. 重启后 L0 默认锁定（`l0_unlocked:false`）属预期安全行为；需在安全页重新解锁后采集/写入才继续。

## 4. 已知边界（不隐瞒）

- 时间索引只做单时间点 `as_of`，无区间查询；新旧并列只认 `conflict_id` 与合并血缘，不猜语义相近。
- 实体抽取是词法规则，不是 NER；图扩展只做 1 跳、最多 2 条，不做图算法。
- 指令历史无「回滚到某版本」按钮；清空后需手动从历史复制重存。
- Webhook 无签名/密钥；outbox 无页面查看入口（当前看审计与文件）。
- `answer_style` 未验证真实模型输出质量；S4 的人工评分与 7 天 SLO 观察仍未完成，发布闸门保持 `blocked_manual_pending`。

## 5. 回退

- 时间索引：参数页关闭（或从快照删 `time_index`，缺省开）。
- 实体图：参数页关闭（缺省关），已写入的 `memory_links` 可在 SQLite 中保留不影响召回。
- 项目指令：参数页关闭「项目指令」开关即不注入；清空当前指令不影响历史。
- 完成通知：清空 `webhook_url` 即停止投递，本机 outbox 保留可查。
- 回答风格：设回 `neutral` 即与旧 prompt 逐字一致。
