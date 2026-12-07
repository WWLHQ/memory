// 桌面端共享 IPC：单一通道 `share:invoke` + op 白名单（与 personal 同形态）。
// 权限：status/config_get 全员；config_set/export/import/rules_* /open_dir 仅管理员。
// 不信任渲染层自报身份：账户一律由主进程会话表解析。
import type { StorageBackend } from '../core/memagent/types.ts';
import type { SharePersonalSource, ShareSessionSource } from '../core/memagent/share/types.ts';
import type { ShareWriteInput } from '../core/memagent/share/index.ts';
import {
  exportShare,
  getShareStatus,
  importShare,
  writeShare,
  type ShareDeps,
} from '../core/memagent/share/index.ts';
import { loadShareConfig, saveShareConfig } from '../core/memagent/share/config.ts';
import { applyRuleBlock, buildRuleBlock, detectRuleDrift, planApply, undoRuleBlock } from '../core/memagent/share/rules.ts';
import { shareRoot } from '../core/memagent/share/store.ts';
import type { ShareConfig } from '../core/memagent/share/types.ts';

export interface ShareSessionCtx {
  user_id: string;
  role?: string;
  is_admin?: boolean;
  enterprise_id?: string;
  team_id?: string;
}

export interface ShareIpcDeps {
  root: string;
  storage: StorageBackend;
  getSessionContext: (sessionId: string | null | undefined) => ShareSessionCtx | null;
  write: (input: ShareWriteInput) => Promise<{ mem_id?: string }>;
  personal?: () => Promise<SharePersonalSource[]>;
  sessions?: () => Promise<ShareSessionSource[]>;
  openPath?: (path: string) => Promise<string>;
  log?: (action: string, detail: Record<string, unknown>) => void;
}

export interface ShareIpcResult {
  ok: boolean;
  data?: unknown;
  code?: string;
  error?: string;
}

const ADMIN_ONLY = new Set(['config_set', 'export', 'import', 'rules_preview', 'rules_apply', 'rules_undo', 'open_dir']);

function accountOf(ctx: ShareSessionCtx) {
  return {
    user_id: ctx.user_id,
    enterprise_id: ctx.enterprise_id,
    team_id: ctx.team_id,
    is_admin: ctx.is_admin === true || ctx.role === 'admin',
    scope_project_ids: [] as string[],
  };
}

function isAdmin(ctx: ShareSessionCtx): boolean {
  return ctx.is_admin === true || ctx.role === 'admin';
}

async function depsOf(d: ShareIpcDeps, ctx: ShareSessionCtx, cfg?: ShareConfig): Promise<ShareDeps> {
  const personal = d.personal ? await d.personal() : undefined;
  const sessions = d.sessions ? await d.sessions() : undefined;
  return {
    root: d.root,
    storage: d.storage,
    account: accountOf(ctx),
    ...(cfg ? { config: cfg } : {}),
    write: d.write,
    ...(personal ? { personal } : {}),
    ...(sessions ? { sessions } : {}),
    ...(cfg?.rules.targets ? { rulesTargets: cfg.rules.targets.map((t) => t.path) } : {}),
  };
}

/** 纯函数式入口，便于单测；不直接 import electron */
export async function runShareIpc(
  d: ShareIpcDeps,
  op: string,
  payload: Record<string, unknown>,
  sessionId: string | null | undefined,
): Promise<ShareIpcResult> {
  const ctx = d.getSessionContext(sessionId);
  if (!ctx) return { ok: false, code: 'E_SESSION_REQUIRED', error: '需要登录会话' };
  if (ADMIN_ONLY.has(op) && !isAdmin(ctx)) {
    return { ok: false, code: 'E_ADMIN_REQUIRED', error: '仅管理员可执行该操作' };
  }
  const cfg = loadShareConfig(d.root).config;

  try {
    switch (op) {
      case 'status':
        return { ok: true, data: await getShareStatus(await depsOf(d, ctx, cfg)) };
      case 'config_get':
        return { ok: true, data: loadShareConfig(d.root) };
      case 'config_set': {
        const next = payload.config as ShareConfig | undefined;
        if (!next) return { ok: false, code: 'E_SHARE_CONFIG', error: '缺少 config' };
        const saved = saveShareConfig(d.root, next);
        d.log?.('share:config-saved', { enabled: saved.enabled, auto_export: saved.auto_export });
        return { ok: true, data: saved };
      }
      case 'export': {
        const out = await exportShare(await depsOf(d, ctx, cfg), {
          mode: payload.mode === 'full' ? 'full' : 'incremental',
          dryRun: payload.dry_run === true,
        });
        d.log?.('share:export', { ok: out.ok, rev: out.rev, mode: out.mode, changed: out.changed.length });
        return { ok: out.ok, data: out, ...(out.error ? { code: out.error.code, error: out.error.message } : {}) };
      }
      case 'import': {
        const bundle = typeof payload.bundle === 'string' ? payload.bundle.trim() : '';
        if (!bundle) return { ok: false, code: 'E_SHARE_IMPORT', error: '缺少迁移包路径' };
        const out = await importShare(await depsOf(d, ctx, cfg), {
          bundle,
          dryRun: payload.dry_run !== false,
          resolve: payload.resolve === 'overwrite' ? 'overwrite' : 'keep_local',
        });
        return { ok: out.ok, data: out, ...(out.error ? { code: out.error.code, error: out.error.message } : {}) };
      }
      case 'write': {
        const content = typeof payload.content === 'string' ? payload.content : '';
        const projectId = typeof payload.project_id === 'string' ? payload.project_id : '';
        if (!content || !projectId) return { ok: false, code: 'E_SHARE_WRITE', error: 'content / project_id 必填' };
        const out = await writeShare(await depsOf(d, ctx, cfg), {
          content,
          project_id: projectId,
          scope: payload.scope === 'decision' || payload.scope === 'preference' ? payload.scope : 'fact',
          action: payload.action === 'propose' ? 'propose' : 'apply',
        });
        return { ok: out.ok, data: out, ...(out.error ? { code: out.error.code, error: out.error.message } : {}) };
      }
      case 'rules_preview': {
        const targets = cfg.rules.targets.map((t) => t.path);
        if (targets.length === 0) return { ok: false, code: 'E_SHARE_RULE_TARGET_FORBIDDEN', error: '未配置规则目标（只允许 AGENTS.md）' };
        const rev = (await getShareStatus(await depsOf(d, ctx, cfg))).rev ?? 0;
        const previews = targets.map((target) => {
          const block = buildRuleBlock({ rev, root: d.root });
          const plan = planApply(target, block);
          return { target, diff: plan.diff, chars: plan.next.length, drifted: detectRuleDrift(target), block };
        });
        return { ok: true, data: { rev, previews } };
      }
      case 'rules_apply': {
        const targets = cfg.rules.targets.map((t) => t.path);
        if (targets.length === 0) return { ok: false, code: 'E_SHARE_RULE_TARGET_FORBIDDEN', error: '未配置规则目标' };
        const rev = (await getShareStatus(await depsOf(d, ctx, cfg))).rev ?? 0;
        const results = targets.map((target) => {
          const block = buildRuleBlock({ rev, root: d.root });
          return { target, result: applyRuleBlock(d.root, target, block, { force: payload.force === true }) };
        });
        d.log?.('share:bootstrap', { rev, targets, applied: results.filter((r) => r.result.ok && r.result.applied).length });
        return { ok: results.every((r) => r.result.ok), data: results };
      }
      case 'rules_undo': {
        const targets = cfg.rules.targets.map((t) => t.path);
        const results = targets.map((target) => ({ target, result: undoRuleBlock(target, {}) }));
        return { ok: results.every((r) => r.result.ok), data: results };
      }
      case 'open_dir': {
        if (!d.openPath) return { ok: false, code: 'E_NOT_IMPLEMENTED', error: '当前环境不能打开目录' };
        const err = await d.openPath(shareRoot(d.root));
        return err ? { ok: false, code: 'E_OPEN_DIR', error: err } : { ok: true };
      }
      default:
        return { ok: false, code: 'E_NOT_IMPLEMENTED', error: `未知共享操作：${op}` };
    }
  } catch (e) {
    return { ok: false, code: 'E_SHARE', error: String((e as Error)?.message ?? e) };
  }
}
