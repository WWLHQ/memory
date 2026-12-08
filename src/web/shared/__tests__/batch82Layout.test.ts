// 批次82（2026-12-06）三处版式契约的静态锁：
// 1) 「会话交接」改名「项目共享」并移入记忆管理组、排在反馈看板上面（views.test 已锁顺序，这里锁页面标题同步）；
// 2) 大模型配置 ≤1100px 时「网关状态 / 配置状态」等宽等高、水平对齐（.card + .card 的 margin-top 必须清零）；
// 3) 账号与安全「审计链」小卡片一排放 5 个。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

describe('批次82 版式契约', () => {
  it('项目共享页标题已同步改名（页面与导航不再各说各话）', () => {
    const page = readFileSync(`${ROOT}/src/web/sessions/SessionsPage.tsx`, 'utf8');
    expect(page).toContain('<h1>项目共享</h1>');
    expect(page).not.toContain('<h1>会话交接</h1>');
    const coverage = readFileSync(`${ROOT}/src/web/AgentOnboard/SessionCoverageCard.tsx`, 'utf8');
    expect(coverage).toContain('打开项目共享 →');
  });

  it('大模型配置 ≤1100px：两状态卡等宽等高水平对齐（margin-top 清零 + 撑满行高）', () => {
    const css = readFileSync(`${ROOT}/src/web/shared/connPage.css`, 'utf8');
    const block = css.match(/@media\(max-width:1100px\)\{[\s\S]/);
    expect(block).toBeTruthy();
    const start = css.indexOf('@media(max-width:1100px)');
    const end = css.indexOf('@media(max-width:900px)');
    const seg = css.slice(start, end);
    expect(seg).toContain('.model-rail{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:stretch}');
    expect(seg).toContain('.model-rail > .card{margin-top:0;min-width:0;height:100%}');
    // 反向锁：不允许把第二张卡压低的旧规则回潮
    expect(seg).not.toMatch(/\.model-rail\{[^}]*\}[^@]*\.model-rail \.card \+ \.card/);
  });

  it('审计链小卡片一排放 5 个（窄屏降级仍为 2 列 / 单列）', () => {
    const css = readFileSync(`${ROOT}/src/web/security/securityWorkspace.css`, 'utf8');
    expect(css).toContain('.sec-audit-chain { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }');
    expect(css).toContain('.sec-audit-chain { grid-template-columns: repeat(2, minmax(0, 1fr)); }');
  });

  it('2026-12-07：安全检查与加密基线等高、快捷入口已取消', () => {
    const css = readFileSync(`${ROOT}/src/web/security/securityWorkspace.css`, 'utf8');
    const grid = css.match(/\.sec-overview-grid \{[\s\S]*?\}/);
    expect(grid?.[0]).toContain('align-items: stretch');
    expect(css).toContain('.sec-overview-grid .cx-stack > .cx-panel { flex: 1; }');
    // 反向锁：快捷入口卡片样式/按钮不得回流（security-jump-audit 是审计页独立入口，不在该卡片）
    expect(css).not.toContain('.sec-shortcuts');
    const page = readFileSync(`${ROOT}/src/web/security/SecurityPage.tsx`, 'utf8');
    for (const id of ['security-jump-accounts', 'security-jump-policy', 'security-jump-l0', 'security-jump-danger']) {
      expect(page).not.toContain(id);
    }
    expect(page).not.toMatch(/<h3>快捷入口<\/h3>/);
  });
});
