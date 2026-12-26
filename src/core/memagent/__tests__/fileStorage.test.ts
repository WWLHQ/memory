// FileStorage 验收（§5.3）：零依赖纯文件实现，与 SqliteStorage 同接口 + 同契约。
// 覆盖 6 方法 + 原子写 + 损坏降级 + close 幂等 + size + 写盘失败不静默丢批（批次25 P0-6）。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { FileStorage, StorageCorruptError, StorageLockedError } from '../fileStorage.ts';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { InMemoryL0BlobStore } from '../l0Store.ts';
import type { Memory, AuditRecord } from '../types.ts';

const ENV_FOR_STORAGE_TEST = '{"v":2,"alg":"AES-256-GCM","iv":"aGl2","tag":"aHRhZw","ct":"Y3Qx"}';

function mem(id: string, over: Partial<Memory> = {}): Memory {
  return {
    mem_id: id, project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'lesson', layer: 'L1', content: `content-${id}`, decay_class: 'hot',
    pinned: false, locked: false, ...over,
  } as unknown as Memory;
}
function audit(action: AuditRecord['action'], over: Partial<AuditRecord> = {}): AuditRecord {
  return { request_id: `req_${Math.random()}`, action, ts: Date.now(), detail: {}, ...over } as AuditRecord;
}

describe('FileStorage（桌面 P0 主源 · 零依赖纯文件）', () => {
  let dir: string;
  let db: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filestorage-'));
    db = join(dir, 'memories.db.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('BUG-06：只读镜像 + 全行损坏的审计账本 → 构造不抛（降级为空账本，记忆库仍可读）', async () => {
    // 写一份记忆库让 FileStorage 有内容可读
    const seed = new FileStorage(db);
    await seed.putMemory(mem('m1', { content: '可读取的正文' }));
    seed.close();
    // 审计账本全是不可解析的行；只读模式不改名隔离原件
    writeFileSync(join(dir, 'audit.jsonl'), 'not-json\n{broken}\n');
    let mirror: FileStorage | null = null;
    expect(() => { mirror = new FileStorage(db, { readonly: true }); }).not.toThrow();
    // 降级后审计是可用空账本：查询不抛、返回空
    expect(await mirror!.queryAudit({})).toEqual([]);
    mirror!.close();
  });

  it('空库 → listMemories/queryAudit 空', async () => {
    const s = new FileStorage(db);
    expect(await s.listMemories({})).toEqual([]);
    expect(await s.queryAudit({})).toEqual([]);
  });

  it('批次49 P1-13：开启增量日志后单条写入只追加，镜像可重放，close 压缩为完整快照', async () => {
    const s = new FileStorage(db, { journal: true });
    await s.putMemory(mem('m1'));
    await s.putMemory(mem('m2'));
    await s.deleteMemory('m2');
    await s.createProject({ project_id: 'P-user', kind: 'user', owner_user_id: 'u1', created_by: 'u1' });
    // 未 close：基准快照尚未生成，只读镜像仍能通过日志看到最新状态
    const mirror = new FileStorage(db, { readonly: true, reloadOnMtime: true, journal: true });
    expect((await mirror.listMemories({})).map((m) => m.mem_id)).toEqual(['m1']);
    expect((await mirror.getProject('P-user'))?.owner_user_id).toBe('u1');
    s.close();
    const doc = JSON.parse(readFileSync(db, 'utf8')) as { memories: Record<string, unknown>; projects: Record<string, unknown> };
    expect(Object.keys(doc.memories)).toEqual(['m1']);
    expect(doc.projects['P-user']).toBeTruthy();
    expect(readFileSync(`${db}.journal.jsonl`, 'utf8')).toBe('');
  });

  it('只读重放 journal：末尾半行只忽略，绝不截断或改写原字节', async () => {
    const journal = `${JSON.stringify({ t: 'put', row: mem('m1') })}\n{"t":"put","row":`;
    writeFileSync(`${db}.journal.jsonl`, journal, 'utf8');

    const mirror = new FileStorage(db, { readonly: true, journal: true });
    expect((await mirror.getMemory('m1'))?.content).toBe('content-m1');
    expect(readFileSync(`${db}.journal.jsonl`, 'utf8')).toBe(journal);
    mirror.close();
    expect(readFileSync(`${db}.journal.jsonl`, 'utf8')).toBe(journal);
  });

  it('只读 journal 的完整坏行：只报错，不复制备份、不写通知，原字节保留', () => {
    const journal = '{broken-complete-line}\n';
    writeFileSync(`${db}.journal.jsonl`, journal, 'utf8');
    const beforeNames = readdirSync(dir).sort();
    let caught: unknown;
    try {
      new FileStorage(db, { readonly: true, journal: true });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StorageCorruptError);
    expect((caught as StorageCorruptError).backupPath).toBeNull();
    expect(readFileSync(`${db}.journal.jsonl`, 'utf8')).toBe(journal);
    expect(existsSync(`${db}.corrupt-notice.json`)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(beforeNames);
  });

  it('P2-11：mem_id 为原型键时拒绝写入/删除，历史文件里的原型键不载入', async () => {
    const s = new FileStorage(db);
    await expect(s.putMemory(mem('__proto__'))).rejects.toThrow(/mem_id 形状非法/);
    await expect(s.putMemory(mem('constructor'))).rejects.toThrow(/mem_id 形状非法/);
    await expect(s.deleteMemory('__proto__')).rejects.toThrow(/mem_id 形状非法/);
    expect(await s.getMemory('__proto__')).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    s.close();

    writeFileSync(db, JSON.stringify({
      memories: {
        '__proto__': { mem_id: '__proto__', content: 'evil' },
        'constructor': { mem_id: 'constructor', content: 'evil' },
        mem_ok: mem('mem_ok'),
      },
      audit: [],
      projects: {},
    }), 'utf8');
    const reopened = new FileStorage(db);
    expect((await reopened.listMemories({})).map((m) => m.mem_id)).toEqual(['mem_ok']);
    expect(await reopened.getMemory('__proto__')).toBeNull();
    expect(({} as Record<string, unknown>).content).toBeUndefined();
  });

  it('putMemory + getMemory 往返（含完整对象保真）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1', { decay_class: 'warm' }));
    const got = await s.getMemory('m1');
    expect(got?.content).toBe('content-m1');
    expect(got?.decay_class).toBe('warm');
    expect(await s.getMemory('nope')).toBeNull();
  });

  it('listMemories 按 filter 下推（project/layer/decay）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1', { layer: 'L1', decay_class: 'hot' }));
    await s.putMemory(mem('m2', { layer: 'L2', decay_class: 'cold' }));
    expect((await s.listMemories({ layer: 'L1' })).map((m) => m.mem_id)).toEqual(['m1']);
    expect((await s.listMemories({ decay_class: 'cold' })).map((m) => m.mem_id)).toEqual(['m2']);
    expect((await s.listMemories({ project_id: 'pX' })).length).toBe(0);
  });

  it('putMemory upsert（同 mem_id 覆盖）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1', { content: 'v1' }));
    await s.putMemory(mem('m1', { content: 'v2' }));
    expect((await s.listMemories({})).length).toBe(1);
    expect((await s.getMemory('m1'))?.content).toBe('v2');
  });

  it('deleteMemory 移除 + 幂等（删不存在不抛）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1'));
    await s.deleteMemory('m1');
    expect(await s.getMemory('m1')).toBeNull();
    await s.deleteMemory('nope'); // 不抛
  });

  it('appendAudit + queryAudit（request_id/action/since 过滤）', async () => {
    const s = new FileStorage(db);
    const base = 1_000_000;
    await s.appendAudit(audit('write', { request_id: 'r1', ts: base }));
    await s.appendAudit(audit('recall', { request_id: 'r2', ts: base + 500 }));
    await s.appendAudit(audit('write', { request_id: 'r3', ts: base + 900 }));
    expect((await s.queryAudit({})).length).toBe(3);
    expect((await s.queryAudit({ action: 'write' })).length).toBe(2);
    expect((await s.queryAudit({ since: base + 600 })).map((a) => a.request_id)).toEqual(['r3']);
    expect((await s.queryAudit({ request_id: 'r2' })).length).toBe(1);
  });

  it('close 后仍可安全调用（幂等），重复 close 不抛', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1'));
    s.close();
    s.close();
    expect(s.size).toBe(1);
    await expect(s.putMemory(mem('m2'))).rejects.toBeInstanceOf(StorageLockedError);
    await expect(s.deleteMemory('m1')).rejects.toBeInstanceOf(StorageLockedError);
    expect(() => s.beginBatch()).toThrow(StorageLockedError);
    expect(() => s.commitBatch()).toThrow(StorageLockedError);
    expect(() => s.close()).not.toThrow();
  });

  it('等待 L0 期间 close：恢复后的晚到 put 不得再写账本', async () => {
    let releaseGet: (value: null) => void = () => { throw new Error('gate not ready'); };
    const gate = new Promise<null>((resolve) => { releaseGet = resolve; });
    const l0 = new InMemoryL0BlobStore();
    const originalGet = l0.get.bind(l0);
    l0.get = async (id) => (id === 'm1' ? gate : originalGet(id));
    const s = new FileStorage(db, { l0 });
    const pending = s.putMemory(mem('m1')); // 进入 L0.get 后挂起
    s.close();
    releaseGet(null);
    await expect(pending).rejects.toBeInstanceOf(StorageLockedError);
    expect(s.size).toBe(0);
    expect(existsSync(db)).toBe(false);
  });

  it('size 与 listMemories 一致（测试辅助契约）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1'));
    await s.putMemory(mem('m2'));
    expect(s.size).toBe(2);
    expect((await s.listMemories({})).length).toBe(2);
  });

  it('持久化：新实例重读同 dbPath 恢复（跨进程落盘）', async () => {
    const s1 = new FileStorage(db);
    await s1.putMemory(mem('m1', { content: 'keep' }));
    await s1.appendAudit(audit('write', { request_id: 'r1' }));
    s1.close();
    const s2 = new FileStorage(db);
    expect((await s2.getMemory('m1'))?.content).toBe('keep');
    expect((await s2.queryAudit({})).length).toBe(1);
  });

  it('损坏/非 JSON 文件 → 备份 .corrupt + 显式报错（不静默清空，D3）', async () => {
    writeFileSync(db, '{not-json', 'utf8');
    let err: unknown;
    try {
      new FileStorage(db);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(StorageCorruptError);
    expect((err as StorageCorruptError).code).toBe('E_STORAGE_CORRUPT');
    expect((err as StorageCorruptError).backupPath).toBe(`${db}.corrupt`);
    expect(existsSync(`${db}.corrupt`)).toBe(true);
    expect(readFileSync(`${db}.corrupt`, 'utf8')).toBe('{not-json'); // 原件内容原样保全
    expect(existsSync(db)).toBe(false);                          // 损坏文件已挪走，不再反复失败
    // 再次启动 = 空库（首次已显式告警）
    const s = new FileStorage(db);
    expect(await s.listMemories({})).toEqual([]);
    expect(s.size).toBe(0);
  });

  it('损坏隔离后二次启动：sidecar 通知可消费一次，说明备份位置（不静默空库）', () => {
    writeFileSync(db, '{broken', 'utf8');
    expect(() => new FileStorage(db)).toThrowError(StorageCorruptError);
    const noticeFile = `${db}.corrupt-notice.json`;
    expect(existsSync(noticeFile)).toBe(true);

    // 二次启动：库为空，但通知还在（端壳启动时可提示用户）
    const s = new FileStorage(db);
    expect(s.size).toBe(0);
    const notice = s.takeCorruptionNotice();
    expect(notice).toMatchObject({ db_path: db, backup_path: `${db}.corrupt` });
    expect(notice?.error).toMatch(/JSON|Unexpected/i);
    expect(existsSync(noticeFile)).toBe(false); // 消费即删，不重复打扰
    expect(s.takeCorruptionNotice()).toBeNull();
  });

  it('无损坏时 takeCorruptionNotice 返回 null（不产生噪音）', () => {
    const s = new FileStorage(db);
    expect(s.takeCorruptionNotice()).toBeNull();
  });

  it('结构非法（memories 非对象）→ 同样备份 + 报错', () => {
    writeFileSync(db, JSON.stringify({ memories: 'oops', audit: [] }), 'utf8');
    expect(() => new FileStorage(db)).toThrowError(StorageCorruptError);
    expect(existsSync(`${db}.corrupt`)).toBe(true);
  });

  it('只读实例遇到损坏主库：明确报错但不 rename、不写损坏通知或任何修复文件', () => {
    writeFileSync(db, '{broken-readonly', 'utf8');
    const beforeNames = readdirSync(dir).sort();
    let caught: unknown;
    try {
      new FileStorage(db, { readonly: true });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StorageCorruptError);
    expect((caught as StorageCorruptError).backupPath).toBeNull();
    expect(readFileSync(db, 'utf8')).toBe('{broken-readonly');
    expect(existsSync(`${db}.corrupt`)).toBe(false);
    expect(existsSync(`${db}.corrupt-notice.json`)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(beforeNames);
  });

  it('只读实例读取损坏通知时不删除 sidecar，可重复读取且不毁他方证据', () => {
    const notice = {
      db_path: db, backup_path: `${db}.corrupt`, error: 'broken', ts: new Date().toISOString(),
    };
    writeFileSync(`${db}.corrupt-notice.json`, JSON.stringify(notice), 'utf8');
    const ro = new FileStorage(db, { readonly: true });
    expect(ro.takeCorruptionNotice()).toMatchObject({ db_path: db });
    expect(existsSync(`${db}.corrupt-notice.json`)).toBe(true);
    expect(ro.takeCorruptionNotice()).toMatchObject({ db_path: db });
    ro.close();
  });

  it('已存在 .corrupt 备份 → 加序号，不覆盖历史', () => {
    writeFileSync(`${db}.corrupt`, 'older-backup', 'utf8');
    writeFileSync(db, '[]', 'utf8'); // 根为数组 → 非法结构
    expect(() => new FileStorage(db)).toThrowError(StorageCorruptError);
    expect(readFileSync(`${db}.corrupt`, 'utf8')).toBe('older-backup');
    expect(readFileSync(`${db}.corrupt.1`, 'utf8')).toBe('[]');
  });
});

// 批次25 P0-6：写盘失败必须显式可见，且不能静默丢批 / 留半态。
// 障碍注入不用 mock：把**账本目标路径本身**先挪开、原路径占成目录 → 原子写的最后一步
// `rename(tmp, db)` 稳定抛 EPERM（本机 Windows 实测；POSIX 上同形注入为 EISDIR/ENOTDIR）。
// 注：批次145 RISK-04 把原子写的临时名改成唯一后缀（`<db>.tmp-<pid>-<uuid>-<n>`）后，
// 原先「占住 `<db>.tmp`」的注入点**已经失效**（唯一后缀的 tmp 照写成功 → 这些用例曾经
// 静默变成「写盘成功」），故此处改为占住目标路径本身，与临时名策略解耦。
// 断言一律用 /E(PERM|ISDIR)/，不写死平台错误码。
// 批次41-A 之后审计走独立追加文件，它的障碍同样用目录占位（见 auditFile）。
describe('FileStorage · 写盘失败不静默丢批（批次25 P0-6）', () => {
  let dir: string;
  let db: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filestorage-iofail-'));
    db = join(dir, 'memories.db.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // 把 db 挪到 <db>.held，再用目录占住 db 本身 → rename 必失败。
  const block = (): void => {
    if (existsSync(db)) renameSync(db, `${db}.held`);
    mkdirSync(db);
  };
  const unblock = (): void => {
    rmSync(db, { recursive: true, force: true });
    if (existsSync(`${db}.held`)) renameSync(`${db}.held`, db);
  };
  // 批次148（BUG-17）：失败路径必须清掉自己的唯一后缀临时文件，否则数据目录里越攒越多。
  const tmpLeftovers = (): string[] =>
    readdirSync(dir).filter((f) => f.startsWith('memories.db.json.tmp-'));
  // 「账本文件真的落盘了吗」——block() 会用目录占住 db，所以不能直接 existsSync(db)。
  const ledgerWritten = (): boolean => {
    try {
      return statSync(db).isFile();
    } catch {
      return false;
    }
  };
  // 批次41-A：审计不再走「整库原子写」，所以它的写障碍必须打在审计文件本身：
  // 先把已写的账本临时挪开、原路径占成目录 → openSync(path,'a') 稳定抛 EISDIR；
  // 解除障碍时把账本原样放回（append-only —— 连测试都不许悄悄丢行）。
  const auditFile = () => join(dir, 'audit.jsonl');
  const auditHeld = () => join(dir, 'audit.jsonl.held');
  const blockAudit = (): void => {
    if (existsSync(auditFile())) renameSync(auditFile(), auditHeld());
    mkdirSync(auditFile());
  };
  const unblockAudit = (): void => {
    rmSync(auditFile(), { recursive: true, force: true });
    if (existsSync(auditHeld())) renameSync(auditHeld(), auditFile());
  };

  it('putMemory 写盘失败 → 抛出原始错误 + 内存回滚（磁盘/内存不分叉）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m0', { content: 'base' }));
    block();
    await expect(s.putMemory(mem('m1'))).rejects.toThrow(/E(PERM|ISDIR)/);
    expect(s.size).toBe(1);                                 // 失败的那条不进内存
    expect(await s.getMemory('m1')).toBeNull();
    // 批次148（BUG-17）：唯一后缀的临时文件必须被失败路径清掉，不留永久垃圾
    expect(tmpLeftovers()).toEqual([]);
    unblock();
    await s.putMemory(mem('m2'));
    const s2 = new FileStorage(db);
    expect((await s2.getMemory('m0'))?.content).toBe('base');
    expect((await s2.getMemory('m2'))?.content).toBe('content-m2');
    expect(await s2.getMemory('m1')).toBeNull();            // 不被下次成功写入「顺带」落盘
    expect(tmpLeftovers()).toEqual([]);                    // 成功路径同样不留 tmp
  });

  it('批次148（BUG-17）：原子写失败后 tmp 不残留——唯一后缀不会被下次写入覆盖，必须自清', () => {
    const target = join(dir, 'atomic-probe.json');
    writeFileSync(target, 'v1', 'utf8');
    renameSync(target, `${target}.held`);
    mkdirSync(target);                                      // 目标被目录占住 → rename 必失败
    expect(() => atomicWriteFileSync(target, 'v2')).toThrow(/E(PERM|ISDIR)/);
    expect(readdirSync(dir).filter((f) => f.startsWith('atomic-probe.json.tmp-')))
      .toEqual([]);                                         // 失败也不留 tmp
    expect(statSync(`${target}.held`).isFile()).toBe(true);  // 旧文件原封不动
    rmSync(target, { recursive: true, force: true });
    renameSync(`${target}.held`, target);
    expect(readFileSync(target, 'utf8')).toBe('v1');
  });

  it('putMemory 覆盖写失败 → 恢复旧对象（不丢既有内容）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1', { content: 'v1' }));
    block();
    await expect(s.putMemory(mem('m1', { content: 'v2' }))).rejects.toThrow(/E(PERM|ISDIR)/);
    expect((await s.getMemory('m1'))?.content).toBe('v1');
    unblock();
    expect((await new FileStorage(db).getMemory('m1'))?.content).toBe('v1');
  });

  it('appendAudit 写盘失败 → 抛原始错误 + 内存视图不留未落盘的账本行（批次41-A：审计落独立追加文件）', async () => {
    const s = new FileStorage(db, { auditPath: auditFile() });
    await s.appendAudit(audit('write', { request_id: 'r1' }));
    blockAudit();
    await expect(s.appendAudit(audit('recall', { request_id: 'r2' }))).rejects.toThrow(/E(PERM|ISDIR)/);
    expect((await s.queryAudit({})).map((a) => a.request_id)).toEqual(['r1']);
    unblockAudit();
    await s.appendAudit(audit('recall', { request_id: 'r3' }));
    expect((await new FileStorage(db, { auditPath: auditFile() }).queryAudit({}))
      .map((a) => a.request_id)).toEqual(['r1', 'r3']);
  });

  it('deleteMemory 写盘失败 → 撤销删除，且绝不先删 L0 唯一原文', async () => {
    const l0 = new InMemoryL0BlobStore();
    const s = new FileStorage(db, { l0 });
    await s.putMemory(mem('m1', { content_l0_enc: ENV_FOR_STORAGE_TEST }));
    const before = await l0.get('m1');
    expect(before).not.toBeNull();
    block();
    await expect(s.deleteMemory('m1')).rejects.toThrow(/E(PERM|ISDIR)/);
    expect(await s.getMemory('m1')).not.toBeNull();
    expect(s.size).toBe(1);
    expect(await l0.get('m1')).not.toBeNull();
    unblock();
  });

  it('RISK-13：putMemory 账本写盘失败 → 回滚新写 L0 密文并恢复旧密文（不留孤儿）', async () => {
    const l0 = new InMemoryL0BlobStore();
    const s = new FileStorage(db, { l0 });
    await s.putMemory(mem('m1', { content: 'old', content_l0_enc: ENV_FOR_STORAGE_TEST }));
    const oldBlob = await l0.get('m1');
    expect(oldBlob).not.toBeNull();
    const newEnv = '{"v":2,"alg":"AES-256-GCM","iv":"bmV3","tag":"bmV3","ct":"bmV3"}';
    block();
    await expect(s.putMemory(mem('m1', { content: 'new', content_l0_enc: newEnv }))).rejects.toThrow(/E(PERM|ISDIR)/);
    expect(await l0.get('m1')).toEqual(oldBlob); // 旧密文完整还原，新密文不残留
    unblock();
  });

  it('RISK-13：首次写入带密文的行失败 → L0 不残留孤儿密文', async () => {
    const l0 = new InMemoryL0BlobStore();
    const s = new FileStorage(db, { l0 });
    block();
    await expect(s.putMemory(mem('mx', { content: 'new', content_l0_enc: ENV_FOR_STORAGE_TEST }))).rejects.toThrow(/E(PERM|ISDIR)/);
    expect(await l0.get('mx')).toBeNull();
    unblock();
  });

  it('BUG-07（批次178 专项）：CAS 判定失败绝不改写 L0 密文（旧密文与正文原封不动）', async () => {
    const l0 = new InMemoryL0BlobStore();
    const s = new FileStorage(db, { l0 });
    await s.putMemory(mem('m1', { content: 'base', content_l0_enc: ENV_FOR_STORAGE_TEST }));
    const before = await l0.get('m1');
    expect(before).not.toBeNull();
    const stale = mem('m1', { content: 'stale-content', version: 99 });
    const nextEnv = '{"v":2,"alg":"AES-256-GCM","iv":"bmV3","tag":"bmV3","ct":"bmV3"}';
    const ok = await s.compareAndSwapMemory(stale, mem('m1', { content: 'new', version: 100, content_l0_enc: nextEnv }));
    expect(ok).toBe(false);
    expect(await l0.get('m1')).toEqual(before);
    expect((await s.getMemory('m1'))?.content).toBe('base');
  });

  it('BUG-07（批次178 专项）：CAS 在 L0 写入期间与并发写串行——后到 CAS 判定失败，不覆盖先到者的 L0 密文', async () => {
    const ENV_A = '{"v":2,"alg":"AES-256-GCM","iv":"aWl2","tag":"dGFn","ct":"Y3Rh"}';
    const ENV_B = '{"v":2,"alg":"AES-256-GCM","iv":"aWl2","tag":"dGFn","ct":"Y3Ri"}';
    class GatedL0 extends InMemoryL0BlobStore {
      blockEnv: string | null = null;
      entered: (() => void) | null = null;
      private releasePut: (() => void) | null = null;
      override async put(id: string, blob: { envelope: string; sealed_at: number }): Promise<void> {
        if (this.blockEnv && blob.envelope === this.blockEnv) {
          this.entered?.();
          await new Promise<void>((r) => { this.releasePut = r; });
        }
        await super.put(id, blob);
      }
      release(): void { this.releasePut?.(); this.releasePut = null; }
    }
    const l0 = new GatedL0();
    const s = new FileStorage(db, { l0 });
    await s.putMemory(mem('m1', { content: 'base', version: 1, content_l0_enc: ENV_FOR_STORAGE_TEST }));
    const expected = await s.getMemory('m1');
    expect(expected).not.toBeNull();
    const entered = new Promise<void>((r) => { l0.entered = r; });
    l0.blockEnv = ENV_A;
    const p1 = s.compareAndSwapMemory(expected!, { ...expected!, content: 'cas-A', version: 2, content_l0_enc: ENV_A });
    await entered;
    // 第一个 CAS 已通过判定并卡在 L0 写入：此时发起的第二个 CAS 必须排队，不能越过版本检查
    const p2 = s.compareAndSwapMemory(expected!, { ...expected!, content: 'cas-B', version: 2, content_l0_enc: ENV_B });
    l0.blockEnv = null;
    l0.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(false);
    expect((await s.getMemory('m1'))?.content).toBe('cas-A');
    expect((await l0.get('m1'))?.envelope).toBe(ENV_A);
  });

  it('账本删除已提交而 L0 删除失败：显式报错+审计，幂等重试可清理孤儿', async () => {
    class FlakyL0 extends InMemoryL0BlobStore {
      fail = false;
      deletes = 0;
      override async delete(id: string): Promise<void> {
        this.deletes += 1;
        if (this.fail) throw new Error('l0 disk full');
        await super.delete(id);
      }
    }
    const l0 = new FlakyL0();
    const s = new FileStorage(db, { l0, auditPath: auditFile() });
    await s.putMemory(mem('m1', { content_l0_enc: ENV_FOR_STORAGE_TEST }));
    l0.fail = true;
    await expect(s.deleteMemory('m1')).rejects.toThrow(/账本已提交.*l0 disk full/);
    expect(await s.getMemory('m1')).toBeNull();
    expect(await l0.get('m1')).not.toBeNull();
    const warnings = (await s.queryAudit({})).filter((a) => a.detail?.op === 'l0_orphan_warning');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.detail).toMatchObject({ mem_id: 'm1', code: 'E_L0_DELETE_AFTER_LEDGER' });

    l0.fail = false;
    await s.deleteMemory('m1'); // 行已不存在也必须重试上次孤儿清理
    expect(await l0.get('m1')).toBeNull();
    expect(l0.deletes).toBe(2);
  });

  it('批量清除旧 L0：账本提交失败保留密文，成功后才删除', async () => {
    const l0 = new InMemoryL0BlobStore();
    await l0.put('m1', { envelope: ENV_FOR_STORAGE_TEST, sealed_at: 1 });
    writeFileSync(db, JSON.stringify({ memories: { m1: mem('m1') }, projects: {}, audit: [] }), 'utf8');
    const s = new FileStorage(db, { l0 });
    s.beginBatch();
    await s.putMemory(mem('m1', { content: 'ledger-cleared' }));
    expect(await l0.get('m1')).not.toBeNull(); // commit 前不删
    block();
    expect(() => s.commitBatch()).toThrow(/E(PERM|ISDIR)/);
    expect(await l0.get('m1')).not.toBeNull(); // 账本失败仍是断链可恢复依据
    unblock();
    s.commitBatch();
    expect(await l0.get('m1')).toBeNull();
    expect((await s.getMemory('m1'))?.content).toBe('ledger-cleared');
  });

  it('commitBatch 写盘失败 → 批次保留：障碍解除后再次提交/close 才真正落盘', async () => {
    const s = new FileStorage(db);
    s.beginBatch();
    await s.putMemory(mem('m1'));
    block();
    expect(() => s.commitBatch()).toThrow(/E(PERM|ISDIR)/);
    expect(ledgerWritten()).toBe(false);                    // 没落盘就不声称落盘
    expect(() => s.commitBatch()).toThrow(/E(PERM|ISDIR)/);        // 批次仍在 → 会重试（旧实现静默 return）
    unblock();
    await s.putMemory(mem('m2'));                            // 仍在批量模式 → 只标脏
    s.commitBatch();
    const s2 = new FileStorage(db);
    expect((await s2.getMemory('m1'))?.content).toBe('content-m1'); // 首批未丢
    expect((await s2.getMemory('m2'))?.content).toBe('content-m2');
  });

  it('commitBatch 失败后 close() 仍重试落盘（退出前不把整批丢掉）', async () => {
    const s = new FileStorage(db);
    s.beginBatch();
    await s.putMemory(mem('m1'));
    s.commitBatch();                                        // 无脏 → 直接结束批量
    s.beginBatch();
    await s.putMemory(mem('m2'));
    block();
    expect(() => s.close()).toThrow(/E(PERM|ISDIR)/);              // 失败让调用方可见
    unblock();
    s.close();                                              // 障碍解除后重试
    const s2 = new FileStorage(db);
    expect((await s2.getMemory('m2'))?.content).toBe('content-m2');
  });

  it('beginBatch 不清除已有脏标记（重复 begin 不会吞掉待落盘的批次）', async () => {
    const s = new FileStorage(db);
    s.beginBatch();
    await s.putMemory(mem('m1'));
    s.beginBatch();                                         // 重复开启
    s.commitBatch();
    expect((await new FileStorage(db).getMemory('m1'))?.content).toBe('content-m1');
  });

  it('批量模式：写盘失败在 commitBatch 集中暴露 → 不半途落盘，障碍解除后整批落地', async () => {
    const s = new FileStorage(db);
    s.beginBatch();
    await s.putMemory(mem('m1'));
    await s.appendAudit(audit('write', { request_id: 'r1' }));
    block();
    expect(() => s.commitBatch()).toThrow(/E(PERM|ISDIR)/);
    expect(ledgerWritten()).toBe(false);                    // 失败不产出半态账本文件
    unblock();
    s.commitBatch();
    const s2 = new FileStorage(db);
    expect((await s2.getMemory('m1'))?.content).toBe('content-m1');
    expect((await s2.queryAudit({ request_id: 'r1' }))).toHaveLength(1);
  });
});

// 批次28-A：写锁 + 只读镜像。单文件账本只允许一个写者；第二实例自动降级只读，
// 防双写损坏；陈旧锁（持锁进程已死）自动回收；只读镜像可跟随 mtime 重载近实时反映写方。
describe('FileStorage · 写锁与只读镜像（批次28-A）', () => {
  let dir: string;
  let db: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filestorage-lock-'));
    db = join(dir, 'memories.db.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('持锁实例可写；同进程第二实例自动降级只读，写入抛 E_STORAGE_LOCKED', async () => {
    const writer = new FileStorage(db);
    await writer.putMemory(mem('m1', { content: 'writer-only' }));

    const mirror = new FileStorage(db);
    expect(mirror.readOnly).toBe(true);
    expect(mirror.lockedBy?.pid).toBe(process.pid);
    await expect(mirror.putMemory(mem('m2'))).rejects.toThrow(StorageLockedError);
    await expect(mirror.putMemory(mem('m2'))).rejects.toThrow(/其它进程/);
    // 只读镜像仍可读：读到写方已落盘的数据
    expect((await mirror.getMemory('m1'))?.content).toBe('writer-only');
    writer.close();
  });

  it('close 释放写锁后，新实例恢复可写（锁文件被清掉）', async () => {
    const writer = new FileStorage(db);
    expect(existsSync(`${db}.lock`)).toBe(true);
    writer.close();
    expect(existsSync(`${db}.lock`)).toBe(false);
    const next = new FileStorage(db);
    expect(next.readOnly).toBe(false);
    await next.putMemory(mem('m1'));
    next.close();
  });

  it('陈旧锁（持锁 pid 已死）→ 自动回收并取锁可写', async () => {
    const deadPid = 999_999_999; // 假定不存在（进程号上限远低于此）
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: deadPid, at: Date.now() }), 'utf8');
    const s = new FileStorage(db);
    expect(s.readOnly).toBe(false);
    expect(s.lockedBy).toBeNull();
    await s.putMemory(mem('m1'));
    s.close();
  });

  it('readonly 构造：不取锁、写拒绝（不带「其它进程」文案）、close 不落盘', async () => {
    const writer = new FileStorage(db);
    await writer.putMemory(mem('m1'));
    writer.close();

    const ro = new FileStorage(db, { readonly: true, reloadOnMtime: true });
    expect(ro.readOnly).toBe(true);
    expect(ro.lockedBy).toBeNull();
    expect(existsSync(`${db}.lock`)).toBe(false); // 只读绝不抢写锁
    await expect(ro.putMemory(mem('m2'))).rejects.toThrow(/只读模式/);
    ro.close();
  });

  it('reloadOnMtime：写方更新账本后，镜像读操作看到新数据（mtime 触发重载）', async () => {
    const writer = new FileStorage(db);
    await writer.putMemory(mem('m1', { content: 'v1' }));

    const mirror = new FileStorage(db, { readonly: true, reloadOnMtime: true });
    expect((await mirror.getMemory('m1'))?.content).toBe('v1');

    await writer.putMemory(mem('m2', { content: 'v2' }));
    expect((await mirror.getMemory('m2'))?.content).toBe('v2');
    expect((await mirror.listMemories({})).map((m) => m.mem_id)).toEqual(['m1', 'm2']);
    writer.close();
    mirror.close();
  });

  it('未开 reloadOnMtime 的只读实例：不跟随写方更新（保持构造时快照）', async () => {
    const writer = new FileStorage(db);
    await writer.putMemory(mem('m1'));
    const mirror = new FileStorage(db, { readonly: true });
    await writer.putMemory(mem('m2'));
    expect(await mirror.getMemory('m2')).toBeNull();
    writer.close();
    mirror.close();
  });
});

// 批次41-A：审计从记忆库文件搬进追加式 JSONL（audit.jsonl）。
// 这里验的是「搬家之后语义不变」：页面查到的还是全量真数据；以及新出现的三件事——
// 库里不再写审计、存量一次性迁走且幂等、只读镜像不改别人账本但仍读得到历史。
describe('FileStorage · 审计独立账本（批次41-A）', () => {
  let dir: string;
  let db: string;
  let auditFile: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'filestorage-audit-'));
    db = join(dir, 'memories.db.json');
    auditFile = join(dir, 'audit.jsonl');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('缺省 auditPath 跟着记忆库所在目录（两库分目录时审计跟可检索层走）', () => {
    const s = new FileStorage(db);
    expect(s.auditStats.path).toBe(join(dir, 'audit.jsonl'));
    s.close();
  });

  it('审计只落 audit.jsonl，记忆库文件里不再堆审计数组（写放大的根）', async () => {
    const s = new FileStorage(db);
    await s.putMemory(mem('m1'));
    await s.appendAudit(audit('write', { request_id: 'r1' }));
    await s.appendAudit(audit('recall', { request_id: 'r2' }));
    const docOnDisk = JSON.parse(readFileSync(db, 'utf8')) as { audit: unknown[] };
    expect(docOnDisk.audit).toEqual([]);
    expect(readFileSync(auditFile, 'utf8').trim().split('\n').length).toBe(2);
    expect((await s.queryAudit({})).length).toBe(2);
    expect(s.auditStats.bytes).toBe(readFileSync(auditFile, 'utf8').length);
    s.close();
  });

  it('存量迁移：老库里的历史审计整批搬进 audit.jsonl，库里那格清空且再启动不重复', async () => {
    const legacy = [audit('write', { request_id: 'old1', ts: 10 }), audit('recall', { request_id: 'old2', ts: 20 })];
    writeFileSync(db, JSON.stringify({ memories: {}, audit: legacy }), 'utf8');

    const s = new FileStorage(db);
    // 构造不搬（端壳必须先备份，备份是端壳的活）：搬之前历史审计照旧查得到、文件一个字节没动
    expect(s.auditStats.migrated_rows).toBe(0);
    expect(s.auditStats.legacy_rows_in_ledger).toBe(2);
    expect((await s.queryAudit({})).map((a) => a.request_id)).toEqual(['old1', 'old2']);
    expect(readFileSync(db, 'utf8')).toBe(JSON.stringify({ memories: {}, audit: legacy }));

    expect(s.migrateLegacyAudit()).toBe(2);
    expect(s.auditStats.migrated_rows).toBe(2);
    expect(s.auditStats.legacy_rows_in_ledger).toBe(0);
    expect((await s.queryAudit({})).map((a) => a.request_id)).toEqual(['old1', 'old2']);
    expect((JSON.parse(readFileSync(db, 'utf8')) as { audit: unknown[] }).audit).toEqual([]);
    expect(readFileSync(auditFile, 'utf8').trim().split('\n').length).toBe(2);
    expect(s.migrateLegacyAudit()).toBe(0);   // 幂等：库里已空，再调不会重复搬
    s.close();

    // 第二次启动：库里已空 → 不再迁移，也不产生重复行
    const s2 = new FileStorage(db);
    expect(s2.auditStats.migrated_rows).toBe(0);
    expect(s2.auditStats.legacy_rows_in_ledger).toBe(0);
    expect((await s2.queryAudit({})).map((a) => a.request_id)).toEqual(['old1', 'old2']);
    s2.close();
  });

  it('迁移中断（账本已有内容 + 库里仍有历史）→ 宁重复不缺失，并记一条可见审计', async () => {
    const legacy = [audit('write', { request_id: 'old1' }), audit('recall', { request_id: 'old2' })];
    writeFileSync(db, JSON.stringify({ memories: {}, audit: legacy }), 'utf8');
    writeFileSync(auditFile, `${JSON.stringify(audit('write', { request_id: 'old1' }))}\n`, 'utf8');

    const s = new FileStorage(db);
    s.migrateLegacyAudit();
    const ids = (await s.queryAudit({ request_id: 'old1' })).length;
    expect(ids).toBe(2);                       // 重复行原样留着，不猜哪条是真
    expect(s.auditStats.migrated_rows).toBe(2);
    expect((await s.queryAudit({ action: 'security_change' }))
      .map((a) => a.detail.op)).toContain('audit_log_migrate');
    s.close();
  });

  it('只读实例绝不迁移：库里历史审计照样查得到（等持锁的写方搬）', async () => {
    const legacy = [audit('write', { request_id: 'old1' })];
    writeFileSync(db, JSON.stringify({ memories: {}, audit: legacy }), 'utf8');
    const before = readFileSync(db, 'utf8');

    const ro = new FileStorage(db, { readonly: true });
    expect(ro.auditStats.migrated_rows).toBe(0);
    expect(ro.auditStats.legacy_rows_in_ledger).toBe(1);
    expect((await ro.queryAudit({})).map((a) => a.request_id)).toEqual(['old1']);
    expect(ro.migrateLegacyAudit()).toBe(0);        // 只读镜像被显式调用也不搬：那是写方的账本
    expect(readFileSync(db, 'utf8')).toBe(before);   // 一个字节都没动
    await expect(ro.appendAudit(audit('write'))).rejects.toThrow(/只读模式/);
    ro.close();
  });

  it('只读镜像的审计跟随写方追加（审计是账本，不该停在快照上）', async () => {
    const writer = new FileStorage(db);
    await writer.appendAudit(audit('write', { request_id: 'w1' }));
    const mirror = new FileStorage(db, { readonly: true });
    expect((await mirror.queryAudit({})).map((a) => a.request_id)).toEqual(['w1']);
    await writer.appendAudit(audit('recall', { request_id: 'w2' }));
    expect((await mirror.queryAudit({ request_id: 'w2' })).length).toBe(1);
    writer.close();
    mirror.close();
  });

  it('审计账本整档读不认 → 不掀掉记忆库：隔离原件、corruption 可见、记忆照常读写', async () => {
    writeFileSync(auditFile, '这不是审计\n还不是审计\n', 'utf8');
    const s = new FileStorage(db);
    expect(s.auditStats.corruption).not.toBeNull();
    expect(s.auditStats.corruption?.db_path).toBe(auditFile);
    expect(s.auditStats.corruption?.backup_path).toContain('.corrupt');
    expect(existsSync(`${auditFile}.corrupt`)).toBe(true);
    await s.putMemory(mem('m1'));
    expect((await s.getMemory('m1'))?.content).toBe('content-m1');
    expect((await s.queryAudit({})).length).toBe(0); // 原件已改名保留，本次按空账本继续（不假装历史还在）
    s.close();
  });

  it('批量模式：审计攒批与记忆同批提交，close 兜底不丢（顺序：L0→记忆库→审计）', async () => {
    const s = new FileStorage(db);
    s.beginBatch();
    await s.putMemory(mem('m1'));
    await s.appendAudit(audit('write', { request_id: 'b1' }));
    await s.appendAudit(audit('recall', { request_id: 'b2' }));
    expect(existsSync(auditFile)).toBe(false);       // 批量期间不逐条落盘
    s.commitBatch();
    expect(readFileSync(auditFile, 'utf8').trim().split('\n').length).toBe(2);
    expect((await s.queryAudit({})).map((a) => a.request_id)).toEqual(['b1', 'b2']);
    s.close();
  });

  it('轮转后 queryAudit 仍是全量真数据（归档行照样按 request_id 查到）', async () => {
    const s = new FileStorage(db, { auditMaxBytes: 1 });
    await s.appendAudit(audit('write', { request_id: 'arc1' }));
    await s.appendAudit(audit('recall', { request_id: 'arc2' }));
    const stats = s.auditStats;
    expect(stats.archive_files).toBe(2);
    expect(stats.rows).toBe(2);
    expect(stats.archived_rows).toBe(2);
    expect((await s.queryAudit({ request_id: 'arc1' })).length).toBe(1);
    s.close();
    expect(existsSync(join(dir, 'audit-archive'))).toBe(true);
  });
});
