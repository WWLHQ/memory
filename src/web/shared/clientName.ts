// 审计「客户端」列的唯一显示口径（检索页 / 写入页 / 反思页共用，别各写一套）。
// 数据事实来源：审计 detail.client —— MCP 走 initialize.clientInfo 或显式身份头 X-Memagent-Client，
// 本机页面走固定标识；旧审计行没有该字段，一律显示「未记录」，绝不按最近一次调用补猜。
//
// 2026-12-06（用户：历史审计行为什么仍无 client）：
// 写入审计 5.5 万行里绝大多数是采集器写入（detail.source_agent = collector:xxx），
// 采集器是独立进程、没有 MCP/页面身份，所以从不写 client —— 不是丢了，是那类调用方本来就没有。
// 同一行审计里 `source_agent` 就是真实写入方，可以照实显示成「采集器 · xxx」，
// 这不是猜测，也没有跨行借用：只读当前这一行自己的字段。
/** 客户端标识 → 人话名称：去掉 name/version 的版本段，只报调用方名字。 */
const stripVersion = (v: string): string => v.split('/')[0]!.trim() || v;
const LOCAL_CLIENTS = new Set(['desktop', 'desktop-ui', 'local-ui', 'local-page']);
/** 客户端标识 → 人话名称：去掉 name/version 的版本段，只报调用方名字。 */
export function clientName(raw: string | null | undefined, sourceAgent?: string | null): string {
  if (typeof raw === 'string') {
    const value = raw.trim();
    if (value) {
      const name = stripVersion(value);
      return LOCAL_CLIENTS.has(name.toLowerCase()) ? '本机页面' : name;
    }
  }
  const agent = typeof sourceAgent === 'string' ? sourceAgent.trim() : '';
  if (agent) return `采集器 · ${stripVersion(agent.replace(/^collector:/i, ''))}`;
  return '未记录';
}

/** 悬停提示用：带着原始标识说明来源，避免把简化名当成完整事实。 */
export function clientTitle(raw: string | null | undefined, sourceAgent?: string | null): string {
  if (typeof raw === 'string' && raw.trim()) return `审计记录调用方：${raw.trim()}`;
  const agent = typeof sourceAgent === 'string' ? sourceAgent.trim() : '';
  if (agent) return `该次写入由采集器发起（同一行审计的 source_agent）：${agent}`;
  return '该次审计未记录调用方';
}
