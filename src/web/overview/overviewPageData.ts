// 问账本（壳层「记忆助手」复用）：只转述真实账本快照能证实的内容，不编造模型回答。
// 批次57-B 起首页版式改由 OverviewPage.deriveHomeView 派生，本文件仅保留问答与建议问题。
// 口径：所有读数来自 OverviewSnapshot（同一次账本读取 + /api/health + llm:billing + 会话标记）。
// 读不到就显示「读不到 / 未取数」并给出原因，绝不用「—」或 0 冒充成功读数。
import type { OverviewSnapshot } from '../shell/overview.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';

/** 问账本的固定建议问题（壳层记忆助手复用同一份） */
export const OVERVIEW_SUGGESTIONS = [
  '成本余额能查吗？',
  '审计里有什么异常？',
  '最近记住了什么？',
  '同步成功了吗？',
  '账本里有多少条记忆？',
];

export interface OverviewAnswer {
  question: string;
  lead: string;
  body: string;
  state: string;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function clip(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 问账本（壳层记忆助手）：只回答账本快照能证实的问题，不编造模型回答 */
export function answerOverviewQuestion(question: string, s: OverviewSnapshot): OverviewAnswer {
  const q = question.trim();
  const facts = s.facts;
  const anomalies = s.raw.anomalies ?? [];
  const errors = anomalies.filter((a) => a.level === 'error');
  const conflicts = facts?.conflicts ?? 0;
  const base = `依据：本次账本读取（${formatTime(s.loadedAt)}）`;

  if (s.storageError) {
    return {
      question: q,
      lead: '账本没读到，无法回答。',
      body: `读不到的原因：${humanErrorText(s.storageError)}。这不是空账本，登录或稍后重试即可。`,
      state: base,
    };
  }
  if (!facts) {
    return { question: q, lead: '账本还没读完。', body: '请稍后重试；本页不会用占位数字回答。', state: base };
  }

  if (/成本|花费|余额|价钱|费用/.test(q)) {
    if (s.billing.status !== 'ok') {
      return {
        question: q,
        lead: '成本没有取到数。',
        body: `llm:billing 的真实状态：${s.billing.detail}。未取数时不显示金额，也不做本地推算。`,
        state: `依据：llm:billing · 会话 ${s.session ? '已登录' : '未登录'}`,
      };
    }
    const live = s.billing.live ?? 0;
    const total = s.billing.total ?? 0;
    const scope = live > 0
      ? `当前 ${live}/${total} 个引擎可查实时余额`
      : `当前没有可查实时余额的引擎${s.billing.status !== 'ok' && s.billing.detail ? `（${s.billing.detail}）` : ''}`;
    return {
      question: q,
      lead: '本页没有成本金额。',
      body: `${scope}；llm:billing 只返回余额视图状态，不含消耗额，不做估算。`,
      state: '依据：llm:billing 实时视图',
    };
  }

  if (/异常|审计|报警|降级|阻断|问题/.test(q)) {
    if (errors.length === 0 && anomalies.length === 0) {
      return {
        question: q,
        lead: '审计无已知异常。',
        body: `已核对 ${facts.audits} 条审计：未发现 LLM 降级、召回零命中或 L0 写入锁定。`,
        state: base,
      };
    }
    const warnings = anomalies.filter((a) => a.level !== 'error');
    const titles = [...errors, ...warnings].slice(0, 3).map((a) => `${a.title}（${clip(a.detail, 32)}）`);
    return {
      question: q,
      lead: `${errors.length} 条阻断 · ${warnings.length} 条提醒。`,
      body: titles.join('；'),
      state: base,
    };
  }

  if (/冲突|裁决/.test(q)) {
    const queue = s.conflictQueue;
    if (queue?.ok && queue.count !== null) {
      return {
        question: q,
        lead: `${queue.count} 条冲突待裁决。`,
        body: queue.count > 0
          ? '与「冲突裁决」页同源，只计可成对、同项目的冲突。'
          : '没有可成对的冲突；带标记但对手缺失或歧义的不入队。',
        state: base,
      };
    }
    if (queue && !queue.ok) {
      return {
        question: q,
        lead: '冲突队列没读到。',
        body: `${queue.error ?? '原因未记录'}；不拿记忆主表计数替代。`,
        state: base,
      };
    }
    return {
      question: q,
      lead: `记忆主表有 ${conflicts} 条含冲突标记。`,
      body: '未取到裁决队列；是否待裁决以「冲突裁决」页为准。',
      state: base,
    };
  }

  if (/同步|回传|上传/.test(q)) {
    const wired = s.sync?.wired === true;
    const last = s.sync?.lastReconcileAt ?? 0;
    return {
      question: q,
      lead: s.pendingSync > 0 ? `${s.pendingSync} 条待回传。` : (wired ? '同步已接通。' : '没有待回传记录。'),
      body: wired
        ? `云端对账已接通；最近对账 ${last ? formatTime(last) : '未记录'}。`
        : '云端对账未接通；待回传只代表本机队列，不等于已同步。',
      state: base,
    };
  }

  if (/最近.*(记住|写入|记忆)|记住了什么/.test(q)) {
    if (!s.session) {
      return {
        question: q,
        lead: '最近入库需登录后查看。',
        body: '记忆标题属于账本内容，未登录不展示。',
        state: base,
      };
    }
    const rows = s.recentMemories ?? [];
    if (rows.length === 0) {
      return {
        question: q,
        lead: '最近没有可展示的入库记忆。',
        body: '账本没有最近入库记录，或正文为空；不补示例。',
        state: base,
      };
    }
    return {
      question: q,
      lead: `最近入库 ${rows.length} 条：`,
      body: rows.map((m, i) => `${i + 1}. ${clip(m.title, 32)}（${m.layer} · ${formatTime(m.created_at)}）`).join('；'),
      state: base,
    };
  }

  if (/记忆|记住|条数|多少条|库/.test(q)) {
    return {
      question: q,
      lead: `账本里有 ${facts.memories} 条记忆。`,
      body: `今日写入 ${facts.writeToday} 次、召回 ${facts.recallToday} 次；累计审计 ${facts.audits} 条。`,
      state: base,
    };
  }

  if (/登录|会话|账号|权限/.test(q)) {
    return {
      question: q,
      lead: s.session ? '已登录，会话有效。' : '未登录，需要先登录才能查询。',
      // 未登录时 storage IPC 的 requireSession 会拒绝账本查询，不能再声称「本地账本仍可读」（2026-11-16）
      body: s.session
        ? '后端接口（/api/me、成本余额、同步）按会话鉴权；已登录会话下账本可查询。'
        : '成本余额、同步、账号等后端接口不可用，账本查询同样需要登录；登录后即可查看。',
      state: '依据：会话标记 + /api/health',
    };
  }

  if (/召回|写入|调用/.test(q)) {
    return {
      question: q,
      lead: `今日写入 ${facts.writeToday} 次 · 召回 ${facts.recallToday} 次。`,
      body: `计数来自审计 action=write / action=recall（今日 00:00 起），累计审计 ${facts.audits} 条。`,
      state: base,
    };
  }

  return {
    question: q,
    lead: '只回答账本快照能证实的问题。',
    body: `记忆 ${facts.memories} 条 / 今日写入 ${facts.writeToday} / 今日召回 ${facts.recallToday} / 冲突 ${conflicts} / 异常 ${anomalies.length}。`,
    state: base,
  };
}
