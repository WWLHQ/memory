// TC（接真实后端 · T13）：真实后端 HTTP 服务往返 + 持久化
// 批次26 P0-5：写端点要求真实会话（x-session-id；密钥类/删除需 admin），GET /audit 脱敏本机路径。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from '../server.ts';
import type { AgentProbe } from '../service.ts';
import type { TenantContext } from '../../types/home.ts';

/** 测试注入真实探测（命中本机安装证据；server 默认探测会扫真机，测试必须可复现） */
const probeOk: AgentProbe = (names) =>
  new Map(names.map((n) => [n, { ok: true, reason: `命中「${n}」本机安装证据（测试注入）` }]));

const VALID = {
  agent_name: 'a1',
  priority: 'P0',
  tenantManual: false,
  mcpTools: {
    recall_memory: { project_id: 'P1' },
    write_memory: { project_id: 'P1' },
    get_preferences: { user_id: 'u1' },
  },
  channels: { webhook: true, apiPull: true },
  apiKeyPlaintext: null,
  circuit: 'CLOSED',
};

function tmpData() {
  return join(mkdtempSync(join(tmpdir(), 'ab-')), 'agent-onboard.json');
}

/** 批次26：会话门禁注入（fail-closed——server 无 getSession 时写端点一律 401） */
function fakeSessions() {
  const map = new Map<string, TenantContext>();
  const adminSid = 'sid-admin';
  const memberSid = 'sid-member';
  map.set(adminSid, { enterprise_id: 'e1', team_id: 't1', user_id: 'admin-1', perspective: 'team', session_id: adminSid, role: 'admin' });
  map.set(memberSid, { enterprise_id: 'e1', team_id: 't1', user_id: 'member-1', perspective: 'team', session_id: memberSid, role: 'member' });
  return {
    map, adminSid, memberSid,
    getSession: (sid: string | undefined) => (sid ? map.get(sid) ?? null : null),
  };
}

test('P2-18：GET 纯读不触发 persist()（不因查询重写账本文件）', async () => {
  const dataFile = tmpData();
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  const auth = { 'content-type': 'application/json', 'x-session-id': s.adminSid };
  try {
    await fetch(baseOf(h) + '/agents', { method: 'POST', headers: auth, body: JSON.stringify(VALID) });
    const beforeMtime = statSync(dataFile).mtimeMs;
    const beforeBody = readFileSync(dataFile, 'utf8');
    await new Promise((r) => setTimeout(r, 30));
    const cards = await fetch(baseOf(h) + '/agents', { headers: auth });
    assert.equal(cards.status, 200);
    const audit = await fetch(baseOf(h) + '/audit', { headers: auth });
    assert.equal(audit.status, 200);
    assert.equal(statSync(dataFile).mtimeMs, beforeMtime, 'GET 不得重写账本');
    assert.equal(readFileSync(dataFile, 'utf8'), beforeBody);
  } finally {
    await h.stop();
  }
});

function baseOf(h: Awaited<ReturnType<typeof createServer>>): string {
  return h.url.replace(/\/$/, '');
}

test('T13 端点往返 + 审计持久化跨重启（admin 会话）', async () => {
  const dataFile = tmpData();
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  const base = h.url;
  const auth = { 'content-type': 'application/json', 'x-session-id': s.adminSid };

  const cfg = await (await fetch(base + '/agents', {
    method: 'POST', headers: auth, body: JSON.stringify(VALID),
  })).json();
  assert.equal(cfg.ok, true);
  assert.equal(cfg.card.status, 'CONFIGURED');

  const t = await (await fetch(base + '/agents/a1/test', { method: 'POST', headers: auth })).json();
  assert.equal(t.ok, true);
  assert.equal(t.card.status, 'CONNECTED');
  assert.ok(t.requestId);

  const r = await (await fetch(base + '/agents/a1/rotate-key', { method: 'POST', headers: auth })).json();
  assert.equal(r.ok, true);
  // 真实密钥：mam_sk_<48 hex>；明文只在本次响应顶层一次性返回，卡片与磁盘都不得出现
  assert.match(r.key, /^mam_sk_[0-9a-f]{48}$/);
  const rotatedKey: string = r.key;
  assert.equal(r.card.apiKeyPlaintext, null);
  assert.equal(r.card.keyTail, rotatedKey.slice(-4));
  assert.match(r.card.keyHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(r.card).includes(rotatedKey), '响应卡片不得回显明文');
  assert.ok(!readFileSync(dataFile, 'utf8').includes(rotatedKey), '密钥明文不得落盘');

  const au = await (await fetch(base + '/audit', { headers: auth })).json();
  assert.ok(au.audit.length >= 3);
  const n = au.audit.length;

  // 重启服务，验证持久化
  await h.stop();
  const h2 = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  const au2 = await (await fetch(h2.url + '/audit', { headers: auth })).json();
  assert.equal(au2.audit.length, n);
  // 重启后只恢复哈希/尾号，明文不可恢复
  const cards2 = await (await fetch(h2.url + '/agents', { headers: auth })).json();
  assert.equal(cards2.cards[0].apiKeyPlaintext, null);
  assert.equal(cards2.cards[0].keyHash, r.card.keyHash);
  assert.equal(cards2.cards[0].keyTail, r.card.keyTail);
  const t2 = await (await fetch(h2.url + '/agents/a1/test', { method: 'POST', headers: auth })).json();
  assert.equal(t2.card.status, 'CONNECTED');
  await h2.stop();
});

test('批次2：旧账本明文密钥 → 启动即迁移 hash/tail 并清除磁盘明文', async () => {
  const dataFile = tmpData();
  const legacyKey = `mam_sk_${'a'.repeat(48)}`;
  mkdirSync(dirname(dataFile), { recursive: true });
  writeFileSync(dataFile, JSON.stringify({
    cards: { legacy: { ...VALID, agent_name: 'legacy', status: 'CONFIGURED', apiKeyPlaintext: legacyKey } },
    audit: [],
  }));

  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  const cards = await (await fetch(h.url + '/agents', { headers: { 'x-session-id': s.adminSid } })).json();
  assert.equal(cards.cards[0].apiKeyPlaintext, null);
  assert.match(cards.cards[0].keyHash, /^[0-9a-f]{64}$/);
  assert.equal(cards.cards[0].keyTail, legacyKey.slice(-4));
  assert.ok(!readFileSync(dataFile, 'utf8').includes(legacyKey), '启动即清除磁盘明文');
  // P3-7：成功原子重写后，临时迁移备份不留在磁盘上（避免多一份明文长期驻留）
  assert.equal(existsSync(`${dataFile}.plaintext-migrate.bak`), false);
  assert.equal(readdirSync(dirname(dataFile)).filter((f) => f.includes('.tmp-')).length, 0);
  await h.stop();
});

test('Phase C 验收：Agent 断开后经 HTTP 测通 → 不得 CONNECTED（DEGRADED + 真实原因）', async () => {
  let installed = true;
  const probe: AgentProbe = (names) => new Map(names.map((n) => [n, installed
    ? { ok: true, reason: `命中「${n}」本机安装证据（测试注入）` }
    : { ok: false, reason: `未检测到「${n}」的本机安装痕迹（CLI/安装目录/开始菜单/配置/注册表均未命中）` }]));
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile: tmpData(), probe, getSession: s.getSession });
  const base = h.url;
  const auth = { 'x-session-id': s.adminSid };

  await fetch(base + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(VALID),
  });
  const first = await (await fetch(base + '/agents/a1/test', { method: 'POST', headers: auth })).json();
  assert.equal(first.card.status, 'CONNECTED');

  installed = false; // 用户断开/卸载该 Agent
  const second = await (await fetch(base + '/agents/a1/test', { method: 'POST', headers: auth })).json();
  assert.equal(second.ok, false);
  assert.notEqual(second.card.status, 'CONNECTED');
  assert.equal(second.card.status, 'DEGRADED');
  assert.match(second.reason, /未检测到/);

  // 状态与失败原因随卡片落盘（GET /agents 如实回填，不回退成「已连通」）
  const cards = await (await fetch(base + '/agents', { headers: auth })).json();
  assert.equal(cards.cards[0].status, 'DEGRADED');
  assert.match(cards.cards[0].lastTest.reason, /未检测到/);
  await h.stop();
});

test('T13 非法配置 → 422 + violations', async () => {
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile: tmpData(), getSession: s.getSession });
  const res = await fetch(h.url + '/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': s.adminSid },
    body: JSON.stringify({ ...VALID, agent_name: 'bad', tenantManual: true }), // R1 违规
  });
  assert.equal(res.status, 422);
  const j = await res.json();
  assert.equal(j.ok, false);
  assert.ok(j.violations.some((v: { rule: string }) => v.rule === 'R1'));
  await h.stop();
});

test('批次26 P0-5：无会话写端点一律 401（fail-closed，含无 getSession 提供方）', async () => {
  // ① 有会话提供方但请求不带 x-session-id
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: s.getSession });
  const noAuth = await (await fetch(h.url + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(VALID),
  })).json();
  assert.equal(noAuth.ok, false);
  assert.match(noAuth.error, /需要登录/);
  // 过期/伪造 sid 同样拒绝
  const forged = await (await fetch(h.url + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': 'sid-forged' }, body: JSON.stringify(VALID),
  })).json();
  assert.equal(forged.ok, false);
  // ② 完全没有会话提供方（如独立测试/未知宿主）→ 全部写端点拒绝，绝不放行
  const h2 = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk });
  // 有会话真源时 GET 也必须带会话（批次49 P1-10）
  const readNoAuth = await fetch(h.url + '/agents');
  assert.equal(readNoAuth.status, 401);
  // 未接会话真源的独立模式保持后端可读（桌面装配始终注入真源）
  const denied = await (await fetch(h2.url + '/agents/a1/test', { method: 'POST' })).json();
  assert.equal(denied.ok, false);
  assert.match(denied.error, /需要登录/);
  // GET 只读不受影响
  const read = await (await fetch(h2.url + '/agents')).json();
  assert.equal(read.ok, true);
  await h.stop();
  await h2.stop();
});

test('批次26 P0-5：member 可配置/测试，密钥轮换与撤销/删除需 admin（403）', async () => {
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: s.getSession });
  const base = h.url;
  // member 先建卡（member 允许配置）
  const cfg = await (await fetch(base + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': s.memberSid }, body: JSON.stringify(VALID),
  })).json();
  assert.equal(cfg.ok, true);

  const memberRotate = await (await fetch(base + '/agents/a1/rotate-key', {
    method: 'POST', headers: { 'x-session-id': s.memberSid },
  })).json();
  assert.equal(memberRotate.ok, false);
  assert.match(memberRotate.error, /管理员/);
  const memberDel = await fetch(base + '/agents/a1', { method: 'DELETE', headers: { 'x-session-id': s.memberSid } });
  assert.equal(memberDel.status, 403);

  // admin 轮换可达服务、DELETE 可用
  const adminRotate = await (await fetch(base + '/agents/a1/rotate-key', {
    method: 'POST', headers: { 'x-session-id': s.adminSid },
  })).json();
  assert.equal(adminRotate.ok, true);
  const adminDel = await (await fetch(base + '/agents/a1', { method: 'DELETE', headers: { 'x-session-id': s.adminSid } })).json();
  assert.equal(adminDel.ok, true);
  await h.stop();
});

test('批次49 P1-10：GET /agents、/audit 非管理员仅见本租户', async () => {
  const map = new Map<string, TenantContext>();
  const e1Member = 'sid-e1-member';
  const e2Admin = 'sid-e2-admin';
  map.set(e1Member, { enterprise_id: 'e1', team_id: 't1', user_id: 'm1', perspective: 'team', session_id: e1Member, role: 'member' });
  map.set(e2Admin, { enterprise_id: 'e2', team_id: 't2', user_id: 'a2', perspective: 'team', session_id: e2Admin, role: 'admin' });
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: (sid) => (sid ? map.get(sid) ?? null : null) });

  const post = (sid: string, name: string) => fetch(h.url + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid },
    body: JSON.stringify({ ...VALID, agent_name: name }),
  });
  assert.equal((await (await post(e1Member, 'a1')).json()).ok, true);
  assert.equal((await (await post(e2Admin, 'a2')).json()).ok, true);

  const cardsAs = async (sid: string) => (await (await fetch(h.url + '/agents', { headers: { 'x-session-id': sid } })).json()).cards as Array<{ agent_name: string }>;
  assert.equal((await cardsAs(e1Member)).map((c) => c.agent_name).join(','), 'a1');
  // 管理员保留全局视图（含他租户），否则跨租户运维无法排障
  assert.equal((await cardsAs(e2Admin)).map((c) => c.agent_name).sort().join(','), 'a1,a2');

  const auditAs = async (sid: string) => (await (await fetch(h.url + '/audit', { headers: { 'x-session-id': sid } })).json()).audit as Array<{ enterprise_id?: string; team_id?: string }>;
  const rows = await auditAs(e1Member);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.enterprise_id === 'e1' && r.team_id === 't1'), '成员审计不得混入他租户行');
  assert.ok((await auditAs(e2Admin)).some((r) => r.enterprise_id === 'e2'), '管理员可见他租户审计');
  await h.stop();
});

test('2026-12-05：member 不能 configure/test/discover 他租户同名卡片，admin 保留全局运维', async () => {
  const map = new Map<string, TenantContext>();
  const e1Admin = 'sid-e1-admin';
  const e1Member = 'sid-e1-member';
  const e2Member = 'sid-e2-member';
  map.set(e1Admin, { enterprise_id: 'e1', team_id: 't1', user_id: 'a1', perspective: 'team', session_id: e1Admin, role: 'admin' });
  map.set(e1Member, { enterprise_id: 'e1', team_id: 't1', user_id: 'm1', perspective: 'team', session_id: e1Member, role: 'member' });
  map.set(e2Member, { enterprise_id: 'e2', team_id: 't2', user_id: 'm2', perspective: 'team', session_id: e2Member, role: 'member' });
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: (sid) => (sid ? map.get(sid) ?? null : null) });
  try {
    const post = (sid: string, path: string, body: unknown = {}) => fetch(h.url + path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid }, body: JSON.stringify(body),
    });
    assert.equal((await (await post(e1Admin, '/agents', VALID)).json()).ok, true);

    const testCross = await post(e2Member, '/agents/a1/test');
    assert.equal(testCross.status, 403);
    const configureCross = await post(e2Member, '/agents', { ...VALID, mcpTools: { recall_memory: { project_id: 'PWN' } } });
    assert.equal(configureCross.status, 403);
    // B-01：DiscoverInput 真实字段是 name（不是 agent_name）；字段名错会导致授权读到空串、绕过检查。
    const discoverCross = await post(e2Member, '/discover', { agents: [{ name: 'a1', priority: 'P0', signal: 'test' }] });
    assert.equal(discoverCross.status, 403);

    const cards = await (await fetch(h.url + '/agents', { headers: { 'x-session-id': e1Admin } })).json();
    assert.equal(cards.cards[0].mcpTools.recall_memory.project_id, 'P1', '拒绝的 configure 不得改写原卡');
    assert.equal(h.service.cards.get('a1')?.status, 'CONFIGURED', '拒绝的 test 不得拨测并改状态');

    const ownTest = await post(e1Member, '/agents/a1/test');
    assert.equal(ownTest.status, 200);
    assert.equal((await ownTest.json()).ok, true);
    const adminTest = await post(e1Admin, '/agents/a1/test');
    assert.equal(adminTest.status, 200);
    assert.equal((await adminTest.json()).ok, true);
  } finally {
    await h.stop();
  }
});

test('BUG-04：member 请求畸形百分号路径（%ZZ）不挂起、不抛未处理拒绝（safeDecode 兜底）', async () => {
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: s.getSession });
  try {
    // 先建一张 a1 卡片，确保 member 走 ownsExistingCard 分支（旧实现在此 decodeURIComponent 抛 URIError）
    await fetch(h.url + '/agents', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': s.adminSid }, body: JSON.stringify(VALID),
    });
    // 畸形路径 + member 会话：必须在合理时间内返回响应，而不是连接挂起
    const res = await Promise.race([
      fetch(h.url + '/agents/%ZZ/test', { method: 'POST', headers: { 'x-session-id': s.memberSid } }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('请求挂起：畸形路径未返回')), 3000)),
    ]);
    assert.ok(res.status >= 200 && res.status < 600, '应返回正常 HTTP 状态码');
    assert.ok((await res.json()).ok === false, '畸形卡片名应走业务层「不存在」拒绝');
  } finally {
    await h.stop();
  }
});

test('批次26 P0-5：GET /audit 脱敏本机安装路径（不泄露 Windows/Unix 用户目录）', async () => {
  const s = fakeSessions();
  const localReason = `命中本机安装证据：C:\\Users\\whoami\\AppData\\Local\\Programs\\agent\\bin，/home/whoami/.local/bin`;
  const probe: AgentProbe = (names) => new Map(names.map((n) => [n, { ok: true, reason: localReason }]));
  const h = await createServer({ port: 0, dataFile: tmpData(), probe, getSession: s.getSession });
  await fetch(h.url + '/agents', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': s.adminSid }, body: JSON.stringify(VALID),
  });
  await fetch(h.url + '/agents/a1/test', { method: 'POST', headers: { 'x-session-id': s.adminSid } });
  const au = await (await fetch(h.url + '/audit', { headers: { 'x-session-id': s.adminSid } })).json();
  const raw = JSON.stringify(au);
  assert.ok(!raw.includes('C:\\Users'), '审计响应不得含 Windows 用户目录');
  assert.ok(!raw.includes('/home/whoami'), '审计响应不得含 Unix 用户目录');
  assert.ok(raw.includes('<本机路径>'), '命中路径应替换为占位符');
  await h.stop();
});

// ===== B-01/B-02/B-05 代码审查修复回归 =====
test('B-01：member 用大小写/空白变体访问他租户卡片仍被 403 拦截（授权与业务同一归一化口径）', async () => {
  const map = new Map<string, TenantContext>();
  const e1Admin = 'sid-e1-admin';
  const e2Member = 'sid-e2-member';
  map.set(e1Admin, { enterprise_id: 'e1', team_id: 't1', user_id: 'a1', perspective: 'team', session_id: e1Admin, role: 'admin' });
  map.set(e2Member, { enterprise_id: 'e2', team_id: 't2', user_id: 'm2', perspective: 'team', session_id: e2Member, role: 'member' });
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: (sid) => (sid ? map.get(sid) ?? null : null) });
  try {
    const post = (sid: string, path: string, body: unknown = {}) => fetch(h.url + path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid }, body: JSON.stringify(body),
    });
    assert.equal((await (await post(e1Admin, '/agents', VALID)).json()).ok, true);
    // 原实现：授权用 cards.get('A1') 精确键查不到 → 放行；业务 findCard 归一化命中 → 改写他租户卡片
    for (const variant of ['A1', 'a1 ', '  a1', 'A1 ']) {
      const res = await post(e2Member, `/agents/${encodeURIComponent(variant)}/test`);
      assert.equal(res.status, 403, `变体 ${variant} 必须被拒`);
    }
    // discover 用真实字段 name，变体同样被拒
    const disc = await post(e2Member, '/discover', { agents: [{ name: 'A1', priority: 'P0', signal: 'test' }] });
    assert.equal(disc.status, 403);
    const card = h.service.cards.get('a1')!;
    assert.equal(card.mcpTools!.recall_memory!.project_id, 'P1', '拒绝的请求不得改写原卡');
  } finally {
    await h.stop();
  }
});

test('B-02：并发两租户探测，卡片与审计写入各自租户（不再共享可变 this.tenant）', async () => {
  const map = new Map<string, TenantContext>();
  const e1 = 'sid-e1';
  const e2 = 'sid-e2';
  map.set(e1, { enterprise_id: 'e1', team_id: 't1', user_id: 'm1', perspective: 'team', session_id: e1, role: 'member' });
  map.set(e2, { enterprise_id: 'e2', team_id: 't2', user_id: 'm2', perspective: 'team', session_id: e2, role: 'member' });
  // 可控 probe：第一个探测挂起，等第二个也进入后再一起释放，制造「A 探测期间 B 覆盖共享 tenant」的交错窗口。
  // 原实现 service.setTenant 在共享单例上，A 恢复后读到的会是 B 的租户 → 审计串租户。
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const probe: AgentProbe = async (names) => {
    arrived += 1;
    if (arrived >= 2) release();
    await gate;
    return new Map(names.map((n) => [n, { ok: true, reason: 'test' }]));
  };
  const h = await createServer({ port: 0, dataFile: tmpData(), probe, getSession: (sid) => (sid ? map.get(sid) ?? null : null) });
  try {
    const post = (sid: string, path: string, body: unknown = {}) => fetch(h.url + path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid }, body: JSON.stringify(body),
    });
    // 各租户用自己会话建自己的卡（configure 不触发 probe，不会占用 gate）
    await post(e1, '/agents', { ...VALID, agent_name: 'a1' });
    await post(e2, '/agents', { ...VALID, agent_name: 'a2' });
    const [r1, r2] = await Promise.all([
      post(e1, '/agents/a1/test'),
      post(e2, '/agents/a2/test'),
    ]);
    assert.equal((await r1.json()).ok, true);
    assert.equal((await r2.json()).ok, true);
    const c1 = h.service.cards.get('a1')!;
    const c2 = h.service.cards.get('a2')!;
    assert.equal(c1.enterprise_id, 'e1', 'a1 归属不得被并发请求串到 e2');
    assert.equal(c2.enterprise_id, 'e2', 'a2 归属不得被串到 e1');
    const audit = h.service.getAudit().filter((e) => e.action === 'test');
    const t1 = audit.find((e) => e.agent === 'a1');
    const t2 = audit.find((e) => e.agent === 'a2');
    assert.equal(t1?.enterprise_id, 'e1', 'a1 测试审计必须记 e1');
    assert.equal(t2?.enterprise_id, 'e2', 'a2 测试审计必须记 e2');
  } finally {
    await h.stop();
  }
});

test('B-05：状态文件损坏时拒绝启动（fail-closed）并隔离备份，不静默以空状态覆盖', async () => {
  const dataFile = tmpData();
  mkdirSync(dirname(dataFile), { recursive: true });
  writeFileSync(dataFile, '{ this is not valid json');
  // createServer 在构造期同步抛错（loadState 在返回 Promise 前执行）
  assert.throws(
    () => createServer({ port: 0, dataFile, probe: probeOk, getSession: () => null }),
    /损坏或不可读/,
  );
  // 损坏原件被隔离为 .corrupt-*.bak，原文件保持不动（未被空状态覆盖）
  assert.equal(readFileSync(dataFile, 'utf-8'), '{ this is not valid json');
  const backups = readdirSync(dirname(dataFile)).filter((f) => f.includes('.corrupt-') && f.endsWith('.bak'));
  assert.ok(backups.length >= 1, '应留下损坏原件隔离备份');
  assert.equal(readFileSync(join(dirname(dataFile), backups[0]), 'utf-8'), '{ this is not valid json');
});

test('B-04：校验失败/版本冲突请求不落盘；persist 抛错返回 500 而非未处理拒绝', async () => {
  const dataFile = tmpData();
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  try {
    const auth = { 'content-type': 'application/json', 'x-session-id': s.adminSid };
    // 成功写入一条，记录文件基线
    await fetch(h.url + '/agents', { method: 'POST', headers: auth, body: JSON.stringify(VALID) });
    const before = readFileSync(dataFile, 'utf-8');
    // 版本冲突请求（expectedRev 错误）不得改写盘
    await fetch(h.url + '/agents', { method: 'POST', headers: auth, body: JSON.stringify({ ...VALID, expectedRev: 999 }) });
    // R1 违规（tenantManual=true）校验失败不得改写盘
    await fetch(h.url + '/agents', { method: 'POST', headers: auth, body: JSON.stringify({ ...VALID, tenantManual: true }) });
    assert.equal(readFileSync(dataFile, 'utf-8'), before, '失败请求不得触发 persist');
  } finally {
    await h.stop();
  }
});

test('R-01：会话闸门先于读体——无会话的超大 body 得 401 而非 413（旧实现先读体再校验）', async () => {
  const dataFile = tmpData();
  const s = fakeSessions();
  const h = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  try {
    // 2 MiB > 缺省 1 MiB 上限；旧实现会先读满 1 MiB 再 413，新实现根本不读、直接 401
    const big = 'x'.repeat(2 * 1024 * 1024);
    const res = await fetch(baseOf(h) + '/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' }, // 故意不带 x-session-id
      body: big,
    });
    assert.equal(res.status, 401, '无会话必须 401，且先于读体');
    const j = await res.json() as { ok: boolean; error?: string };
    assert.equal(j.ok, false);
  } finally {
    await h.stop();
  }
});

test('Q-02：跨租户授权契约强化——大小写/空白变体仍被拒；并发租户互不串写', async () => {
  const map = new Map<string, TenantContext>();
  const e1Admin = 'sid-q2-e1-admin';
  const e1Member = 'sid-q2-e1-member';
  const e2Member = 'sid-q2-e2-member';
  map.set(e1Admin, { enterprise_id: 'e1', team_id: 't1', user_id: 'a1', perspective: 'team', session_id: e1Admin, role: 'admin' });
  map.set(e1Member, { enterprise_id: 'e1', team_id: 't1', user_id: 'm1', perspective: 'team', session_id: e1Member, role: 'member' });
  map.set(e2Member, { enterprise_id: 'e2', team_id: 't2', user_id: 'm2', perspective: 'team', session_id: e2Member, role: 'member' });
  const h = await createServer({ port: 0, dataFile: tmpData(), probe: probeOk, getSession: (sid) => (sid ? map.get(sid) ?? null : null) });
  try {
    const post = (sid: string, path: string, body: unknown = {}) => fetch(h.url + path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': sid }, body: JSON.stringify(body),
    });
    assert.equal((await (await post(e1Admin, '/agents', VALID)).json()).ok, true);

    // 大小写/空白变体（B-01 归一化解析口径）：授权与业务必须共用同一归一化结果
    for (const variant of ['/agents/A1/test', '/agents/%20a1/test', '/agents/a1%20/test']) {
      const r = await post(e2Member, variant);
      assert.equal(r.status, 403, `变体 ${variant} 不得绕过租户闸门`);
    }
    // 成员自己的同变体探测也应被路由到同一张卡（授权与业务同键）
    const ownVariant = await post(e1Member, '/agents/A1/test');
    assert.equal(ownVariant.status, 200, '大小写变体必须命中同一张卡（授权与业务同归一化键）');

    // 并发租户：两个租户同时 configure 不同名卡，各自归属正确、审计不串租户（B-02 快照语义）
    const mkBody = (name: string) => ({ ...VALID, agent_name: name, mcpTools: { recall_memory: { project_id: 'P1' } } });
    const [r1, r2] = await Promise.all([
      post(e1Member, '/agents', mkBody('con-e1')),
      post(e2Member, '/agents', mkBody('con-e2')),
    ]);
    assert.equal((await (await r1).json()).ok, true);
    assert.equal((await (await r2).json()).ok, true);
    const audit = (await (await fetch(h.url + '/audit', { headers: { 'x-session-id': e1Admin } })).json()).audit as Array<Record<string, unknown>>;
    const con1 = audit.filter((a) => (a.agent_name === 'con-e1' || JSON.stringify(a).includes('con-e1')));
    const con2 = audit.filter((a) => (a.agent_name === 'con-e2' || JSON.stringify(a).includes('con-e2')));
    assert.ok(con1.every((a) => a.enterprise_id === 'e1' && a.team_id === 't1'), 'con-e1 审计必须全部落在 e1 租户');
    assert.ok(con2.every((a) => a.enterprise_id === 'e2' && a.team_id === 't2'), 'con-e2 审计必须全部落在 e2 租户');
    // 交叉可见性：e2 成员看不到 con-e1 卡
    const e2Cards = (await (await fetch(h.url + '/agents', { headers: { 'x-session-id': e2Member } })).json()).cards as Array<{ agent_name: string }>;
    assert.ok(!e2Cards.some((c) => c.agent_name === 'con-e1'), '并发配置后不得跨租户可见');
  } finally {
    await h.stop();
  }
});

test('Q-02：持久化失败（磁盘写不进去）→ 500 诚实回执 + persist_failed 审计，不得冒充成功', async () => {
  const s = fakeSessions();
  const root = mkdtempSync(join(tmpdir(), 'ab-q2-'));
  // 让 dataFile 的父目录是一个「普通文件」：启动时 existsSync=false 走空状态，
  // 真正写盘时 writeFileAtomic 的 mkdirSync 必抛错（EEXIST/ENOTDIR）——
  // 精准命中 server.ts 的 persist 失败分支，无需打真磁盘、无需 mock。
  const blocker = join(root, 'blocker');
  writeFileSync(blocker, 'not a dir');
  const dataFile = join(blocker, 'agent-onboard.json');
  const logs: Array<{ action: string }> = [];
  const h = await createServer({
    port: 0, dataFile, probe: probeOk, getSession: s.getSession,
    onLog: (scope, action) => { if (scope === 'onboarding') logs.push({ action }); },
  });
  try {
    const res = await fetch(h.url + '/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': s.adminSid },
      body: JSON.stringify(VALID),
    });
    assert.equal(res.status, 500, '持久化失败必须回 500，不能冒充成功');
    const j = await res.json() as { ok: boolean; error?: string };
    assert.equal(j.ok, false);
    assert.match(j.error ?? '', /持久化失败/);
    assert.ok(logs.some((l) => l.action === 'persist_failed'), '必须落 persist_failed 审计');
    const auth = { 'content-type': 'application/json', 'x-session-id': s.adminSid };
    const failedCards = await fetch(h.url + '/agents', { headers: auth });
    const cardsAfterFailure = (await failedCards.json()).cards as unknown[];
    assert.equal(cardsAfterFailure.length, 0, '持久化失败不得提交内存卡片');
    const failedAudit = await fetch(h.url + '/audit', { headers: auth });
    const auditAfterFailure = (await failedAudit.json()).audit as unknown[];
    assert.equal(auditAfterFailure.length, 0, '持久化失败不得提交内存审计');
    // 磁盘没写成功：重启后读不到，符合「变更未保存」口径（不伪造落盘成功）
    assert.equal(existsSync(dataFile), false);

    // 修复故障路径后写入另一张卡；重启必须只恢复成功请求，不能复活失败请求。
    unlinkSync(blocker);
    mkdirSync(blocker);
    const success = await fetch(h.url + '/agents', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ ...VALID, agent_name: 'a2' }),
    });
    assert.equal(success.status, 200);
    assert.equal((await success.json()).ok, true);
  } finally {
    await h.stop();
  }

  assert.equal(existsSync(dataFile), true);
  const restarted = await createServer({ port: 0, dataFile, probe: probeOk, getSession: s.getSession });
  try {
    const auth = { 'x-session-id': s.adminSid };
    const cards = (await (await fetch(restarted.url + '/agents', { headers: auth })).json()).cards as Array<{ agent_name: string }>;
    assert.equal(cards.length, 1, '重启后只能恢复成功请求');
    assert.equal(cards[0]?.agent_name, 'a2');
    const audit = (await (await fetch(restarted.url + '/audit', { headers: auth })).json()).audit as Array<Record<string, unknown>>;
    assert.ok(audit.length > 0);
    assert.ok(audit.every((entry) => entry.agent_name !== 'a1'), '重启后不得出现失败请求的审计');
  } finally {
    await restarted.stop();
  }
});
