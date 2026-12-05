// 职责：L0 信封读取/解密前的账本归属校验。渲染层自报的 project/owner 一律不作为授权依据。
import { MemAgentError } from '../core/memagent/errors.ts';
import type { Memory, StorageBackend } from '../core/memagent/types.ts';
import { memoryVisibleToSession, type SessionTenant } from '../shared/memoryOwnership.ts';

interface DecryptVault {
  decrypt(req: {
    l0_session_id: string;
    project_id: string;
    mem_id: string;
    envelope: string;
    owner_user_id?: string;
  }): Promise<string>;
}

/** 对已从账本取出的真实记忆执行可见性校验，并生成可信的 vault.decrypt 参数。 */
export function authoritativeL0DecryptRequest(
  mem: Memory,
  ctx: SessionTenant,
  input: { l0_session_id: string; envelope: string },
) {
  if (!memoryVisibleToSession(mem, ctx)) {
    throw new MemAgentError('E_AUTH_L0', '无权解密该记忆：租户/用户归属不匹配');
  }
  return {
    l0_session_id: input.l0_session_id,
    mem_id: mem.mem_id,
    project_id: mem.project_id,
    ...(typeof mem.user_id === 'string' && mem.user_id ? { owner_user_id: mem.user_id } : {}),
    envelope: input.envelope,
  };
}

/** 按 mem_id 重读真实账本；不存在或不可见均不解密。 */
export async function decryptLedgerEnvelope(opts: {
  storage: Pick<StorageBackend, 'getMemory'>;
  vault: DecryptVault;
  ctx: SessionTenant;
  l0_session_id: string;
  mem_id: string;
  envelope: string;
}): Promise<string> {
  const mem = await opts.storage.getMemory(opts.mem_id);
  if (!mem) throw new MemAgentError('E_L0_MISSING_BLOB', '账本中不存在该记忆，拒绝解密');
  const req = authoritativeL0DecryptRequest(mem, opts.ctx, {
    l0_session_id: opts.l0_session_id, envelope: opts.envelope,
  });
  return opts.vault.decrypt(req);
}

/** 密文枚举同样按真实账本过滤，不能仅凭 mem_id 探测其他账户的信封。 */
export async function visibleL0Envelopes(opts: {
  storage: Pick<StorageBackend, 'getMemory'>;
  found: ReadonlyMap<string, string>;
  ctx: SessionTenant;
}): Promise<Map<string, string>> {
  const visible = new Map<string, string>();
  for (const [memId, envelope] of opts.found) {
    try {
      const mem = await opts.storage.getMemory(memId);
      if (mem && memoryVisibleToSession(mem, opts.ctx)) visible.set(memId, envelope);
    } catch {
      // 单条账本读取失败按不可见处理，不把异常行的信封带出主进程。
    }
  }
  return visible;
}
