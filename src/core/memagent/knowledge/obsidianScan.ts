// Obsidian 只读扫描（KB-MOUNT v1 §3.1 扫描范围 / §3.6 增量 / §3.8 边界情况）。
// 铁律（§2.4 不变量 1）：只读源永不写入——本模块只做 readdir/stat/readFile，
// 不创建、不修改、不重命名、不删除 vault 内任何文件，也不碰 `.obsidian/`。
import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { contentHash, normalizeContent } from './obsidianParse.ts';
import { KB_MAX_FILE_BYTES } from './types.ts';
import type { DocumentStatus } from './types.ts';

/** 默认排除目录（§3.1；大小写按 Windows 不敏感统一小写比较） */
const EXCLUDED_DIRS: ReadonlySet<string> = new Set([
  '.obsidian',
  '.trash',
  '.git',
  'node_modules',
  'templates',
]);

/** 附件扩展名：只登记引用、不读内容（§3.1 排除） */
const ATTACHMENT_EXTS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg',
  'pdf', 'docx', 'xlsx', 'pptx',
  'mp3', 'mp4', 'zip', '7z',
]);

/** 正文扩展名 */
const MARKDOWN_EXTS: ReadonlySet<string> = new Set(['md', 'markdown']);

/** 取小写扩展名（不含点）；无扩展名返回空串 */
export function extOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** 该路径是否应被目录级排除（相对路径，统一 `/`） */
export function isExcludedPath(relPath: string): boolean {
  const segments = relPath.split('/');
  const dirs = segments.slice(0, -1);
  for (const dir of dirs) {
    if (EXCLUDED_DIRS.has(dir.toLowerCase())) return true;
  }
  // `.canvas` 不在 P1 解析范围（§3.1：P2 再解析）
  if (extOf(relPath) === 'canvas') return true;
  return false;
}

/** 该路径是否是需要读取正文的文件（.md/.markdown，可选 .txt） */
export function isContentFile(relPath: string, includeTxt: boolean): boolean {
  const ext = extOf(relPath);
  if (MARKDOWN_EXTS.has(ext)) return true;
  if (includeTxt && ext === 'txt') return true;
  return false;
}

/** 该路径是否附件（只登记引用，不读内容） */
export function isAttachment(relPath: string): boolean {
  return ATTACHMENT_EXTS.has(extOf(relPath));
}

/** 单个文件的扫描结果 */
export interface ScannedFile {
  /** vault 相对路径，统一 `/`，保留大小写（§3.3.1） */
  relPath: string;
  status: DocumentStatus;
  /** 状态原因（写进 catalog 供 UI 解释「为什么没入库」） */
  reason: string | null;
  size: number;
  mtime_ms: number;
  /** 规范化正文 hash；仅 active 有值 */
  content_hash: string | null;
  /** 规范化正文；仅 active 有值（内存态，不落盘） */
  normalized: string | null;
  /**
   * 本轮丢弃（§3.6 第 8 条读时变更）：状态不变，只跳过本轮，下一轮再处理。
   * 与 missing 严格区分——missing 会累计 missing_count 并可能转 deleted，读时变更绝不能触发删除。
   */
  discard?: boolean;
}

/**
 * 严格 UTF-8 / UTF-16 解码（§3.8）。
 * 优先按 BOM 判 UTF-16；否则 UTF-8 严格解码，非法字节返回失败（记 bad_encoding，不猜编码）。
 */
export function decodeText(buf: Buffer): { text: string; ok: boolean } {
  // UTF-16 LE / BE BOM
  if (buf.length >= 2) {
    const b0 = buf[0];
    const b1 = buf[1];
    if (b0 === 0xff && b1 === 0xfe) {
      try {
        return { text: new TextDecoder('utf-16le', { fatal: true }).decode(buf.subarray(2)), ok: true };
      } catch {
        return { text: '', ok: false };
      }
    }
    if (b0 === 0xfe && b1 === 0xff) {
      try {
        return { text: new TextDecoder('utf-16be', { fatal: true }).decode(buf.subarray(2)), ok: true };
      } catch {
        return { text: '', ok: false };
      }
    }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), ok: true };
  } catch {
    return { text: '', ok: false };
  }
}

/** 遍历结果：可读文件 + 跳过的附件/目录统计 */
export interface ListResult {
  /** 需要读正文的文件（相对路径） */
  files: string[];
  /** 附件（只登记引用，不读内容） */
  attachments: string[];
  /** 因目录规则跳过的数量（.obsidian/.trash/node_modules 等） */
  skippedDirs: number;
}

/**
 * 递归列目录（不读文件内容，供试扫与快路径使用）。
 * 符号链接/junction 不跟随（§3.1）；读目录失败只记跳过，不中断整批。
 */
export async function listVaultFiles(root: string, includeTxt: boolean): Promise<ListResult> {
  const files: string[] = [];
  const attachments: string[] = [];
  let skippedDirs = 0;

  const walk = async (absDir: string, relDir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      skippedDirs += 1;
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      const relPath = relDir === '' ? name : `${relDir}/${name}`;
      const absPath = join(absDir, name);

      // 符号链接 / junction：默认不跟随（§3.1 unsupported）
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(name.toLowerCase())) {
          skippedDirs += 1;
          continue;
        }
        await walk(absPath, relPath);
        continue;
      }

      if (!entry.isFile()) continue;
      if (isExcludedPath(relPath)) continue;

      if (isContentFile(relPath, includeTxt)) {
        files.push(relPath);
      } else if (isAttachment(relPath)) {
        attachments.push(relPath);
      }
      // 其它扩展名（如 .canvas 已被 isExcludedPath 排除）静默不登记
    }
  };

  await walk(root, '');
  // 稳定排序：批次与游标需要确定性顺序（§3.6 第 5 条）
  files.sort();
  attachments.sort();
  return { files, attachments, skippedDirs };
}

/** 读单个文件的完整结果（含状态判定，§3.1 跳过表） */
export async function scanOneFile(root: string, relPath: string): Promise<ScannedFile> {
  const absPath = join(root, ...relPath.split('/'));
  const empty = (status: DocumentStatus, reason: string | null): ScannedFile => ({
    relPath,
    status,
    reason,
    size: 0,
    mtime_ms: 0,
    content_hash: null,
    normalized: null,
  });

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(absPath);
  } catch {
    return empty('unsupported', 'stat_failed');
  }
  if (!stat.isFile()) return empty('unsupported', 'not_a_file');

  if (stat.size > KB_MAX_FILE_BYTES) {
    return {
      relPath,
      status: 'oversize',
      reason: `size>${KB_MAX_FILE_BYTES}`,
      size: stat.size,
      mtime_ms: stat.mtimeMs,
      content_hash: null,
      normalized: null,
    };
  }

  let buf: Buffer;
  try {
    buf = await fs.readFile(absPath);
  } catch (err) {
    // 读不到内容：size 为 0 多为 OneDrive/iCloud 占位未下载（§3.1 offline）；
    // size>0 仍读失败（占用/权限/加密笔记）语义同为「这次拿不到内容」，不假装是编码问题。
    const code = (err as NodeJS.ErrnoException).code;
    return {
      relPath,
      status: 'offline',
      reason: `read_failed:${code ?? 'unknown'}`,
      size: stat.size,
      mtime_ms: stat.mtimeMs,
      content_hash: null,
      normalized: null,
    };
  }

  const decoded = decodeText(buf);
  if (!decoded.ok) {
    return {
      relPath,
      status: 'bad_encoding',
      reason: 'decode_failed',
      size: stat.size,
      mtime_ms: stat.mtimeMs,
      content_hash: null,
      normalized: null,
    };
  }

  const normalized = normalizeContent(decoded.text);
  if (normalized.trim() === '') {
    return {
      relPath,
      status: 'empty',
      reason: 'blank',
      size: stat.size,
      mtime_ms: stat.mtimeMs,
      content_hash: null,
      normalized: null,
    };
  }

  // 读时变更检查（§3.6 第 8 条）：读完再 stat，变了就本轮丢弃
  try {
    const after = await fs.stat(absPath);
    if (after.mtimeMs !== stat.mtimeMs || after.size !== stat.size) {
      return {
        relPath,
        status: 'active',
        discard: true,
        reason: 'changed_during_read',
        size: stat.size,
        mtime_ms: stat.mtimeMs,
        content_hash: null,
        normalized: null,
      };
    }
  } catch {
    // 读完就消失：本轮丢弃，下一轮按缺失处理（不在此刻判定删除）
    return {
      relPath,
      status: 'active',
      discard: true,
      reason: 'vanished_during_read',
      size: stat.size,
      mtime_ms: stat.mtimeMs,
      content_hash: null,
      normalized: null,
    };
  }

  return {
    relPath,
    status: 'active',
    reason: null,
    size: stat.size,
    mtime_ms: stat.mtimeMs,
    content_hash: contentHash(normalized),
    normalized,
  };
}

/** 快路径版本号（§3.3.1）：`mtime_ms-size` */
export function revOf(mtimeMs: number, size: number): string {
  return `${Math.round(mtimeMs)}-${size}`;
}

/** vault 根校验（§3.2 第 1 步）：必须存在 `.obsidian/`，否则由调用方要求二次确认 */
export async function looksLikeVault(root: string): Promise<boolean> {
  try {
    const st = await fs.stat(join(root, '.obsidian'));
    return st.isDirectory();
  } catch {
    return false;
  }
}
