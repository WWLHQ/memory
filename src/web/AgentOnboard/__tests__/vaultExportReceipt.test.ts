// 回执文案：脱敏分类按会话数如实展示，长串/整段兜底单列，分类数可重叠时明确标注不相加。
import { describe, expect, it } from 'vitest';
import { formatVaultExportReceipt } from '../vaultExportReceipt.ts';

describe('formatVaultExportReceipt', () => {
  it('脱敏分类按实际占位符来源展示，含长串与整段兜底', () => {
    const txt = formatVaultExportReceipt({
      ok: true, written: 744, skipped: 25, skippedExisting: 0, skippedDuplicate: 25, empty: 94, rejected: 0,
      redacted: { sessions: 194, secret: 35, path: 173, injection: 17, blob: 1, whole: 2 },
    });
    expect(txt).toBe(
      '新增 744 份（其中脱敏 194 份：密钥 35 份、用户路径 173 份、提示注入 17 份、长串内容 1 份、整段脱敏 2 份；同一份可命中多类，分类数不相加）'
      + ' · 跳过 25 份：同批重复 25 份、目录已有 0 份（正文相同，未重复写入）'
      + ' · 无正文 94 份（没有可导出的对话内容，不算拒收）',
    );
  });

  it('分类数不相加就不附加重叠说明；无脱敏不出脱敏段', () => {
    const one = formatVaultExportReceipt({
      ok: true, written: 10, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: { sessions: 2, secret: 1, path: 1, injection: 0 },
    });
    expect(one).toBe('新增 10 份（其中脱敏 2 份：密钥 1 份、用户路径 1 份） · 跳过 0 份');
    const clean = formatVaultExportReceipt({
      ok: true, written: 3, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: { sessions: 0, secret: 0, path: 0, injection: 0 },
    });
    expect(clean).toBe('新增 3 份 · 跳过 0 份');
    expect(clean).not.toContain('脱敏');
  });
});
