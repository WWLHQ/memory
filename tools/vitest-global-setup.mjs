// 测试收尾统一清扫：单测会在系统临时目录建 `mam-*` 工作目录，部分用例只建不删，
// 每次 verify:fast 都会累积一批。Vitest 5 的 globalSetup 约定：setup 返回的函数即 teardown。
// 任何删除失败都忽略（Windows 句柄占用等），不阻断测试结果。
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup() {
  return function teardown() {
    const root = tmpdir();
    let names = [];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith('mam-')) continue;
      try {
        rmSync(join(root, name), { recursive: true, force: true });
        removed++;
      } catch {
        /* 句柄占用：留给下次／人工清理 */
      }
    }
    if (removed > 0) console.log(`[vitest] cleaned ${removed} mam-* temp dir(s) from ${root}`);
  };
}
