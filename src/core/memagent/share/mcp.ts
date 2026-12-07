// MCP 五个共享工具的共用实现：HTTP 8204 与 stdio 8202 同参同回执。
// 纪律：share_read 只读投影、不召回、不建索引；share_import 管理员专属。
import type { ScopeAccount } from '../mcpAuth.ts';
import type { StorageBackend } from '../types.ts';
import {
  exportShare,
  getShareStatus,
  importShare,
  readShare,
  writeShare,
  type ShareDeps,
  type ShareWriteInput,
} from './index.ts';
import { loadShareConfig } from './config.ts';
import type { ShareWriteScope } from './types.ts';

export interface ShareToolDeps {
  root?: string;
  storage: StorageBackend;
  account: ScopeAccount;
  write: (input: ShareWriteInput) => Promise<{ mem_id?: string; status?: string }>;
  personal?: ShareDeps['personal'];
  sessions?: ShareDeps['sessions'];
  rulesTargets?: string[];
}

export function buildShareDeps(o: ShareToolDeps): ShareDeps {
  const root = o.root ?? '';
  return {
    root,
    storage: o.storage,
    account: o.account,
    write: o.write,
    ...(o.personal ? { personal: o.personal } : {}),
    ...(o.sessions ? { sessions: o.sessions } : {}),
    ...(o.rulesTargets ? { rulesTargets: o.rulesTargets } : {}),
    ...(root ? { config: loadShareConfig(root).config } : {}),
  };
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** 统一入口：参数校验 + 分发；未配置共享根时所有工具如实报错，不伪造 */
export async function dispatchShareTool(name: string, args: Record<string, unknown>, o: ShareToolDeps): Promise<unknown> {
  const d = buildShareDeps(o);
  if (!d.root) {
    return {
      ok: false,
      error: { code: 'E_SHARE_DISABLED', message: '共享根未配置（桌面端数据根不可用）' },
    };
  }
  switch (name) {
    case 'share_status':
      return getShareStatus(d, { audit: true });
    case 'share_read': {
      const files = Array.isArray(args.files) ? args.files.filter((f): f is string => typeof f === 'string') : undefined;
      const maxChars = typeof args.max_chars === 'number' ? args.max_chars : undefined;
      return readShare(d, { query: asString(args.query), files, max_chars: maxChars });
    }
    case 'share_export':
      return exportShare(d, {
        mode: args.mode === 'full' ? 'full' : 'incremental',
        dryRun: args.dry_run === true,
      });
    case 'share_write': {
      const content = asString(args.content);
      if (!content) throw new Error('share_write.content 必填');
      const projectId = asString(args.project_id);
      if (!projectId) throw new Error('share_write.project_id 必填');
      const scope = (args.scope === 'decision' || args.scope === 'preference' ? args.scope : 'fact') as ShareWriteScope;
      return writeShare(d, {
        content,
        project_id: projectId,
        scope,
        action: args.action === 'propose' ? 'propose' : 'apply',
        ...(args.resolve === 'overwrite' || args.resolve === 'keep_local' ? { resolve: args.resolve } : {}),
      });
    }
    case 'share_import': {
      if (!o.account.is_admin) {
        return {
          ok: false,
          error: { code: 'E_SHARE_SCOPE_DENIED', message: 'share_import 仅管理员可用' },
        };
      }
      const bundle = asString(args.bundle);
      if (!bundle) throw new Error('share_import.bundle 必填（迁移包绝对路径）');
      return importShare(d, {
        bundle,
        dryRun: args.dry_run !== false,
        ...(args.resolve === 'overwrite' || args.resolve === 'keep_local' ? { resolve: args.resolve } : {}),
      });
    }
    default:
      throw new Error(`未知共享工具：${name}`);
  }
}
