// @vitest-environment node
// Trae 自动采集触发判据验收：库没变不重扫、失败退避、并发只跑一个。
// 变异锚点：把 last_sig 换成「任意非空即跳过」或不判 inFlight，下面用例必须失败。
import { describe, expect, it } from 'vitest';
import { planTraeAutoRun } from '../traeAutoPlan.ts';

const SIG = '886538240:1796905047000:4260112:1796905047000';

describe('planTraeAutoRun', () => {
  it('库签名变化 → 跑', () => {
    expect(planTraeAutoRun({ sig: SIG, state: { last_sig: 'old' }, now: 1000, inFlight: false }))
      .toEqual({ run: true });
  });

  it('首次（无历史签名）→ 跑', () => {
    expect(planTraeAutoRun({ sig: SIG, state: {}, now: 1000, inFlight: false }))
      .toEqual({ run: true });
  });

  it('库签名没变 → 不跑（避免 30 分钟一次白扫 800MB）', () => {
    expect(planTraeAutoRun({ sig: SIG, state: { last_sig: SIG }, now: 1000, inFlight: false }))
      .toEqual({ run: false, reason: 'unchanged' });
  });

  it('Trae 未安装/未运行（签名为空）→ 不跑且不报错', () => {
    expect(planTraeAutoRun({ sig: '', state: {}, now: 1000, inFlight: false }))
      .toEqual({ run: false, reason: 'no_db' });
  });

  it('已有采集在跑 → 不并发', () => {
    expect(planTraeAutoRun({ sig: SIG, state: {}, now: 1000, inFlight: true }))
      .toEqual({ run: false, reason: 'in_flight' });
  });

  it('退避窗口内 → 不跑；过点后即便签名没变也重试', () => {
    const state = { last_sig: SIG, next_retry_at: 5000 };
    expect(planTraeAutoRun({ sig: SIG, state, now: 4000, inFlight: false }))
      .toEqual({ run: false, reason: 'backoff' });
    // 退避到期后允许重试（失败后用户可能已重启 Trae，签名不变也要再试一次）
    expect(planTraeAutoRun({ sig: SIG, state: { ...state, last_sig: 'older' }, now: 6000, inFlight: false }))
      .toEqual({ run: true });
  });

  it('并发优先于退避：正在跑时不因退避判定而重入', () => {
    expect(planTraeAutoRun({ sig: SIG, state: { next_retry_at: 5000 }, now: 1000, inFlight: true }))
      .toEqual({ run: false, reason: 'in_flight' });
  });
});
