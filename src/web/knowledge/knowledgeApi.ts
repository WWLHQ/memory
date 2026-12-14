// 知识库接入页的宿主桥类型与降级：
//   ① native  — 顶层窗口有 preload，window.api.knowledge 直连；
//   ② bridge  — 壳层中心区是【同源 iframe】，preload 只在主 frame 执行，iframe 内 __ELECTRON__ 恒假，
//               必须走 desktop/hostBridge 的消息桥（父窗口用自己的 api 执行）。2026-12-14 实测：
//               漏了这一路会让「选择目录」直接回「未连接桌面宿主」，而页面其实就嵌在桌面壳里。
//   ③ none    — 真浏览器打开，如实回 host_unavailable，不编造任何扫描数或接入状态。
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';

export interface KbSourceView {
  source_id: string;
  kind: string;
  root: string;
  enabled: boolean;
  policy: { classes: string[]; includeTxt: boolean; readOnly: boolean; egress: string };
  cursor: { last_commit_seq: number; path: string | null; scanned_at: number | null };
  created_at: number;
}

export interface KbStatusView {
  dataRoot: string;
  sources: KbSourceView[];
  docs: {
    total: number; active: number; missing: number; deleted: number; purged: number;
    other: number; by_status: Record<string, number>;
  };
  items: {
    total: number; written: number; candidate: number; validated: number;
    rejected: number; stale: number;
  };
  chunks: { jsonl: number; sqlite: number };
  vectors: {
    model: string; dim: number; chunks: number; ready: number; pending: number;
    fingerprint: string;
  } | null;
  lastScanAt: number | null;
  lastStats: Record<string, unknown> | null;
  lock: { pid: number; acquiredAt: number } | null;
  /** 引擎与补炼队列真值（2026-12-14 批次124）：为 null = 宿主没注入，页面只能说「未知」 */
  refine: {
    engine_usable: boolean;
    queue_pending: number;
    queue_enabled: boolean;
    cap_enabled: boolean;
    cap_rows: number;
    day_rows: number;
    queue_done?: number;
    queue_failed?: number;
    queue_skipped?: number;
    /** 最近一次失败的人话原因；引擎可用但上游限流时，页面必须说出来 */
    last_error?: { reason: string; at: number } | null;
  } | null;
}

/** 扫描/提炼回执里的向量同步结果（批次124 B）：reason='no_embedder' 表示块留在待向量化 */
export interface KbVectorSummary {
  reason: 'ok' | 'no_embedder' | 'error';
  model: string | null;
  dim: number | null;
  chunks: number;
  ready: number;
  pending: number;
  embedded: number;
  failed: number;
  has_more: boolean;
  error?: string;
}

export interface KbOpResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
}

type KnowledgeBridge = {
  invoke: (op: string, payload?: unknown, sessionId?: string | null) => Promise<KbOpResult>;
};

function nativeBridge(): KnowledgeBridge | null {
  const w = window as unknown as {
    __ELECTRON__?: boolean;
    api?: { knowledge?: KnowledgeBridge };
  };
  if (!w.__ELECTRON__ || !w.api?.knowledge?.invoke) return null;
  return w.api.knowledge;
}

/** 所有页面调用都经这里；失败只回人话，不把异常栈或假数据透给用户。 */
export async function kbInvoke<T = unknown>(
  op: string,
  payload: Record<string, unknown> = {},
): Promise<KbOpResult<T>> {
  const native = nativeBridge();
  if (native) {
    try {
      const res = await native.invoke(op, payload);
      return res && typeof res === 'object' ? (res as KbOpResult<T>) : { ok: false, error: '宿主回执格式异常' };
    } catch (error) {
      return { ok: false, code: 'bridge_error', error: error instanceof Error ? error.message : String(error) };
    }
  }

  // 同源 iframe（壳层中心区）：走宿主桥；父窗口用自身的 api.knowledge 执行，sessionId 由 preload 自取
  if (hostCapability() === 'bridge') {
    try {
      const res = await hostCall<KbOpResult<T>>('knowledge:invoke', [op, payload]);
      return res && typeof res === 'object' ? res : { ok: false, error: '宿主回执格式异常' };
    } catch (error) {
      return { ok: false, code: 'bridge_error', error: error instanceof Error ? error.message : String(error) };
    }
  }

  return { ok: false, code: 'host_unavailable', error: '未连接桌面宿主：知识库接入需要主进程桥' };
}

export function fmtTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '未运行';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}
