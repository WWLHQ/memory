// 云侧接入面板（P4 Notion / P5 飞书 / P7 IMA）——全部按钮都打到真 op，取不到就显原因。
// 三条纪律：
// 1) 未装配密钥环（cipherReady=false）时不显示「开始授权」，只说明为什么不可授权；
// 2) 授权用「开始授权 → 系统浏览器 → 我已完成」两步，回调在 127.0.0.1 回环，不要求用户复制 code；
// 3) 任何密钥输入框都不回显已保存值，保存成功只显示指纹与时间。
import { useCallback, useEffect, useState } from 'react';
import { kbInvoke } from './knowledgeApi.ts';

interface CloudStatusBase {
  cipherReady: boolean;
}

interface NotionStatus extends CloudStatusBase {
  authorized: boolean;
  state: string;
  scopes: string[];
  token: string;
  expiresAt: number | null;
}

interface FeishuStatus extends CloudStatusBase {
  appSaved: boolean;
  appId: string | null;
  authorized: boolean;
  state: string;
  scopes: string[];
  readonlyScopes: boolean;
  fingerprint: string;
  expiresAt: number | null;
}

interface ImaCapabilityRow {
  status: string;
  paths: string[];
  code?: string;
  evidence: string;
}

interface ImaStatus extends CloudStatusBase {
  hasCredential: boolean;
  fingerprint: string;
  capability: Record<string, ImaCapabilityRow>;
  verifiedAt: string;
}

const TONE: Record<string, string> = {
  ready: 'ok', authorized: 'ok', available: 'ok',
  missing: 'warn', unverified: 'warn', metadata_only: 'info',
  expired: 'bad', no_scope: 'bad', denied: 'bad', auth_failed: 'bad',
};

function badgeClass(state: string): string {
  return TONE[state] ?? '';
}

const STATE_TEXT: Record<string, string> = {
  ready: '已授权可用', authorized: '已授权', missing: '未授权',
  expired: '已过期', no_scope: '权限不含只读', no_pending: '无待完成授权',
  available: '可用', unverified: '未验证', metadata_only: '仅元数据', denied: '不可读',
};

function stateText(state: string): string {
  return STATE_TEXT[state] ?? state;
}

function fmtTs(ts: number | null): string {
  if (!ts) return '未取数';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="kb-kvrow">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Note({ text, ok }: { text: string | null; ok: boolean }) {
  if (!text) return null;
  return <div className={`kb-inline-note ${ok ? 'ok' : 'bad'}`} data-testid="kb-cloud-note">{text}</div>;
}

// ------------------------------------------------------------------ Notion

export function NotionPanel() {
  const [status, setStatus] = useState<NotionStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [noteOk, setNoteOk] = useState(false);

  const load = useCallback(async () => {
    const r = await kbInvoke<NotionStatus>('notionStatus');
    setStatus(r.ok && r.data ? r.data : null);
    if (!r.ok) { setNote(r.error ?? '读取 Notion 状态失败'); setNoteOk(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const say = (text: string, ok: boolean) => { setNote(text); setNoteOk(ok); };

  const begin = async () => {
    setBusy(true);
    const r = await kbInvoke<{ authorizeUrl: string }>('notionAuthBegin', { clientId, clientSecret });
    if (r.ok) {
      say('已在浏览器打开 Notion 授权页；同意后回到这里点「我已完成授权」', true);
      await load();
    } else {
      say(r.error ?? '发起授权失败', false);
    }
    setBusy(false);
  };

  const complete = async () => {
    setBusy(true);
    const r = await kbInvoke<{ scopes: string[]; expiresAt: number | null }>('notionAuthComplete', {});
    if (r.ok) {
      say(`授权完成：${r.data?.scopes.length ?? 0} 个 scope`, true);
      await load();
    } else {
      say(r.error ?? '完成授权失败', false);
    }
    setBusy(false);
  };

  const scan = async () => {
    setBusy(true);
    const r = await kbInvoke<{ stats: { scanned: number; created: number; updated: number }; fetched: number; failed: number; note: string | null }>(
      'notionScan', {},
    );
    if (r.ok && r.data) {
      say(`扫描完成：取到 ${r.data.fetched} 页，新增 ${r.data.stats.created} · 变更 ${r.data.stats.updated}${r.data.failed ? ` · 失败 ${r.data.failed}` : ''}`, true);
    } else {
      say(r.error ?? '扫描失败', false);
    }
    setBusy(false);
  };

  const ready = status?.authorized === true && status.state === 'ready';

  return (
    <>
      <dl className="kv">
        <Row k="传输">官方 Remote MCP · <span className="kb-mono">mcp.notion.com</span></Row>
        <Row k="鉴权">
          <span className={`badge ${status?.cipherReady ? 'ok' : 'bad'}`}>{status?.cipherReady ? '密钥环可用' : '密钥环不可用'}</span>{' '}
          <span className={`badge ${badgeClass(status?.state ?? 'missing')}`}>{stateText(status?.state ?? '缺状态')}</span>
        </Row>
        <Row k="令牌">{status?.token ?? '未取数'}</Row>
        <Row k="到期">{fmtTs(status?.expiresAt ?? null)}</Row>
        <Row k="范围">{(status?.scopes ?? []).join(' · ') || '未记录'}</Row>
      </dl>

      {!status?.cipherReady ? (
        <div className="kb-inline-note bad">系统密钥环不可用：本机会话无法安全保存令牌，授权按钮已禁用（不会退化成明文落盘）。</div>
      ) : (
        <div className="kb-form">
          <input className="kb-input" placeholder="Notion 集成 client_id" value={clientId}
            data-testid="kb-notion-client-id" onChange={(e) => setClientId(e.target.value)} />
          <input className="kb-input" placeholder="client_secret（只在主进程内存）" type="password" value={clientSecret}
            data-testid="kb-notion-client-secret" onChange={(e) => setClientSecret(e.target.value)} />
          <div className="kb-form-actions">
            <button className="btn xs primary" type="button" data-testid="kb-notion-begin"
              disabled={busy || !clientId.trim() || !clientSecret.trim()} onClick={() => void begin()}>开始授权</button>
            <button className="btn xs" type="button" data-testid="kb-notion-complete"
              disabled={busy || !status?.cipherReady} onClick={() => void complete()}>我已完成</button>
            <button className="btn xs" type="button" data-testid="kb-notion-scan"
              disabled={busy || !ready} onClick={() => void scan()}>扫描 Notion</button>
          </div>
        </div>
      )}
      <Note text={note} ok={noteOk} />
      <div className="note mt12">只开 search / fetch 只读工具；写工具在传输之前就被拒。授权过期只暂停，不删已入库条目。</div>
    </>
  );
}

// ------------------------------------------------------------------ 飞书

export function FeishuPanel() {
  const [status, setStatus] = useState<FeishuStatus | null>(null);
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [noteOk, setNoteOk] = useState(false);

  const load = useCallback(async () => {
    const r = await kbInvoke<FeishuStatus>('feishuStatus');
    setStatus(r.ok && r.data ? r.data : null);
    if (r.ok && r.data?.appId && !appId) setAppId(r.data.appId);
    if (!r.ok) { setNote(r.error ?? '读取飞书状态失败'); setNoteOk(false); }
  }, [appId]);

  useEffect(() => { void load(); }, [load]);

  const say = (text: string, ok: boolean) => { setNote(text); setNoteOk(ok); };

  const begin = async () => {
    setBusy(true);
    const r = await kbInvoke<{ authorizeUrl: string }>('feishuAuthBegin', { appId, appSecret });
    if (r.ok) {
      say('已在浏览器打开飞书授权页；同意后回到这里点「我已完成授权」', true);
      await load();
    } else say(r.error ?? '发起授权失败', false);
    setBusy(false);
  };

  const complete = async () => {
    setBusy(true);
    const r = await kbInvoke<{ readonlyScopes: boolean }>('feishuAuthComplete', {});
    if (r.ok) {
      say(r.data?.readonlyScopes ? '授权完成：只读范围已确认' : '授权完成，但范围里含写权限：扫描前会拒（只读闸）', r.data?.readonlyScopes === true);
      await load();
    } else say(r.error ?? '完成授权失败', false);
    setBusy(false);
  };

  const scan = async () => {
    setBusy(true);
    const r = await kbInvoke<{
      spaces: Array<{ space_id: string; name: string }>;
      fetched: { listed: number; bodies: number; denied: number; failed: number };
      stats: { scanned: number; created: number; updated: number; permission_denied: number; trashed: number };
      note: string | null;
    }>('feishuScan', spaceId.trim() ? { spaceId: spaceId.trim() } : {});
    if (r.ok && r.data) {
      const s = r.data.stats;
      say(`扫描完成：${r.data.spaces.length} 个空间 / ${r.data.fetched.listed} 个节点，取正文 ${r.data.fetched.bodies} 篇，新增 ${s.created} · 变更 ${s.updated}${s.permission_denied ? ` · 无权限 ${s.permission_denied}` : ''}`, true);
    } else say(r.error ?? '扫描失败', false);
    setBusy(false);
  };

  const ready = status?.authorized === true && status.state === 'ready' && status.readonlyScopes;

  return (
    <>
      <dl className="kv">
        <Row k="鉴权">user OAuth（自建应用）</Row>
        <Row k="状态">
          <span className={`badge ${badgeClass(status?.state ?? 'missing')}`}>{stateText(status?.state ?? '缺状态')}</span>{' '}
          <span className={`badge ${status?.readonlyScopes ? 'ok' : 'warn'}`}>{status?.readonlyScopes ? '只读' : '含写/未知'}</span>
        </Row>
        <Row k="应用">{status?.appSaved ? `已保存 ${status.appId ?? ''}` : '未保存（授权时会加密保存，用于自动续期）'}</Row>
        <Row k="令牌">{status?.fingerprint ?? '未取数'}</Row>
        <Row k="到期">{fmtTs(status?.expiresAt ?? null)}</Row>
      </dl>

      {!status?.cipherReady ? (
        <div className="kb-inline-note bad">系统密钥环不可用：无法保存飞书令牌，授权按钮已禁用。</div>
      ) : (
        <div className="kb-form">
          <input className="kb-input" placeholder="飞书 App ID（cli_ 开头）" value={appId}
            data-testid="kb-feishu-app-id" onChange={(e) => setAppId(e.target.value)} />
          <input className="kb-input" placeholder={status?.appSaved ? 'App Secret（已保存，更换才需重填）' : 'App Secret'}
            type="password" value={appSecret} data-testid="kb-feishu-app-secret" onChange={(e) => setAppSecret(e.target.value)} />
          <input className="kb-input" placeholder="只扫某个空间时填 space_id（可空）" value={spaceId}
            data-testid="kb-feishu-space" onChange={(e) => setSpaceId(e.target.value)} />
          <div className="kb-form-actions">
            <button className="btn xs primary" type="button" data-testid="kb-feishu-begin"
              disabled={busy || !appId.trim() || !appSecret.trim()} onClick={() => void begin()}>开始授权</button>
            <button className="btn xs" type="button" data-testid="kb-feishu-complete"
              disabled={busy || !status?.cipherReady} onClick={() => void complete()}>我已完成</button>
            <button className="btn xs" type="button" data-testid="kb-feishu-scan"
              disabled={busy || !ready} onClick={() => void scan()}>扫描飞书</button>
          </div>
        </div>
      )}
      <Note text={note} ok={noteOk} />
      <div className="note mt12">树遍历深度上限 20，超深按子树计数并提示；403 节点只记「无权限」，不删已有条目、不降权。</div>
    </>
  );
}

// ------------------------------------------------------------------ IMA

export function ImaPanel() {
  const [status, setStatus] = useState<ImaStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [folderId, setFolderId] = useState('');
  const [knowledgeBaseId, setKnowledgeBaseId] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [noteOk, setNoteOk] = useState(false);

  const load = useCallback(async () => {
    const r = await kbInvoke<ImaStatus>('imaStatus');
    setStatus(r.ok && r.data ? r.data : null);
    if (!r.ok) { setNote(r.error ?? '读取 IMA 状态失败'); setNoteOk(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const say = (text: string, ok: boolean) => { setNote(text); setNoteOk(ok); };

  const save = async () => {
    setBusy(true);
    const r = await kbInvoke<{ fingerprint: string }>('imaKeySave', { clientId, apiKey });
    if (r.ok) {
      say(`凭据已加密保存（${r.data?.fingerprint ?? ''}）`, true);
      setApiKey('');
      await load();
    } else say(r.error ?? '保存失败', false);
    setBusy(false);
  };

  const scan = async () => {
    setBusy(true);
    const payload: Record<string, unknown> = {};
    if (folderId.trim()) payload.folderId = folderId.trim();
    if (knowledgeBaseId.trim()) payload.knowledgeBaseId = knowledgeBaseId.trim();
    const r = await kbInvoke<{
      notes: number; noBody: number; wikiMeta: number; wikiNote: string | null;
      stats: { added: number; changed: number; skipped_no_body: number; wiki_meta_registered: number };
      truncated: boolean;
    }>('imaScan', payload);
    if (r.ok && r.data) {
      const s = r.data.stats;
      say(`扫描完成：笔记 ${r.data.notes} 篇，入库 ${s.added} · 变更 ${s.changed}；正文不可读 ${r.data.noBody} 篇${r.data.wikiMeta ? `；知识库元数据 ${r.data.wikiMeta} 条（仅标题，正文不可读）` : ''}`, true);
    } else say(r.error ?? '扫描失败', false);
    setBusy(false);
  };

  const cap = status?.capability ?? {};

  return (
    <>
      <dl className="kv">
        <Row k="形态">Client ID + API Key（不是 OAuth，Key 只显示一次）</Row>
        <Row k="凭据">
          <span className={`badge ${status?.hasCredential ? 'ok' : 'warn'}`}>{status?.hasCredential ? '已保存' : '未保存'}</span>{' '}
          <span className="note">{status?.fingerprint ?? '未取数'}</span>
        </Row>
        <Row k="核验日">{status?.verifiedAt ?? '未记录'}</Row>
      </dl>

      <div className="kb-form">
        <input className="kb-input" placeholder="Client ID" value={clientId}
          data-testid="kb-ima-client-id" onChange={(e) => setClientId(e.target.value)} />
        <input className="kb-input" placeholder="API Key（保存后不再回显）" type="password" value={apiKey}
          data-testid="kb-ima-api-key" onChange={(e) => setApiKey(e.target.value)} />
        <div className="kb-form-actions">
          <button className="btn xs primary" type="button" data-testid="kb-ima-save"
            disabled={busy || !clientId.trim() || !apiKey.trim()} onClick={() => void save()}>保存凭据</button>
        </div>
      </div>

      <div className="kb-form">
        <input className="kb-input" placeholder="笔记文件夹 id（可空＝全部）" value={folderId}
          data-testid="kb-ima-folder" onChange={(e) => setFolderId(e.target.value)} />
        <input className="kb-input" placeholder="知识库 id（可空；只登记标题级元数据）" value={knowledgeBaseId}
          data-testid="kb-ima-kb" onChange={(e) => setKnowledgeBaseId(e.target.value)} />
        <div className="kb-form-actions">
          <button className="btn xs" type="button" data-testid="kb-ima-scan"
            disabled={busy || !status?.hasCredential} onClick={() => void scan()}>扫描 IMA</button>
        </div>
      </div>

      <Note text={note} ok={noteOk} />

      <table className="table mt12" data-testid="kb-ima-capability">
        <thead><tr><th>能力</th><th>状态</th><th>证据</th></tr></thead>
        <tbody>
          {Object.entries(cap).map(([key, row]) => (
            <tr key={key}>
              <td className="kb-mono">{key}</td>
              <td><span className={`badge ${badgeClass(row.status)}`}>{stateText(row.status)}{row.code ? ` · ${row.code}` : ''}</span></td>
              <td className="note">{row.evidence}</td>
            </tr>
          ))}
          {Object.keys(cap).length === 0 ? <tr><td colSpan={3} className="note">未取到能力矩阵</td></tr> : null}
        </tbody>
      </table>
      <div className="note mt12">知识库正文固定 <span className="kb-mono">220030</span>（存取分离，官方 not planned）：只登记标题级元数据，不冒充「已接入知识库正文」。</div>
    </>
  );
}
