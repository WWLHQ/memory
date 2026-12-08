// 全局参数页（REQ-006 / P5）数据模型
// 规格：17.6 文案化（G7 不暴露参数名）/ 2.4.3 权重 / 2.4.1 payload / 15.1 等级映射 / 9.10 N·M。

/** 遗忘速度档位（17.6） */
export type ForgetSpeed = 'slow' | 'mid' | 'fast';
/** 保留时长档位 */
export type Retention = 'long' | 'months' | 'weeks' | 'short';
/** 重要程度档位 */
export type ImportanceLevel = 'normal' | 'important' | 'locked';

/** S4：灰度档位（off=停用 / canary=只读小流量 / full=全量按开关执行） */
export type ReflectRing = 'off' | 'canary' | 'full';

/** 反思（Reflect）开关：只影响本机只读综合行为，不写回记忆 */
export interface ReflectConfig {
  /** 成功运行落 reflect_runs（重启可按 request_id 回放） */
  persist_runs: boolean;
  /** 每次反思前校验派生记录是否失效（stale 读路径） */
  stale_sweep: boolean;
  /** 把已存续的观点层注进 prompt（默认关） */
  derived_in_reflect: boolean;
  /** 允许调用方携带观点层的服务端总闸（默认开，关掉后即使调用方要也不注入） */
  include_derived: boolean;
  /** S4：灰度档位（默认全量） */
  ring: ReflectRing;
  /** S4：上一次档位；存在且与当前不同 = 可一键回退 */
  ring_prev: ReflectRing | null;
  /** S4：后台 shadow 抽样百分比（0–100，默认 0） */
  shadow_sample: number;
  /** S5-H20：回答风格默认值（只改文风，不改事实与引用） */
  answer_style: 'neutral' | 'concise' | 'detailed';
  /** S5-H14：是否注入项目指令（只作约束，默认开） */
  directives: boolean;
  /** S5-H15：反思完成通知 webhook（空 = 只留本机 outbox，不投递） */
  webhook_url: string;
}

/** 普通配置（文案化四项 + 批次11 成本单价） */
export interface NormalConfig {
  forget_speed: ForgetSpeed;
  retention: Retention;
  auto_organize: boolean;
  importance: ImportanceLevel;
  /** 成本单价（¥ / 百万预算单位 t）；null = 未设置，聊天提示不显示金额 */
  cost_cny_per_mtok: number | null;
  /** 批次48 A16 反代理单价（¥/千次，云端引擎）；null = 未设置（不伪造金额，该源不参与自动路由） */
  proxy_price_cny_per_kcall: number | null;
  /** 批次48 A16 反代理日配额（次/日）；null = 未设置（无法算预算/余量，该源不参与自动路由） */
  proxy_daily_quota: number | null;
  /** T6（2026-12-04）hybrid 双路召回：缺省开（用户拍板），仅显式 false 关闭；保存后主进程热刷无需重启 */
  hybrid_enabled: boolean;
  /** 阶段 D 实验层：缺省关，显式 true 才开（且仅 critical 场景生效） */
  hybrid_mmr: boolean;
  /** S5-H11：时间索引独立开关（缺省开；关闭后 time_filter='as_of' 被忽略并审计） */
  time_index: boolean;
  /** S5-H12：实体图 1 跳扩展（缺省关；关闭 = 召回逐字回到未接入前） */
  graph_expand: boolean;
  /** S1：反思开关（缺省 = 运行记录开 / 失效校验开 / 观点层注入关 / 允许携带开） */
  reflect: ReflectConfig;
}

/** 知识库策略行（17.6 六类知识库） */
export interface KbPolicyRow {
  kb: string;
  half_life_days: number;
  archive_days: number;
  merge_on: boolean;
}

/** 开发者模式底层参数 */
export interface DevParams {
  /** 各模式权重 w_f/w_i/w_c/w_a，和=1.0（2.4.3） */
  weights: { w_f: number; w_i: number; w_c: number; w_a: number };
  /** payload 软上限/告警/熔断（2.4.1 三档递增） */
  payload: { soft: number; warn: number; break: number };
  /** Cold/dormant 补查阈值（15.3） */
  cold: { cold_sim: number; dormant_sim: number; top1_min: number; l2_max_tokens: number };
  /** 老化 N/M 天（9.10，N<M） */
  n_days: number;
  m_days: number;
}
