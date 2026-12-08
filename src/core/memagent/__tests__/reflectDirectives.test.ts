// S5-H14（2026-12-08）：项目级反思指令 —— 当前版、版本历史、清空语义与审计脱敏。
import { describe, expect, it } from 'vitest';
import { listDirectiveHistory, loadDirective, saveDirective } from '../reflectDirectives.ts';
import { isInternalPrefRow } from '../paramsSnapshot.ts';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';

function input(text: string, now: number) {
  return { project_id: 'P1', text, request_id: `req_${now}`, updated_by: 'u1', now };
}

describe('S5-H14 项目指令', () => {
  it('首存之后可读回；再存旧版进历史、版本递增；清空后当前版为 null 但历史保留', async () => {
    const storage = new InMemoryStorage();

    const v1 = await saveDirective(storage, input('回答先给结论，再给依据。', 1000));
    expect(v1).toMatchObject({ version: 1, cleared: false });
    expect(await loadDirective(storage, 'P1')).toMatchObject({ text: '回答先给结论，再给依据。', version: 1 });

    const v2 = await saveDirective(storage, input('回答先给结论；不要建议周末加班。', 2000));
    expect(v2).toMatchObject({ version: 2 });
    expect(await loadDirective(storage, 'P1')).toMatchObject({ version: 2 });
    const history2 = await listDirectiveHistory(storage, 'P1');
    expect(history2.map((h) => h.version)).toEqual([1]);
    expect(history2[0].text).toBe('回答先给结论，再给依据。');

    const cleared = await saveDirective(storage, input('', 3000));
    expect(cleared).toMatchObject({ cleared: true, version: 3 });
    expect(await loadDirective(storage, 'P1')).toBeNull();
    const history3 = await listDirectiveHistory(storage, 'P1');
    expect(history3.map((h) => h.version).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('同文重复保存不制造重复历史，只推进版本', async () => {
    const storage = new InMemoryStorage();
    await saveDirective(storage, input('同样的话', 1000));
    await saveDirective(storage, input('同样的话', 2000));
    expect(await listDirectiveHistory(storage, 'P1')).toEqual([]);
    expect(await loadDirective(storage, 'P1')).toMatchObject({ text: '同样的话', version: 2 });
  });

  it('审计只落长度/哈希/预览，不复制全文；超长与空项目拒绝', async () => {
    const storage = new InMemoryStorage();
    const long = '禁'.repeat(500);
    await saveDirective(storage, input(long, 1000));
    const audit = (await storage.queryAudit({ action: 'param_save' }))[0];
    expect(audit?.detail).toMatchObject({ kind: 'reflect_directive', target_project: 'P1', text_len: 500 });
    expect(String(audit?.detail.preview).length).toBeLessThanOrEqual(120);
    expect(JSON.stringify(audit?.detail)).not.toContain(long);

    await expect(saveDirective(storage, input('x'.repeat(2001), 2000))).rejects.toThrow(/指令过长/);
    await expect(saveDirective(storage, { ...input('x', 3000), project_id: '  ' })).rejects.toThrow(/project_id/);
  });

  it('内部配置行过滤覆盖指令行（不会出现在记忆列表里）', async () => {
    const storage = new InMemoryStorage();
    await saveDirective(storage, input('约束', 1000));
    const rows = await storage.listMemories({ project_id: 'P_SYSTEM' });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(isInternalPrefRow(row as Memory)).toBe(true);
  });
});
