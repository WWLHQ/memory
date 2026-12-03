import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createL0KeyringStore } from '../l0KeyringStore.ts';

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'l0-keyring-'));
}

describe('L0 密钥环落盘 fail-closed（§4.4.8）', () => {
  it('文件不存在才返回 null（首次启动）', async () => {
    const dir = await tempDir();
    try {
      const store = createL0KeyringStore(join(dir, 'l0-keyring.json'));
      await expect(store.read()).resolves.toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('损坏 JSON → 抛 E_L0_KEYRING_CORRUPT、原件不动、留下 .corrupt-* 备份', async () => {
    const dir = await tempDir();
    try {
      const file = join(dir, 'l0-keyring.json');
      const broken = '{"v":2,"grants":[';
      await writeFile(file, broken, 'utf8');
      const store = createL0KeyringStore(file);
      await expect(store.read()).rejects.toMatchObject({ code: 'E_L0_KEYRING_CORRUPT' });
      await expect(readFile(file, 'utf8')).resolves.toBe(broken);
      const names = await readdir(dir);
      const backup = names.find((n) => n.startsWith('l0-keyring.json.corrupt-'));
      expect(backup).toBeTruthy();
      await expect(readFile(join(dir, backup as string), 'utf8')).resolves.toBe(broken);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('根节点不是对象 → 同样 fail-closed', async () => {
    const dir = await tempDir();
    try {
      const file = join(dir, 'l0-keyring.json');
      await writeFile(file, '[]', 'utf8');
      await expect(createL0KeyringStore(file).read()).rejects.toMatchObject({ code: 'E_L0_KEYRING_CORRUPT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
