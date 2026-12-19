// 写入页（REQ-006 / P2）接真内核：ma.write（六类 + 查重短路嫁接 + 审计）
// module singleton：共享 storage（桌面 Electron 下桥接到主进程 FileStorage 真实账本，与记忆管理页同源）。
// ⚠ 禁止注入演示/种子数据：写入页只反映真实账本；查重由内核真实判定。
import type { StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { readL0WriteState } from '../shared/l0WriteState.ts';
import type { MemoryCategory, WriteReceiptHistoryRow } from './types.ts';
import type { ExistingMemory } from './types.ts';
import { KERNEL_CATEGORY } from './spec.ts';

/** 六类页面类别 → 内核类别的唯一映射（与 spec.ts 共用，避免两套口径） */
const CATEGORY_MAP = KERNEL_CATEGORY;

/** 共享 storage（与全部页面同源：桌面 Electron 下都桥接到主进程 FileStorage 同一账本） */
function getStorage(): StorageBackend {
  return getKernelStorage();
}

function getAgent(): Promise<import('../../core/memagent/types.ts').MemAgent> {
  return Promise.resolve(getKernel());
}

export interface CoreWriteOutcome {
  mem_id: string;
  /**
   * 内核动作映射（阶段5-E / B10 收敛为内核真实结果的单一真源）：
   * create（new）/ graft（grafted 分支嫁接新建）/ keep（duplicated）/ filtered（L0→L1 质量门拦截）。
   * 旧类型还挂着 merge / overwrite 两种内核从不产出的「用户三模式」值，会诱导出永不命中的 UI 分支，已删除。
   */
  dedup_action: 'create' | 'graft' | 'keep' | 'filtered';
  sim: number;
  request_id: string;
  /** 真实产出的精炼层（未接入 LLM 时仅 content_l1） */
  layers?: Record<string, string>;
  refined_by?: 'stub' | 'llm' | 'llm_partial';
}

/** 提交写入：内核 write（逐层查重 new/grafted/duplicated/filtered）→ 页面回执语义映射 */
export async function coreWrite(
  input: {
    content: string;
    category: MemoryCategory;
    project_id: string;
    session_id?: string;
    source?: string;
    tags?: string[];
  },
): Promise<CoreWriteOutcome> {
  const ma = await getAgent();
  const r = await ma.write({
    content: input.content,
    category: CATEGORY_MAP[input.category],
    project_id: input.project_id,
    session_id: input.session_id,
    // source 是写入通道，不是 Agent 身份：不能塞进 source_agent，否则会污染 created_by_agent
    source_kind: input.source,
    // 本机写入页的调用方固定标识（审计「客户端」列显示为「本机页面」）
    client: 'desktop',
    tags: input.tags,
  });
  return {
    mem_id: r.mem_id,
    // new=create / grafted=graft（新建并嫁接到既有记忆）/ duplicated=keep / filtered=filtered（未入库）
    dedup_action: r.dedup.action === 'new' ? 'create' : r.dedup.action === 'grafted' ? 'graft' : r.dedup.action === 'duplicated' ? 'keep' : 'filtered',
    sim: r.dedup.sim,
    request_id: r.audit.request_id,
    layers: r.layers,
    refined_by: r.refined_by,
  };
}

/**
 * 查重候选 = 真实账本既有记忆（无种子兜底；桌面 = FileStorage 持久库 / 浏览器 = 内存态）。
 * 未接入 LLM 时记忆主内容即 L1（脱敏原文），同样参与查重；候选只用已脱敏内容，不暴露原文。
 * project_id 传入时按当前项目过滤，与内核写路径的候选口径保持一致；不传才是显式全库。
 */
export async function coreListExisting(project_id?: string): Promise<ExistingMemory[]> {
  await getAgent();
  const mems = await getStorage().listMemories(project_id ? { project_id } : {});
  return mems
    .filter((m) => !m.merged_into && Boolean(m.content))
    .map((m) => ({ id: m.mem_id, content: m.content, project_id: m.project_id }));
}

/**
 * 写密钥状态。**不再自己拼通道**：统一走 shared/l0WriteState（内核 getWriteStatus），
 * 与首页红条、壳层状态栏、层级面板同一个真源，避免同一事实在不同界面给出不同答案。
 * pending 条数只用于内部判断，不在界面展示。
 */
export async function coreWriteStatus(): Promise<{ l0_unlocked: boolean; pending_count: number | null }> {
  const st = await readL0WriteState();
  // 读不到就如实抛错（写入页会显示「状态不可读」），绝不把「不知道」冒充成「未解锁」
  if (st.source === 'unavailable' || st.unlocked === null) throw new Error(st.detail ?? '写锁状态读不到');
  // 批次148（BUG-07）：pending 读不到时保持 null，不补 0——补 0 就是「读不到冒充队列为空」。
  return { l0_unlocked: st.unlocked, pending_count: st.pending };
}

/** 从内核错误里取本次真实 request_id（未签发返回 null，界面不得补造） */
export function requestIdOfError(e: unknown): string | null {
  const id = (e as { detail?: { request_id?: unknown } } | null | undefined)?.detail?.request_id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

const DEDUP_RESULT: Record<string, string> = {
  new: '新建条目',
  grafted: '嫁接新版本',
  duplicated: '保留原记忆',
  exact_duplicate: '完全重复',
  filtered: '质量门拦截',
};

const SOURCE_KIND_LABEL: Record<string, string> = {
  conversation: '会话',
  api: '接口',
  mcp: 'MCP',
};

/** 只收真实落库/质量门拦截的写入行；错误行、L0 锁定行不是写入 */
const KNOWN_DEDUP = new Set(Object.keys(DEDUP_RESULT));

/** 审计 layers 可能是数组（新路径）或对象（旧路径），两种都还原成 L1 / L2 */
function layerText(v: unknown): string {
  if (Array.isArray(v)) {
    const names = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    return names.length > 0 ? names.join(' / ') : '未记录';
  }
  if (v !== null && typeof v === 'object') {
    const names = Object.keys(v)
      .map((k) => k.replace(/^content_/, '').toUpperCase())
      .filter((x) => /^L[1-6]$/.test(x));
    return names.length > 0 ? names.join(' / ') : '未记录';
  }
  return '未记录';
}

function sourceText(a: { agent?: string }, d: Record<string, unknown>): string {
  if (typeof d.source_kind === 'string' && SOURCE_KIND_LABEL[d.source_kind]) {
    return SOURCE_KIND_LABEL[d.source_kind]!;
  }
  if (typeof d.source_agent === 'string' && d.source_agent.trim()) {
    return `Agent ${d.source_agent.trim()}`;
  }
  if (typeof d.source === 'string') {
    if (d.source.startsWith('collector')) return '采集';
    if (d.source.startsWith('webchat-export')) return '网页导出';
  }
  if (typeof d.agent === 'string' && d.agent.trim()) return `Agent ${d.agent.trim()}`;
  if (typeof a.agent === 'string' && a.agent.trim()) return `Agent ${a.agent.trim()}`;
  return '未记录';
}

/**
 * 最近回执 = 账本审计 action=write 的真实记录（含质量门 filtered）。
 * 写密钥锁定等被拒请求在持久化前就被内核拦下，不会留下回执行；界面如实说明，不补造。
 * 内容摘要按 mem_id 回查 L1；查不到就写 null，不拿来源/编号冒充正文。
 */
export async function coreWriteReceipts(limit = 10): Promise<WriteReceiptHistoryRow[]> {
  await getAgent();
  const storage = getStorage();
  const audits = await storage.queryAudit({ action: 'write' });
  const picked = audits
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit);

  const rows = await Promise.all(picked.map(async (a) => {
    const d = asRecord(a.detail);
    const dedup = typeof d.dedup === 'string' ? d.dedup : '';
    // 不把失败/锁定审计行冒充成写入；filtered 保留给页面按质量门口径排除
    if (!KNOWN_DEDUP.has(dedup)) return null;

    const memId = typeof d.mem_id === 'string'
      ? d.mem_id
      : (typeof d.duplicate_of === 'string' ? d.duplicate_of : null);
    let content: string | null = null;
    if (memId) {
      try {
        const mem = await storage.getMemory(memId);
        const text = typeof mem?.content === 'string' ? mem.content.trim() : '';
        content = text.length > 0 ? text : null;
      } catch {
        content = null;
      }
    }

    const filterCode = typeof d.filter_code === 'string' ? d.filter_code : null;
    return {
      request_id: a.request_id,
      ts: a.ts,
      action: String(a.action),
      result: DEDUP_RESULT[dedup]!,
      dedup,
      sim: typeof d.score === 'number' ? d.score : null,
      memory_id: memId,
      layers: layerText(d.layers),
      content,
      source: sourceText(a, d),
      client: typeof d.client === 'string' && d.client.trim() ? d.client.trim() : null,
      source_agent: typeof d.source_agent === 'string' && d.source_agent.trim() ? d.source_agent.trim() : null,
      filter_code: filterCode,
      gate_version: typeof d.gate_version === 'number' ? d.gate_version : null,
    } satisfies WriteReceiptHistoryRow;
  }));

  return rows.filter((r): r is WriteReceiptHistoryRow => r !== null);
}
