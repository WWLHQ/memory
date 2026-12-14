import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const ENDPOINT = process.env.MEMAGENT_ENDPOINT || 'http://127.0.0.1:8204/mcp';
const CLIENT_ID = 'scnet-sidepanel-prototype';
const PORT = Number(process.env.PORT || 4177);
const PROJECT_ID = process.env.MEMAGENT_PROJECT || 'P1';

let sessionId = null;
let sessionPromise = null;
let lastRecall = null;

function readToken() {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const pointer = join(appData, 'MultiAgent Memory', 'data-root.json');
  if (!existsSync(pointer)) throw new Error('未找到 MultiAgent Memory 数据根指针');
  const parsed = JSON.parse(readFileSync(pointer, 'utf8'));
  const root = typeof parsed?.root === 'string' ? parsed.root.trim() : '';
  if (!root) throw new Error('数据根指针缺少 root');
  for (const file of [join(root, 'keys', 'mcp-token.txt'), join(root, 'mcp-token.txt')]) {
    if (!existsSync(file)) continue;
    const token = readFileSync(file, 'utf8').trim();
    if (token) return token;
  }
  throw new Error('未找到 mcp-token.txt');
}

function parseRpcBody(text, contentType) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (String(contentType || '').includes('text/event-stream')) {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try { return JSON.parse(payload); } catch { /* try next data line */ }
    }
    return null;
  }
  try { return JSON.parse(raw); } catch { return null; }
}

async function postRpc(body, token, withSession = true) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
    'x-memagent-client': CLIENT_ID,
    'x-memagent-render': 'fold-flat',
  };
  if (withSession && sessionId) headers['mcp-session-id'] = sessionId;
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  const rpc = parseRpcBody(text, response.headers.get('content-type'));
  const nextSession = response.headers.get('mcp-session-id');
  if (nextSession) sessionId = nextSession;
  if (response.status === 401) throw new Error('记忆库令牌无效或已轮换（401）');
  if (!response.ok) throw new Error(`记忆库返回 HTTP ${response.status}`);
  if (!rpc) throw new Error('记忆库返回无法解析的响应');
  if (rpc.error) throw new Error(String(rpc.error.message || 'MCP 调用失败'));
  return rpc;
}

async function ensureSession(token) {
  if (sessionId) return;
  if (!sessionPromise) {
    sessionPromise = (async () => {
      await postRpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: CLIENT_ID, version: '1.0.0' },
        },
      }, token, false);
      await postRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, token, true);
    })().finally(() => { sessionPromise = null; });
  }
  await sessionPromise;
}

function extractDisplay(rpc) {
  const structured = rpc?.result?.structuredContent;
  const display = structured?.display;
  if (display && typeof display.markdown === 'string') return display;
  const content = Array.isArray(rpc?.result?.content) ? rpc.result.content : [];
  for (const item of content) {
    if (!item || typeof item.text !== 'string') continue;
    try {
      const parsed = JSON.parse(item.text);
      if (parsed?.display?.markdown) return parsed.display;
    } catch { /* not JSON */ }
  }
  return null;
}

async function recall(query) {
  const token = readToken();
  await ensureSession(token);
  const rpc = await postRpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'recall_memory',
      arguments: { query, project_id: PROJECT_ID, top_k: 6 },
    },
  }, token, true);
  const display = extractDisplay(rpc);
  if (!display) throw new Error('召回成功但响应里没有 display.markdown');
  const structured = rpc?.result?.structuredContent;
  const requestId = typeof structured?.request_id === 'string' ? structured.request_id : null;
  const hits = Array.isArray(structured?.hits)
    ? structured.hits.map((hit, index) => ({
        order: index + 1,
        mem_id: typeof hit?.mem_id === 'string' ? hit.mem_id : '',
        label: typeof hit?.content === 'string' ? hit.content.slice(0, 180) : '',
      })).filter((hit) => hit.mem_id)
    : [];
  lastRecall = { requestId, hits };
  return {
    ok: true,
    project: PROJECT_ID,
    mode: display.mode ?? 'unknown',
    markdown: display.markdown,
    line: display.line ?? null,
    request_id: requestId,
    hits,
  };
}

function feedbackPayload(rpc) {
  if (rpc?.result?.isError) {
    const text = Array.isArray(rpc.result.content)
      ? rpc.result.content.find((item) => item && typeof item.text === 'string')?.text
      : '';
    try {
      const parsed = JSON.parse(text || '');
      return { ok: false, error: parsed?.error || '记忆库拒绝了这次反馈' };
    } catch {
      return { ok: false, error: '记忆库拒绝了这次反馈' };
    }
  }
  const structured = rpc?.result?.structuredContent;
  if (structured && structured.ok === false) return { ok: false, error: structured.error || structured.reason || '记忆库拒绝了这次反馈' };
  const content = Array.isArray(rpc?.result?.content) ? rpc.result.content : [];
  for (const item of content) {
    if (!item || typeof item.text !== 'string') continue;
    try {
      const parsed = JSON.parse(item.text);
      if (parsed && parsed.ok === false) return { ok: false, error: parsed.error || parsed.reason || '记忆库拒绝了这次反馈' };
    } catch { /* not JSON */ }
  }
  return { ok: true, value: structured ?? null };
}

async function feedback(input) {
  const memId = typeof input?.mem_id === 'string' ? input.mem_id.trim() : '';
  const verdictRaw = typeof input?.verdict === 'string' ? input.verdict.trim() : '';
  const order = Number.parseInt(String(input?.order ?? ''), 10);
  const requestId = typeof input?.request_id === 'string' ? input.request_id.trim() : '';
  const verdict = /^(useful|confirm|up|yes)$/i.test(verdictRaw)
    ? 'confirm'
    : /^(useless|reject|down|no)$/i.test(verdictRaw)
      ? 'reject'
      : null;
  if (!memId) throw new Error('缺少 mem_id');
  if (!verdict) throw new Error('verdict 只接受 useful / useless');
  if (!Number.isSafeInteger(order) || order < 1) throw new Error('缺少合法的 order');
  if (!lastRecall || !lastRecall.requestId || !requestId || requestId !== lastRecall.requestId) {
    throw new Error('召回已过期，请先重新召回再反馈');
  }
  const hit = lastRecall.hits.find((item) => item.mem_id === memId && item.order === order);
  if (!hit) throw new Error('该条不在本次召回结果中');
  const token = readToken();
  await ensureSession(token);
  const rpc = await postRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'feedback',
      arguments: {
        mem_id: memId,
        verdict,
        event_mode: true,
        source: 'recall_card',
        recall_id: requestId,
      },
    },
  }, token, true);
  const result = feedbackPayload(rpc);
  if (!result.ok) throw new Error(result.error);
  return { ok: true, message: `已记录：第 ${order} 条标记${verdict === 'confirm' ? '有用' : '没用'}` };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      const html = readFileSync(join(ROOT, 'index.html'));
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
      });
      res.end(html);
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message || error) });
    }
    return;
  }
  if (url.pathname === '/api/recall') {
    const query = (url.searchParams.get('q') || '').trim() || 'SCNet 聊天内折叠卡 复盘 记忆召回';
    try {
      sendJson(res, 200, await recall(query));
    } catch (error) {
      sendJson(res, 502, { ok: false, error: String(error?.message || error) });
    }
    return;
  }
  if (url.pathname === '/api/feedback') {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return; }
    try {
      const body = await readJson(req);
      sendJson(res, 200, await feedback(body));
    } catch (error) {
      sendJson(res, 400, { ok: false, error: String(error?.message || error) });
    }
    return;
  }
  if (url.pathname === '/api/health') {
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 404, { ok: false, error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`recall-sidepanel listening on http://127.0.0.1:${PORT}`);
});
