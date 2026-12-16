// E6 收尾 · 审计事件推送静态门禁：
// 回执收件箱的「实时」依赖 main 包装 storage.appendAudit → webContents.send，
// preload 订阅同一 IPC 常量，渲染层只在收到白名单动作时去抖重读。
// 任一处被删/改名都会让侧栏静默退回「手动」，这里用源码断言锁死三端接线。
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BROADCAST_CHANNELS, IPC } from '../ipcChannels.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string): string => readFileSync(join(here, '..', '..', rel), 'utf8');

describe('E6 · 审计广播接线', () => {
  it('单向通道在 BROADCAST_CHANNELS 内且值稳定', () => {
    expect(BROADCAST_CHANNELS).toContain(IPC.storageAuditTick);
    expect(IPC.storageAuditTick).toBe('storage:audit-tick');
  });

  it('main.ts：包装 appendAudit 后按 IPC 常量广播，白名单由 auditTick.ts 裁定', () => {
    const main = src('electron/main.ts');
    expect(main).toContain('storage.appendAudit = async');
    expect(main).toContain('broadcastAuditTick(record, wins, IPC.storageAuditTick)');
    const whitelist = src('electron/auditTick.ts');
    for (const action of ['echo_receipt', 'coverage_gap', 'echo_action']) {
      expect(whitelist).toContain(`'${action}'`);
    }
    // 启动自检必须豁免单向广播，否则会在 bootstrap 直接失败（2026-12-16 实机踩到）
    expect(main).toMatch(/missingChannels\(registeredIpcChannels\)\s*\.filter\(\(c\) => !BROADCAST_CHANNELS\.includes\(c\)\)/);
  });

  it('preload.ts：暴露 onAuditTick，并返回取消订阅函数', () => {
    const preload = src('electron/preload.ts');
    expect(preload).toContain('onAuditTick');
    expect(preload).toContain('ipcRenderer.on(IPC.storageAuditTick');
    expect(preload).toContain('ipcRenderer.removeListener(IPC.storageAuditTick');
  });

  it('侧栏：收到广播后去抖重读，并对未接线环境降级为「手动」', () => {
    const panel = src('web/shell/EchoInboxPanel.tsx');
    expect(panel).toContain('onAuditTick');
    expect(panel).toContain('setTimeout');
    expect(panel).toContain("'实时'");
    expect(panel).toContain("'手动'");
  });
});
