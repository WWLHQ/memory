// B 闸门 · 端到端效果验证：真起 home server → 真注册账号 → 真加密落盘 → 主进程持密请求 /api/login → 真 /api/me 复核。
// 不碰 Electron safeStorage（那是现成实现，Notion/飞书已验证），用可逆假 cipher 替代密钥环，
// 验证的是「存储 → 解密 → 主进程登录 → 会话可用」整链真的通，而非 mock 掉登录。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TokenCipher } from '../../core/memagent/knowledge/notionAuth.ts';
import { hashPassword } from '../../auth/hash.ts';
import { registerAccount, resetAuthStore } from '../../auth/loginService.ts';
import { startHomeBackend, closeServer } from '../../../e2e/servers.ts';

const cipher: TokenCipher = {
  encrypt: (p) => ({ ciphertext: Buffer.from(p, 'utf8').toString('base64'), cipher: 'test/v1' }),
  decrypt: (c, _cipher) => Buffer.from(c, 'base64').toString('utf8'),
};

describe('快速登录端到端（真后端 + 真凭据库）', () => {
  let backend: Awaited<ReturnType<typeof startHomeBackend>> | undefined;
  let vaultRoot: string;

  beforeAll(async () => {
    resetAuthStore();
    registerAccount('13838528400', hashPassword('Passw0rd!'), { enterprise_id: 'ent', team_id: 't1', role: 'member' });
    registerAccount('13838528400a', hashPassword('Another#2026'), { enterprise_id: 'ent', team_id: 't1', role: 'member' });
    backend = await startHomeBackend({ dataFile: '/tmp/lv-e2e.json' });
    vaultRoot = mkdtempSync(join(tmpdir(), 'lv-e2e-vault-'));
  });

  afterAll(async () => {
    await closeServer(backend?.server);
  });

  it('真实保存加密凭据 → 主进程持密登录 → 回执 session 经 /api/me 复核有效', async () => {
    const b = backend!;
    const base = `http://127.0.0.1:${b.port}`;
    const requireSession = () => ({ ok: true as const, ctx: {
      user_id: 'admin', role: 'admin' as const, session_id: 'x', team_id: 't', enterprise_id: 'e', perspective: 'team' as const,
    } });
    const performLogin = async (account: string, password: string, form: string) => {
      const res = await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account, password, form }),
      });
      const body = await res.json().catch(() => ({})) as {
        context?: { user_id: string; role: 'admin' | 'member'; session_id: string; team_id: string; enterprise_id: string; perspective: 'personal' | 'team' | 'enterprise' };
        sessionId?: string; reason?: string; remaining?: number; lockedUntil?: number;
      };
      if (res.ok && body.context) return { ok: true as const, context: body.context, sessionId: body.sessionId ?? body.context.session_id };
      return { ok: false as const, reason: body.reason ?? `http_${res.status}`, remaining: body.remaining, lockedUntil: body.lockedUntil };
    };
    const deps = { dataRoot: vaultRoot, cipher, now: () => Date.now(), requireSession, performLogin };

    const saved = await invokeSafe('save', { account: '13838528400', label: '工作站-8400', password: 'Passw0rd!', autoLogin: false }, deps);
    expect(saved.ok).toBe(true);

    const switched = await invokeSafe('switch', { account: '13838528400', form: 'desktop' }, deps);
    expect(switched.ok).toBe(true);
    if (!switched.ok) return;
    const sid = (switched as { sessionId?: string }).sessionId ?? '';
    expect(sid).toBeTruthy();

    const me = await fetch(`${base}/api/me`, { headers: { 'x-session-id': sid } });
    expect(me.status).toBe(200);
    const meBody = await me.json() as { context: { user_id: string } };
    expect(meBody.context.user_id).toBe('13838528400');
    // 明文密码不出现在任何 IPC 回执里
    expect(JSON.stringify(switched)).not.toContain('Passw0rd!');
  });
});

// 包一层以保留类型：直接 import loginVaultInvoke 会让 performLogin 的 context 类型与 Home 严格类型冲突
async function invokeSafe(op: string, payload: unknown, deps: Parameters<typeof import('../loginVaultIpc.ts').loginVaultInvoke>[3]) {
  const { loginVaultInvoke } = await import('../loginVaultIpc.ts');
  return loginVaultInvoke(op, payload, 'valid-sid', deps as never);
}
