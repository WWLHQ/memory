// 全站 UI「人话名」唯一真源（2026-11-14 用户硬性要求：UI 不出原始字段名 / JSON / 英文枚举）。
// 两处用途共用本文件，禁止在页面里再写第二套词表：
//   ① 召回权重四分量 w_f/w_i/w_c/w_a → 新鲜度/重要性/置信度/访问热度；
//   ② 监控仪表盘 20 张指标卡 + 8 个分组 → 短中文名（专业术语 ≤5 字）、一句白话、阈值与依据的人话。
// 数据层/审计层仍用原始键（账本契约不动），只在渲染时翻译；查不到键时给「没有可翻译的明细」，
// 不拿原始字段名 / 英文枚举 / JSON 兜底给用户。
// 2026-11-15 用户拍板：短名 ≤5 字 + 一句白话；删死信卡，队列组改「精炼队列」。
import { RECALL_KEYS, type RecallWeights } from '../../shared/growthConfig.ts';

export const RECALL_KEY_LABEL: Record<keyof RecallWeights, string> = {
  w_f: '新鲜度',
  w_i: '重要性',
  w_c: '置信度',
  w_a: '访问热度',
};

/** 四维权重 → 人话串：`新鲜度 0.35 · 重要性 0.30 · 置信度 0.15 · 访问热度 0.20` */
export function fmtRecallWeights(w: RecallWeights): string {
  return RECALL_KEYS.map((k) => `${RECALL_KEY_LABEL[k]} ${w[k].toFixed(2)}`).join(' · ');
}

/* ---------- 监控仪表盘（REQ-006 · 12.1）人话文案 ---------- */

export interface MonitorText {
  /** 卡片短名：纯中文，专业术语 ≤5 字，不含字段名 / 英文枚举 / 规格编号 */
  label: string;
  /** 一句白话：说明这项在量什么、数字怎么来的 */
  hint: string;
  /** 数值单位的人话 */
  unit: string;
  /** 阈值的人话 */
  threshold: string;
  /** 口径来源的人话（不显示 2.4.1、P10 之类编号） */
  basis: string;
}

/**
 * 键 = useMonitorReal.ts 里稳定的内部指标键（账本/测试标识，不进 UI）。
 * 值 = 用户看到的全部文案。新增指标必须同时在这里补一条，否则 UI 会显示「没有可翻译的明细」。
 */
export const MONITOR_METRIC_TEXT: Record<string, MonitorText> = {
  '连通成功率(5min)': {
    label: '连通率',
    hint: '近 5 分钟拨测可用占比',
    unit: '%',
    threshold: '<95%',
    basis: '拨测记录',
  },
  '熔断状态': {
    label: '熔断',
    hint: '连不上时自动暂停',
    unit: '',
    threshold: '切断',
    basis: '拨测记录',
  },
  '平均延迟': {
    label: '平均延迟',
    hint: '最近拨测平均耗时',
    unit: '秒',
    threshold: '>5s',
    basis: '拨测记录',
  },
  '写入成功率': {
    label: '写入率',
    hint: '写入成功落盘占比',
    unit: '%',
    threshold: '<99.5%',
    basis: '落盘校验',
  },
  '哈希校验失败(24h)': {
    label: '校验异常',
    hint: '指纹不符条数',
    unit: '条',
    threshold: '≥1 条',
    basis: '落盘校验',
  },
  '待裁决': {
    label: '待裁决',
    hint: '待人工处理的冲突',
    unit: '条',
    threshold: '>20 条',
    basis: '冲突裁决',
  },
  '超期 7d': {
    label: '超期未办',
    hint: '冲突超 7 天未处理',
    unit: '条',
    threshold: '≥1 条',
    basis: '冲突裁决',
  },
  '命中率': {
    label: '命中率',
    hint: '近 1 小时命中占比',
    unit: '%',
    threshold: '<60%',
    basis: '召回审计',
  },
  'payload_tokens p95': {
    label: '注入量',
    hint: '单次注入 P95（字）',
    unit: '字',
    threshold: '>2000',
    basis: '预算规则',
  },
  'pipeline_llm_tokens p95': {
    label: '链路开销',
    hint: '本地检索恒 0',
    unit: '字',
    threshold: '>3000',
    basis: '检索审计',
  },
  '延迟 p99': {
    label: '尾延迟',
    hint: '检索耗时 P99',
    unit: '秒',
    threshold: '>2s',
    basis: '检索审计',
  },
  '极简证据不足率(1d)': {
    label: '证据不足',
    hint: '极简档无依据占比',
    unit: '%',
    threshold: '>20%',
    basis: '极简规则',
  },
  // 2026-11-15 批次64：按「程序里还有哪些真实信号没被看着」补的 7 张（数据全部现查账本/主进程可得）。
  '首调先查记忆率(7d)': {
    label: '首查率',
    hint: '首轮先查记忆占比',
    unit: '%',
    threshold: '<80%',
    basis: '调用记录',
  },
  'MCP 调用(24h)': {
    label: '调用量',
    hint: '近 24 小时读写调用',
    unit: '次',
    threshold: '趋势',
    basis: '调用记录',
  },
  '采集器': {
    label: '采集器',
    hint: '会话采集运行状态',
    unit: '',
    threshold: '停止',
    basis: '采集状态',
  },
  '最近备份': {
    label: '最近备份',
    hint: '距上次备份天数',
    unit: '天',
    threshold: '>7 天',
    basis: '备份记录',
  },
  '解锁失败(24h)': {
    label: '解锁失败',
    hint: '近 24 小时密码错误',
    unit: '次',
    threshold: '>3 次',
    basis: '安全审计',
  },
  '质量门拦截(24h)': {
    label: '质量拦截',
    hint: '短内容自动过滤，非故障',
    unit: '条',
    threshold: '正常过滤',
    basis: '写入审计',
  },
  '定时任务失败(24h)': {
    label: '定时失败',
    hint: '近 24 小时任务失败',
    unit: '次',
    threshold: '≥1 次',
    basis: '任务记录',
  },
  // 2026-11-24 用户要求：原「精炼队列」单卡拆成成功/失败/等待三张独立卡
  '精炼成功': {
    label: '精炼成功',
    hint: '已补炼入层条数',
    unit: '条',
    threshold: '累计',
    basis: '补炼回执',
  },
  '精炼失败': {
    label: '精炼失败',
    hint: '补炼失败条数',
    unit: '条',
    threshold: '≥1 条',
    basis: '补炼回执',
  },
  '精炼等待': {
    label: '精炼等待',
    hint: '队列待补炼条数',
    unit: '条',
    threshold: '>1000',
    basis: '补炼回执',
  },
};

/** 分组名的人话（≤5 字；内部键保持不变，测试与账本口径不受影响） */
export const MONITOR_GROUP_TEXT: Record<string, string> = {
  'Agent 健康': '连接状况',
  // 2026-11-15 批次64：该组同时装「精炼队列」与「定时任务失败」，组名改为更准确的「后台任务」
  '队列': '后台任务',
  '冷存储': '落盘校验',
  '人工审核': '人工裁决',
  '检索性能(1h)': '检索表现',
  'Agent 使用(7d)': 'Agent 使用',
  '采集与备份': '采集备份',
  '安全': '安全',
};

/** 查不到键时的诚实兜底：不把原始字段名 / 英文枚举吐给用户 */
const MONITOR_MISSING: MonitorText = {
  label: '未命名指标',
  hint: '没有可翻译的明细',
  unit: '',
  threshold: '暂无阈值说明',
  basis: '暂无依据说明',
};

export function monitorText(metric: string): MonitorText {
  return MONITOR_METRIC_TEXT[metric] ?? MONITOR_MISSING;
}

export function monitorGroupText(group: string): string {
  return MONITOR_GROUP_TEXT[group] ?? '其他指标';
}

/** 状态类取值的人话（英文枚举不进 UI） */
const MONITOR_VALUE_TEXT: Record<string, string> = {
  OPEN: '已切断',
  CLOSED: '正常',
  HALF_OPEN: '恢复中',
  DEGRADED: '已降级',
  CONNECTED: '已连接',
};

/** 值位人话：数字原样，英文枚举翻译，中文原文保留，认不出就诚实说没有可翻译的明细 */
export function monitorValueText(v: number | string): string {
  if (typeof v === 'number') return String(v);
  if (v === '未取数') return '暂无数据';
  if (v === '无极简') return '近 1 天没有极简检索';
  if (MONITOR_VALUE_TEXT[v]) return MONITOR_VALUE_TEXT[v];
  if (/[\u4e00-\u9fff]/.test(v)) return v;
  return '没有可翻译的明细';
}

/** 供测试锁定「20 张卡全部有中文短名」 */
export function monitorMetricKeys(): string[] {
  return Object.keys(MONITOR_METRIC_TEXT);
}
