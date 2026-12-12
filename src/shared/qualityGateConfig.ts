// 质量门·模型判定配置（批次91，2026-12-12 用户拍板）
// 存放位置：<应用数据目录>/quality-gate.json（Windows 实际路径 %APPDATA%/MultiAgent Memory/quality-gate.json；
// 与 llm-config.json 同类的机器级配置，主进程按 mtime 缓存读取；参数页写入留待下一批）。
// 约定：
//   · 文件缺失 = 用默认值（block + 0.7 门槛），不是「功能关闭」——用户已明确要模型介入；
//   · 非法值逐个回落默认，不做整份丢弃（坏一个字段不该让整道门失效）；
//   · 2026-12-12 用户拍板：不做「N 天观察期」、不加观察期界面，判无意义即拦（原文仍留 L0 可随时重判）。
export const QUALITY_GATE_CONFIG_FILE = 'quality-gate.json';

export type QualityGateModelMode = 'off' | 'observe' | 'block';

export interface QualityGateConfig {
  /** off = 只跑规则门；observe = 判但不拦；block = 判无意义且置信度过门槛即拦 */
  model_gate: QualityGateModelMode;
  /** 指定判定模型（null = 用当前启用引擎的模型，审计里记实际用的那个） */
  model: string | null;
  min_confidence: number;
  max_chars: number;
  timeout_ms: number;
  /** 模型兼判语义型敏感（结果进审计，不改变入库） */
  sensitive_scan: boolean;
}

export const DEFAULT_QUALITY_GATE_CONFIG: QualityGateConfig = {
  model_gate: 'block',
  model: null,
  min_confidence: 0.7,
  max_chars: 6000,
  timeout_ms: 9000,
  sensitive_scan: true,
};

const MODES: QualityGateModelMode[] = ['off', 'observe', 'block'];

function num(v: unknown, dflt: number, lo: number, hi: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

/** 归一化：非法值逐个回落默认值；未知字段原样丢弃 */
export function normalizeQualityGateConfig(raw: unknown): QualityGateConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode = typeof r.model_gate === 'string' && (MODES as string[]).includes(r.model_gate)
    ? (r.model_gate as QualityGateModelMode)
    : DEFAULT_QUALITY_GATE_CONFIG.model_gate;
  const model = typeof r.model === 'string' && r.model.trim() ? r.model.trim() : null;
  return {
    model_gate: mode,
    model,
    min_confidence: num(r.min_confidence, DEFAULT_QUALITY_GATE_CONFIG.min_confidence, 0, 1),
    max_chars: Math.round(num(r.max_chars, DEFAULT_QUALITY_GATE_CONFIG.max_chars, 200, 20000)),
    timeout_ms: Math.round(num(r.timeout_ms, DEFAULT_QUALITY_GATE_CONFIG.timeout_ms, 1000, 60000)),
    sensitive_scan: r.sensitive_scan === false ? false : true,
  };
}

/** 模式中文名（界面与审计共用，唯一表） */
export const QUALITY_GATE_MODE_ZH: Record<QualityGateModelMode, string> = {
  off: '只跑规则（不调模型）',
  observe: '模型判但不拦（只记不发拦截）',
  block: '模型判无意义即拦',
};
