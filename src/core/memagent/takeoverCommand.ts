// 跨 Agent 接手口令 V1.1.1：系统生成接手串 + 正则解析 + fail-closed 校验。
// 判据（2026-12-15）：显式 project_id + session_id + 12 位指纹，缺一即拒；
// 解析层只做「定位唯一」的格式闸门，权限/定位一致性由 handoff_context 在运行时复核。
// 指纹取 SHA-256(project_id + '\n' + 排序后的 session_ids) 前 12 位 hex（48bit）。
// 【为何不用 pack_id】buildHandoffPack 每次调用都重新生成 pack_id（sessionHandoff.ts:738），
// B 端接手时重新打包必得新 pack_id → 指纹永远不符、合法接手全被拒收。
// 定位指纹只依赖口令自带的 project/session，A、B 两端可稳定复算，正是第③关要锁的东西。
// 它不是签名：防的是串错任务/复制粘贴错，不是防恶意伪造；权限仍靠令牌 scope + visibility。

import { createHash } from 'node:crypto';

export const TAKEOVER_FINGERPRINT_LEN = 12;
export const TAKEOVER_TRIGGER = '接手';

export type TakeoverParseCode =
  | 'ok'
  | 'empty'
  | 'not_takeover'
  | 'format'
  | 'missing_project'
  | 'missing_session'
  | 'missing_fingerprint'
  | 'bad_fingerprint'
  | 'missing_objective';

export interface TakeoverCommand {
  projectId: string;
  sessionId: string;
  fingerprint: string;
  objective: string;
}

export interface TakeoverParseResult {
  ok: boolean;
  code: TakeoverParseCode;
  message: string;
  command?: TakeoverCommand;
}

const TAKEOVER_RE = /^\s*接手\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*指纹\s*[:：]\s*([^/]*?)\s*\/\s*目标\s*[:：]\s*([\s\S]*?)\s*$/;
const FINGERPRINT_RE = /^[0-9a-fA-F]+$/;

const FAIL_MESSAGE: Record<Exclude<TakeoverParseCode, 'ok'>, string> = {
  empty: '接手串为空，请重新生成。',
  not_takeover: '这不是接手口令（须以「接手」开头）。',
  format: '接手串格式不符，应为：接手 <项目> / <会话> / 指纹:<12位> / 目标:<一句话>。',
  missing_project: '缺少项目 ID，已拒绝接手（不会默认取第一个项目）。',
  missing_session: '缺少会话 ID，已拒绝接手（不会用目标文字打分兜底）。',
  missing_fingerprint: '缺少指纹，已拒绝接手。',
  bad_fingerprint: '指纹不合法，须为 12 位十六进制；已拒绝接手。',
  missing_objective: '缺少接手目标，已拒绝接手。',
};

function fail(code: Exclude<TakeoverParseCode, 'ok'>): TakeoverParseResult {
  return { ok: false, code, message: FAIL_MESSAGE[code] };
}

/**
 * 由定位字段计算 12 位指纹：SHA-256(project_id + '\n' + 排序后的 session_ids) 前 12 hex。
 * 稳定可复算：A 端生成口令、B 端核对回包都用同一组 project/session，不用每次重生成的 pack_id。
 * 多会话按字典序排序，避免顺序差异导致误判。
 */
export function takeoverFingerprint(projectId: string, sessionIds: string[] | string): string {
  const proj = String(projectId ?? '').trim();
  const ids = (Array.isArray(sessionIds) ? sessionIds : [sessionIds])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .sort();
  if (!proj || ids.length === 0) {
    throw new Error('takeoverFingerprint 需要 projectId 与至少一个 sessionId');
  }
  return createHash('sha256')
    .update(`${proj}\n${ids.join(',')}`)
    .digest('hex')
    .slice(0, TAKEOVER_FINGERPRINT_LEN);
}

/** 生成接手串。用户只复制粘贴，不手填 ID/指纹。 */
export function buildTakeoverCommand(args: {
  projectId: string;
  sessionId: string;
  objective: string;
}): string {
  const projectId = String(args.projectId ?? '').trim();
  const sessionId = String(args.sessionId ?? '').trim();
  const objective = String(args.objective ?? '').trim();
  if (!projectId || !sessionId || !objective) {
    throw new Error('buildTakeoverCommand 需要 projectId / sessionId / objective');
  }
  const fingerprint = takeoverFingerprint(projectId, sessionId);
  return `${TAKEOVER_TRIGGER} ${projectId} / ${sessionId} / 指纹:${fingerprint} / 目标:${objective}`;
}

/**
 * 解析接手串。严格 fail-closed：任一必填字段缺失/非法即拒，不做打分兜底、不默认项目。
 * 目标可含斜杠（正则尾部整体吞入），但不可为空。
 */
export function parseTakeoverCommand(input: unknown): TakeoverParseResult {
  if (typeof input !== 'string' || !input.trim()) return fail('empty');
  const trimmed = input.trim();
  if (!trimmed.startsWith(TAKEOVER_TRIGGER)) return fail('not_takeover');
  const m = TAKEOVER_RE.exec(trimmed);
  if (!m) return fail('format');

  const projectId = (m[1] ?? '').trim();
  const sessionId = (m[2] ?? '').trim();
  const fingerprint = (m[3] ?? '').trim().toLowerCase();
  const objective = (m[4] ?? '').trim();

  if (!projectId) return fail('missing_project');
  if (!sessionId) return fail('missing_session');
  if (!fingerprint) return fail('missing_fingerprint');
  if (fingerprint.length !== TAKEOVER_FINGERPRINT_LEN || !FINGERPRINT_RE.test(fingerprint)) {
    return fail('bad_fingerprint');
  }
  if (!objective) return fail('missing_objective');

  return {
    ok: true,
    code: 'ok',
    message: '接手串校验通过。',
    command: { projectId, sessionId, fingerprint, objective },
  };
}
