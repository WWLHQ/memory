// B-25/B-26/B-27 回归：webchat-exporter background.js 的签名持久化、异步消息桥接与重置编排。
// background.js 是 Service worker 脚本（importScripts + chrome.*），只能在 Node 里用替身加载：
// 文件末尾的测试接缝 __webchatExporterTest 暴露真实实现，这里跑的就是生产代码而不是另抄一份。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const BG_PATH = join(here, '..', '..', 'browser-extension', 'webchat-exporter', 'background.js');

/** 内存版 chrome.storage.local（读 null 返回整本账，与真实语义一致）。 */
function makeStorage(overrides = {}) {
  const data = new Map();
  const api = {
    async get(keys) {
      if (overrides.get) return overrides.get(keys);
      if (keys === null || keys === undefined) {
        const out = {};
        for (const [k, v] of data) out[k] = v;
        return out;
      }
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (data.has(k)) out[k] = data.get(k);
      }
      return out;
    },
    async set(patch) {
      if (overrides.set) return overrides.set(patch);
      for (const k of Object.keys(patch)) data.set(k, patch[k]);
    },
  };
  return { api, data };
}

function loadBg(storageOverrides = {}) {
  const storage = makeStorage(storageOverrides);
  // 加载真实 core.js（纯逻辑层，无浏览器 API），保证 safeDownloadSubdir / fileNameFor 与生产同源
  const corePath = join(here, '..', '..', 'browser-extension', 'webchat-exporter', 'shared', 'core.js');
  new Function(readFileSync(corePath, 'utf8'))();
  const source = readFileSync(BG_PATH, 'utf8');
  const chromeStub = {
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
    },
    alarms: { onAlarm: { addListener() {} } }, // 不给 create → ensureAlarm 顶部守卫直接返回
    storage: { local: storage.api },
  };
  new Function('importScripts', 'chrome', source)(() => {}, chromeStub);
  const seam = globalThis.__webchatExporterTest;
  assert.ok(seam, 'background.js 应通过测试接缝暴露内部函数');
  return { seam, storage };
}

/* ---------------- B-25：writeStoredSig 必须回报持久化结果 ---------------- */

test('B-25 签名写入成功返回 true，且真的写进了 storage', async () => {
  const { seam, storage } = loadBg();
  const ok = await seam.writeStoredSig('webchatExporter:sig:v2:/deepseek/x', 'sig-1');
  assert.equal(ok, true);
  assert.equal(storage.data.get('webchatExporter:sig:v2:/deepseek/x'), 'sig-1');
});

test('B-25 storage 写失败时返回 false，不再吞掉异常假装成功', async () => {
  const { seam } = loadBg({ set: () => { throw new Error('配额不足'); } });
  const ok = await seam.writeStoredSig('webchatExporter:sig:v2:/deepseek/x', 'sig-1');
  assert.equal(ok, false);
});

test('B-25 空键/空签名不写入也不报失败', async () => {
  const { seam } = loadBg();
  assert.equal(await seam.writeStoredSig('', 'sig'), true);
  assert.equal(await seam.writeStoredSig('k', ''), true);
});

/* ---------------- B-26：异步消息桥接恰好回一次 ---------------- */

test('B-26 respondAsync 成功时恰好回一次、带回原值', async () => {
  const { seam } = loadBg();
  const responses = [];
  seam.respondAsync((r) => responses.push(r), Promise.resolve({ ok: true, message: 'done' }));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(responses, [{ ok: true, message: 'done' }]);
});

test('B-26 respondAsync 失败时也回一次 {ok:false, reason}，弹窗不再永久忙等', async () => {
  const { seam } = loadBg();
  const responses = [];
  seam.respondAsync((r) => responses.push(r), Promise.reject(new Error('boom')));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(responses.length, 1);
  assert.equal(responses[0].ok, false);
  assert.match(responses[0].reason, /boom/);
});

/* ---------------- B-27：clearExportAccounts 结构化结果 ---------------- */

test('B-27 清账成功返回 {ok:true, cleared:N} 并真的写空', async () => {
  const { seam, storage } = loadBg();
  storage.data.set('webchatExporter:sig:v2:/site/a', 'sig-a');
  storage.data.set('webchatExporter:sig:v2:/site/b', 'sig-b');
  storage.data.set('webchatExporter:historyProgress:v1:site', { labels: ['x'], at: 1 });
  storage.data.set('unrelated:key', 'keep-me');
  const r = await seam.clearExportAccounts();
  assert.deepEqual(r, { ok: true, cleared: 3 });
  assert.equal(storage.data.get('webchatExporter:sig:v2:/site/a'), '');
  assert.equal(storage.data.get('webchatExporter:sig:v2:/site/b'), '');
  const progress = storage.data.get('webchatExporter:historyProgress:v1:site');
  assert.deepEqual(progress.labels, []);
  assert.equal(progress.cleared, true);
  assert.equal(storage.data.get('unrelated:key'), 'keep-me');
});

test('B-27 读账失败返回 {ok:false, reason}，区分「没有记录」和「清理失败」', async () => {
  const { seam } = loadBg({ get: () => { throw new Error('EACCES'); } });
  const r = await seam.clearExportAccounts();
  assert.equal(r.ok, false);
  assert.equal(r.cleared, 0);
  assert.match(r.reason, /读去重账失败.*EACCES/);
});

test('B-27 写入清空结果失败同样返回 {ok:false, reason}', async () => {
  const { seam, storage } = loadBg({ set: () => { throw new Error('disk full'); } });
  storage.data.set('webchatExporter:sig:v2:/site/a', 'sig-a');
  const r = await seam.clearExportAccounts();
  assert.equal(r.ok, false);
  assert.match(r.reason, /写入清空结果失败.*disk full/);
});

/* ---------------- B-27：重置编排——去重账没清成功必须中止重导 ---------------- */

test('B-27 去重账清理失败时中止重导并如实报告，不再谎报重置成功', async () => {
  const { seam } = loadBg();
  const runHistorySites = async () => {
    throw new Error('不应走到重导：' + 'runHistorySites must not run');
  };
  const orig = { ...seam.resetHooks };
  seam.resetHooks.callHostClear = async () => ({ ok: true, deleted: 3, deletedAudit: 0, sites: ['DeepSeek'] });
  seam.resetHooks.clearExportAccounts = async () => ({ ok: false, cleared: 0, reason: 'storage down' });
  seam.resetHooks.clearPageLegacySig = async () => 0;
  seam.resetHooks.runHistorySites = runHistorySites;
  try {
    const r = await seam.resetExportsAndReexport();
    assert.equal(r.ok, false);
    assert.match(r.message, /已清空旧导出 3 份/);
    assert.match(r.message, /去重账没有重置成功/);
    assert.match(r.message, /storage down/);
    assert.match(r.message, /中止/);
  } finally {
    Object.assign(seam.resetHooks, orig);
  }
});

test('B-27 全部成功时走完编排并报告清了什么', async () => {
  const { seam } = loadBg();
  const orig = { ...seam.resetHooks };
  let historyRan = false;
  seam.resetHooks.callHostClear = async () => ({ ok: true, deleted: 5, deletedAudit: 2, sites: ['DeepSeek', '豆包'] });
  seam.resetHooks.clearExportAccounts = async () => ({ ok: true, cleared: 7 });
  seam.resetHooks.clearPageLegacySig = async () => 1;
  seam.resetHooks.runHistorySites = async () => { historyRan = true; return { exported: 2, messages: [], pending: 0 }; };
  try {
    const r = await seam.resetExportsAndReexport();
    assert.equal(r.ok, true);
    assert.equal(historyRan, true);
    assert.match(r.message, /已清空旧导出 5 份（2 个站点目录）/);
    assert.match(r.message, /审计快照 2 份/);
    assert.match(r.message, /已重置去重账 7 项、页面旧指纹 1 条/);
    assert.match(r.message, /已重新导出 2 份/);
  } finally {
    Object.assign(seam.resetHooks, orig);
  }
});

test('B-27 宿主清空失败仍中止在第一步（不清文件不清账）', async () => {
  const { seam } = loadBg();
  const orig = { ...seam.resetHooks };
  seam.resetHooks.callHostClear = async () => ({ ok: false, reason: '读不到 runtime.json' });
  seam.resetHooks.clearExportAccounts = async () => { throw new Error('不应清账'); };
  try {
    const r = await seam.resetExportsAndReexport();
    assert.equal(r.ok, false);
    assert.match(r.message, /没有清空旧导出/);
    assert.match(r.message, /读不到 runtime\.json/);
  } finally {
    Object.assign(seam.resetHooks, orig);
  }
});

/* ---------------- 兜底下载子目录可指定 ---------------- */

test('兜底下载子目录：默认 chat-exports；弹窗设置优先；非法路径回落安全值', async () => {
  const { seam, storage } = loadBg();
  assert.equal(await seam.readDownloadSubdir(), 'chat-exports');

  storage.data.set(seam.DOWNLOAD_SUBDIR_KEY, 'my-exports');
  assert.equal(await seam.readDownloadSubdir(), 'my-exports');

  storage.data.set(seam.DOWNLOAD_SUBDIR_KEY, '../../evil');
  assert.equal(await seam.readDownloadSubdir(), 'chat-exports');
});

/* ---------------- 2026-12-26：缺时间修复 → 重导保留原始时间 ---------------- */

test('重导请求保留原始导出时间，同一个请求 id 不重复重导', async () => {
  const { seam, storage } = loadBg();
  const url = 'https://chat.deepseek.com/a/chat/s/1';
  const original = Date.parse('2026-12-26T09:00:00+08:00');
  const nowIso = new Date().toISOString();
  const kept = seam.preserveExportTime({ url, exportedAt: nowIso }, { [url]: original });
  assert.equal(kept.exportedAt, new Date(original).toISOString());
  assert.equal(seam.preserveExportTime({ url: 'https://other', exportedAt: nowIso }, { [url]: original }).exportedAt, nowIso);

  const req = { id: 'req-preserve-1', at: Date.now(), preserveAt: { [url]: original } };
  const first = await seam.handleReexportRequest(req);
  assert.equal(first.handled, true);
  assert.equal(storage.data.get('webchatExporter:reexportRequestId:v1'), 'req-preserve-1');
  assert.equal((await seam.handleReexportRequest(req)).handled, false);
});
