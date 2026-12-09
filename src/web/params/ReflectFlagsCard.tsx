// S1（2026-12-07）· 参数页「反思开关」卡片；S4（2026-12-08）补灰度档位、shadow 抽样与一键回退。
//
// 这些项只影响本机 Reflect（跨记忆只读综合）的行为，不改变只读语义、不写回记忆：
// 运行记录 / 失效复核 / 观点层注入 / 允许携带 / 灰度档位 / 后台抽样。
// 文案走人话（不出现 persist_runs 这类字段名），默认值说明写在每行右侧，改动由页面统一记「未保存」。
import type { NormalConfig, ReflectConfig, ReflectRing } from './types.ts';

interface Props {
  cfg: NormalConfig;
  onChange: (next: NormalConfig, changed: string) => void;
  /** S4-5：一键回退到上一档（页面直接保存，不再等用户点保存） */
  onRollback?: () => void;
}

interface RowProps {
  label: string;
  hint: string;
  checked: boolean;
  testId: string;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
}

const RING_LABEL: Record<ReflectRing, string> = {
  off: '关闭',
  canary: '小流量只读',
  full: '全量',
};

function ToggleRow({ label, hint, checked, testId, disabled, onToggle }: RowProps) {
  return (
    <div className="row">
      <label>{label}</label>
      <input
        type="checkbox" checked={checked} disabled={disabled} data-testid={testId}
        onChange={(e) => onToggle(e.target.checked)}
      />
      <span className="dim">{hint}</span>
    </div>
  );
}

export function ReflectFlagsCard({ cfg, onChange, onRollback }: Props) {
  const r: ReflectConfig = cfg.reflect;
  const set = (patch: Partial<ReflectConfig>, label: string) => {
    onChange({ ...cfg, reflect: { ...r, ...patch } }, label);
  };
  const onOff = (on: boolean) => (on ? '开' : '关');
  const canRollback = Boolean(r.ring_prev && r.ring_prev !== r.ring);

  return (
    <div className="card" data-testid="reflect-flags">
      <b>反思开关</b>
      <div className="note" data-testid="reflect-scope-note">只读综合 · 不写回记忆 · 保存后下一次反思生效</div>

      <ToggleRow
        label="运行记录" testId="reflect-persist-runs" checked={r.persist_runs}
        hint="每次成功反思在本机留一条可回放记录（关闭只写审计）"
        onToggle={(on) => set({ persist_runs: on }, `反思运行记录=${onOff(on)}`)}
      />
      <ToggleRow
        label="失效复核" testId="reflect-stale-sweep" checked={r.stale_sweep}
        hint="反思前核对观点层引用的原文是否已变（变了标为待复核）"
        onToggle={(on) => set({ stale_sweep: on }, `反思失效复核=${onOff(on)}`)}
      />
      <ToggleRow
        label="观点层注入" testId="reflect-derived-in-reflect" checked={r.derived_in_reflect}
        hint="把以往综合出的观察/心理模型作为待验证假设一并给模型（默认关）"
        onToggle={(on) => set({ derived_in_reflect: on }, `反思观点层注入=${onOff(on)}`)}
      />
      <ToggleRow
        label="允许调用携带" testId="reflect-include-derived" checked={r.include_derived}
        hint={r.derived_in_reflect ? '关闭后即使调用方要求也不注入观点层' : '总闸；观点层注入关闭时本项暂不生效'}
        disabled={!r.derived_in_reflect}
        onToggle={(on) => set({ include_derived: on }, `反思允许携带观点层=${onOff(on)}`)}
      />

      <div className="row" role="radiogroup" aria-label="反思灰度档位">
        <label>灰度档位</label>
        {(Object.keys(RING_LABEL) as ReflectRing[]).map((ring) => (
          <label key={ring} style={{ marginRight: 10 }}>
            <input
              type="radio" name="reflect-ring" checked={r.ring === ring}
              data-testid={`reflect-ring-${ring}`}
              onChange={() => set({ ring }, `反思灰度=${RING_LABEL[ring]}`)}
            />
            {RING_LABEL[ring]}
          </label>
        ))}
      </div>
      <div className="note" data-testid="reflect-ring-note">
        关闭 = 反思一律拒绝；小流量只读 = 保留只读综合，强制关闭写回与自动复盘；全量 = 按其余开关执行。
      </div>

      {/* 2026-12-09（用户要求）：是否开启后台自动反思由用户在这里决定，不再只能改配置文件 */}
      <ToggleRow
        label="后台自动反思" testId="reflect-auto-shadow" checked={r.shadow_sample > 0}
        hint="每 60 秒扫最近 10 分钟的召回，按下方比例自动发起反思（会消耗模型 token）；关闭 = 只保留手动与 Agent 调用"
        onToggle={(on) => {
          const next = on ? (r.shadow_sample > 0 ? r.shadow_sample : 20) : 0;
          set({ shadow_sample: next }, `反思后台自动反思=${on ? `开（${next}%）` : '关'}`);
        }}
      />
      <div className="row">
        <label>后台抽样</label>
        <input
          type="number" min={0} max={100} step={1} value={r.shadow_sample}
          data-testid="reflect-shadow-sample"
          onChange={(e) => {
            const raw = Number(e.target.value);
            const value = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : 0;
            set({ shadow_sample: value }, `反思后台抽样=${value}%`);
          }}
        />
        <span className="dim">%（0 = 不抽样；只写 shadow 审计，不影响前台请求）</span>
      </div>

      <div className="row">
        <label>回答风格</label>
        <select
          value={r.answer_style} data-testid="reflect-answer-style"
          onChange={(e) => set({ answer_style: e.target.value as ReflectConfig['answer_style'] }, `反思回答风格=${e.target.value}`)}
        >
          <option value="neutral">中性（默认）</option>
          <option value="concise">简短</option>
          <option value="detailed">详细</option>
        </select>
        <span className="dim">只改表达，不改事实、证据与引用校验</span>
      </div>

      <ToggleRow
        label="项目指令" testId="reflect-directives" checked={r.directives}
        hint="把该项目在「项目指令」页写的约束加进提示（只作约束，绝不当证据）"
        onToggle={(on) => set({ directives: on }, `反思项目指令=${onOff(on)}`)}
      />

      <div className="row">
        <label>完成通知</label>
        <input
          type="url" value={r.webhook_url} placeholder="https://…（留空 = 只在本地留通知记录）"
          data-testid="reflect-webhook-url" style={{ minWidth: 280 }}
          onChange={(e) => set({ webhook_url: e.target.value }, '反思完成通知地址有改动')}
        />
      </div>
      <div className="note" data-testid="reflect-webhook-note">
        反思成功后在本地 outbox 留一条事件（只含计数与项目，不含回答正文），配了地址才投递；失败自动退避重试，最多 5 次。
      </div>

      {canRollback && (
        <div className="row">
          <label>回退</label>
          <button type="button" data-testid="reflect-ring-rollback" onClick={onRollback}>
            回退到上一档（{RING_LABEL[r.ring_prev as ReflectRing]}）
          </button>
          <span className="dim">点击立即保存并回到上一档，便于灰度出问题时一键收口</span>
        </div>
      )}

      {!r.derived_in_reflect && (
        <div className="note" data-testid="reflect-derived-off-note">
          观点层注入为关：反思只用原始证据（事实层），行为与未接入观点层时一致。
        </div>
      )}
    </div>
  );
}
