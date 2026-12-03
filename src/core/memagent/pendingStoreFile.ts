// 文件落盘实现（node-only）：pending 队列持久化到 <dir>/pending-<id>.json。
// 仅桌面主进程 / MCP server 引用，绝不进入浏览器构建图（避免 node:fs 被 web 打包）。
//
// 安全约束（P0-2）：文件里**只允许密文**。没有注入 PendingCodec 时构造即抛错，
// 绝不提供“默认明文”回退；旧版本遗留的明文 pending 文件仍可读取（迁移兼容），
// 但下一次写入一律是密文。
import { mkdir, writeFile, readdir, readFile, unlink, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { MemAgentError } from './errors.ts';
import type { PendingCodec, PendingStore, PendingStoreIssue, PendingWrite } from './pendingWrites.ts';

const SEALED_SCHEMA = 'memagent.pending.v1';

/**
 * 落盘 pending 队列。
 * 进程重启后仍在（L0 写密钥同时也被清空，条目保持 pending 直到下次解锁再重放）。
 */
export class FilePendingStore implements PendingStore {
  /** P2-19：损坏/无法解密的条目不再无声跳过——隔离到 sidecar 并留下可查询的 issue。 */
  private lastIssues: PendingStoreIssue[] = [];

  constructor(
    private readonly dir: string,
    private readonly codec: PendingCodec,
  ) {
    if (!codec || typeof codec.seal !== 'function' || typeof codec.open !== 'function') {
      throw new MemAgentError('E_PENDING_NO_CODEC', 'FilePendingStore 必须注入加密器：拒绝把 L0 原文明文落盘');
    }
  }

  private pathOf(id: string): string {
    return join(this.dir, `pending-${id}.json`);
  }

  async enqueue(item: PendingWrite): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const payload = await this.codec.seal(JSON.stringify(item));
    // 外层仍是合法 JSON（文件名/扫描逻辑不变），内容只有密文与 schema 标记。
    await writeFile(this.pathOf(item.id), `${JSON.stringify({ schema: SEALED_SCHEMA, payload })}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async list(): Promise<PendingWrite[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const items: PendingWrite[] = [];
    const issues: PendingStoreIssue[] = [];
    for (const name of names) {
      if (!name.startsWith('pending-') || !name.endsWith('.json')) continue;
      try {
        const raw = await readFile(join(this.dir, name), 'utf8');
        const obj = JSON.parse(raw) as { schema?: unknown; payload?: unknown } & Partial<PendingWrite>;
        let item: PendingWrite;
        if (obj.schema === SEALED_SCHEMA) {
          if (typeof obj.payload !== 'string') throw new Error('封印条目缺 payload');
          item = JSON.parse(await this.codec.open(obj.payload)) as PendingWrite;
        } else if (obj && obj.status === 'pending') {
          // 旧版本迁移：只读兼容，成功重放后由 remove() 删除；绝不再写回明文。
          item = obj as PendingWrite;
        } else {
          continue;
        }
        if (item && item.status === 'pending') items.push(item);
      } catch (e) {
        // 损坏 / 半写 / 解密失败：不阻断其它条目，但必须留痕。
        // 改名隔离（原件字节不动）→ issues() 可查；下次 list 不再重复报同一条。
        const src = join(this.dir, name);
        const dst = `${src}.corrupt-${Date.now()}`;
        try {
          await rename(src, dst);
          issues.push({ file: name, action: 'quarantine', error: String((e as Error)?.message ?? e) });
        } catch (renameErr) {
          issues.push({ file: name, action: 'unreadable', error: `${String((e as Error)?.message ?? e)}；隔离失败：${String((renameErr as Error)?.message ?? renameErr)}` });
        }
      }
    }
    this.lastIssues = issues;
    if (issues.length > 0) {
      console.warn('[pending] 发现损坏的待重放条目，已隔离/保留原件', issues);
    }
    items.sort((a, b) => a.created_at - b.created_at);
    return items;
  }

  async remove(id: string): Promise<void> {
    try {
      await unlink(this.pathOf(id));
    } catch {
      // 已删除：幂等
    }
  }

  async count(): Promise<number> {
    return (await this.list()).length;
  }

  issues(): PendingStoreIssue[] {
    return [...this.lastIssues];
  }
}
