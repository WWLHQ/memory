// Vault 导出回执文案（网页对话导出 ⑤ 区与采集覆盖卡片 Agent 导出共用）。
// 只出人话计数：不渲染正文、不出现 JSON 字段名；跳过拆成「同批重复 / 目录已有」两项，
// 避免把「同批内相同正文的重复采集副本」误读成「以前就导入过」。
export interface VaultRunLike {
  ok: boolean;
  written?: number;
  skipped?: number;
  skippedExisting?: number;
  skippedDuplicate?: number;
  /** 无正文会话（0 轮次/清洗后为空），不算拒收 */
  empty?: number;
  rejected?: number;
  redacted?: { sessions: number; secret: number; path: number; injection: number; blob?: number; whole?: number };
  errors?: string[];
  /** 导出目录不存在（需用户重新指定保存路径后再导） */
  dirMissing?: boolean;
  error?: string;
}

/** 拒收原因按类别聚合并计数：同一类只显示一行，按数量倒序最多 3 类（极少数硬失败才会走到这里） */
function formatErrors(errors: string[] | undefined): string {
  const reasonCounts = new Map<string, number>();
  for (const raw of errors ?? []) {
    const key = String(raw ?? '').trim() || '未说明原因';
    reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
  }
  return [...reasonCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([reason, n]) => `${reason} ${n} 份`)
    .join('；')
    + (reasonCounts.size > 3 ? ` 等 ${reasonCounts.size} 类` : '');
}

export function formatVaultExportReceipt(res: VaultRunLike): string {
  const written = res.written ?? 0;
  const skipped = res.skipped ?? 0;
  const rejected = res.rejected ?? 0;

  // 脱敏份数：各类按命中会话数统计（同一份可命中多类，分类数不相加），整段兜底单独计
  const rd = res.redacted;
  const rdParts = [
    rd?.secret ? `密钥 ${rd.secret} 份` : '',
    rd?.path ? `用户路径 ${rd.path} 份` : '',
    rd?.injection ? `提示注入 ${rd.injection} 份` : '',
    rd?.blob ? `长串内容 ${rd.blob} 份` : '',
    rd?.whole ? `整段脱敏 ${rd.whole} 份` : '',
  ].filter(Boolean);
  const rdCats = (rd?.secret ?? 0) + (rd?.path ?? 0) + (rd?.injection ?? 0) + (rd?.blob ?? 0) + (rd?.whole ?? 0);
  const overlapNote = rd && rdCats > rd.sessions ? '；同一份可命中多类，分类数不相加' : '';
  const redactText = rd && rd.sessions > 0
    ? `（其中脱敏 ${rd.sessions} 份` + (rdParts.length ? `：${rdParts.join('、')}${overlapNote}` : '') + '）'
    : '';

  let skipText = `跳过 ${skipped} 份`;
  if (skipped > 0) {
    if (typeof res.skippedExisting === 'number' || typeof res.skippedDuplicate === 'number') {
      const existing = res.skippedExisting ?? 0;
      const duplicate = res.skippedDuplicate ?? 0;
      skipText = `跳过 ${skipped} 份：同批重复 ${duplicate} 份、目录已有 ${existing} 份（正文相同，未重复写入）`;
    } else {
      // 旧宿主没有拆分字段：保持中性口径，不再写含糊的「内容已存在」
      skipText = `跳过 ${skipped} 份（正文相同，未重复写入）`;
    }
  }

  const reasonText = formatErrors(res.errors);
  const empty = res.empty ?? 0;
  return `新增 ${written} 份${redactText} · ${skipText}`
    + (empty ? ` · 无正文 ${empty} 份（没有可导出的对话内容，不算拒收）` : '')
    + (rejected ? ` · 拒收 ${rejected} 份` + (reasonText ? `：${reasonText}` : '') : '');
}
