// P5-T3 知识库策略表（17.6 六类）—— 阶段5-E / B9：内核 policyFor() 的只读镜像。
// 旧版是可编辑偏好表：六行用原型期编造的中文分类与另一套数值，保存进 params:v1: 偏好记忆
// 却从不驱动遗忘执行，用户会误以为改了就生效。现改为内核真实策略的只读展示：不提供输入框，
// 也不从偏好快照回填，展示值恒等于内核当下实际生效的策略（单一真源）。
import { CATEGORY_LABEL, kernelKbPolicies } from './defaults.ts';
import type { Category } from '../../core/memagent/types.ts';

export function KbPolicyTable() {
  const rows = kernelKbPolicies();
  return (
    <div className="card" data-testid="kb-table">
      <div className="note">只读 · 内核 <code>policyFor(category)</code></div>
      <div className="note dim" data-testid="kb-honesty-note">
        † 未启用 · 合并取 <code>auto_merge</code>；归档阈值内核未使用该值（仅偏好）
      </div>
      <table className="ltable">
        <thead>
          <tr><th>知识库</th><th>半衰期</th><th>归档†</th><th>合并</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.kb} data-testid={`kb-row-${i}`}>
              <td>{CATEGORY_LABEL[r.kb as Category] ?? r.kb}</td>
              <td data-testid={`kb-hl-${i}`}>{r.half_life_days}</td>
              <td data-testid={`kb-ar-${i}`}>{r.archive_days}</td>
              <td data-testid={`kb-merge-${i}`}>{r.merge_on ? '开' : '关'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
