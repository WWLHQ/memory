// 归档导出文档的识别标记（跨 core 采集器与导出器共用）。
//
// 为什么需要标记：默认采集路径与默认归档导出目录同为
// `D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档`（用户 2026-12-26 指定）。
// 采集器会递归扫描采集路径下的 `.md`；若把归档导出的成品再次当对话采集入库，就会形成
// 「导出 → 回采 → 再导出」的回灌。归档文档带这行 frontmatter，采集侧见到即跳过。
export const VAULT_ARCHIVE_KIND = 'multiagent-memory/vault-export';
export const VAULT_ARCHIVE_FRONTMATTER_LINE = `archive_kind: '${VAULT_ARCHIVE_KIND}'`;

/** 是否为本程序归档导出的 Markdown（只看文件头部 YAML frontmatter，不扫全文） */
export function isVaultArchiveMarkdown(text: string): boolean {
  if (!text || !text.startsWith('---')) return false;
  const end = text.indexOf('\n---', 3);
  if (end < 0 || end > 4096) return false;
  const head = text.slice(0, end);
  return head.includes(VAULT_ARCHIVE_FRONTMATTER_LINE);
}
