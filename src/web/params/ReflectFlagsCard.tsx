// S1（2026-12-07）· 参数页「反思开关」卡片。
//
// 这四项只影响本机 Reflect（跨记忆只读综合）的行为，不改变只读语义、不写回记忆：
// 落运行记录 / 校验派生记录是否失效 / 把观点层注入 prompt / 是否允许调用方携带观点层。
// 文案走人话（不出现 persist_runs 这类字段名），默认值说明写在每行右侧，改动由页面统一记「未保存」。
import type { NormalConfig, ReflectConfig } from './types.ts';

interface Props {
  cfg: NormalConfig;
  onChange: (next: NormalConfig, changed: string) => void;
}

interface RowProps {
  label: string;
  hint: string;
  checked: boolean;
  testId: string;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
}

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

export function ReflectFlagsCard({ cfg, onChange }: Props) {
  const r: ReflectConfig = cfg.reflect;
  const set = (patch: Partial<ReflectConfig>, label: string) => {
    onChange({ ...cfg, reflect: { ...r, ...patch } }, label);
  };
  const onOff = (on: boolean) => (on ? '开' : '关');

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

      {!r.derived_in_reflect && (
        <div className="note" data-testid="reflect-derived-off-note">
          观点层注入为关：反思只用原始证据（事实层），行为与未接入观点层时一致。
        </div>
      )}
    </div>
  );
}
