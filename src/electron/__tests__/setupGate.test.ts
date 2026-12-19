// P2-03 源码契约（2026-12-18）：setupReselectDirs 必须带 wizardOpen() 门禁。
// 该 handler 注册在 Electron 主进程内（依赖 dialog/app），无法直接在 vitest 调起，
// 故按项目既有 webchatWindow.test 口径，用源码断言钉住门禁不可被移除。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = () => readFileSync(join(process.cwd(), 'src/electron/main.ts'), 'utf8');

describe('P2-03：setupReselectDirs 首启门禁（2026-12-18）', () => {
  it('重选两库位置的 handler 入口必须过 wizardOpen() 门禁', () => {
    const s = src();
    const start = s.indexOf('handleIpc(IPC.setupReselectDirs');
    expect(start).toBeGreaterThan(-1);
    const block = s.slice(start, start + 700);
    // 门禁必须在 handler 入口早期出现（选择目录对话框之前）
    expect(block).toMatch(/if\s*\(\s*!wizardOpen\(\)\s*\)/);
    expect(block).toMatch(/setup:dirs-reselect-denied/);
  });

  it('门禁位于 showOpenDialog / 写指针之前（不是事后校验）', () => {
    const s = src();
    const start = s.indexOf('handleIpc(IPC.setupReselectDirs');
    const block = s.slice(start, start + 900);
    const gateAt = block.indexOf('!wizardOpen()');
    const writeAt = block.indexOf('writeDataRootPointer');
    expect(gateAt).toBeGreaterThan(-1);
    // 若本 handler 块内出现写指针，则门禁必须在它之前
    if (writeAt > -1) expect(gateAt).toBeLessThan(writeAt);
  });
});

describe('P3-04：知识库 deps.openExternal 走统一闸门（2026-12-18）', () => {
  it('kbInvoke 的 openExternal 必须走 openExternalGuarded，不得裸 shell.openExternal', () => {
    const s = src();
    const start = s.indexOf('handleIpc(IPC.kbInvoke');
    expect(start).toBeGreaterThan(-1);
    const block = s.slice(start, start + 1600);
    expect(block).toMatch(/openExternal:\s*async\s*\(url:\s*string\)\s*=>\s*\{[\s\S]{0,300}openExternalGuarded\(url/);
    // 该块内 openExternal 实现不得再出现裸 shell.openExternal
    const impl = block.slice(block.indexOf('openExternal:'), block.indexOf('openExternal:') + 400);
    expect(impl).not.toMatch(/shell\.openExternal/);
  });
});
