// P3-4：外部链接白名单/确认判据（纯函数）
import { describe, expect, it } from 'vitest';
import { classifyExternalLink } from '../externalLink.ts';

describe('classifyExternalLink', () => {
  it('deepseek https 域名及其子域免确认', () => {
    expect(classifyExternalLink('https://chat.deepseek.com/a/chat')).toMatchObject({
      ok: true, host: 'chat.deepseek.com', trusted: true,
    });
    expect(classifyExternalLink('https://deepseek.com')).toMatchObject({ ok: true, trusted: true });
  });

  it('外观相似域名、http 协议、非 http(s) 协议都不免确认', () => {
    expect(classifyExternalLink('https://deepseek.com.evil.example')).toMatchObject({ ok: true, trusted: false });
    expect(classifyExternalLink('http://chat.deepseek.com')).toMatchObject({ ok: true, trusted: false });
    expect(classifyExternalLink('file:///C:/Windows/System32/calc.exe')).toEqual({ ok: false, reason: 'protocol' });
    expect(classifyExternalLink('javascript:alert(1)')).toEqual({ ok: false, reason: 'protocol' });
  });

  it('带 userinfo 的钓鱼写法直接拒绝', () => {
    expect(classifyExternalLink('https://deepseek.com@evil.example/login')).toEqual({ ok: false, reason: 'credentials' });
    expect(classifyExternalLink('https://user:pw@example.com')).toEqual({ ok: false, reason: 'credentials' });
  });

  it('非法 URL 直接拒绝', () => {
    expect(classifyExternalLink('not a url')).toEqual({ ok: false, reason: 'invalid_url' });
  });
});
