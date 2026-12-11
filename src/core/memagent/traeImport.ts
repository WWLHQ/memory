// Trae 会话采集编排（密钥扫描 → 解密 → 读会话 → 转采集轮次）。
//
// 边界（诚实原则）：
//   · 这是「显式手动触发」的独立链路，不进自动采集循环——密钥只在 Trae 运行时可读，
//     解密 800MB+ 库要几十秒，不能每 5 分钟后台跑一次。
//   · 本模块只做编排；密钥扫描交给 Python 脚本（tools/trae-key-scan.py，ctypes 读进程内存），
//     解密/读会话交给 traeSqlcipher.ts / traeSessions.ts，落库由主进程注入的回调完成。
//   · 明文密钥只在内存里从扫描器传给解密函数，绝不写日志/返回 UI/落盘缓存；
//     解密出的明文库写临时目录，用完即删（removeDecrypted）。
//   · 任何一步失败都返回结构化错误，不伪造会话、不产出半解密库。

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionTurnInput } from './sessionTypes.ts';
import { buildSessionKey } from './sessionCollector.ts';
import { parseKeyFile, decryptTraeDatabase, looksLikeSqlite, removeDecrypted } from './traeSqlcipher.ts';
import { readTraeSessions } from './traeSessions.ts';

/** 扫描器 stdout 的 JSON 契约（与 tools/trae-key-scan.py 的 out() 一致） */
export interface TraeKeyScanResult {
  ok: boolean;
  enc_key?: string;
  salt?: string;
  pid?: number;
  mode?: string;
  elapsed_ms?: number;
  scanned_mb?: number;
  error?: string;
}

export interface ScanKeyDeps {
  /** Python 解释器路径；缺省 'python'（走 PATH） */
  python?: string;
  /** 扫描脚本绝对路径；缺省由调用方注入（打包后从 resources 定位） */
  script: string;
  /** 加密库绝对路径 */
  dbPath: string;
  /** 子进程超时（毫秒）；缺省 120s */
  timeoutMs?: number;
}

/**
 * spawn Python 扫描器，从 Trae 进程内存提取并用 HMAC 自校验的 enc_key。
 * 只把密钥等最小字段回传；脚本的 stderr/其它输出一律不进 UI。
 */
export function scanTraeKey(deps: ScanKeyDeps): Promise<TraeKeyScanResult> {
  return new Promise((resolve) => {
    if (!deps.script || !existsSync(deps.script)) {
      resolve({ ok: false, error: '密钥扫描器脚本不存在（安装包资源缺失）' });
      return;
    }
    if (!deps.dbPath || !existsSync(deps.dbPath)) {
      resolve({ ok: false, error: 'Trae 会话库不存在（需先启动 Trae CN 产生会话）' });
      return;
    }
    execFile(
      deps.python || 'python',
      [deps.script, '--db', deps.dbPath],
      { windowsHide: true, timeout: deps.timeoutMs ?? 120_000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) {
          const msg = String((err as { message?: unknown })?.message ?? err);
          resolve({ ok: false, error: `密钥扫描失败：${msg.slice(0, 200)}` });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout).trim()) as TraeKeyScanResult;
          resolve(parsed && typeof parsed.ok === 'boolean' ? parsed : { ok: false, error: '扫描器返回格式异常' });
        } catch {
          resolve({ ok: false, error: '扫描器返回不是 JSON（Python 环境可能异常）' });
        }
      },
    );
  });
}

/**
 * 归属账号（写进 sessions 行的租户/owner）：
 * 缺省按「本机采集」写 owner=内核用户、租户=e1/t1，与常规采集器同口径。
 * 若不写，行会落成 visibility='private' + owner=null —— 成员视角判定
 * （sessionInAccountScope：private 必须有 owner）直接读不到，卡片就成 0 会话。
 */
export interface TraeImportAccount {
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  visibility?: 'private' | 'project';
}

export interface TraeImportDeps {
  /** 加密库绝对路径 */
  dbPath: string;
  /** 扫描脚本绝对路径 */
  scriptPath: string;
  /** Python 解释器（缺省 'python'） */
  python?: string;
  /** 会话层归属 project_id（缺省 P1） */
  projectId?: string;
  /** 源名（缺省 trae-code-cn，与 AGENT_SESSION_RULES 对齐） */
  sourceAgent?: string;
  /** 归属账号；不传则按本机内核用户兜底（见 TraeImportAccount 注释） */
  account?: TraeImportAccount;
  /** 注入扫描器（测试用） */
  scanKey?: (deps: ScanKeyDeps) => Promise<TraeKeyScanResult>;
  /** 注入会话读取器（测试用；生产走 traeSessions.readTraeSessions） */
  readSessions?: (dbPath: string) => Array<{ session_id: string; title?: string; messages: Array<{ role: string; content: string; ts?: number }> }>;
  /** 注入临时目录（测试用；缺省 os.tmpdir()/trae-import-<uuid>） */
  tempDir?: string;
}

export interface TraeImportResult {
  ok: boolean;
  /** 从解密库读出的会话数（不是最终入库数） */
  sessions: number;
  /** 转出的会话轮次数 */
  turns: number;
  /** 本会话标题样例（人话，最多 3 条；不含正文） */
  samples?: string[];
  /** 密钥提取方式（hex64/raw/...，可排查字段，不含密钥值） */
  keyMode?: string;
  /** 扫描耗时与内存量（可排查字段） */
  elapsedMs?: number;
  scannedMb?: number;
  error?: string;
  /** 转换后的轮次（仅在 ok 时非空；由主进程落库） */
  prepared?: SessionTurnInput[];
}

/**
 * 把 TraeSession[] 转成统一 SessionTurnInput[]：
 *   · session_key 用 buildSessionKey(sourceAgent, 原生 session_id, projectId)，与库内其它源同口径；
 *   · source_locator 用原生 session_id（不落绝对路径，防隐私泄漏）；
 *   · 角色白名单复用 ParsedMessage.role（user/assistant），空内容跳过；
 *   · seq 用消息下标，重复扫描由 store 的 UNIQUE(session_id, seq) 幂等兜底。
 */
export function buildTraeTurns(
  sessions: Array<{ session_id: string; title?: string; messages: Array<{ role: string; content: string; ts?: number }> }>,
  sourceAgent: string,
  projectId: string,
  account?: TraeImportAccount,
): SessionTurnInput[] {
  const out: SessionTurnInput[] = [];
  // 归属字段：有值才写，避免把 undefined 塞进 SQL（会落成 null）。
  const owned = account
    ? {
        ...(account.user_id ? { owner_user_id: account.user_id } : {}),
        ...(account.team_id ? { team_id: account.team_id } : {}),
        ...(account.enterprise_id ? { enterprise_id: account.enterprise_id } : {}),
        ...(account.visibility ? { visibility: account.visibility } : {}),
      }
    : {};
  for (const s of sessions) {
    const sid = String(s.session_id ?? '').trim();
    if (!sid) continue;
    const key = buildSessionKey(sourceAgent, sid, projectId);
    // Trae 会话首页常是注入块（<system-reminder>/<uploaded_files>），不能当标题；
    // 标题挂在首个「非注入」的用户消息上，store 会优先取它。
    const injected = (text: unknown): boolean =>
      /^\s*<(system-reminder|uploaded_files|environment)\b/i.test(String(text ?? ''));
    const titleIdx = s.messages.findIndex((m) => m.role === 'user' && !injected(m.content));
    s.messages.forEach((m, idx) => {
      if (m.role !== 'user' && m.role !== 'assistant') return;
      const content = String(m.content ?? '');
      if (content.trim() === '') return;
      out.push({
        session_key: key,
        project_id: projectId,
        source_agent: sourceAgent,
        native_session_id: sid,
        source_locator: sid,
        ...owned,
        ...(idx === titleIdx && s.title ? { title: s.title } : {}),
        seq: idx,
        role: m.role,
        content,
        ...(m.ts !== undefined ? { ts: m.ts } : {}),
      });
    });
  }
  return out;
}

/**
 * 端到端编排（不落库、不碰主线程会话状态）：
 *  1) 扫描密钥（HMAC 已在扫描器内校验）
 *  2) parseKeyFile 二次校验格式
 *  3) 解密到临时明文库（HMAC 再校验一次，双保险）
 *  4) readTraeSessions 读会话
 *  5) buildTraeTurns 转轮次
 *  6) finally 删除临时库与临时目录
 * 主进程拿到 prepared 后按常规 ensureSessions + appendTurns 落库。
 */
export async function importTraeSessions(deps: TraeImportDeps): Promise<TraeImportResult> {
  const sourceAgent = deps.sourceAgent ?? 'trae-code-cn';
  const projectId = deps.projectId ?? 'P1';
  const scan = await (deps.scanKey ?? scanTraeKey)({
    script: deps.scriptPath,
    dbPath: deps.dbPath,
    python: deps.python,
  });
  if (!scan.ok || !scan.enc_key || !scan.salt) {
    return { ok: false, sessions: 0, turns: 0, error: scan.error || '密钥扫描未返回密钥' };
  }
  const parsed = parseKeyFile({ enc_key: scan.enc_key, salt: scan.salt });
  if ('error' in parsed) return { ok: false, sessions: 0, turns: 0, error: parsed.error };

  const tempDir = deps.tempDir ?? join(tmpdir(), `trae-import-${randomUUID()}`);
  try {
    mkdirSync(tempDir, { recursive: true });
    const plainDb = join(tempDir, 'trae-plain.db');
    const dec = decryptTraeDatabase(parsed.key, deps.dbPath, plainDb);
    if (!dec.ok || !dec.output) {
      return { ok: false, sessions: 0, turns: 0, error: dec.error || '解密失败' };
    }
    if (!looksLikeSqlite(plainDb)) {
      return { ok: false, sessions: 0, turns: 0, error: '解密产物不是合法 SQLite（已拒绝采集）' };
    }

    const sessions = (deps.readSessions ?? readTraeSessions)(plainDb);
    const prepared = buildTraeTurns(sessions, sourceAgent, projectId, deps.account);
    return {
      ok: true,
      sessions: sessions.length,
      turns: prepared.length,
      ...(sessions.length > 0 ? { samples: sessions.slice(0, 3).map((s) => s.title || s.session_id) } : {}),
      keyMode: scan.mode,
      elapsedMs: scan.elapsed_ms,
      scannedMb: scan.scanned_mb,
      prepared,
    };
  } catch (e) {
    return { ok: false, sessions: 0, turns: 0, error: `采集编排异常：${String((e as Error)?.message ?? e)}` };
  } finally {
    // 明文密钥与解密库用完即删：删库文件 + 临时目录，绝不残留。
    removeDecrypted(join(tempDir, 'trae-plain.db'));
    if (deps.tempDir === undefined) {
      try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* 清理失败不抛 */ }
    }
  }
}
