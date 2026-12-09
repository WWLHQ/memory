// 跨 iframe 登录态共享（会话存储）—— REQ-005 T11 补充
// 旧实现把 sessionId 长期写 localStorage：XSS 或本机其它页面脚本一旦读到，就能在 12 小时有效期内
// 直接冒用登录态。现在改为**每个标签页自己的 sessionStorage**：
//   - login 成功后写 sessionStorage（关闭窗口/标签即清），并记录 12 小时过期时间；
//   - 旧 localStorage 里的历史值只迁移一次，迁移后立即删除，不再长期驻留；
//   - Overview 的 iframe 与主窗口同源但 sessionStorage 不共享，用 BroadcastChannel + postMessage
//     在登录/登出时同步；刷新 iframe 会向父窗口索取当前会话。
// 权限判定仍在主进程/后端：这里只决定「客户端带哪个 sessionId」，不产生任何身份。
import { useEffect, useRef } from 'react';
import { SESSION_STORAGE_KEY as KEY } from '../../shared/sessionKey.ts';

/** 与服务端会话有效期一致（12 小时）；过期即视为未登录，避免继续携带失效/被盗令牌。 */
export const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const EXPIRES_KEY = `${KEY}:expires`;
const CHANNEL_NAME = 'mam-session-v1';
const SESSION_CHANGED_EVENT = 'mam:session-changed';
const SESSION_REQUEST = 'mam-session-request';
const SESSION_SET = 'mam-session-set';
const SESSION_CLEAR = 'mam-session-clear';

let memorySid: string | null = null;
let channel: BroadcastChannel | null = null;
let channelReady = false;

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function legacyStore(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function notify(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  } catch { /* 非浏览器环境 */ }
}

function expiresAt(store: Storage): number | null {
  try {
    const raw = store.getItem(EXPIRES_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function put(store: Storage, sid: string): void {
  try {
    store.setItem(KEY, sid);
    store.setItem(EXPIRES_KEY, String(Date.now() + SESSION_MAX_AGE_MS));
  } catch { /* 配额/隐私模式：内存值仍可用 */ }
}

function drop(store: Storage): void {
  try {
    store.removeItem(KEY);
    store.removeItem(EXPIRES_KEY);
  } catch { /* ignore */ }
}

function adopt(sid: string, broadcast: boolean): void {
  memorySid = sid;
  const store = sessionStore();
  if (store) put(store, sid);
  // 迁移/清理：localStorage 只保留历史兼容读取，绝不继续写入新的会话令牌。
  const legacy = legacyStore();
  if (legacy) drop(legacy);
  if (broadcast) broadcastSession(SESSION_SET, sid);
  notify();
}

function broadcastSession(type: string, sid?: string): void {
  ensureChannel();
  try {
    channel?.postMessage({ type, sid });
  } catch { /* channel 关闭 */ }
}

function ensureChannel(): void {
  if (channelReady || typeof BroadcastChannel === 'undefined') return;
  channelReady = true;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; sid?: unknown } | null;
      if (!data) return;
      if (data.type === SESSION_SET && typeof data.sid === 'string' && data.sid) {
        adopt(data.sid, false);
      } else if (data.type === SESSION_CLEAR) {
        memorySid = null;
        const store = sessionStore();
        if (store) drop(store);
        notify();
      }
    };
  } catch {
    channel = null;
  }
}

/** 父窗口 → iframe 的登录态同步（BroadcastChannel 不可用时的兜底，也可让新 iframe 快速拿到会话）。 */
function installWindowBridge(): void {
  if (typeof window === 'undefined' || window.parent === window) return;
  const request = () => {
    try {
      window.parent.postMessage({ type: SESSION_REQUEST }, location.origin);
    } catch { /* ignore */ }
  };
  request();
  // 2026-12-09：iframe 常在登录之前就已加载（首屏就是它），那一次索取必然落空。
  // 以后每次页面重新可见/从缓存恢复都再问一次父窗口，否则只能一直显示「请先登录」。
  window.addEventListener('pageshow', request);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !getStoredSessionId()) request();
  });
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== location.origin) return;
    const data = e.data as { type?: string; sid?: unknown } | null;
    if (data?.type === SESSION_SET && typeof data.sid === 'string' && data.sid) adopt(data.sid, false);
    if (data?.type === SESSION_CLEAR) {
      memorySid = null;
      const store = sessionStore();
      if (store) drop(store);
      notify();
    }
  });
}

// 主窗口响应 iframe 的索取请求。
if (typeof window !== 'undefined' && window.parent === window) {
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== location.origin) return;
    const data = e.data as { type?: string } | null;
    if (data?.type !== SESSION_REQUEST) return;
    const sid = getStoredSessionId();
    if (sid) {
      try { (e.source as Window | null)?.postMessage({ type: SESSION_SET, sid }, e.origin); } catch { /* ignore */ }
    }
  });
}

installWindowBridge();
// 2026-12-09：每一帧都要订阅频道。此前只有「发送方」在广播时才建频道，
// 接收方从不订阅 → 登录发生在 iframe 加载之后时，iframe 永远收不到 SESSION_SET。
ensureChannel();

export function getStoredSessionId(): string | null {
  const store = sessionStore();
  if (store) {
    const sid = store.getItem(KEY);
    if (sid) {
      const exp = expiresAt(store);
      if (exp != null && Date.now() >= exp) {
        drop(store);
        memorySid = null;
        return null;
      }
      memorySid = sid;
      return sid;
    }
  }
  // 历史 localStorage 值：迁移到 sessionStorage 后立刻删除长期副本。
  const legacy = legacyStore();
  const old = legacy?.getItem(KEY);
  if (old) {
    adopt(old, true);
    return old;
  }
  return memorySid;
}

export function storeSessionId(sid: string): void {
  if (!sid) return;
  adopt(sid, true);
}

export function clearStoredSessionId(): void {
  memorySid = null;
  const store = sessionStore();
  if (store) drop(store);
  const legacy = legacyStore();
  if (legacy) drop(legacy);
  broadcastSession(SESSION_CLEAR);
  notify();
}

/** 判断当前跨 iframe 是否已有活跃 session。测试时可调用 setTestOverride(true) 强制返回 true */
let _testOverride = false;
export function setTestOverride(on: boolean): void {
  _testOverride = on;
}
export function hasActiveSession(): boolean {
  if (_testOverride) return true;
  return !!getStoredSessionId();
}

/**
 * 返回一个"权威 session_id"（主窗口/iframe 共享）或 null。
 * 调用方可将该值注入 useLoginMirror 的 login 回调查询（通过 X-Auth-Session 头）。
 */
export function useCrossTabAuth() {
  const sidRef = useRef<string | null>(getStoredSessionId());
  useEffect(() => {
    sidRef.current = getStoredSessionId();
    const onStore = () => { sidRef.current = getStoredSessionId(); };
    window.addEventListener('storage', onStore);
    window.addEventListener(SESSION_CHANGED_EVENT, onStore);
    return () => {
      window.removeEventListener('storage', onStore);
      window.removeEventListener(SESSION_CHANGED_EVENT, onStore);
    };
  }, []);
  return sidRef.current;
}

export { SESSION_CHANGED_EVENT };
