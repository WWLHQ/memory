// 记忆库 → 知识库（Obsidian Vault）导出服务：会话读取适配 + 配置 + 审计留痕。
// 只导出已入库的网页对话（sessions 表 source_agent 以 webchat-export 开头），
// 正文取 session_turns（已由 SessionStore 跑过 sanitizeL1），再经 guardItem 复核；不碰 L0 密文。
import { classifiedPath } from '../shared/dataLayout.ts';
import { WEBCHAT_SITES } from '../shared/webchatSites.ts';
import {
  DEFAULT_VAULT_EXPORT_CONFIG,
  emptyVaultRedactionStats,
  exportConversationsToVault,
  readVaultExportConfig,
  resolveExportDir,
  writeVaultExportConfig,
  type VaultConversation,
  type VaultExportConfig,
  type VaultExportResult,
} from '../core/memagent/conversationVaultExport.ts';
import type { SessionStore } from '../core/memagent/sessionStore.ts';
import type { actionLog as actionLogFn } from './actionLog.ts';

export const WEBCHAT_AGENT_PREFIX = 'webchat-export';

export interface VaultExportServiceDeps {
  userData: string;
  sessionStore: SessionStore | null;
  actionLog: typeof actionLogFn;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
}

export interface VaultExportService {
  getConfig: () => VaultExportConfig;
  setConfig: (patch: Partial<VaultExportConfig>) => VaultExportConfig;
  /** 手动全量/增量导出 */
  exportOnce: (opts?: { sessionIds?: string[] }) => VaultExportResult;
  /** 采集成功后的网页对话自动导出（配置关闭时零写入） */
  exportCollected: (sessionIds: string[]) => VaultExportResult;
  /** 采集成功后的 Agent 对话自动导出（配置关闭时零写入） */
  exportAgentCollected: (sessionIds: string[]) => VaultExportResult;
  /** 手动导出全部 Agent 对话（非 webchat-export 来源）到配置的 Agent 导出目录 */
  exportAgentOnce: () => VaultExportResult;
  /** 目标归档目录（未开启也能读，供 UI 显示） */
  getDir: () => string;
  /** Agent 对话归档目录（未开启也能读，供 UI 显示） */
  getAgentDir: () => string;
}

/** 从 source_agent 提取站点 key；`webchat-export` → 空串，`webchat-export:kimi` → `kimi` */
export function siteFromAgent(sourceAgent: string): string {
  const s = String(sourceAgent ?? '');
  if (s === WEBCHAT_AGENT_PREFIX) return '';
  const prefix = `${WEBCHAT_AGENT_PREFIX}:`;
  return s.startsWith(prefix) ? s.slice(prefix.length) : '';
}

export function createVaultExportService(deps: VaultExportServiceDeps): VaultExportService {
  const cfgFile = classifiedPath(deps.userData, 'vault-export.json');
  let config = readVaultExportConfig(cfgFile);

  /** 列会话：webchat 只取网页导出前缀；agent 取其补集（本地 Agent 适配器采集的会话） */
  const listConversations = (kind: 'webchat' | 'agent', sessionIds?: readonly string[]): VaultConversation[] => {
    const store = deps.sessionStore;
    if (!store) return [];
    const wanted = sessionIds ? new Set(sessionIds) : null;
    const out: VaultConversation[] = [];
    const PAGE = 200;
    for (let offset = 0; ; offset += PAGE) {
      const page = store.listSessions({ limit: PAGE, offset });
      for (const s of page.items) {
        const isWebchat = s.source_agent.startsWith(WEBCHAT_AGENT_PREFIX);
        if (kind === 'webchat' ? !isWebchat : isWebchat) continue;
        if (wanted && !wanted.has(s.session_id)) continue;
        const detail = store.getSession(s.session_id, { includeTurns: true, turnLimit: 500 });
        if (!detail) continue;
        const turns = [...detail.turns];
        // 超过单页上限的会话继续翻页取全，保证「全部已入库对话」不截尾
        let start = turns.length;
        while (start < detail.total_turns) {
          const more = store.getSession(s.session_id, { includeTurns: true, turnLimit: 500, turnStart: start });
          if (!more || more.turns.length === 0) break;
          turns.push(...more.turns);
          start += more.turns.length;
        }
        turns.sort((a, b) => a.seq - b.seq);
        out.push({
          session_id: s.session_id,
          // 网页对话取站点（webchatSiteLabel 映射中文名）；Agent 对话直接用来源标识当 agent 名
          site: kind === 'webchat' ? siteFromAgent(s.source_agent) : s.source_agent,
          title: s.title,
          source_locator: s.source_locator,
          created_at: s.created_at,
          turns: turns.map((t) => ({ role: t.role, content: t.content })),
        });
      }
      if (!page.hasMore) break;
      if (wanted && out.length >= wanted.size) break;
    }
    return out;
  };

  const runExport = (opts: { sessionIds?: string[]; reason: string; force?: boolean; kind?: 'webchat' | 'agent' }): VaultExportResult => {
    const kind = opts.kind ?? 'webchat';
    const conversations = listConversations(kind, opts.sessionIds);
    const effectiveConfig = kind === 'agent'
      ? { ...config, enabled: true, archiveDir: config.agentArchiveDir }
      : opts.force ? { ...config, enabled: true } : config;
    const result = exportConversationsToVault({
      // 手动导出不受「自动导出」开关约束（关只代表「不随采集自动跑」）；内核仍保留 enabled=false 零写入的安全默认
      config: effectiveConfig,
      conversations,
      sessionIds: opts.sessionIds,
      onExported: ({ file, sha256, agent }) => {
        deps.actionLog('collector', `vault-export:written`, { file, sha256, agent });
      },
    });
    deps.actionLog('collector', `vault-export:${opts.reason}`, {
      written: result.written, skipped: result.skipped, rejected: result.rejected,
      skippedExisting: result.skippedExisting, skippedDuplicate: result.skippedDuplicate,
      empty: result.empty,
      kind,
      redacted: result.redacted,
      error: result.error ?? null,
    });
    void deps.mlog('vault-export:done', {
      reason: opts.reason, kind, written: result.written, skipped: result.skipped, rejected: result.rejected,
      skippedExisting: result.skippedExisting, skippedDuplicate: result.skippedDuplicate,
      empty: result.empty,
      redacted: result.redacted,
    });
    return result;
  };

  const emptyAutoResult = (exportDir: string): VaultExportResult => {
    let dir = '';
    try { dir = resolveExportDir(exportDir); } catch { dir = ''; }
    return {
      ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], errors: [], dir,
    };
  };

  return {
    getConfig: () => ({ ...config }),
    setConfig: (patch) => {
      config = writeVaultExportConfig(cfgFile, { ...config, ...patch });
      deps.actionLog('collector', 'vault-export:config', {
        enabled: config.enabled, customAgent: !!config.agentName,
        archiveDir: config.archiveDir,
        agentArchiveDir: config.agentArchiveDir,
      });
      return { ...config };
    },
    exportOnce: (opts) => runExport({ sessionIds: opts?.sessionIds, reason: 'manual', force: true }),
    exportAgentOnce: () => runExport({ reason: 'manual', force: true, kind: 'agent' }),
    exportCollected: (sessionIds) => {
      if (!config.enabled || sessionIds.length === 0) return emptyAutoResult(config.archiveDir);
      return runExport({ sessionIds, reason: 'auto' });
    },
    exportAgentCollected: (sessionIds) => {
      if (!config.enabled || sessionIds.length === 0) return emptyAutoResult(config.agentArchiveDir);
      return runExport({ sessionIds, reason: 'auto', kind: 'agent' });
    },
    getDir: () => {
      try { return resolveExportDir(config.archiveDir); } catch { return ''; }
    },
    getAgentDir: () => {
      try { return resolveExportDir(config.agentArchiveDir); } catch { return ''; }
    },
  };
}

/** UI 显示的站点名单（唯一真源与插件 core.js 对齐） */
export const VAULT_EXPORT_SITE_LABELS = WEBCHAT_SITES.map((s) => s.label);
export { DEFAULT_VAULT_EXPORT_CONFIG };
