/**
 * recall-gateway 核心逻辑（R-10 抽出，供主脚本与单测共用；无顶层副作用可安全 import）。
 * R-10 判据：
 * - 类型化错误：输入校验 400（非法 JSON）/ 413（超限）与传输层 502 分开，不再全部 502；
 * - forward 单次 settle：resolve/reject/close/error 各路只生效一次，杜绝悬挂或二次回包；
 * - 客户端提前断开（res.close 且未写完 / req.aborted）→ 销毁上游连接并收口。
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export class GatewayHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readJson(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new GatewayHttpError(413, 'body too large');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch {
      throw new GatewayHttpError(400, 'invalid json');
    }
  }
  return { text, json };
}

export function forward(req, res, upstream, bodyText, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(req.url || '/', upstream);
    const client = u.protocol === 'https:' ? httpsRequest : httpRequest;
    const outHeaders = { ...headers };
    delete outHeaders.host;
    delete outHeaders['content-length'];
    delete outHeaders['accept-encoding']; // 让上游返回未压缩流，避免透传时解压
    if (bodyText !== undefined) outHeaders['content-length'] = Buffer.byteLength(bodyText);
    // R-10：单次 settle——resolve/reject 只生效一次
    let settled = false;
    const settleOk = () => { if (!settled) { settled = true; resolve(); } };
    const settleErr = (e) => { if (!settled) { settled = true; reject(e); } };
    const proxy = client(u, { method: req.method, headers: outHeaders }, (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res); // 流式原样透传（SSE 不缓冲、不改写）
      upRes.on('end', settleOk);
      upRes.on('aborted', () => settleErr(new Error('upstream response aborted')));
      upRes.on('error', settleErr);
    });
    // 客户端提前断开：销毁上游连接并按已收口结束（不再等上游，也不产生未处理流事件）
    const onClientGone = () => { proxy.destroy(); settleOk(); };
    res.on('close', () => { if (!res.writableEnded) onClientGone(); });
    req.on('aborted', onClientGone);
    proxy.on('error', settleErr);
    proxy.setTimeout(120000, () => proxy.destroy(new Error('upstream timeout')));
    if (bodyText !== undefined) proxy.write(bodyText);
    proxy.end();
  });
}
