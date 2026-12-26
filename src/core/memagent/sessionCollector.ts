// 自有 Agent 会话自动采集器（§5.1 双链路补偿 · P0 自有形态，可调周期对账，预设 5min）
//
// 设计原则（诚实、不造假）：
//   · 只读"确实存在"的会话日志（目录/文件缺失 → 诚实 skip + 原因，绝不造假数据）
//   · 角色白名单（批次35）：源缺省**只采 user**——助手消息是「我先看一下…/让我检查…」这类过程旁白
//     的主体（本机账本 1642 行实测：入库噪声全部来自助手消息）。只有 Agent 工作日志的源
//     （workbuddy `##` 分块）显式写 roles:['assistant'] 保留采集，旁白交给 L0→L1 质量门拦。
//   · 增量：per-file 游标 {offset, contentSha}，只读 offset 之后的新内容；文件被截断/重写 → 重置全量
//   · 幂等：每条消息 SHA-256(content + source + seq) 去重（§5.4），跨周期不重复入库
//   · 入库：新消息 → 调用方注入的 write（coreWrite，L0 AES-256-GCM → L1–L6 阶梯）
//   · 周期：createReconciler(intervalMs) 驱动；预设 5min（300000ms，§5.1 短周期对账）
//   · 游标持久化：saveCursor/loadCursor（主进程落 userData），重启断点续采
//
// 内置解析器（pluggable，按 source.parser 路由）：
//   · claude          ：~/.claude/projects/*/*.jsonl（message.content 为字符串或 [{type:text|tool_result}]）
//   · workbuddy       ：~/workbuddy/*/.workbuddy/memory/*.md（UTF-8 Markdown，## 分块 + 列表项）
//   · workbuddy-jsonl ：~/.workbuddy/projects/**/*.jsonl（P0 止血，顶层 role/content，见下方解析器注释）
//   · scnet-jsonl     ：~/.sclaw/agent/projects/**/sessions/*.jsonl（pi-coding-agent v3 会话；message.content[].text）
//   · zcode-sqlite    ：~/.zcode/cli/db/db.sqlite（session/message/part 三表，正文在 part.data）
// 其它 Agent 可实现 parseLine/parseMarkdown 注入。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { stat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { isL0LockedError } from './errors.ts';
import { EXACT_DEDUP_MIN_KEY, normalizeExactKey } from './dedup.ts';
import { isVaultArchiveMarkdown } from '../../shared/vaultArchiveMark.ts';
import {
  normalizeSessionTitle,
  type SessionSourceScanStat,
  type SessionTurnInput,
  type SessionVisibility,
} from './sessionTypes.ts';

/** 让出事件循环（避免大文件批量处理时阻塞 Electron 主进程 → 窗口"未响应"） */
const yieldToEventLoop = (): Promise<void> => new Promise((res) => setImmediate(res));

// ─── 解析器（批次159 QUAL-07：实现已移至 sessionParsers.ts，此处 import 供本模块内部使用 + re-export 保持对外 API）───
import {
  parseClaudeJsonl, parseCodexJsonl, parseScnetJsonl, parseWorkbuddyMd, parseWorkbuddyJsonl, parseDshProjcache, parseWebchatMd,
  stripPluginInjection, readHermesSessions, readZcodeSessions,
  type ParsedMessage, type ZcodeSession,
} from './sessionParsers.ts';
export * from './sessionParsers.ts';

// ─── 采集源配置 ───────────────────────────────────────────────────────────────


/** 批次35 缺省采集角色：只采用户消息 */
const DEFAULT_COLLECT_ROLES: Array<ParsedMessage['role']> = ['user'];
/** 会话层缺省角色：完整对话要 user + assistant */
const DEFAULT_SESSION_ROLES: Array<ParsedMessage['role']> = ['user', 'assistant'];

// ─── zstd 增量解压（DSH session.v4.jsonl.zstd 专用） ─────────────────────────

/** zstd frame magic（小端 readUInt32LE 值 = 0xfd2fb528）。
 *  为支持 offset 增量：按 8-byte magic 定位下一个 frame 起点，跳过 offset 之前的所有 frame。
 *  当前 frame 内若被截断（写一半）→ zstdDecompressSync 报错 → 跳过到下一 frame 或文件尾。 */
const ZSTD_FRAME_MAGIC = 0xfd2fb528;

/** 找到 offset 之后第一个 zstd frame 的字节偏移（逐字节扫 magic） */
function nextFrameAt(buf: Buffer, from: number): number {
  for (let i = from; i + 4 <= buf.byteLength; i++) {
    if (buf.readUInt32LE(i) === ZSTD_FRAME_MAGIC) return i;
  }
  return -1;
}

/** 解一个 zstd frame（从 frameStart 到下一个 frame 起点或文件尾）→ 文本。
 *  注意：Node 的 zstdDecompressSync 对截断 frame 不抛错而是返回空串（静默丢数据），
 *  故先做结构完整性检查（zstdFrameComplete），不完整一律返回 null。 */
function decompressFrame(buf: Buffer, frameStart: number): string | null {
  const next = nextFrameAt(buf, frameStart + 4); // 跳过当前 magic，找下一个 frame
  const end = next >= 0 ? next : buf.byteLength;
  if (!zstdFrameComplete(buf, frameStart, end)) return null;
  const slice = buf.subarray(frameStart, end);
  try {
    return zstdDecompressSync(slice).toString('utf8');
  } catch {
    return null;
  }
}

/** frame header 结束位置（跳过 FHD/Window_Descriptor/DictID/FCS）；头部不全 → -1 */
function zstdHeaderEnd(buf: Buffer, start: number): number {
  if (start + 5 > buf.byteLength) return -1;
  const fhd = buf[start + 4];
  const single = (fhd >> 5) & 1;
  const dictFlag = fhd & 3;
  const fcsFlag = (fhd >> 6) & 3;
  let p = start + 5;
  if (!single) p += 1;
  p += [0, 1, 2, 4][dictFlag];
  p += fcsFlag === 0 ? (single ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
  return p <= buf.byteLength ? p : -1;
}

/** 结构完整性：按 block header 走到 last_block 且落在切片内 = 完整；否则视为截断/损坏。
 *  覆盖"写入一半"场景（zstdDecompressSync 对截断帧返回空串，不能用解压结果判断）。 */
function zstdFrameComplete(buf: Buffer, start: number, end: number): boolean {
  let p = zstdHeaderEnd(buf, start);
  if (p < 0) return false;
  while (p + 3 <= end) {
    const v = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
    p += 3;
    const last = v & 1;
    const type = (v >> 1) & 3;
    const size = v >>> 3;
    if (type === 3) return false; // reserved block type
    p += type === 1 ? 1 : size; // RLE 块数据仅 1 字节
    if (p > end) return false;
    if (last) return true;
  }
  return false;
}

// ─── 增量游标（可持久化） ─────────────────────────────────────────────────────

export interface FileCursor {
  /** 游标版本：2 = 字节偏移（D4）；旧版字符游标无 v → 一律重置，避免中文等多字节内容错位 */
  v?: number;
  offset: number;      // 已消费字节偏移（JSONL 行首 / zstd frame 起点 / Markdown 文件长度）
  contentSha: string;  // 已消费前缀（buf[0, offset)）的 SHA-256；不一致 = 截断/重写 → 重置
  lastRun: number;
  /** Markdown/整块解析：限流中断时的下一条消息下标（仅 contentSha 未变时有效） */
  msgIndex?: number;
}

/** 当前游标版本（字节语义） */
const CURSOR_V = 2;

export interface CollectorCursor {
  [key: string]: FileCursor;
}

export interface CollectedItem {
  key: string;          // `${source.name}:${file}`
  agent: string;        // source.name
  role: string;
  content: string;
  hash: string;         // 幂等键 SHA-256
  seq: number;
  category?: string;
  /** 与 SessionTurnInput.session_key 同源；主进程用它把 Memory.session_id 写成 canonical ses_。 */
  session_key?: string;
}

// ─── 目录枚举（递归，带深度上限；异步，避免阻塞事件循环） ──────────────────────

async function listFiles(dir: string, pattern: RegExp, recursive: boolean, maxDepth: number): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  const walk = async (d: string, depth: number): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(d);
    } catch {
      return;
    }
    for (const e of entries) {
      // 避开深坑；`_dedup_backup` 是网页导出/去重时留下的备份副本，重新采集会把已去重内容再次入库
      // （2026-11-22 账本取证：mem_01M7WPV3… 来自 webchat-export 的 `_dedup_backup/*.md`）
      if (e === 'node_modules' || e === '.git' || e === '.playwright' || e === '.chrome' || e === '_dedup_backup') continue;
      const full = join(d, e);
      let isDir: boolean;
      try {
        isDir = (await stat(full)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (recursive && depth < maxDepth) await walk(full, depth + 1);
      } else if (pattern.test(e)) {
        found.push(full);
      }
    }
  };
  await walk(dir, 0);
  return found;
}

// ─── 扫描 + 增量 + 幂等（纯 fs，不写库；写库由 applyScanToStore 负责） ────────

export interface ScanResult {
  collected: number;
  deduped: number;
  /** 批次35：被角色白名单（缺省只采 user）挡下的消息数——不是幂等命中，是采集口径 */
  roleSkipped: number;
  skipped: string[];
  items: CollectedItem[];
  /**
   * 会话层轮次（与 items 分离）：assistant 也在这里，但只进 session_turns，不自动进 memories。
   * 旧测试/旧调用方可以不带此字段；扫描器实际返回时恒为空数组或真实轮次。
   */
  turns?: SessionTurnInput[];
  /** 单源健康度统计（P1）：文件数/变化数/新增轮次/原因，不含正文。 */
  source_stats?: SessionSourceScanStat[];
  cursors: CollectorCursor;
  ts: number;
}

export interface ScanOptions {
  sources: SessionLogSource[];
  /** 已持久化游标（增量起点）；缺省空（首次全量） */
  cursor?: CollectorCursor;
  /** 幂等 hash 集合（跨周期去重；缺省空） */
  seenHashes?: Set<string>;
  /** 本轮最多产出多少条（限流，防大批量灌入卡死事件循环；缺省不限） */
  maxItemsPerRun?: number;
  /** 本轮最多产出多少会话轮次（assistant 不计入 maxItemsPerRun；缺省不限） */
  maxTurnsPerRun?: number;
  /**
   * 只补会话历史：不产 memories 条目、不消耗 maxItemsPerRun；只把 user+assistant 轮次写入
   * session_turns。用于「会话层上线前旧游标已读完」的一次性回填，绝不能清空记忆库。
   */
  sessionOnly?: boolean;
  /** 会话层归属 project_id（缺省 P1；不改变 memories 的 project 口径） */
  sessionProjectId?: string;
  /** 会话层可见性（缺省由 SessionStore 决定 private；主进程显式传 project 才共享） */
  sessionVisibility?: SessionVisibility;
  sessionOwnerUserId?: string;
  sessionTeamId?: string;
  sessionEnterpriseId?: string;
}

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function sha256Buf(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex');
}

/** 稳定会话键：source_agent + 原生 ID/相对路径 + project_id（方案 §5.4 的实现子集）。 */
export function buildSessionKey(sourceAgent: string, nativeOrLocator: string, projectId = 'P1'): string {
  return sha256(`${sourceAgent}\n${nativeOrLocator}\n${projectId}`);
}

/** 统计 [0,end) 内的换行数：JSONL 增量扫描时用它还原稳定行号，避免续采后 seq 从 0 重排。 */
function countNewlines(buf: Buffer, end: number): number {
  let n = 0;
  const stop = Math.min(Math.max(0, end), buf.byteLength);
  for (let i = 0; i < stop; i++) if (buf[i] === 0x0a) n++;
  return n;
}

/**
 * 源内原生会话 ID：Claude/WorkBuddy/Qoder 有 sessionId；DSH/网页导出以文件为会话；
 * Codex 的 response_item 行不带 sessionId（只有首行 session_meta 有），用相对路径兜底。
 */
function nativeSessionIdFor(src: SessionLogSource, _rel: string, m: ParsedMessage): string | undefined {
  // SCNet 的 session id 在文件头，parseLine 逐行拿不到；用相对路径作稳定原生定位。
  if (src.parser === 'dsh-projcache' || src.parser === 'webchat-md' || src.parser === 'codex-jsonl' || src.parser === 'scnet-jsonl') return undefined;
  const sid = typeof m.session_id === 'string' ? m.session_id.trim() : '';
  return sid !== '' ? sid : undefined;
}

/** items 与 turns 共用同一把会话键，避免两处算法漂移。 */
function sessionKeyFor(src: SessionLogSource, rel: string, m: ParsedMessage, projectId: string): string {
  const agent = agentFor(src, rel);
  const native = nativeSessionIdFor(src, rel, m);
  return buildSessionKey(agent, native ?? rel, projectId);
}

/**
 * 扫所有会话源，增量采新消息（返回条目 + 新游标，不写库）。
 * 异步（fs/promises + setImmediate 让出事件循环，避免 Electron 主进程"未响应"）。
 * 可单测（await 即可）。
 */
export async function scanSessionLogs(opts: ScanOptions): Promise<ScanResult> {
  const { sources, cursor: prevCursor = {}, seenHashes = new Set(), maxItemsPerRun } = opts;
  const cursors: CollectorCursor = { ...prevCursor };
  const items: CollectedItem[] = [];
  const turns: SessionTurnInput[] = [];
  const skipped: string[] = [];
  const sourceStats: SessionSourceScanStat[] = [];
  const sessionProjectId = opts.sessionProjectId ?? 'P1';
  const sessionVisibility = opts.sessionVisibility;
  let collected = 0;
  let deduped = 0;
  /** 批次35：因角色不在源白名单（缺省只采 user）而被采集口挡下的消息数 */
  let roleSkipped = 0;
  /** 本轮已新采消息数（去重命中不占限流名额），限流以此为准 */
  let processedThisRun = 0;
  /** 会话层本轮限流；达到上限后停止继续采（游标停在当前行/帧，下周期续采） */
  let turnCapReached = false;
  /** 限流：本轮新采消息/轮次达到上限后停止继续采（游标保留，下周期接着采） */
  const memoryItemsEnabled = opts.sessionOnly !== true;
  const shouldStop = (): boolean => turnCapReached
    || (memoryItemsEnabled && maxItemsPerRun !== undefined && processedThisRun >= maxItemsPerRun);
  const markProcessed = (): void => { processedThisRun++; };

  /**
   * 会话轮次入列（与记忆 items 解耦）：
   *   · 会话角色白名单独立于 memories 的 roles；assistant 走这里，不会自动进 memories；
   *   · seq 必须是源内稳定序（JSONL 用行号，整块解析用下标），否则增量续采会撞 UNIQUE(session_id, seq)；
   *   · 标题只在 user 轮次上给，assistant 不抢标题；存储层仍会用首条 user 兜底。
   */
  const pushTurn = (src: SessionLogSource, rel: string, m: ParsedMessage, seq: number): void => {
    if (turnCapReached) return;
    if (opts.maxTurnsPerRun !== undefined && turns.length >= opts.maxTurnsPerRun) {
      turnCapReached = true;
      skipped.push(`${src.name}: 本轮会话轮次已达上限 ${opts.maxTurnsPerRun}，剩余下周期续采`);
      return;
    }
    const sessionRoles = src.sessionRoles ?? DEFAULT_SESSION_ROLES;
    if (!sessionRoles.includes(m.role)) return;
    const content = stripPluginInjection(m.content).trim();
    if (content === '') return;
    const agent = agentFor(src, rel);
    const native = nativeSessionIdFor(src, rel, m);
    const sessionKey = sessionKeyFor(src, rel, m, sessionProjectId);
    const n = Math.max(0, Math.trunc(seq));
    turns.push({
      session_key: sessionKey,
      project_id: sessionProjectId,
      source_agent: agent,
      ...(native ? { native_session_id: native } : {}),
      source_locator: rel,
      ...(m.role === 'user' ? { title: normalizeSessionTitle(content) } : {}),
      ...(sessionVisibility ? { visibility: sessionVisibility } : {}),
      ...(opts.sessionOwnerUserId ? { owner_user_id: opts.sessionOwnerUserId } : {}),
      ...(opts.sessionTeamId ? { team_id: opts.sessionTeamId } : {}),
      ...(opts.sessionEnterpriseId ? { enterprise_id: opts.sessionEnterpriseId } : {}),
      seq: n,
      role: m.role,
      content,
      ...(typeof m.ts === 'number' && Number.isFinite(m.ts) ? { ts: m.ts } : {}),
    });
  };

  for (const src of sources) {
    const turnsBefore = turns.length;
    const stat: SessionSourceScanStat = {
      agent: src.name,
      files_seen: 0,
      files_changed: 0,
      turns_new: 0,
    };
    try {
    const roles = src.roles ?? DEFAULT_COLLECT_ROLES; // 批次35：缺省只采用户消息
    if (!existsSync(src.dir)) {
      skipped.push(`${src.name}: 目录不存在（${src.dir}）`);
      continue;
    }
    // Zcode 是 SQLite 库，不是文件目录：直接读 session/message/part，走与 JSONL 相同的
    // pushTurn / 角色白名单 / 幂等口径。没有行时如实 0 轮，不伪造。
    if (src.parser === 'zcode-sqlite' || src.parser === 'hermes-sqlite') {
      let sessions: ZcodeSession[];
      try {
        sessions = src.parser === 'hermes-sqlite'
          ? await readHermesSessions(src.dbPath ?? src.dir)
          : await readZcodeSessions(src.dbPath ?? src.dir);
      } catch (e) {
        skipped.push(`${src.name}: SQLite 读取失败 ${String((e as Error)?.message ?? e)}`);
        continue;
      }
      stat.files_seen = sessions.length;
      stat.files_changed = sessions.filter((s) => s.messages.length > 0).length;
      for (const s of sessions) {
        if (shouldStop()) {
          skipped.push(`${src.name}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期续采`);
          break;
        }
        const rel = `${src.parser === 'hermes-sqlite' ? 'hermes' : 'zcode'}/${s.session_id}`;
        const key = `${src.name}:${rel}`;
        let fileNew = 0;
        for (let i = 0; i < s.messages.length; i++) {
          if (shouldStop()) {
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break;
          }
          if (fileNew >= (src.maxMessagesPerFile ?? 500)) {
            skipped.push(`${key}: 超过单会话上限 ${src.maxMessagesPerFile ?? 500}，剩余下周期`);
            break;
          }
          const m = s.messages[i];
          pushTurn(src, rel, m, i);
          if (!roles.includes(m.role)) { roleSkipped++; continue; }
          const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
          if (seenHashes.has(hash)) { deduped++; continue; }
          seenHashes.add(hash);
          collected++;
          fileNew++;
          items.push({
            key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
            hash, seq: m.seq ?? i, category: src.category,
            session_key: sessionKeyFor(src, rel, m, sessionProjectId),
          });
          markProcessed();
        }
      }
      cursors[`${src.name}:sqlite`] = { v: CURSOR_V, offset: 0, contentSha: '', lastRun: Date.now() };
      continue;
    }
    const pattern = src.filePattern ?? (
      src.parser === 'workbuddy-md' || src.parser === 'markdown' || src.parser === 'webchat-md' ? /\.md$/
      : src.parser === 'dsh-zstd-jsonl' ? /\.jsonl\.zstd$/
      : src.parser === 'dsh-projcache' ? /\.json$/
      : /\.jsonl$/
    );
    let files: string[];
    try {
      files = await listFiles(
        src.dir, pattern,
        src.recursive ?? (src.parser === 'claude-jsonl' || src.parser === 'workbuddy-jsonl' || src.parser === 'scnet-jsonl'),
        src.maxDepth ?? 4,
      );
      stat.files_seen = files.length;
    } catch (e) {
      skipped.push(`${src.name}: 目录枚举失败 ${String((e as Error)?.message ?? e)}`);
      continue;
    }
    if (files.length === 0) {
      skipped.push(`${src.name}: 无匹配会话文件（${src.dir}）`);
      continue;
    }

    for (const full of files) {
      // 限流：本轮已处理消息达到上限后停止继续读文件（游标保留，下周期接着采）
      if (shouldStop()) {
        skipped.push(`${src.name}: 本轮已达限流上限 ${maxItemsPerRun}，剩余文件下周期续采`);
        break;
      }
      const rel = full.slice(src.dir.length + 1).replace(/\\/g, '/');
      const key = `${src.name}:${rel}`;
      const maxPerFile = src.maxMessagesPerFile ?? 500;
      let buf: Buffer;
      try {
        buf = await readFile(full); // 统一按字节读：游标/截断/多字节内容全部 byte 口径（D4）
      } catch (e) {
        skipped.push(`${key}: 读取失败 ${String((e as Error)?.message ?? e)}`);
        continue;
      }

      const prev = cursors[key];
      /** 前缀指纹校验：offset 在文件内且已消费前缀未被改写 → 游标有效；否则重置全量 */
      const prefixValid = (offset: number): boolean => {
        if (offset <= 0) return true;
        if (!prev || prev.v !== CURSOR_V || offset > buf.byteLength || !prev.contentSha) return false;
        return sha256Buf(buf.subarray(0, offset)) === prev.contentSha;
      };
      const resetReason = (offset: number): string | null => {
        if (offset <= 0 || !prev) return null;
        if (prev.v !== CURSOR_V) return '游标为旧版字符偏移';
        if (offset > buf.byteLength) return '文件被截断';
        return '文件被重写（前缀指纹不一致）';
      };

      if (src.parser === 'claude-jsonl' || src.parser === 'jsonl' || src.parser === 'workbuddy-jsonl' || src.parser === 'codex-jsonl' || src.parser === 'scnet-jsonl') {
        // JSONL 增量（字节游标）：只处理完整 \n 结尾的行；未写完的尾行留到下周期
        const startOffset = prefixValid(prev?.offset ?? 0) ? (prev?.offset ?? 0) : 0;
        if (buf.byteLength > startOffset) stat.files_changed++;
        const why = startOffset === 0 ? resetReason(prev?.offset ?? 0) : null;
        if (why) skipped.push(`${key}: ${why}，重置全量采集`);
        const parse = src.parseLine ?? (
          src.parser === 'workbuddy-jsonl' ? parseWorkbuddyJsonl
            : src.parser === 'codex-jsonl' ? parseCodexJsonl
              : src.parser === 'scnet-jsonl' ? parseScnetJsonl
                : parseClaudeJsonl
        );
        let lineStart = startOffset;
        let fileNew = 0;
        let lineNo = countNewlines(buf, startOffset);
        for (let i = startOffset; i < buf.byteLength; i++) {
          if (buf[i] !== 0x0a) continue; // '\n'
          const lineEnd = i + 1;
          const line = buf.toString('utf8', lineStart, i);
          if (line.trim() === '') { lineStart = lineEnd; lineNo++; continue; }
          if (shouldStop()) {
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break; // 游标停在行首 → 下周期从此行续采
          }
          if (fileNew >= maxPerFile) {
            skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
            break; // 单文件限额只统计本次新采；游标停在行首
          }
          const msgs = parse(line);
          const list = Array.isArray(msgs) ? msgs : msgs ? [msgs] : [];
          let sub = 0;
          if (!memoryItemsEnabled) {
            for (const m of list) pushTurn(src, rel, m, lineNo * 1000 + sub++);
            if (turnCapReached) break; // 游标停在本行行首；下一轮回填从该行续读
            lineStart = lineEnd;
            lineNo++;
            continue;
          }
          for (const m of list) {
            // 会话轮次先入列：assistant 不进 memories，但要能还原“当时怎么解决的”。
            pushTurn(src, rel, m, lineNo * 1000 + sub++);
            if (!roles.includes(m.role)) { roleSkipped++; continue; } // 角色不在源白名单 → 采集口挡下
            const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
            if (seenHashes.has(hash)) {
              deduped++; // 幂等命中不占限流/单文件名额
              continue;
            }
            seenHashes.add(hash);
            collected++;
            fileNew++;
            items.push({
              key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
              hash, seq: m.seq ?? items.length, category: src.category,
              session_key: sessionKeyFor(src, rel, m, sessionProjectId),
            });
            markProcessed(); // 只有新采消息占限流名额
          }
          if (turnCapReached) break; // 游标停在本行行首：本行未入列的轮次下周期重采（Store 幂等）
          lineStart = lineEnd; // 该行完整消费后才推进游标
          lineNo++;
        }
        cursors[key] = {
          v: CURSOR_V, offset: lineStart,
          contentSha: sha256Buf(buf.subarray(0, lineStart)), lastRun: Date.now(),
        };
      } else if (src.parser === 'dsh-zstd-jsonl') {
        // DSH 会话日志（zstd）：按 frame 边界增量；尾部不完整 frame 不推进，下周期重试
        const startOffset = prefixValid(prev?.offset ?? 0) ? (prev?.offset ?? 0) : 0;
        if (buf.byteLength > startOffset) stat.files_changed++;
        const why = startOffset === 0 ? resetReason(prev?.offset ?? 0) : null;
        if (why) skipped.push(`${key}: ${why}，重置全量采集`);
        const parse = src.parseLine ?? parseClaudeJsonl;
        let consumed = startOffset;
        let fileNew = 0;
        let fs = nextFrameAt(buf, startOffset);
        if (fs < 0 && buf.byteLength > startOffset) {
          skipped.push(`${key}: 无完整 zstd frame（等待写入完成）`);
        }
        while (fs >= 0 && fs < buf.byteLength) {
          const next = nextFrameAt(buf, fs + 4);
          const tail = next >= 0 ? next : buf.byteLength;
          const text = decompressFrame(buf, fs);
          if (text === null) {
            if (next < 0) {
              // 末尾 frame 尚未写完 → 游标停在 frame 起点，下周期重试（不丢数据）
              skipped.push(`${key}: 尾部 zstd frame 不完整，下周期重试`);
              break;
            }
            skipped.push(`${key}: zstd frame 解压失败，跳过损坏帧`);
            consumed = tail;
            fs = next;
            continue;
          }
          let stop = false;
          let zline = 0;
          for (const line of text.split('\n')) {
            if (line.trim() === '') { zline++; continue; }
            if (shouldStop()) {
              skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
              stop = true;
              break;
            }
            if (fileNew >= maxPerFile) {
              skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
              stop = true;
              break;
            }
            const msgs = parse(line);
            const list = Array.isArray(msgs) ? msgs : msgs ? [msgs] : [];
            let sub = 0;
            if (!memoryItemsEnabled) {
              for (const m of list) pushTurn(src, rel, m, zline * 1000 + sub++);
              if (turnCapReached) { stop = true; break; }
              zline++;
              continue;
            }
            for (const m of list) {
              pushTurn(src, rel, m, zline * 1000 + sub++);
              if (!roles.includes(m.role)) { roleSkipped++; continue; } // 角色不在源白名单 → 采集口挡下
              const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
              if (seenHashes.has(hash)) {
                deduped++;
                continue;
              }
              seenHashes.add(hash);
              collected++;
              fileNew++;
              items.push({
                key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
                hash, seq: m.seq ?? items.length, category: src.category,
                session_key: sessionKeyFor(src, rel, m, sessionProjectId),
              });
              markProcessed();
            }
            zline++;
          }
          if (stop) break; // 游标停在当前 frame 起点（frame 内已采消息靠 seenHashes 去重）
          consumed = tail;
          fs = next >= 0 ? next : -1;
        }
        cursors[key] = {
          v: CURSOR_V, offset: consumed,
          contentSha: sha256Buf(buf.subarray(0, consumed)), lastRun: Date.now(),
        };
      } else {
        // Markdown / 整块 JSON（workbuddy / dsh-projcache）：全文指纹不变且无续采位 → 跳过；
        // 限流/单文件上限中断时记 msgIndex（同一全文的下一条消息下标），下周期从该处续采
        const rawText = buf.toString('utf8');
        // 采集路径与归档导出目录可能重合（默认同为 AI对话归档）：归档成品带 archive_kind 标记，
        // 不是采集源，整文件跳过，避免「导出 → 回采 → 再导出」的回灌。
        if (src.parser === 'webchat-md' && isVaultArchiveMarkdown(rawText)) continue;
        const wholeSha = sha256Buf(buf);
        const parse = src.parser === 'dsh-projcache' ? (src.parseBlock ?? parseDshProjcache)
          : src.parser === 'webchat-md' ? (src.parseBlock ?? parseWebchatMd)
          : (src.parseBlock ?? parseWorkbuddyMd);
        // 批次35：整块解析先过角色白名单再算下标——游标 msgIndex 记的是「过滤后」的位置，续采口径才稳定
        const allMsgs = parse(rawText, src.name);
        const msgs = allMsgs.filter((m) => roles.includes(m.role));
        if (memoryItemsEnabled) roleSkipped += allMsgs.length - msgs.length;
        const unchanged = prev?.v === CURSOR_V && prev.contentSha === wholeSha;
        if (!unchanged) stat.files_changed++;
        // 无续采位 = 上次已整文件采完（msgIndex 缺省视为文件尾）
        const startIdx = unchanged ? (prev?.msgIndex ?? msgs.length) : 0;
        if (unchanged && startIdx >= msgs.length) {
          // 文件无变化 → 不重复采；如实统计幂等命中数（观测口径，游标保持）
          for (const m of msgs) {
            const h = (src.parser === 'dsh-projcache' || src.parser === 'webchat-md')
              ? sha256(`${m.content}|${src.name}|${rel}|${m.role}`)
              : sha256(`${m.content}|${src.name}|${rel}`);
            if (seenHashes.has(h)) deduped++;
          }
          continue;
        }
        if (!memoryItemsEnabled) {
          // 回填：按解析下标逐条入列，轮次上限到达时把 msgIndex 留在下一条，下一轮续读。
          let ti = startIdx;
          for (; ti < allMsgs.length; ti++) {
            if (turnCapReached) break;
            pushTurn(src, rel, allMsgs[ti], ti);
          }
          cursors[key] = {
            v: CURSOR_V,
            offset: buf.byteLength,
            contentSha: wholeSha,
            lastRun: Date.now(),
            ...(ti < allMsgs.length ? { msgIndex: ti } : {}),
          };
          continue;
        }
        // 会话层：整块解析的全部角色都入列（assistant 只进 session_turns）；seq 用解析下标，重复扫描由 Store 幂等。
        for (let ti = 0; ti < allMsgs.length; ti++) pushTurn(src, rel, allMsgs[ti], ti);
        let idx = startIdx;
        let fileNew = 0;
        let stoppedByCap = false;
        for (; idx < msgs.length; idx++) {
          const m = msgs[idx];
          if (shouldStop()) {
            stoppedByCap = true;
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break;
          }
          if (fileNew >= maxPerFile) {
            stoppedByCap = true; // 记 msgIndex，下周期从该块续采
            skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
            break;
          }
          // dsh-projcache / webchat-md：hash 含 role（user/assistant 同一内容不同 hash，完整对话两角色都要）；workbuddy：按块
          const hash = (src.parser === 'dsh-projcache' || src.parser === 'webchat-md')
            ? sha256(`${m.content}|${src.name}|${rel}|${m.role}`)
            : sha256(`${m.content}|${src.name}|${rel}`);
          if (seenHashes.has(hash)) {
            deduped++; // 幂等命中不占限流/单文件名额
            continue;
          }
          seenHashes.add(hash);
          collected++;
          fileNew++;
          items.push({
            key, agent: agentFor(src, rel), role: m.role, content: stripPluginInjection(m.content),
            hash, seq: m.seq ?? idx, category: src.category,
            session_key: sessionKeyFor(src, rel, m, sessionProjectId),
          });
          markProcessed();
        }
        cursors[key] = stoppedByCap
          ? { v: CURSOR_V, offset: buf.byteLength, contentSha: wholeSha, lastRun: Date.now(), msgIndex: idx }
          : { v: CURSOR_V, offset: buf.byteLength, contentSha: wholeSha, lastRun: Date.now() };
      }
      // 每处理完一个文件让出一次事件循环（防大文件批量处理卡死主进程）
      await yieldToEventLoop();
    }
    } finally {
      stat.turns_new = Math.max(0, turns.length - turnsBefore);
      const reason = [...skipped].reverse().find((x) => x.startsWith(`${src.name}:`));
      if (reason) stat.reason = reason;
      sourceStats.push(stat);
    }
  }

  return { collected, deduped, roleSkipped, skipped, items, turns, source_stats: sourceStats, cursors, ts: Date.now() };
}

// ─── 周期对账器（§5.1 双链路补偿，可配周期，预设 5min） ───────────────────────

export interface ReconcileOptions {
  /** 周期 ms，缺省 300000（5min，§5.1 短周期对账） */
  intervalMs?: number;
  /** 每次周期调用的采集源（对象或函数：函数在每次对账前求值，支持动态扩展 agent 白名单） */
  source: ScanOptions | (() => ScanOptions);
  /** 采集完成回调（落库 + 更新游标）。抛错 = 本轮没推进，触发退避（批次41-D）。 */
  onScan: (scan: ScanResult) => Promise<void> | void;
  /** 扫描入口（缺省 scanSessionLogs；测试注入替身时与真实链路同一调用面） */
  scan?: typeof scanSessionLogs;
  /** 启动即跑一次（缺省 true，首扫全量） */
  runOnStart?: boolean;
  /** 注入定时器（测试用 fake timer；缺省 globalThis.setInterval） */
  timer?: { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (h: unknown) => void };
  /** 采集器来源标记（写审计 source） */
  sourceLabel?: string;
  /**
   * 批次41-D（P1-12）：连续失败后的指数退避倍率（`intervalMs·factor^fails`）。缺省 2。
   * 只在「本轮没推进」（onScan 抛错）时抬下次间隔，成功即回落到 `intervalMs`。
   */
  backoffFactor?: number;
  /** 批次41-D：退避间隔的上限 ms（指数增长封顶，避免无限拉长）。缺省 2h。 */
  backoffCapMs?: number;
  /**
   * 批次41-D：连续失败达到该轮数后**停自动重试**（保留手动重跑，成功即重启）。缺省 6。
   * 语义：5→10→20→40→80→120(cap) 六次递增后不再空转，避免 L0 写密钥锁定等长障时日志/错误长期刷屏。
   */
  maxConsecutiveFails?: number;
  /** 批次41-D：注入时钟（测试用 fake clock；缺省 Date.now） */
  now?: () => number;
  /** 批次41-D：本轮判为失败（onScan 抛错）后的回调（带轮数/退避间隔/原因码，绝不带正文；供主进程落 collector:backoff 动作日志） */
  onRoundFail?: (info: { fails: number; delayMs: number; reason: string }) => void;
  /** 批次41-D：连续失败达上限、停自动重试时的回调（同样只带原因码） */
  onAutoRetryStopped?: (info: { fails: number; reason: string }) => void;
  /** 批次41-D：失败后成功恢复（退避归零）时的回调 */
  onRecover?: (info: { prevFails: number }) => void;
}

export interface Reconciler {
  stop(): void;
  /** 手动触发一次对账（不等周期）；返回本次扫描结果 */
  runOnce(): Promise<ScanResult>;
  readonly intervalMs: number;
  /** 是否已停止（stop() 后为 true；供 UI 展示采集器状态） */
  readonly stopped: boolean;
  /** 最近一次扫描结果（供 UI 展示对账状态） */
  last?: ScanResult;
  /** 批次41-D：当前连续失败轮数（成功即清零） */
  readonly consecutiveFails: number;
  /** 批次41-D：是否已因连续失败达上限而停自动重试（手动重跑成功后自动重启） */
  readonly autoRetryStopped: boolean;
}

export function createReconciler(opts: ReconcileOptions): Reconciler {
  const intervalMs = opts.intervalMs ?? 300_000; // §5.1 预设 5min
  const scanFn = opts.scan ?? scanSessionLogs;
  const timer = opts.timer ?? {
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h: unknown) => globalThis.clearInterval(h as number),
  };
  // source 支持动态：每次对账前求值（函数形式），让 detector 更新白名单后周期采集自动扩展
  const resolveSource = (): ScanOptions => (typeof opts.source === 'function' ? opts.source() : opts.source);
  // 批次41-D（P1-12）：失败退避常量。指数 `intervalMs·factor^fails`，封顶 capMs；连续失败达上限即停自动重试。
  const backoffFactor = opts.backoffFactor ?? 2;
  const backoffCapMs = opts.backoffCapMs ?? 7_200_000; // 缺省 2h（任务口径「钳到上限如 2h」）
  const maxConsecutiveFails = opts.maxConsecutiveFails ?? 6;
  const now = opts.now ?? Date.now;
  let stopped = false;
  let last: ScanResult | undefined;
  let inflight: Promise<ScanResult> | null = null;
  // 批次41-D：退避状态。consecutiveFails 成功即清零；nextEligibleAt 门控心跳 tick；autoStopped 达上限停心跳
  let consecutiveFails = 0;
  let nextEligibleAt = 0;
  let autoStopped = false;
  let handle: unknown;

  /** 本轮失败原因码（绝不带正文）：取 last 里的合成占位首句，没有就 unknown */
  const roundFailReason = (): string => last?.skipped?.[0] ?? 'unknown';

  function doRunOnce(): Promise<ScanResult> {
    const p = (async () => {
      let failed = false;
      try {
        const scan = await scanFn(resolveSource());
        last = scan;
        await opts.onScan(scan);
        return scan;
      } catch (e) {
        // 本轮没推进（扫描抛错或 onScan 抛错，如 L0 写密钥锁定导致 apply 失败）
        failed = true;
        last = { collected: 0, deduped: 0, roleSkipped: 0, skipped: [`采集异常: ${String((e as Error)?.message ?? e)}`], items: [], cursors: {}, ts: now() };
        return last;
      } finally {
        inflight = null;
        noteRound(failed); // 批次41-D：无论成功失败都记账退避（手动与周期同口径）
      }
    })();
    inflight = p;
    return p;
  }

  /** 批次41-D：一轮跑完后的退避记账。失败→抬下次间隔+必要时停自动重试；成功→归零+重启心跳 */
  function noteRound(failed: boolean): void {
    if (failed) {
      consecutiveFails++;
      // 指数退避，封顶 capMs：第 N 次失败后等 min(cap, intervalMs·factor^N)
      // REQ-013 / C2：加 ±20% 抖动，避免多源采集器在同一时刻集体重试（惊群 / 429 雪崩）。
      const base = intervalMs * Math.pow(backoffFactor, consecutiveFails);
      const jitter = base * 0.2 * (Math.random() * 2 - 1);
      const delayMs = Math.min(backoffCapMs, Math.max(0, base + jitter));
      nextEligibleAt = now() + delayMs;
      opts.onRoundFail?.({ fails: consecutiveFails, delayMs, reason: roundFailReason() });
      if (!stopped && consecutiveFails >= maxConsecutiveFails && !autoStopped) {
        // 连续失败达上限：停自动重试（清心跳），只保留手动重跑入口；成功即重启
        autoStopped = true;
        timer.clearInterval(handle);
        opts.onAutoRetryStopped?.({ fails: consecutiveFails, reason: roundFailReason() });
      }
    } else {
      if (consecutiveFails > 0) opts.onRecover?.({ prevFails: consecutiveFails });
      consecutiveFails = 0;
      nextEligibleAt = 0;
      // 之前因连续失败停过、现在成功了 → 重新拉起心跳
      if (autoStopped && !stopped) {
        autoStopped = false;
        arm();
      }
    }
  }

  async function runOnce(): Promise<ScanResult> {
    if (stopped) {
      return last ?? { collected: 0, deduped: 0, roleSkipped: 0, skipped: [], items: [], cursors: {}, ts: now() };
    }
    // 已有在途对账 → 等它完成返回同一结果（不并发重入；定时器 tick 与手动 runOnce 互斥）
    if (inflight) return inflight;
    return doRunOnce();
  }

  /** 批次41-D：心跳 tick——退避窗口内直接跳过；达上限停自动重试后也跳过（只有手动重跑能再拉起来） */
  function tick(): void {
    if (stopped || autoStopped) return;
    if (now() < nextEligibleAt) return; // 处于退避窗口 → 本轮不跑
    void runOnce();
  }

  function arm(): void {
    // 心跳固定在 base intervalMs 上 tick，实际是否起跑由退避门控决定（避免改动注入定时器接口）
    handle = timer.setInterval(tick, intervalMs);
  }

  arm();

  if (opts.runOnStart !== false) {
    void runOnce(); // 启动即对账（首扫全量）
  }

  return {
    stop() {
      stopped = true;
      timer.clearInterval(handle);
    },
    runOnce,
    intervalMs,
    get stopped() {
      return stopped;
    },
    get last() {
      return last;
    },
    get consecutiveFails() {
      return consecutiveFails;
    },
    get autoRetryStopped() {
      return autoStopped;
    },
  };
}

// ─── 内置源目录探测（批次160 QUAL-07 第二批：实现已移至 sessionSources.ts，此处 import 供本模块内部使用 + re-export 保持对外 API）───
import { agentFor, type SessionLogSource } from './sessionSources.ts';
export * from './sessionSources.ts';

// ─── 与 coreWrite 的桥接（P0 主源：入库走 L0→L6 阶梯） ────────────────────────

export interface CollectorBridgeOpts {
  /** 写入器（注入 coreWrite 封装；避免循环依赖） */
  write: (input: {
    content: string;
    category: string;
    project_id: string;
    source_agent?: string;
    session_id?: string;
  }) => Promise<{ mem_id: string; dedup: { action: string } }>;
  /**
   * 把 item 的 session_key 解析成 canonical `ses_...`。
   * 缺省/未命中时回退旧的 `item.key`（兼容旧调用方与纯内存测试）。
   */
  sessionIdFor?: (item: CollectedItem) => string | undefined;
  /** 审计写口（§4.3 全链路可追溯） */
  audit?: (rec: {
    request_id: string; action: string; ts: number; project_id?: string;
    detail?: Record<string, unknown>;
  }) => Promise<void>;
  project_id?: string;
}

export interface ApplyScanResult {
  /** 真正 new 的条数（dedup 后） */
  written: number;
  /** 批次35：被 L0→L1 质量门拦下的条数（有 filtered 审计留痕，不是丢失） */
  filtered: number;
  /**
   * 2026-12-01：重复条数（本批内重复 + 库里已有完全相同的行）。
   * 采集器二次去重挡下的 + coreWrite 精确去重返回 duplicated 的都算在这里，
   * 它不是失败、也不是丢失——内容已经在库里，不需要再写一遍。
   */
  duplicated: number;
  /** 写入失败条数：调用方必须据此保留旧游标，下一轮重采（去重兜底） */
  failed: number;
  /**
   * 批次41-W：failed 里有多少是「L0 写密钥未解锁」。这类失败**不是 bug**，用户输入管理密码
   * 解锁写密钥就能解决；不拆开就只会看到 failed=N，不知道下一步该做什么（端壳据此把失败原因
   * 判成 l0_locked 并提示解锁）。恒 ≤ failed。
   */
  failed_l0_locked: number;
}

/**
 * 把采集结果写入记忆库 + 审计（source='collector'）。
 * 单条失败不阻塞整批，但必须通过返回值上报 → 调用方不得推进游标。
 */
export async function applyScanToStore(scan: ScanResult, opts: CollectorBridgeOpts): Promise<ApplyScanResult> {
  let written = 0;
  let filtered = 0;
  let duplicated = 0;
  let failed = 0;
  let failedL0Locked = 0;
  const now = Date.now();
  // 2026-12-01 二次去重（用户拍板）：同一批扫描结果里归一化后完全相同的条目只写第一条。
  // 为什么还要这一层：coreWrite 的精确去重是「入库咽喉」兜底，但采集批次常常整段重复
  // （同一份导出文件被反复扫、多站点同文），逐条走 coreWrite 会白跑加密 + 候选比对；
  // 这里先用同一把键在内存里挡掉，审计仍逐条留痕（dedup 记为 pre_batch_duplicate）。
  const seenKeys = new Set<string>();
  for (let i = 0; i < scan.items.length; i++) {
    const item = scan.items[i];
    const category = item.category ?? 'context';
    const itemKey = normalizeExactKey(item.content);
    if (itemKey.length >= EXACT_DEDUP_MIN_KEY && seenKeys.has(itemKey)) {
      duplicated++;
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}_dup`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: { source: 'collector', agent: item.agent, dedup: 'pre_batch_duplicate', hash: item.hash },
      });
      continue;
    }
    if (itemKey.length >= EXACT_DEDUP_MIN_KEY) seenKeys.add(itemKey);
    try {
      const r = await opts.write({
        content: item.content,
        category,
        project_id: opts.project_id ?? 'P1',
        source_agent: `collector:${item.agent}`,
        session_id: opts.sessionIdFor?.(item) ?? item.key,
      });
      if (r.dedup.action === 'new') written++;
      else if (r.dedup.action === 'filtered') filtered++; // 质量门拦下：已有 filtered 审计，不是丢失
      else if (r.dedup.action === 'duplicated') duplicated++; // 库里已有完全相同的行（coreWrite 精确去重）
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: { source: 'collector', agent: item.agent, dedup: r.dedup.action, mem_id: r.mem_id, hash: item.hash },
      });
      // 每 5 条让出一次事件循环（防逐条 coreWrite 的 await 链 + 内存计算长时间占死主进程）
      if ((i + 1) % 5 === 0) await yieldToEventLoop();
    } catch (e) {
      // 单条失败不阻塞整批（诚实：error 审计留痕 + 失败计数）
      failed++;
      // 批次41-W：锁定失败单独计数——原因不同，用户要做的事完全不同（解锁写密钥 vs 排查写入）
      const l0Locked = isL0LockedError(e);
      if (l0Locked) failedL0Locked++;
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}_err`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: {
          source: 'collector', agent: item.agent,
          error: String((e as Error)?.message ?? e),
          ...(l0Locked ? { l0_locked: true } : {}),
        },
      });
      if ((i + 1) % 5 === 0) await yieldToEventLoop();
    }
  }
  return { written, filtered, duplicated, failed, failed_l0_locked: failedL0Locked };
}




