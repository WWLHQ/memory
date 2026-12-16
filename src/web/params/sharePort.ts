// 跨 Agent 共享投影的页面端口：单一 IPC 通道 share:invoke。
// 纯浏览器没有桌面壳 → 如实报不可用，不在页面里伪造本地投影。
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { currentSessionId } from '../shared/session.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';
import type { ShareConfig, ShareExportResult, ShareImportResult, ShareStatus } from '../../core/memagent/share/types.ts';

interface Envelope<T> {
  ok?: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export class ShareUnavailableError extends Error {}

async function invoke<T>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (hostCapability() === 'none') {
    throw new ShareUnavailableError('跨 Agent 共享只在桌面端可用（纯浏览器没有本机数据根）');
  }
  const body = await hostCall<Envelope<T>>('share:invoke', [op, payload, currentSessionId()]);
  if (!body) throw new ShareUnavailableError('主进程无响应');
  if (body.ok) return body.data as T;
  throw new Error(humanErrorText(body.error ?? '共享操作失败'));
}

export interface ShareConfigEnvelope {
  config: ShareConfig;
  errors: string[];
  exists: boolean;
  path: string;
}

export interface RulePreview {
  rev: number;
  previews: Array<{ target: string; diff: string; chars: number; drifted: boolean }>;
}

export const sharePort = {
  status: () => invoke<ShareStatus>('status'),
  configGet: () => invoke<ShareConfigEnvelope>('config_get'),
  configSet: (config: ShareConfig) => invoke<ShareConfig>('config_set', { config }),
  export: (mode: 'full' | 'incremental') => invoke<ShareExportResult>('export', { mode }),
  exportDryRun: (mode: 'full' | 'incremental') => invoke<ShareExportResult>('export', { mode, dry_run: true }),
  importPreview: (bundle: string) => invoke<ShareImportResult>('import', { bundle, dry_run: true }),
  importApply: (bundle: string, resolve: 'keep_local' | 'overwrite' = 'keep_local') =>
    invoke<ShareImportResult>('import', { bundle, dry_run: false, resolve }),
  rulesPreview: () => invoke<RulePreview>('rules_preview'),
  rulesApply: () => invoke<unknown>('rules_apply', { force: true }),
  rulesUndo: () => invoke<unknown>('rules_undo'),
  openDir: () => invoke<unknown>('open_dir'),
};
