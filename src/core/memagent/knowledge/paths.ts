// 知识库旁表目录布局（KB-MOUNT v1 §1.3）。
// 全部落在 `<dataRoot>/knowledge/`：不写 memories.db.json、不写 memories.l0.json、不新增审计文件（审计复用 audit.jsonl）。
// 旁表可丢弃、可重建；Memory 主表是唯一账本（§2.4 不变量 6）。
import { join, normalize } from 'node:path';
import { createHash } from 'node:crypto';

/** 目录内固定文件名（§1.3） */
export const KB_FILES = {
  /** 接入源与策略（含 egress 开关） */
  sources: 'sources.json',
  /** document 目录 */
  catalog: 'catalog.json',
  /** 分块正文（追加写） */
  chunks: 'chunks.jsonl',
  /** 提炼候选 / 校验结果 / 失败原因 */
  items: 'items.jsonl',
  /** 删除墓碑 */
  tombstones: 'tombstones.jsonl',
  /** 待裁决冲突（P6） */
  conflicts: 'conflicts.json',
  /** 出站任务与预览计划（P3，§5） */
  egress: 'egress.json',
  /** 同步基线 / 写回任务 / 补偿队列（P6，§7） */
  sync: 'sync.json',
  /** 游标、扫描锁、批次号 */
  state: 'state.json',
} as const;

export type KbFileName = (typeof KB_FILES)[keyof typeof KB_FILES];

/** 旁表根目录：`<dataRoot>/knowledge` */
export function knowledgeRoot(dataRoot: string): string {
  return join(normalize(dataRoot), 'knowledge');
}

/** 旁表内的单文件路径 */
export function knowledgePath(dataRoot: string, fileName: KbFileName): string {
  return join(knowledgeRoot(dataRoot), fileName);
}

/** 向量文件目录：`<dataRoot>/knowledge/vectors` */
export function vectorsDir(dataRoot: string): string {
  return join(knowledgeRoot(dataRoot), 'vectors');
}

/** 向量二进制文件：`vectors/<model_id>.f32` */
export function vectorFile(dataRoot: string, modelId: string): string {
  return join(vectorsDir(dataRoot), `${modelId}.f32`);
}

/** 向量元数据：`vectors/<model_id>.meta.json` */
export function vectorMetaFile(dataRoot: string, modelId: string): string {
  return join(vectorsDir(dataRoot), `${modelId}.meta.json`);
}

/** 飞书附件缓存：`knowledge/cache/feishu/...`（不落 vault，§1.3） */
export function feishuCacheDir(dataRoot: string): string {
  return join(knowledgeRoot(dataRoot), 'cache', 'feishu');
}

/** 随包模型目录：`knowledge/models/bge-m3-int8/` */
export function modelDir(dataRoot: string, modelId: string): string {
  return join(knowledgeRoot(dataRoot), 'models', modelId);
}

/** 写回前快照目录：`revisions/<doc_id>/`，最多 5 版（P6，§1.3） */
export function revisionsDir(dataRoot: string, docId: string): string {
  // 已是文件系统安全名（`m1` 这类）就原样用，保持既有目录布局不变；
  // 含 `:` 的 doc_id（obsidian:/notion:/feishu:/ima:）在 Windows 上不能直接做目录名（mkdir 报 ENOENT），
  // 这里做安全化 + 短哈希后缀，防同名不同 doc_id 互相覆盖快照。
  if (/^[A-Za-z0-9_-]{1,64}$/.test(docId)) {
    return join(knowledgeRoot(dataRoot), 'revisions', docId);
  }
  const safe = docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  const suffix = createHash('sha256').update(docId, 'utf8').digest('hex').slice(0, 8);
  return join(knowledgeRoot(dataRoot), 'revisions', `${safe}-${suffix}`);
}

/** OAuth 凭据目录：`knowledge/keys/`（§5A）；只存密文信封，不落明文、不进日志、不进共享投影 */
export function keysDir(dataRoot: string): string {
  return join(knowledgeRoot(dataRoot), 'keys');
}

/** 单个凭据文件：`keys/<auth_ref>.json`（auth_ref 为 source.auth_ref，形如 `notion:<uuid>`） */
export function keyFile(dataRoot: string, authRef: string): string {
  // auth_ref 可能含 ':' 等字符，替换为安全文件名；内核只按引用读写，不解析内容语义
  const safe = authRef.replace(/[^a-zA-Z0-9_-]/g, '_');
  return join(keysDir(dataRoot), `${safe}.json`);
}
