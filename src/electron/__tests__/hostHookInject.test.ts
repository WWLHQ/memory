// 宿主钩子自动注入框架单测（2026-11-23 · 原子任务 24a）
// 三闸门：A 影响面（召回钩子单钩子逻辑不受影响）/ B 效果（幂等 upsert、多事件、路径修正、停用、探测、回读）/ C 变异。
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  HOST_HOOK_REGISTRY, extractTagPath, installedHookTags, mergeAllHostHooks,
  probeHookHosts, stageAllHookScripts, injectHooksIntoHost, type HookCapableHost,
} from '../hostHookInject.ts';

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'hhi-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const pathFor = (tag: string) => join(dir, 'recall-hard', tag);
const writeAllHookSources = async (src: string): Promise<void> => {
  await mkdir(src, { recursive: true });
  await Promise.all(HOST_HOOK_REGISTRY.map((spec) => (
    writeFile(join(src, spec.tag), `// ${spec.tag}\n`, 'utf8')
  )));
};

describe('闸门A · 影响面：注册表与召回钩子口径', () => {
  test('注册表含六个钩子，tag 唯一，事件正确', () => {
    expect(HOST_HOOK_REGISTRY).toHaveLength(6);
    const tags = HOST_HOOK_REGISTRY.map((s) => s.tag);
    expect(new Set(tags).size).toBe(6);
    expect(HOST_HOOK_REGISTRY.find((s) => s.tag === 'force_recall.mjs')?.event).toBe('UserPromptSubmit');
    expect(HOST_HOOK_REGISTRY.find((s) => s.tag === 'force_recall.mjs')?.timeout).toBeGreaterThanOrEqual(8);
    expect(HOST_HOOK_REGISTRY.find((s) => s.tag === 'session_handoff.mjs')?.event).toBe('UserPromptSubmit');
    expect(HOST_HOOK_REGISTRY.filter((s) => s.event === 'Stop')).toHaveLength(3);
  });

  test('空配置合并 → 默认六条全启用（UserPromptSubmit 3 / Stop 3，含自动反馈采集）', () => {
    const r = mergeAllHostHooks({}, {}, pathFor);
    const hooks = r.config.hooks as Record<string, unknown[]>;
    expect(hooks.UserPromptSubmit).toHaveLength(3); // force_recall + session_review_patch + session_handoff
    expect(hooks.Stop).toHaveLength(3);             // session_review + fold_card_check + auto_feedback
    expect(r.changedTags).toContain('fold_card_check.mjs');
    expect(r.changedTags).toContain('auto_feedback.mjs');
  });

  test('extractTagPath：路径含空格也完整取出', () => {
    const cmd = 'node "C:/Users/LHQ/AppData/Roaming/MultiAgent Memory/recall-hard/fold_card_check.mjs"';
    expect(extractTagPath(cmd, 'fold_card_check.mjs'))
      .toBe('C:/Users/LHQ/AppData/Roaming/MultiAgent Memory/recall-hard/fold_card_check.mjs');
  });
});

describe('闸门B · 效果：幂等 upsert / 多事件 / 路径修正 / 停用 / 探测 / 回读', () => {
  test('幂等：第二次合并 same 配置 → changedTags 为空，kept 为已装 tag', () => {
    const first = mergeAllHostHooks({}, {}, pathFor);
    const second = mergeAllHostHooks(first.config, {}, pathFor);
    expect(second.changedTags).toEqual([]);
    expect(second.keptTags.length).toBeGreaterThan(0);
  });

  test('保留别人的钩子与其它事件、顶层键逐字不动', () => {
    const current = {
      theme: 'dark',
      hooks: {
        UserPromptSubmit: [{ hooks: [{ command: 'node other.mjs' }] }],
        PreToolUse: [{ hooks: [{ command: 'node guard.mjs' }] }],
      },
    };
    const r = mergeAllHostHooks(current, {}, pathFor);
    const hooks = r.config.hooks as Record<string, unknown[]>;
    expect(r.config.theme).toBe('dark');
    expect(JSON.stringify(hooks.UserPromptSubmit)).toContain('other.mjs');
    expect(JSON.stringify(hooks.PreToolUse)).toContain('guard.mjs');
    // 别人的 other.mjs 没被本框架的 tag 摘掉
    expect(hooks.UserPromptSubmit.some((e) => JSON.stringify(e).includes('other.mjs'))).toBe(true);
  });

  test('路径修正：已装 tag 指向旧路径 → 重写为当前稳定路径', () => {
    const current = {
      hooks: {
        Stop: [{ hooks: [{ command: 'node "D:/old/app.asar/fold_card_check.mjs"', timeout: 10 }] }],
      },
    };
    const r = mergeAllHostHooks(current, {}, pathFor);
    expect(r.changedTags).toContain('fold_card_check.mjs');
    const installed = installedHookTags(r.config);
    expect(installed.get('fold_card_check.mjs')?.replace(/\\/g, '/'))
      .toBe(pathFor('fold_card_check.mjs').replace(/\\/g, '/'));
  });

  test('停用：enabled=false 摘除该 tag，其它钩子保留', () => {
    const first = mergeAllHostHooks({}, { 'auto_feedback.mjs': true }, pathFor);
    expect(installedHookTags(first.config).has('auto_feedback.mjs')).toBe(true);
    const off = mergeAllHostHooks(first.config, { 'auto_feedback.mjs': false }, pathFor);
    expect(installedHookTags(off.config).has('auto_feedback.mjs')).toBe(false);
    expect(installedHookTags(off.config).has('session_review.mjs')).toBe(true);
  });

  test('去重：宿主把同一 tag 塞进两个事件 → 收敛为唯一正确条目', () => {
    const current = {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ command: `node "${pathFor('fold_card_check.mjs')}"` }] }],
        Stop: [{ hooks: [{ command: `node "${pathFor('fold_card_check.mjs')}"` }] }],
      },
    };
    const r = mergeAllHostHooks(current, {}, pathFor);
    const allStr = JSON.stringify(r.config.hooks);
    // 只应剩 Stop 事件里的一条（注册事件）
    const count = allStr.split('fold_card_check.mjs').length - 1;
    expect(count).toBe(1);
  });

  test('probeHookHosts：配置不存在→未确认；有 hooks 段的 workbuddy→确认；claude 不盲写', () => {
    const home = join(dir, 'home');
    const wb = join(home, '.workbuddy', 'settings.json');
    const cc = join(home, '.claude', 'settings.json');
    const exists = (p: string) => p === wb || p === cc;
    const readText = (p: string) => p === wb ? '{"hooks":{"Stop":[]}}' : '{"hooks":{"Stop":[]}}';
    const hosts = probeHookHosts({ exists, readText, home: () => home });
    expect(hosts.find((h) => h.id === 'workbuddy')?.confirmed).toBe(true);
    expect(hosts.find((h) => h.id === 'claude-code')?.confirmed).toBe(false);
    expect(hosts.find((h) => h.id === 'codebuddy')?.reason).toContain('不存在');
  });

  test('injectHooksIntoHost：未确认宿主拒绝注入', async () => {
    const host: HookCapableHost = { id: 'x', settingsPath: join(dir, 'x.json'), confirmed: false, reason: 'test' };
    const r = await injectHooksIntoHost({ host, sourceDirFor: () => '', dataDir: dir });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('未确认');
  });

  test('injectHooksIntoHost：端到端注入 + 写后回读 + .bak 备份', async () => {
    const src = join(dir, 'src');
    await mkdir(src, { recursive: true });
    for (const spec of HOST_HOOK_REGISTRY) await writeFile(join(src, spec.tag), `// ${spec.tag}\n`, 'utf8');
    const dataRoot = join(dir, 'data');
    await mkdir(dataRoot, { recursive: true });
    const settings = join(dir, 'settings.json');
    await writeFile(settings, JSON.stringify({ theme: 'dark' }), 'utf8');
    const host: HookCapableHost = { id: 'workbuddy', settingsPath: settings, confirmed: true, reason: 'test' };

    const r = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(r.ok).toBe(true);
    expect(r.rewrote).toBe(true);
    expect(r.notLanded).toEqual([]);
    expect(r.changedTags.length).toBeGreaterThan(0);

    const after = JSON.parse(await readFile(settings, 'utf8')) as Record<string, unknown>;
    expect(after.theme).toBe('dark');
    expect(installedHookTags(after).has('force_recall.mjs')).toBe(true);
    expect(installedHookTags(after).has('fold_card_check.mjs')).toBe(true);
    // 2026-12-29：WorkBuddy 默认只审计，不得自动注入 --patch 或 Codex 的 --strict。
    const allCommands = JSON.stringify(after);
    expect(allCommands).not.toContain('--patch');
    expect(allCommands).not.toContain('--strict');
    // .bak 留有注入前内容
    expect(await readFile(`${settings}.bak`, 'utf8')).toContain('dark');
    // 稳定副本落数据根
    const staged = stageAllHookScripts((tag) => join(src, tag), dataRoot);
    expect(staged.every((s) => !s.degraded)).toBe(true);
  });

  test('Codex hooks.json 不存在时可安全创建，并为三个闸门写入 strict 参数', async () => {
    const src = join(dir, 'src-codex');
    await writeAllHookSources(src);
    const dataRoot = join(dir, 'data-codex');
    const settings = join(dir, '.codex', 'hooks.json');
    const host: HookCapableHost = {
      id: 'codex', settingsPath: settings, confirmed: true, reason: 'test',
    };

    const r = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(r.ok).toBe(true);
    expect(r.notLanded).toEqual([]);

    const after = JSON.parse(await readFile(settings, 'utf8')) as {
      hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    };
    for (const tag of ['force_recall.mjs', 'session_review_patch.mjs', 'session_review.mjs']) {
      const event = tag === 'session_review.mjs' ? 'Stop' : 'UserPromptSubmit';
      const handler = after.hooks[event]
        .flatMap((g) => g.hooks)
        .find((h) => String(h.command).includes(tag));
      expect(handler).toBeTruthy();
      expect(handler?.command).toContain('--strict --client codex');
      expect(handler?.commandWindows).toBe(handler?.command);
      expect(handler?.onFailure).toBe('block');
    }
    expect(JSON.stringify(after)).toContain('session_handoff.mjs');
    expect(JSON.stringify(after)).not.toContain('session_handoff.mjs --strict');
  });

  test('Codex 保留 description、无关 hooks 与未知事件，并可幂等复核', async () => {
    const src = join(dir, 'src-preserve');
    await writeAllHookSources(src);
    const dataRoot = join(dir, 'data-preserve');
    const settings = join(dir, '.codex', 'hooks.json');
    await mkdir(join(dir, '.codex'), { recursive: true });
    await writeFile(settings, JSON.stringify({
      description: 'user hooks',
      hooks: {
        PreToolUse: [{ hooks: [{ type: 'command', command: 'node guard.mjs' }] }],
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node keep.mjs' }] }],
      },
    }, null, 2), 'utf8');
    const host: HookCapableHost = {
      id: 'codex', settingsPath: settings, confirmed: true, reason: 'test',
    };
    const first = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(first.ok).toBe(true);

    const once = await readFile(settings, 'utf8');
    const second = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(second.ok).toBe(true);
    expect(second.changedTags).toEqual([]);
    expect(await readFile(settings, 'utf8')).toBe(once);
    const parsed = JSON.parse(once) as Record<string, unknown> & {
      hooks: Record<string, unknown[]>;
    };
    expect(parsed.description).toBe('user hooks');
    expect(JSON.stringify(parsed.hooks.PreToolUse)).toContain('guard.mjs');
    expect(JSON.stringify(parsed.hooks.UserPromptSubmit)).toContain('keep.mjs');
  });

  test('Codex 必需源缺失时整次拒绝注入，现有 hooks.json 一个字节都不改', async () => {
    const src = join(dir, 'src-missing');
    await writeAllHookSources(src);
    await rm(join(src, 'force_recall.mjs'));
    const dataRoot = join(dir, 'data-missing');
    const settings = join(dir, '.codex', 'hooks.json');
    await mkdir(join(dir, '.codex'), { recursive: true });
    const original = JSON.stringify({
      description: 'must stay',
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node user-owned.mjs' }] }],
      },
    }, null, 2);
    await writeFile(settings, original, 'utf8');
    const host: HookCapableHost = {
      id: 'codex', settingsPath: settings, confirmed: true, reason: 'test',
    };

    const r = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('force_recall.mjs');
    expect(r.changedTags).toEqual([]);
    expect(await readFile(settings, 'utf8')).toBe(original);
  });

  test('Codex 非法 JSON 与未知顶层字段均拒绝改写', async () => {
    const src = join(dir, 'src-invalid');
    await writeAllHookSources(src);
    const dataRoot = join(dir, 'data-invalid');
    const settings = join(dir, '.codex', 'hooks.json');
    await mkdir(join(dir, '.codex'), { recursive: true });
    const host: HookCapableHost = {
      id: 'codex', settingsPath: settings, confirmed: true, reason: 'test',
    };

    await writeFile(settings, '{bad json', 'utf8');
    expect((await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    })).ok).toBe(false);
    expect(await readFile(settings, 'utf8')).toBe('{bad json');

    const unknown = JSON.stringify({ description: 'x', hooks: {}, extra: true });
    await writeFile(settings, unknown, 'utf8');
    const r = await injectHooksIntoHost({
      host, sourceDirFor: (tag) => join(src, tag), dataDir: dataRoot,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('extra');
    expect(await readFile(settings, 'utf8')).toBe(unknown);
  });
});

describe('闸门C · 变异验证：判据被改坏必须失败', () => {
  test('若注册表 tag 被改坏 → extractTagPath 取不到该 tag（防假成功）', () => {
    const cmd = 'node "D:/x/fold_card_check.mjs"';
    expect(extractTagPath(cmd, 'fold_card_check.mjs')).not.toBeNull();
    // 变体：换成不存在的 tag → 必须 null（若实现里写死返回非 null，此例会红）
    expect(extractTagPath(cmd, 'WRONG_TAG.mjs')).toBeNull();
  });

  test('若路径归一被改坏（大小写敏感）→ 幂等失效（此例钉住小写归一）', () => {
    const first = mergeAllHostHooks({}, {}, pathFor);
    // 手工把路径改成大写盘符，仍应识别为已装（normPath 小写）
    const upper = JSON.parse(JSON.stringify(first.config).replace(/D:\//g, 'D://').replace(pathFor('force_recall.mjs'), pathFor('force_recall.mjs').toUpperCase())) as Record<string, unknown>;
    const second = mergeAllHostHooks(upper, {}, pathFor);
    expect(second.changedTags).not.toContain('force_recall.mjs');
  });
});
