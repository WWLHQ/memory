// 接手口令 V1.1.1（12 位定位指纹）验收：
//   · build → parse 往返一致，指纹 12 位 hex；
//   · 指纹 = SHA256(project + '\n' + session) 前 12 位：稳定可复算，不依赖每次重生成的 pack_id；
//   · 缺项目/会话/指纹/目标一律 fail-closed，不打分兜底、不默认项目；
//   · 指纹长度错（8/13）与非 hex 拒收；目标可含斜杠；大小写指纹归一。
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  TAKEOVER_FINGERPRINT_LEN,
  buildTakeoverCommand,
  parseTakeoverCommand,
  takeoverFingerprint,
} from '../takeoverCommand.ts';

const PROJECT = 'P1';
const SESSION = 'ses_01J8XQ7K2M';

describe('takeoverFingerprint（定位指纹，稳定可复算）', () => {
  it('生成 12 位十六进制指纹', () => {
    const fp = takeoverFingerprint(PROJECT, SESSION);
    expect(fp).toHaveLength(TAKEOVER_FINGERPRINT_LEN);
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
  });

  it('同 project+session 稳定；不同 project 或 session 不同', () => {
    expect(takeoverFingerprint(PROJECT, SESSION)).toBe(takeoverFingerprint(PROJECT, SESSION));
    expect(takeoverFingerprint(PROJECT, SESSION)).not.toBe(takeoverFingerprint('P2', SESSION));
    expect(takeoverFingerprint(PROJECT, SESSION)).not.toBe(takeoverFingerprint(PROJECT, 'ses_other'));
  });

  it('不依赖 pack_id：无 pack 也能复算（回归 V1.1 致命缺陷）', () => {
    const a = buildTakeoverCommand({ projectId: PROJECT, sessionId: SESSION, objective: '继续' });
    const parsed = parseTakeoverCommand(a);
    expect(parsed.ok).toBe(true);
    expect(parsed.command?.fingerprint).toBe(takeoverFingerprint(PROJECT, SESSION));
  });

  it('多会话排序无关：数组顺序不同指纹相同', () => {
    const a = takeoverFingerprint(PROJECT, ['ses_b', 'ses_a']);
    const b = takeoverFingerprint(PROJECT, ['ses_a', 'ses_b']);
    expect(a).toBe(b);
    expect(a).not.toBe(takeoverFingerprint(PROJECT, 'ses_a'));
  });

  it('缺 project 或 session → 抛错（不静默生成空指纹）', () => {
    expect(() => takeoverFingerprint('', SESSION)).toThrow();
    expect(() => takeoverFingerprint(PROJECT, [])).toThrow();
  });
});

describe('build → parse 往返', () => {
  it('四字段完整还原', () => {
    const text = buildTakeoverCommand({
      projectId: 'P1',
      sessionId: 'ses_01J8XQ7K2M',
      objective: '把跨 Agent 接手做成可复用功能',
    });
    const r = parseTakeoverCommand(text);
    expect(r.ok).toBe(true);
    expect(r.command).toEqual({
      projectId: 'P1',
      sessionId: 'ses_01J8XQ7K2M',
      fingerprint: takeoverFingerprint('P1', 'ses_01J8XQ7K2M'),
      objective: '把跨 Agent 接手做成可复用功能',
    });
  });

  it('目标含斜杠也能解析', () => {
    const r = parseTakeoverCommand(
      `接手 P1 / ses_a / 指纹:${takeoverFingerprint('P1', 'ses_a')} / 目标:修 A/B 测试 / 再打包`,
    );
    expect(r.ok).toBe(true);
    expect(r.command?.objective).toBe('修 A/B 测试 / 再打包');
  });

  it('全角冒号与大写指纹归一为小写', () => {
    const fp = takeoverFingerprint('P1', 'ses_a').toUpperCase();
    const r = parseTakeoverCommand(`接手 P1 / ses_a / 指纹：${fp} / 目标：继续`);
    expect(r.ok).toBe(true);
    expect(r.command?.fingerprint).toBe(fp.toLowerCase());
  });
});

describe('fail-closed 闸门', () => {
  it('空输入 → empty', () => {
    expect(parseTakeoverCommand('').code).toBe('empty');
    expect(parseTakeoverCommand('   ').code).toBe('empty');
    expect(parseTakeoverCommand(null).code).toBe('empty');
  });

  it('非接手开头 → not_takeover', () => {
    expect(parseTakeoverCommand('继续上次').code).toBe('not_takeover');
  });

  it('缺项目 → missing_project（不默认第一个项目）', () => {
    expect(parseTakeoverCommand('接手  / ses_a / 指纹:abcdef012345 / 目标:x').code).toBe('missing_project');
  });

  it('缺会话 → missing_session（不打分兜底）', () => {
    expect(parseTakeoverCommand('接手 P1 /  / 指纹:abcdef012345 / 目标:x').code).toBe('missing_session');
  });

  it('缺指纹 → missing_fingerprint', () => {
    expect(parseTakeoverCommand('接手 P1 / ses_a / 指纹: / 目标:x').code).toBe('missing_fingerprint');
  });

  it('8 位与 13 位指纹 → bad_fingerprint', () => {
    expect(parseTakeoverCommand('接手 P1 / ses_a / 指纹:abcdef01 / 目标:x').code).toBe('bad_fingerprint');
    expect(parseTakeoverCommand('接手 P1 / ses_a / 指纹:abcdef0123456 / 目标:x').code).toBe('bad_fingerprint');
  });

  it('非十六进制指纹 → bad_fingerprint', () => {
    expect(parseTakeoverCommand('接手 P1 / ses_a / 指纹:gggggggggggg / 目标:x').code).toBe('bad_fingerprint');
  });

  it('缺目标 → missing_objective', () => {
    expect(parseTakeoverCommand('接手 P1 / ses_a / 指纹:abcdef012345 / 目标:').code).toBe('missing_objective');
  });

  it('格式残缺 → format', () => {
    expect(parseTakeoverCommand('接手 P1 / ses_a').code).toBe('format');
  });

  it('失败一律 ok=false 且带中文提示，不含命令字段', () => {
    const r = parseTakeoverCommand('接手 P1 / ses_a / 指纹:abcdef012345 / 目标:');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/[\u4e00-\u9fa5]/);
    expect(r.command).toBeUndefined();
  });
});
