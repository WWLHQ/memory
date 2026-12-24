// 批次147 源码契约（2026-12-18）：写入兜底队列的持久化、解锁重放与留痕。
// 主进程 IPC handler 依赖 app/dialog 等运行时，无法在 vitest 直接调起，
// 按项目既有 setupGate.test 口径，用源码断言钉住关键接线不可被移除。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
// 批次161（QUAL-07 第三批）：registerL0Ipc 已从 main.ts 拆到 src/electron/ipc/l0Ipc.ts，
// 契约扫描面 = main.ts + src/electron/ipc/*.ts（与 ipcChannels.test 同一口径）。
const ipcSources = (): string => {
  const dir = join(process.cwd(), 'src/electron/ipc');
  return readdirSync(dir).filter((n) => n.endsWith('.ts')).sort()
    .map((n) => read(`src/electron/ipc/${n}`)).join('\n');
};
const main = () => read('src/electron/main.ts') + '\n' + ipcSources();

/**
 * 批次148（QUAL-03）：源码契约断言一律用「锚点 → 锚点」切片，不用字符数魔数。
 * 旧写法 `s.slice(start, start + 900/1200/1800/2600)` 在块内加几行注释就会把要断言的片段挤出窗口，
 * 出现「断言还在、检的却不是那段代码」的假绿。
 */
function between(source: string, from: string, to: string): string {
  const a = source.indexOf(from);
  if (a < 0) return '';
  const b = source.indexOf(to, a + from.length);
  return b < 0 ? '' : source.slice(a, b);
}

describe('BUG-P2：兜底队列落盘持久化（不再是内存队列）', () => {
  it('mcpPendingStore 必须先尝试 FilePendingStore（AES 加密落盘），失败才降级内存并留 warn', () => {
    const s = main();
    // 右锚点必须取「调用处」（registerL0Ipc(l0Vault…），不能取 `registerL0Ipc(` ——
    // 函数声明在 1728 行（早于本段），会切出空串让断言假红/假绿。
    const block = between(s, 'let mcpPendingStore: PendingStore;', 'registerL0Ipc(l0Vault');
    expect(block).not.toBe('');
    expect(block).toMatch(/createFilePendingCodec\(/);
    expect(block).toMatch(/\{ create: true \}/);
    // 批次149（BUG-10）：构造函数多了一个 issue 回调（隔离必须留日志）
    expect(block).toMatch(/new FilePendingStore\(pendingDir, pendingCodec, \(issue\) => \{/);
    expect(block).toMatch(/pending-quarantine/);
    expect(block).toMatch(/pending-store-file-unavailable/);
    // 批次149（RISK-09）：降级必须如实标注影响（内存队列重启即丢），不能只 warn
    expect(block).toMatch(/pending-store-degraded/);
    expect(block).toMatch(/pendingStoreKind = 'memory'/);
    expect(block).toMatch(/new MemoryPendingStore\(\)/); // 降级兜底仍存在
  });
});

describe('BUG-P1：解锁后必须触发重放（不再等下一次写入）', () => {
  it('管理员与成员两条解锁成功路径都调 replayIfUnlocked', () => {
    const s = main();
    const unlockStart = s.indexOf("handleIpc(IPC.l0WriteUnlock");
    expect(unlockStart).toBeGreaterThan(-1);
    const block = s.slice(unlockStart, s.indexOf("handleIpc(IPC.l0WriteUnlocked"));
    expect(block).toMatch(/replayIfUnlocked\('member_write_unlock'\)/);
    expect(block).toMatch(/replayIfUnlocked\('write_unlock'\)/);
  });

  it('重放器 writeFn 走主进程 coreWrite，并给每条成功写 pending_replay 审计（含 mem_id）', () => {
    const s = main();
    // 用「下一段开始」做右锚点，不靠字符数窗口
    const block = between(s, 'const replayPending = async', 'const replayIfUnlocked =');
    expect(block).not.toBe('');
    expect(block).toMatch(/coreWrite\(it, \{/);
    expect(block).toMatch(/action: 'pending_replay'/);
    expect(block).toMatch(/mem_id: wr\.mem_id/);
    expect(block).toMatch(/l0: vault/);
    // BUG-06：重放身份可传（不传 = 全量，仅解锁/管理员路径使用）
    expect(block).toMatch(/identity\?: PendingIdentity/);
  });

  it('只读摘要接口 l0:pendingWrites 只重放本账户、按 60s 节流，并经带锁快照取数', () => {
    const s = main();
    const block = between(s, 'handleIpc(IPC.l0PendingWrites', 'handleIpc(IPC.l0SplitPreview');
    expect(block).not.toBe('');
    // BUG-06：重放要带账户身份（管理员才允许全量）
    expect(block).toMatch(/replayPending\('status_poll', isAdmin \? undefined : identity\)/);
    // RISK-03：轮询触发的重放必须节流，不能每 12s 打一次
    expect(block).toMatch(/POLL_REPLAY_MIN_INTERVAL_MS/);
    // BUG-01：取数走带锁快照，不再直连 store.list()
    const snapshotAt = block.indexOf('pendingReplayer.snapshot(');
    const replayAt = block.indexOf("replayPending('status_poll'");
    expect(replayAt).toBeGreaterThan(-1);
    expect(snapshotAt).toBeGreaterThan(-1);
    expect(replayAt).toBeLessThan(snapshotAt); // 先重放，后取数
    expect(block).not.toMatch(/pendingStore\.list\(\)/);
  });
});

describe('QUAL-P1/P2：界面文案与实现严格对齐', () => {
  it('source/note 与新实现对齐：持久化 / 主动重放 / pending_replay 凭据，旧口径字样不再出现在返回文案里', () => {
    const s = main();
    const block = between(s, 'handleIpc(IPC.l0PendingWrites', 'handleIpc(IPC.l0SplitPreview');
    expect(block).not.toBe('');
    expect(block).toMatch(/加密落盘持久化/);
    // BUG-06：来源要如实区分「全部账户 / 仅本账户」
    expect(block).toMatch(/管理员视角：全部账户/);
    expect(block).toMatch(/仅本账户/);
    expect(block).not.toMatch(/主进程内存/);
    expect(block).not.toMatch(/重启即清空/);
    expect(block).not.toMatch(/由下一次写入自动重放/);
    // 入库判据写进 note：以 pending_replay 审计为准
    expect(block).toMatch(/pending_replay/);
    // BUG-04：不再宣称「连续重放失败的条目会标注原因与次数」——这是界面还没兑现的承诺
    expect(block).toMatch(/连续失败 5 次后不再自动重试/);
    expect(block).not.toMatch(/并标注原因与次数/);
  });
});

describe('MCP 入队留痕：pending_enqueue 审计（两端）', () => {
  it('TCP 8202 与 HTTP 8204 的 write_memory 入队路径都写 pending_enqueue 审计（不含正文）', () => {
    for (const p of ['src/core/memagent/mcp.ts', 'src/core/memagent/mcpHttp.ts']) {
      const s = read(p);
      const at = s.indexOf("action: 'pending_enqueue'");
      expect(at).toBeGreaterThan(-1);
      const seg = s.slice(at, at + 600);
      // detail 只含计数与 id，绝不把正文塞进审计
      expect(seg).toMatch(/pending_id/);
      expect(seg).toMatch(/content_chars/);
      expect(seg).toMatch(/reason: 'E_L0_LOCKED'/);
      expect(seg).not.toMatch(/content: p\.content/);
      expect(seg).not.toMatch(/content: writeReq\.content/);
    }
  });
});

describe('解锁后采集守护分片重放 + 解锁页不卡顿（2026-12-23）', () => {
  it('解锁 IPC 只调度延迟重放，不同步 await 重放，两类缓存一起入库', () => {
    const s = main();
    const block = between(s, '/** 采集守护加密分片入库', 'const POLL_REPLAY_MIN_INTERVAL_MS');
    expect(block).not.toBe('');
    expect(block).toMatch(/getDrainDaemonPending\?\.\(\)/);
    expect(block).toMatch(/UNLOCK_REPLAY_DELAY_MS/);
    expect(block).toMatch(/setTimeout\(\(\) => \{/);
    expect(block).toMatch(/void replayPending\(why\)/);
    expect(block).toMatch(/drainDaemonShards\(why\)/);
    // 解锁 handler 内不允许 await 重放
    const unlock = between(s, 'handleIpc(IPC.l0WriteUnlock', 'handleIpc(IPC.l0WriteUnlocked');
    expect(unlock).not.toMatch(/await replayPending/);
    expect(unlock).not.toMatch(/await drainDaemonShards/);
  });

  it('main.ts 延迟注入 collector.drainDaemonPending，逐条重放之间让出事件循环', () => {
    const s = main();
    expect(s).toMatch(/let collectorDrainDaemonPending: \(\(why: string\) => Promise<void>\) \| undefined;/);
    expect(s).toMatch(/collectorDrainDaemonPending = collector\.drainDaemonPending;/);
    expect(s).toMatch(/registerL0Ipc\(l0Vault, collectorVector, mcpPendingStore, \(\) => pendingStoreKind, \(\) => collectorDrainDaemonPending\)/);
    const replay = between(s, 'const replayPending = async', 'const drainDaemonShards =');
    expect(replay).toMatch(/setImmediate\(resolve\)/);
  });

  it('状态轮询兜底触发采集分片重放，且 60s 节流分支内位于 pendingReplayer.snapshot 之前', () => {
    const block = between(main(), 'handleIpc(IPC.l0PendingWrites', 'handleIpc(IPC.l0SplitPreview');
    expect(block).toMatch(/drainDaemonShards\('status_poll'\)/);
    expect(block.indexOf("drainDaemonShards('status_poll')")).toBeLessThan(block.indexOf('pendingReplayer.snapshot('));
  });

  it('接入规范已同步为内核缓存口径，不再要求 Agent 手工落 pending 文件', () => {
    const s = read('specs/接入Agent行为规范.md');
    expect(s).toMatch(/内核自动，Agent 不做手工缓存/);
    expect(s).toMatch(/禁止自造缓存文件/);
    expect(s).toMatch(/collect-daemon\/pending/);
    expect(s).not.toMatch(/ops\/pending-write/);
    expect(s).not.toMatch(/§11\.3 的 Agent 侧「先落盘」仍建议保留/);
  });
});
