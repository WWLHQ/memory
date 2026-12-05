// P2.5（2026-12-05）：dense 全量预热的进度条——只在「正在跑 / 已排期 / 异常停止」时出现。
//
// 三条设计约束：
//  1. 诚实：宿主桥不可用（纯浏览器）时整块不渲染，绝不显示假进度或假 100%。
//  2. 安静：跑完（done）不占位；未启用（disabled）不占位——用户只在它真占用 CPU 时被打扰。
//  3. 不刷日志：走观测通道（主进程不为此写动作日志），轮询间隔 2s。
import { useEffect, useState } from 'react';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import {
  EMPTY_WARMUP_STATUS, shouldShowWarmup, warmupDetail, warmupHeadline, warmupPercent,
  type DenseWarmupStatus,
} from '../../shared/denseWarmupStatus.ts';

/** 运行中/排期中的轮询间隔：预热每批约 1.5s，2s 足够平滑且不吵 */
const POLL_RUNNING_MS = 2_000;

export function WarmupProgress() {
  const [status, setStatus] = useState<DenseWarmupStatus | null>(null);

  useEffect(() => {
    // 纯浏览器（无宿主桥）：不轮询、不渲染——参数页在浏览器里本就看不到本机预热真实状态
    if (hostCapability() === 'none') return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async (): Promise<void> => {
      let next: DenseWarmupStatus | null = null;
      try {
        next = await hostCall<DenseWarmupStatus>('hybrid:warmupStatus', []);
      } catch {
        next = null; // 桥断了/未登录：按「读不到」处理，下次轮询再试
      }
      if (!alive) return;
      setStatus(next);
      // 只有「还在动」的状态才继续轮询；done/disabled/error 停表，避免无意义轮询
      if (next && (next.state === 'running' || next.state === 'pending')) {
        timer = setTimeout(() => { void tick(); }, POLL_RUNNING_MS);
      }
    };
    void tick();

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const s = status ?? EMPTY_WARMUP_STATUS;
  if (!status || !shouldShowWarmup(s)) return null;

  const pct = warmupPercent(s);
  return (
    <div className="warmup-block" data-testid="warmup-progress">
      <div className="warmup-head">{warmupHeadline(s)}</div>
      <div
        className={`warmup-bar${s.state === 'error' ? ' bad' : ''}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        data-testid="warmup-bar"
      >
        <i style={{ width: `${pct}%` }} />
      </div>
      {warmupDetail(s) && <div className="warmup-detail">{warmupDetail(s)}</div>}
    </div>
  );
}
