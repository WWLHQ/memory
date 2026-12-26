// 全局参数页 · LLM 精炼引擎卡片（批次31 建 / 批次32 多引擎化）：任意多家 OpenAI 兼容引擎（预设快选或自定义），
// 路由口径「哪个能用、哪个快用哪个」——按各引擎最近一次真实拨测延时排队，首个成功即用，失败回退下一个。
// 配置落数据根 llm-config.json（不含密钥）；密钥统一落 llm-keys.json（0600），只写不读回（输入框留空 = 保持现有）。
// 拨测走真实 HTTP，成功/失败与延时如实展示；未拨测的引擎排在已拨测之后（顺序徽标按同一口径算）。
import { useCallback, useEffect, useState } from 'react';
import {
  llmEngineAvailable, llmGetConfig, llmSaveConfig, llmTestEngine, type LlmConfigPatch,
} from './llmEngine.ts';
import type { LlmEngineView, LlmGatewaySnapshot, LlmPresetView } from '../hostLlm.ts';
import { isLocalBase } from '../hostLlm.ts';
import { useSessionContext } from '../shared/session.ts';
import { useToast } from './useToast.tsx';
import { isPeakHours, PEAK_HOURS_LABEL } from '../../shared/llmPeakHours.ts';
import { LLM_AUTO_PROBE_INTERVAL_MINUTES } from '../../shared/llmProbeSchedule.ts';

/** 与主进程 autoPool/callOrder 同口径：延时升序；熔断不排队；高峰限用的引擎在高峰时段让位（全被限则兜底） */
function callOrder(engines: LlmEngineView[]): LlmEngineView[] {
  const ready = engines.filter((e) => !e.blocked && e.enabled && e.model && (!e.needsKey || e.keySet));
  const sortByLatency = (list: LlmEngineView[]): LlmEngineView[] => list
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.lastLatencyMs ?? Number.MAX_SAFE_INTEGER) - (b.e.lastLatencyMs ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .map(({ e }) => e);
  if (!isPeakHours()) return sortByLatency(ready);
  const normal = ready.filter((e) => e.peakLimit !== true);
  return sortByLatency(normal.length > 0 ? normal : ready);
}

/** 熔断文案：说清「谁判的、为什么、什么时候自愈」——不写成泛泛的「不可用」 */
function blockedText(b: { model: string; reason: string; until: number }): string {
  const until = new Date(b.until).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  return `⛔ 已熔断（模型 ${b.model || '未记录'} · ${b.reason} · ${until} 自动恢复）`;
}

function probeText(e: LlmEngineView): string {
  if (e.lastProbeAt === null) return '尚未测速';
  const at = new Date(e.lastProbeAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  if (e.lastProbeOk === true) return `上次测速 ${at} ✅ ${e.lastLatencyMs ?? '?'} 毫秒`;
  return `上次测速 ${at} ❌ 失败`;
}

function EngineRow(props: {
  engine: LlmEngineView;
  rank: number | null; // 调用顺序（1 起）；null = 当前条件不可调用
  draft: EngineRowDraft;
  onDraft: (patch: Partial<EngineRowDraft>) => void;
  keyDraft: string;
  onKeyDraft: (v: string) => void;
  onSaveKey: () => void;
  onClearKey: () => void;
  onTest: () => void;
  testing: boolean;
  testResult: { ok: boolean; latencyMs?: number; error?: string; enabled?: boolean } | null;
  onRemove: () => void;
  onUnblock: () => void;
  isAdmin: boolean;
  busy: boolean;
}) {
  const { engine, draft, onDraft, isAdmin } = props;
  const local = isLocalBase(engine.baseURL);
  return (
    <div style={{ marginTop: 12, borderTop: '1px solid var(--border, #e8e8ef)', paddingTop: 10 }} data-testid={`llm-engine-${engine.id}`}>
      {engine.blocked && (
        <div
          className="note"
          data-testid={`llm-engine-${engine.id}-blocked`}
          style={{ color: 'var(--warn, #b8860b)', marginTop: 0 }}
        >
          {blockedText(engine.blocked)}
          {' '}它已不参与排队（enabled 复选框仍保留你的原选择）。
          <button type="button" className="btn" data-testid={`llm-engine-${engine.id}-unblock`}
            disabled={!isAdmin || props.busy} style={{ marginLeft: 6 }}
            title="手动恢复：允许它重新参与排队（熔断 24h 后本就会自动恢复）"
            onClick={props.onUnblock}>恢复</button>
        </div>
      )}
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input type="checkbox" data-testid={`llm-engine-${engine.id}-enabled`} checked={draft.enabled} disabled={!isAdmin}
            onChange={(e) => onDraft({ enabled: e.target.checked })} />
          <b>{draft.name || engine.name}</b>
        </label>
        {props.rank !== null && <span className="badge p2" data-testid={`llm-engine-${engine.id}-rank`}>调用顺序 {props.rank}</span>}
        <span className="dim" style={{ fontSize: 11 }}>{local ? '本机地址 · 无需密钥' : '云端服务 · 需要密钥'}</span>
        <span className="dim" style={{ fontSize: 11 }} data-testid={`llm-engine-${engine.id}-probe`}>{probeText(engine)}</span>
        {engine.id === 'deepseek' && (
          <span className="row" data-testid={`llm-engine-${engine.id}-peak-row`}
            style={{ gap: 4, alignItems: 'center' }}>
            <span className="dim" style={{ fontSize: 11 }} title={PEAK_HOURS_LABEL}>高峰时段限用</span>
            <button type="button" className={`btn sm${draft.peakLimit ? ' primary' : ''}`}
              data-testid={`llm-engine-${engine.id}-peak-limit`}
              aria-pressed={draft.peakLimit} disabled={!isAdmin || props.busy}
              title={`${PEAK_HOURS_LABEL} 内不参与自动排队（无其它可用引擎时仍兜底）`}
              onClick={() => onDraft({ peakLimit: true })}>限用</button>
            <button type="button" className={`btn sm${!draft.peakLimit ? ' primary' : ''}`}
              data-testid={`llm-engine-${engine.id}-peak-unlimited`}
              aria-pressed={!draft.peakLimit} disabled={!isAdmin || props.busy}
              title="关闭高峰限用，全天按测速结果正常排队"
              onClick={() => onDraft({ peakLimit: false })}>不限</button>
          </span>
        )}
        <button type="button" className="btn" data-testid={`llm-engine-${engine.id}-remove`} disabled={!isAdmin || props.busy}
          title="从列表移除该引擎（不清除已保存的密钥文件）" onClick={props.onRemove}>移除</button>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 12, marginTop: 6 }}>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>服务地址（OpenAI 兼容）</div>
          <input data-testid={`llm-engine-${engine.id}-baseurl`} style={{ width: 260 }} value={draft.baseURL} disabled={!isAdmin}
            onChange={(e) => onDraft({ baseURL: e.target.value })} />
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>模型名</div>
          <input data-testid={`llm-engine-${engine.id}-model`} style={{ width: 180 }} value={draft.model} disabled={!isAdmin}
            placeholder="如 qwen2.5:7b / deepseek-chat" onChange={(e) => onDraft({ model: e.target.value })} />
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>真实测速（响应越快，调用越靠前）</div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <button type="button" className="btn" data-testid={`llm-engine-${engine.id}-test`} disabled={!isAdmin || props.testing}
              onClick={props.onTest}>{props.testing ? '测速中…' : '测试连通'}</button>
            {props.testResult && (
              <span className="dim" style={{ fontSize: 11 }} data-testid={`llm-engine-${engine.id}-test-result`}>
                {props.testResult.ok
                  ? props.testResult.enabled === false
                    ? `✅ 连通（${props.testResult.latencyMs ?? '?'}ms）—— 但尚未勾选「启用」，勾选后才会参与精炼排队`
                    : `✅ 连通（${props.testResult.latencyMs ?? '?'}ms）`
                  : `❌ ${props.testResult.error ?? '失败'}`}
              </span>
            )}
          </div>
        </div>
      </div>
      {engine.needsKey && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>
            API Key（只写不读回；{engine.keySet ? '已设置' : '未设置'}；留空 = 保持现有密钥）
          </div>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <input type="password" data-testid={`llm-engine-${engine.id}-key`} style={{ width: 320 }} value={props.keyDraft}
              disabled={!isAdmin} placeholder={engine.keySet ? '••••••••（已保存）' : 'sk-…'}
              onChange={(e) => props.onKeyDraft(e.target.value)} />
            {props.keyDraft && (
              <button type="button" className="btn" data-testid={`llm-engine-${engine.id}-key-save`} disabled={props.busy || !isAdmin}
                onClick={props.onSaveKey}>保存密钥</button>
            )}
            {engine.keySet && (
              <button type="button" className="btn" data-testid={`llm-engine-${engine.id}-key-clear`} disabled={props.busy || !isAdmin}
                title="清除该引擎已保存的密钥" onClick={props.onClearKey}>清除</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface EngineRowDraft {
  name: string;
  enabled: boolean;
  baseURL: string;
  model: string;
  peakLimit: boolean;
}

export function LlmEngineCard() {
  const { show } = useToast();
  const available = llmEngineAvailable();
  const { role, loading: sessionLoading } = useSessionContext();
  const isAdmin = role === 'admin';
  const [view, setView] = useState<LlmGatewaySnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, EngineRowDraft>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; latencyMs?: number; error?: string; enabled?: boolean } | null>>({});
  const [presetPick, setPresetPick] = useState('');
  const [custom, setCustom] = useState({ name: '', baseURL: '', model: '' });

  /** 拉配置：成功即以服务端为准；失败如实记下原因（不再停在「加载中…」假装还有希望） */
  const reload = useCallback(async () => {
    const r = await llmGetConfig();
    if (r.view) setView(r.view);
    setLoadError(r.error);
  }, []);

  useEffect(() => {
    if (!available) return;
    void reload();
  }, [available, reload]);

  /** 本地草稿与服务端视图同步（保存后以服务端为准，清掉该引擎草稿改动） */
  function draftOf(e: LlmEngineView): EngineRowDraft {
    return drafts[e.id] ?? { name: e.name, enabled: e.enabled, baseURL: e.baseURL, model: e.model, peakLimit: e.peakLimit === true };
  }

  async function apply(patch: LlmConfigPatch, okMsg?: string) {
    setBusy(true);
    const r = await llmSaveConfig(patch);
    setBusy(false);
    if (!r.ok) { show(`保存失败：${r.error ?? '未知错误'}`); return false; }
    if (r.view) setView(r.view);
    // 本次补丁涉及的引擎已以服务端为准；其它引擎的在编草稿保留（不因一次保存被抹掉）
    const touched = new Set<string>([
      ...(patch.engines ?? []).map((e) => e.id),
      ...(patch.remove ? [patch.remove] : []),
    ]);
    setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !touched.has(id))));
    setKeys({});
    show(okMsg ?? (r.view?.usable ? '已保存：写记忆时会自动整理成更深层摘要（按测速结果排队调用）。' : '已保存（当前没有可用模型，只保存原文和摘要）。'));
    return true;
  }

  async function testEngine(e: LlmEngineView) {
    setTesting((s) => ({ ...s, [e.id]: true }));
    const d = draftOf(e);
    // 拨测前先保存当前编辑（与批次31 口径一致）：主进程按落盘配置拨测，未保存的改动不生效
    if (draftsDirty(d, e)) await apply({ engines: [{ id: e.id, ...d }] });
    const r = await llmTestEngine(e.id);
    setTesting((s) => ({ ...s, [e.id]: false }));
    setTestResult((s) => ({ ...s, [e.id]: r }));
    await reload(); // 主进程把延时写回了配置，重拉以更新顺序徽标
  }

  if (!available) {
    return (
      <div className="card" data-testid="llm-engine-card" style={{ opacity: 0.6 }}>
        <b>🧠 LLM 精炼引擎</b>
        <div className="note">
          模型调用仅在桌面版可用；当前浏览器模式只保存原文和摘要。
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="card" data-testid="llm-engine-card">
        <b>🧠 LLM 精炼引擎</b>
        <div className="note" data-testid="llm-load-failed">
          {loadError
            ? <>读取失败：{loadError}</>
            : '加载 LLM 配置中…'}
        </div>
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <button type="button" className="btn" data-testid="llm-reload" onClick={() => void reload()}>重新加载</button>
          <span className="dim" style={{ fontSize: 11 }}>
            需登录会话读取；管理员保存
          </span>
        </div>
      </div>
    );
  }

  const order = callOrder(view.engines);
  const usedPresets = new Set(view.engines.map((e) => e.id));
  const presets: LlmPresetView[] = view.presets ?? [];

  return (
    <div className="card" data-testid="llm-engine-card">
      <b>🧠 LLM 精炼引擎</b>
      <div className="note">
        写记忆时自动逐层整理；按最近测速结果排队，失败会回退。状态：{view.usable ? '已启用' : '未启用（只保存原文和摘要）'}。
        「测试连通」不要求先勾选「启用」，启用并保存后才会参与排队。
        <span data-testid="llm-auto-probe-note">
          已启用引擎每 {LLM_AUTO_PROBE_INTERVAL_MINUTES} 分钟自动拨测一次（高峰时段限用的引擎在高峰时段不自动拨测）。
        </span>
      </div>
      {!isAdmin && (
        <div className="note" data-testid="llm-admin-required" style={{ color: 'var(--warn, #b8860b)' }}>
          🔒 仅管理员可操作：增删、改配置、拨测
          {sessionLoading ? '（确认身份中）' : role === 'member' ? '（当前为成员）' : '（未登录）'}。
        </div>
      )}

      {view.engines.length === 0 && (
        <div className="note" data-testid="llm-no-engine">还没有模型服务：用下方「添加其他模型服务」或预设快选添加。</div>
      )}

      <div
        className="row"
        data-testid="llm-add-section"
        style={{
          flexWrap: 'wrap', gap: 16, alignItems: 'flex-end', marginTop: 12,
          border: '1px dashed var(--border, #e0e0e8)', borderRadius: 8, padding: '10px 12px',
        }}
      >
        <div>
          <div style={{ fontSize: 12, fontWeight: 600 }}>➕ 添加其他模型服务（兼容常见对话接口）</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
            <input data-testid="llm-add-custom-name" style={{ width: 130 }} placeholder="名称，如 内部网关" value={custom.name}
              disabled={!isAdmin || busy} onChange={(e) => setCustom({ ...custom, name: e.target.value })} />
            <input data-testid="llm-add-custom-baseurl" style={{ width: 260 }} placeholder="https://host 或 https://host/api/v1" value={custom.baseURL}
              disabled={!isAdmin || busy} onChange={(e) => setCustom({ ...custom, baseURL: e.target.value })} />
            <input data-testid="llm-add-custom-model" style={{ width: 150 }} placeholder="模型名（可留空后补）" value={custom.model}
              disabled={!isAdmin || busy} onChange={(e) => setCustom({ ...custom, model: e.target.value })} />
            <button type="button" className="btn primary" data-testid="llm-add-custom" disabled={!isAdmin || busy || !custom.name.trim() || !custom.baseURL.trim()}
              onClick={() => { void apply({ add: { ...custom } }, '已添加，可点「测试连通」实际测一下。'); setCustom({ name: '', baseURL: '', model: '' }); }}>
              ＋ 添加引擎
            </button>
          </div>
        </div>
        <div>
          <div style={{ fontSize: 12, fontWeight: 600 }}>或从预设快选</div>
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            <select data-testid="llm-add-preset" value={presetPick} disabled={!isAdmin || busy}
              onChange={(e) => setPresetPick(e.target.value)}>
              <option value="">选择厂商…</option>
              {presets.filter((p) => !usedPresets.has(p.preset)).map((p) => (
                <option key={p.preset} value={p.preset}>{p.name}</option>
              ))}
            </select>
            <button type="button" className="btn" data-testid="llm-add-preset-btn" disabled={!isAdmin || busy || !presetPick}
              onClick={() => { void apply({ add: { preset: presetPick } }, '已添加引擎。'); setPresetPick(''); }}>添加</button>
          </div>
        </div>
      </div>

      {view.engines.map((e) => (
        <EngineRow
          key={e.id}
          engine={e}
          draft={draftOf(e)}
          rank={(() => { const i = order.findIndex((o) => o.id === e.id); return i < 0 ? null : i + 1; })()}
          isAdmin={isAdmin}
          busy={busy}
          keyDraft={keys[e.id] ?? ''}
          onKeyDraft={(v) => setKeys((s) => ({ ...s, [e.id]: v }))}
          onSaveKey={() => void apply({ key: { id: e.id, value: keys[e.id] ?? '' } }, `${e.name} 密钥已保存。`)}
          onClearKey={() => void apply({ key: { id: e.id, value: '' } }, `${e.name} 密钥已清除。`)}
          onDraft={(patch) => setDrafts((prev) => ({ ...prev, [e.id]: { ...draftOf(e), ...patch } }))}
          onTest={() => void testEngine(e)}
          testing={!!testing[e.id]}
          testResult={testResult[e.id] ?? null}
          onRemove={() => void apply({ remove: e.id }, `已移除 ${e.name}。`)}
          onUnblock={() => void apply({ unblock: e.id }, `${e.name} 已恢复，可重新参与排队。`)}
        />
      ))}

      <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="btn primary" data-testid="llm-save" disabled={busy || !isAdmin}
          onClick={() => void apply({ engines: view.engines.map((e) => ({ id: e.id, ...draftOf(e) })) })}>
          {busy ? '保存中…' : '保存 LLM 配置'}
        </button>
        <span className="dim" style={{ fontSize: 11 }}>
          设置保存在本机（不含密钥）；各服务的密钥单独保存，只有本程序能读取，不会写进日志。
        </span>
      </div>
    </div>
  );
}

function draftsDirty(d: EngineRowDraft, e: LlmEngineView): boolean {
  return d.name !== e.name || d.enabled !== e.enabled || d.baseURL.trim() !== e.baseURL.trim()
    || d.model.trim() !== e.model.trim() || d.peakLimit !== (e.peakLimit === true);
}
