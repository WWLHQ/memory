// 客户端软件运行态探测（T6）：按真实进程可执行文件名判断客户端是否在运行。
// 只收录能确认真实 exe 名的客户端（含桌面版 Claude Code / Codex）；Gemini CLI / Qwen 暂无可信桌面进程 → 不收录。
import { execFile } from 'node:child_process';

/** RISK-04：子进程一律走异步 execFile（不再 execSync 卡主进程事件循环）。 */
function execFileOutput(file: string, args: readonly string[], timeout: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'buffer', windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout), 'utf8'));
    });
  });
}

/** 客户端 id → 具体进程可执行文件名（小写比较）。未列出的客户端不判运行态。
 *  deepseek harness 随宿主 Qoder 运行 → 与 qoder-cn 同一进程。 */
export const CLIENT_PROCESS_NAMES: Record<string, readonly string[]> = {
  // 2026-11-28 实测纠错：真实可执行文件名与旧白名单不符（本机 tasklist 为 "Qoder CN.exe"
  // 与 "WorkBuddy-app.exe"），旧白名单按 qoder.exe / workbuddy.exe 精确比对 → 应用明明开着也全报「未启动」。
  // 现在按「归一化后的完整进程名」比对，两个变体都收，且不是子串匹配（codex-windows-sandbox-service 不算 codex）。
  'qoder-cn': ['qoder cn', 'qoder'],
  'claude-code': ['claude'],
  'codex': ['codex'],
  'trae-cn': ['trae cn', 'trae'],
  // 2026-12-06 实机：SCNet 客户端主进程是「计算服务.exe」（D:\Program Files\scnet-client）。
  // 旧表没有它 → 面板只能显示「不可测」；补上真实进程名后按进程判定已启动/未启动。
  'scnet': ['计算服务', 'scnet-client', 'scnet'],
  'cursor': ['cursor'],
  'workbuddy': ['workbuddy-app', 'workbuddy'],
  'zcode': ['zcode'],
  'deepseek-harness': ['qoder cn', 'qoder'],
  // 2026-12-13 实机：商店版 Hermes Agent（MSIX）进程名是「Hermes Agent」；
  // CN 桌面端是「hermes-agent-cn-desktop」（Electron 产品名变量一并收）。两者精确比对、互不串行。
  'hermes-agent': ['hermes agent'],
  'hermes': ['hermes-agent-cn-desktop', 'hermes agent cn desktop'],
};

/** 归一化进程名：去首尾空白、去 .exe 后缀、小写、压缩连续空格（"Qoder CN.exe" → "qoder cn"）。 */
export function normalizeProcessName(name: string): string {
  return name.trim().replace(/\.exe$/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 纯函数：给定当前进程名列表，返回各桌面客户端的运行态；未映射的客户端不在结果里。 */
export function matchRunningClients(processNames: readonly string[]): Record<string, boolean> {
  const set = new Set(
    processNames.map(normalizeProcessName).filter((n) => n.length > 0),
  );
  const out: Record<string, boolean> = {};
  for (const [id, exes] of Object.entries(CLIENT_PROCESS_NAMES)) {
    out[id] = exes.some((exe) => set.has(normalizeProcessName(exe)));
  }
  return out;
}

/** 解析 `tasklist /FO CSV /NH`：每行第一个 CSV 字段即映像名。 */
export function parseTasklistCsv(text: string): string[] {
  return text.split(/\r?\n/)
    .map((line) => /^"([^"]+)"/.exec(line.trim())?.[1] ?? '')
    .filter((n) => n.length > 0);
}

/**
 * 列出当前进程名（失败不抛：返回空数组，扫描照常）。
 * 2026-12-06 实机纠错：Windows `tasklist` 按系统 OEM 代码页输出（本机 GBK），
 * 直接按 UTF-8 解码会把「计算服务.exe」变成乱码 → SCNet 明明开着仍显示「未启动」。
 * 首选 PowerShell 并以 UTF-8 输出（约 190ms）；不可用时回退 tasklist + GBK 解码。
 */
export async function listProcessNames(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      try {
        const out = (await execFileOutput('powershell', [
          '-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Process | ForEach-Object { $_.ProcessName }',
        ], 4000)).toString('utf8');
        const names = out.split(/\r?\n/).map((n) => n.trim()).filter((n) => n.length > 0);
        if (names.length > 0) return names;
      } catch {
        // PowerShell 不可用：回退 tasklist（保持旧路径可用）
      }
      const buf = await execFileOutput('tasklist', ['/FO', 'CSV', '/NH'], 4000);
      let text: string;
      try {
        text = new TextDecoder('gbk').decode(buf);
      } catch {
        text = buf.toString('utf8');
      }
      return parseTasklistCsv(text);
    }
    const out = (await execFileOutput('ps', ['-A', '-o', 'comm='], 4000)).toString('utf8');
    return out.split(/\r?\n/)
      .map((l) => l.trim().split('/').pop() ?? '')
      .filter((n) => n.length > 0);
  } catch {
    return [];
  }
}

/**
 * 进程表缓存（2026-11-22 启动提速）：进程探测是异步子进程，实测单次约 0.45–0.5s；
 * 运行态只用于展示，10s 内的结果足够准；失败（空表）不缓存，下次照常重试。
 * RISK-04：并发调用共享同一个在途探测（in-flight 合并），避免多处同时拉起 tasklist。
 */
const PROCESS_CACHE_MS = 10_000;
let processCache: { at: number; value: Record<string, boolean> } | null = null;
let processInflight: Promise<Record<string, boolean>> | null = null;

/** 探测桌面客户端运行态（仅主进程用）；失败返回 {} → UI 不显示运行态。 */
export async function probeRunningClients(opts: {
  now?: number;
  lister?: () => string[] | Promise<string[]>;
} = {}): Promise<Record<string, boolean>> {
  const now = opts.now ?? Date.now();
  if (!opts.lister && processCache && now - processCache.at < PROCESS_CACHE_MS) return processCache.value;
  if (processInflight) return processInflight;
  const run = (async (): Promise<Record<string, boolean>> => {
    const names = await (opts.lister ?? listProcessNames)();
    if (names.length === 0) return {};
    const value = matchRunningClients(names);
    processCache = { at: now, value };
    return value;
  })();
  processInflight = run;
  try {
    return await run;
  } finally {
    if (processInflight === run) processInflight = null;
  }
}

/** 测试用：清空进程表缓存 */
export function resetProcessCache(): void {
  processCache = null;
  processInflight = null;
}


