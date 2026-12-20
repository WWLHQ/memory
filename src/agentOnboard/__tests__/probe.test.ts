// RISK-04：本机探测异步化（子进程改 execFile）——probe 允许返回 Promise；
// createHostAgentProbe 必须 await detect 再返回结果，异常同样兜底为失败（不伪装连通）。
import assert from 'node:assert/strict';
import { createHostAgentProbe } from '../probe.ts';

test('createHostAgentProbe：异步 detect 命中 → ok；未命中 → 失败原因如实', async () => {
  const probe = createHostAgentProbe({
    detect: async () => ({
      found: [{ agent: 'Codex', via: 'cli' as const, source: '/usr/local/bin/codex', badge: 'p2' as const, label: '接入·P2' }],
      softFound: [],
      probes: {},
      err: null,
    }),
  });
  const r = await probe(['codex', 'Ghost Agent']);
  assert.equal(r.get('codex')!.ok, true);
  assert.match(r.get('codex')!.reason, /命中安装证据（cli）/);
  assert.equal(r.get('Ghost Agent')!.ok, false);
  assert.match(r.get('Ghost Agent')!.reason, /未检测到/);
});

test('createHostAgentProbe：detect 抛错 → 全部失败，不伪装已连通', async () => {
  const probe = createHostAgentProbe({
    detect: async () => { throw new Error('boom'); },
  });
  const r = await probe(['codex']);
  assert.equal(r.get('codex')!.ok, false);
  assert.match(r.get('codex')!.reason, /本机探测失败/);
});
