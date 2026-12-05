// P13-T3 LLM 四用途表：本地/网络复选 + 端点/Key 脱敏槽 + 温度 + 超时 + fallback 恒开（R1/R2/R3/R4）
import type { LlmUsage, UsageConfig } from './types.ts';
import { USAGE_KEYS, USAGE_LABELS } from './catalog.ts';
import { FALLBACK_ALWAYS_ON, maskKey } from './logic.ts';

interface Props {
  usages: Record<LlmUsage, UsageConfig>;
  onChange: (usage: LlmUsage, patch: Partial<UsageConfig>) => void;
}

export function LlmUsageTable({ usages, onChange }: Props) {
  return (
    <div className="card" data-testid="usage-table">
      <b>用途与通道</b>
      <div className="note">
        每个用途至少一个可用模型 · 勾选网络通道必须配端点 · Key 只存内存、界面脱敏 ·
        裁决用途温度固定 0。<strong>当前只有写入精炼与查重裁决的温度/超时传入真实网关；</strong>
        本地/网络/端点/Key 不按用途路由，rerank/growth 尚无执行调用点，相关项仅保存档案。
      </div>
      <table className="ltable" data-testid="usage-rows">
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>用途</th>
            <th>本地</th>
            <th>网络</th>
            <th style={{ textAlign: 'left' }}>端点</th>
            <th style={{ textAlign: 'left' }}>API Key</th>
            <th>温度</th>
            <th>超时(s)</th>
          </tr>
        </thead>
        <tbody>
          {USAGE_KEYS.map((u) => {
            const cfg = usages[u];
            const judgeLocked = u === 'judge'; // R4
            const archived = u === 'rerank' || u === 'growth';
            return (
              <tr key={u} data-testid={`usage-${u}`} data-execution={archived ? 'archived-only' : 'temperature-timeout-applied'}>
                <td style={{ textAlign: 'left' }}>
                  {USAGE_LABELS[u]}
                  {archived && <span className="dim" title="执行链未接入，本行配置仅保存档案"> · 仅存档</span>}
                </td>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    data-testid={`usage-${u}-local`}
                    checked={cfg.local}
                    onChange={(e) => onChange(u, { local: e.target.checked })}
                  />
                </td>
                <td style={{ textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    data-testid={`usage-${u}-net`}
                    checked={cfg.net}
                    onChange={(e) => onChange(u, { net: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    data-testid={`usage-${u}-endpoint`}
                    value={cfg.endpoint}
                    disabled={!cfg.net}
                    placeholder={cfg.net ? 'https://…' : '未配置'}
                    onChange={(e) => onChange(u, { endpoint: e.target.value })}
                    style={{ width: 200 }}
                  />
                </td>
                <td>
                  {cfg.apiKey ? (
                    <span data-testid={`usage-${u}-masked`} className="dim">{maskKey(cfg.apiKey)}</span>
                  ) : (
                    <input
                      data-testid={`usage-${u}-key`}
                      type="password"
                      placeholder="未配置"
                      disabled={!cfg.net}
                      onChange={(e) => onChange(u, { apiKey: e.target.value })}
                      style={{ width: 140 }}
                    />
                  )}
                </td>
                <td>
                  <input
                    data-testid={`usage-${u}-temp`}
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={cfg.temperature}
                    disabled={judgeLocked}
                    title={judgeLocked ? '裁决用途温度固定为 0，不可修改' : undefined}
                    onChange={(e) => onChange(u, { temperature: Number(e.target.value) })}
                    style={{ width: 64 }}
                  />
                </td>
                <td>
                  <input
                    data-testid={`usage-${u}-timeout`}
                    type="number"
                    min={1}
                    value={cfg.timeoutSec}
                    onChange={(e) => onChange(u, { timeoutSec: Number(e.target.value) })}
                    style={{ width: 64 }}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="note" style={{ marginTop: 8 }}>
        本地回退：{FALLBACK_ALWAYS_ON ? '恒开 ✓' : '关'} —— 网络或代理不可用时一律回退本地模型（不提供关闭入口）。
      </div>
    </div>
  );
}
