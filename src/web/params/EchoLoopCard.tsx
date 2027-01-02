// ECHO-LOOP v2 上线开关卡（E6 收尾）：把此前只存在于 growth:v1 账本里的 echo 段
// 变成可视化、可审计的开关，避免“方案有开关、产品里找不到”。
// 保存走唯一写入口（param_save 审计 + version+1），其余配置块整份继承现值。
// 另给两个动作：①一键按方案开启（glance-v2 / projection active / 生命周期 active / 画像开启）；
// ②立即生成画像（跑到期前的强制派生，结果如实显示 written/empty/skipped）。
import { useEffect, useState } from 'react';
import { coreLoadEchoConfig, coreSaveEchoConfig } from '../growth/coreGrowth.ts';
import { getKernelStorage, newRequestId } from '../kernel.ts';
import { deriveUserProfile } from '../../core/memagent/echoProfileCard.ts';
import { DEFAULT_ECHO_LOOP, type EchoLoopConfig } from '../../shared/growthConfig.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';
import { registerEchoLoopFlush } from './echoLoopPendingSave.ts';

type EchoSwitch = 'off' | 'shadow' | 'active';

const MODES: Array<{ value: EchoSwitch; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'shadow', label: '只记录（不生效）' },
  { value: 'active', label: '启用' },
];

const DERIVE_FAIL_TEXT: Record<string, string> = {
  off: '画像功能还没开启',
  skipped: '还没到下一次生成的时间',
  empty: '还没有足够的反馈记录，暂不能生成画像',
};

/** 方案要求的一键值：只改回显/投影/生命周期模式/画像，其余保持现值（不动 T1 影子档） */
export function presetEcho(current: EchoLoopConfig): EchoLoopConfig {
  return {
    ...current,
    echo_style: 'glance-v2',
    projection: 'active',
    lifecycle_auto: { ...current.lifecycle_auto, mode: 'active' },
    profile_derive: true,
  };
}

export function EchoLoopCard() {
  const [echo, setEcho] = useState<EchoLoopConfig>({ ...DEFAULT_ECHO_LOOP });
  const [phase, setPhase] = useState<'loading' | 'ready' | 'saving'>('loading');
  // 读不到账本（未登录/会话过期）时锁住控件：默认值只是形态占位，不能冒充「当前配置」被保存回去。
  const [loadFailed, setLoadFailed] = useState(false);
  const [note, setNote] = useState('');
  const [profileNote, setProfileNote] = useState('');
  // 2027-01-01：本地改动未落账即为 dirty——页头全局「保存」收尾会经 echoLoopPendingSave 冲刷本卡，
  // 避免用户点了全局保存看到「已保存 · 第 N 版」却以为 T1 已落账（实际只有快照落了）。
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let alive = true;
    coreLoadEchoConfig()
      .then((v) => { if (alive) { setEcho(v); setPhase('ready'); setDirty(false); } })
      .catch((e) => {
        if (alive) {
          setNote(`读取失败：${humanErrorText(e)}`);
          setLoadFailed(true);
          setPhase('ready');
        }
      });
    return () => { alive = false; };
  }, []);

  // 全局保存冲刷入口：保存当前控件值；成功后清 dirty。只在有改动时注册，
  // 无改动不注册（避免抹掉其它入口的登记）；卸载/保存成功后随 cleanup 注销。
  useEffect(() => {
    if (!dirty) return;
    registerEchoLoopFlush(async () => {
      try {
        await coreSaveEchoConfig(echo, newRequestId('req'));
        setEcho(echo);
        setDirty(false);
        setNote('回显闭环开关已随全局保存写入（可在本卡再看版本）');
        return { ok: true };
      } catch (e) {
        return { ok: false, error: humanErrorText(e) };
      }
    });
    return () => registerEchoLoopFlush(null);
  }, [dirty, echo]);

  async function save(next: EchoLoopConfig, label: string) {
    setPhase('saving');
    setNote('');
    try {
      const r = await coreSaveEchoConfig(next, newRequestId('req'));
      setEcho(next);
      setDirty(false);
      setNote(`${label}已保存（第 ${r.version} 版）`);
    } catch (e) {
      setNote(`保存失败：${humanErrorText(e)}`);
    } finally {
      setPhase('ready');
    }
  }

  async function deriveNow() {
    setProfileNote('生成中…');
    try {
      const r = await deriveUserProfile(getKernelStorage(), { now: Date.now(), enabled: true, force: true });
      setProfileNote(r.status === 'written'
        ? `已生成 ${r.snapshot?.cards.length ?? 0} 张画像卡`
        : `未生成：${DERIVE_FAIL_TEXT[r.status] ?? '暂时无法生成'}`);
    } catch (e) {
      setProfileNote(`生成失败：${humanErrorText(e)}`);
    }
  }

  const busy = phase !== 'ready' || loadFailed;
  const set = (patch: Partial<EchoLoopConfig>) => {
    setDirty(true);
    setEcho((cur) => ({ ...cur, ...patch }));
  };

  return (
    <div data-testid="echo-loop-card">
      <p className="hint" style={{ marginTop: 0 }}>
        保存后立即生效并自动留存记录；未改动时默认只记录、不自动执行。
        {dirty && (
          <strong data-testid="echo-dirty" style={{ color: '#b8860b' }}>
            本卡有未保存改动：点下方「保存开关」，或用页头「保存」（会一并写入本卡）。
          </strong>
        )}
      </p>
      {loadFailed && (
        <p className="hint" data-testid="echo-failed" style={{ color: '#c0392b' }}>
          下面显示的是<strong>默认值</strong>，不是已保存的设置；当前已锁定，请先登录再刷新本页。
        </p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 10 }}>
        <label className="hint">回显样式
          <select data-testid="echo-style" disabled={busy} value={echo.echo_style}
            onChange={(e) => set({ echo_style: e.target.value as EchoLoopConfig['echo_style'] })}>
            <option value="classic">标准（改造前样式）</option>
            <option value="glance-v2">精简（带六项状态提示）</option>
          </select>
        </label>
        <label className="hint">按有用程度排序
          <select data-testid="echo-projection" disabled={busy} value={echo.projection}
            onChange={(e) => set({ projection: e.target.value as EchoSwitch })}>
            {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <label className="hint">使用回执
          <select data-testid="echo-receipt" disabled={busy} value={echo.receipt_mode}
            onChange={(e) => set({ receipt_mode: e.target.value as EchoSwitch })}>
            {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <label className="hint">自动整理
          <select data-testid="echo-lifecycle-mode" disabled={busy} value={echo.lifecycle_auto.mode}
            onChange={(e) => set({ lifecycle_auto: { ...echo.lifecycle_auto, mode: e.target.value as EchoSwitch } })}>
            {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <label className="hint">低风险调整（立即执行）
          <select data-testid="echo-t0" disabled={busy} value={echo.lifecycle_auto.t0}
            onChange={(e) => set({ lifecycle_auto: { ...echo.lifecycle_auto, t0: e.target.value as 'off' | 'active' } })}>
            <option value="off">关闭</option>
            <option value="active">启用</option>
          </select>
        </label>
        <label className="hint">较大调整（先观察 24 小时）
          <select data-testid="echo-t1" disabled={busy} value={echo.lifecycle_auto.t1}
            onChange={(e) => set({ lifecycle_auto: { ...echo.lifecycle_auto, t1: e.target.value as 'shadow' | 'active' } })}>
            <option value="shadow">只观察</option>
            <option value="active">观察满后执行</option>
          </select>
        </label>
        <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" data-testid="echo-profile-derive" disabled={busy} checked={echo.profile_derive}
            onChange={(e) => set({ profile_derive: e.target.checked })} />
          每周生成画像
        </label>
        <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" data-testid="echo-profile-inject" disabled={busy} checked={echo.profile_inject}
            onChange={(e) => set({ profile_inject: e.target.checked })} />
          画像注入召回（≤200t、非证据）
        </label>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <button type="button" className="cx-btn primary" data-testid="echo-save" disabled={busy}
          onClick={() => void save(echo, '回显闭环开关')}>保存开关</button>
        <button type="button" className="cx-btn" data-testid="echo-preset" disabled={busy}
          onClick={() => void save(presetEcho(echo), '方案推荐值')}>一键按方案开启</button>
        <button type="button" className="cx-btn" data-testid="echo-derive-now" disabled={busy}
          onClick={() => void deriveNow()}>立即生成画像</button>
      </div>
      {note && <p className="hint" data-testid="echo-note">{note}</p>}
      {profileNote && <p className="hint" data-testid="echo-profile-note">{profileNote}</p>}
    </div>
  );
}
