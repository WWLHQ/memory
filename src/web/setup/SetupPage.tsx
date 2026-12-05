// 首启向导（批次37-B 建；批次58 按定稿图重做版式）。
// 版式：顶栏 + 页头 + 下划线页签 + 单张白卡 + 内容流末尾的单条导航；备份并入第①组。
// 图中示例值一律换成主进程真回读，绝不拿假数冒充真实读数。
// 门禁仍在主进程：setup:finish 要「密码已设 + 备份至少一处 + 本次真导出过恢复卡」。
// 三条红线不变：码明文只显一次、没导出不给进、密码与卡同时丢失 L0 不可恢复必须摆在明面。
import { useCallback, useEffect, useState } from 'react';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import './setupPage.css';

const errText = (e: unknown): string => String((e as Error)?.message ?? e);
/** 定稿图口径：≥12 位 · 大小写+数字+符号（比内核 L0_MIN_SECRET_LEN=8 更严，不冲突） */
const MIN_PW = 12;
const strongPw = (v: string): boolean =>
  v.length >= MIN_PW && /[A-Z]/.test(v) && /[a-z]/.test(v) && /[0-9]/.test(v) && /[^A-Za-z0-9]/.test(v);

interface FileState { path: string; exists: boolean; bytes: number }
interface BackupState {
  ledger_dir: string;
  l0_dir: string;
  shared_dir: string;
  default_dir: string;
  enabled: boolean;
  hour: number;
  minute: number;
  keep_count: number;
}
interface LlmEngineView { id: string; name: string; model: string; enabled: boolean; keySet: boolean; lastProbeOk: boolean | null; lastLatencyMs: number | null }
interface LlmPresetView { preset: string; name: string; baseURL: string; model: string; needsKey: boolean }
interface SetupState {
  ok: boolean;
  setup_done: boolean;
  dirs_set: boolean;
  ledger_dir: string;
  l0_dir: string;
  same_dir: boolean;
  ledger_file: FileState;
  l0_file: FileState;
  has_admin_password: boolean;
  has_recovery: boolean;
  card_pending: boolean;
  card_exported: boolean;
  fingerprint: string;
  backup: BackupState;
  llm: { usable: boolean; skipped: boolean; engines: LlmEngineView[]; presets: LlmPresetView[] };
  error?: string;
}
interface Issued {
  ok: boolean;
  recovery_code?: string;
  recovery_code_grouped?: string;
  fingerprint?: string;
  created_at?: number;
  error?: string;
}
interface ExportResult {
  ok: boolean;
  file_name?: string;
  inside_data_root?: boolean;
  canceled?: boolean;
  error?: string;
}
interface FinishResult { ok: boolean; next_url?: string; error?: string }
interface ProbeResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  error?: string;
  engine?: { id: string; name: string; model: string };
}

export function SetupPage({ onNavigate }: { onNavigate?: (url: string) => void }) {
  useHostTheme();
  const hostReady = hostCapability() !== 'none';
  const [state, setState] = useState<SetupState | null>(null);
  const [step, setStep] = useState(0);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** 本次真的导出过的卡文件名（来自主进程回执） */
  const [exportedFile, setExportedFile] = useState<string | null>(null);

  const [bk, setBk] = useState<{ ledger: string; l0: string }>({ ledger: '', l0: '' });
  const [bkMsg, setBkMsg] = useState<string | null>(null);

  const [llm, setLlm] = useState({ preset: '', name: '', baseURL: '', model: '', apiKey: '' });
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [llmMsg, setLlmMsg] = useState<string | null>(null);
  const [askSkip, setAskSkip] = useState(false);
  /** 密码显隐：默认遮住，用户主动点「显示」才明文 */
  const [showPw, setShowPw] = useState(false);
  /** ④ 已跳过时收成一条状态行，点「现在配置」再展开表单 */
  const [llmFormOpen, setLlmFormOpen] = useState(false);

  const refresh = useCallback(async () => {
    if (!hostReady) return;
    try {
      const res = await hostCall<SetupState>('setup:state');
      setState(res);
      if (!res?.ok) setErr(res?.error ?? '首启进度读取失败');
      else setBk({ ledger: res.backup?.ledger_dir ?? '', l0: res.backup?.l0_dir ?? '' });
    } catch (e) {
      setState(null);
      setErr(`首启进度读取失败：${errText(e)}`);
    }
  }, [hostReady]);

  useEffect(() => { void refresh(); }, [refresh]);

  const afterIssue = (res: Issued) => {
    setIssued(res);
    setExportMsg(null);
    setCopied(false);
    void refresh();
  };

  const submitPassword = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<Issued>('setup:setL0Password', [pw]);
      if (!res?.ok) setErr(res?.error ?? '设置失败');
      else { afterIssue(res); setPw(''); setPw2(''); setShowPw(false); setStep(2); }
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const regenCode = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<Issued>('setup:regenCode', [pw]);
      if (!res?.ok) setErr(res?.error ?? '重新生成失败');
      else { afterIssue(res); setPw(''); }
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const exportCard = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<ExportResult>('setup:exportCard');
      if (res?.canceled) setExportMsg('已取消保存：恢复码还在内存里，可以再点一次导出。');
      else if (!res?.ok) setExportMsg(`导出失败：${res?.error ?? '未知原因'}`);
      else {
        setExportedFile(res.file_name ?? null);
        setExportMsg(res.inside_data_root
          ? `已导出「${res.file_name}」，但与数据根同目录——同一次事故会一起没，请另存一份到别处。`
          : `已导出「${res.file_name}」：请存到与这台电脑分开的地方。`);
      }
      await refresh();
    } catch (e) { setExportMsg(`导出失败：${errText(e)}`); } finally { setBusy(false); }
  };

  /** ① 卡「选择目录」：改选两库位置后由主进程写指针并重启（路径在 app ready 前解析） */
  const reselectDirs = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<{ ok: boolean; canceled?: boolean; error?: string }>('setup:reselectDirs');
      if (!res?.ok) { setErr(res?.error ?? '未改选目录'); setBusy(false); }
      // ok=true 时主进程已安排重启，页面不需要再操作
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };

  /** ① 卡第三行「选择目录」：选中即落盘（图中没有额外的保存按钮，不另造控件） */
  const chooseBackupDir = async (group: 'ledger' | 'l0') => {
    setErr(null);
    setBkMsg(null);
    try {
      const picked = await hostCall<{ ok: boolean; canceled?: boolean; dir?: string; error?: string }>('setup:chooseBackupDir', [group]);
      if (picked?.canceled) { setBkMsg('已取消选择：位置未变。'); return; }
      if (!picked?.ok || !picked.dir) { setErr(picked?.error ?? '目录不可用'); return; }
      const next = group === 'ledger' ? { ...bk, ledger: picked.dir } : { ...bk, l0: picked.dir };
      setBk(next);
      const saved = await hostCall<{ ok: boolean; warnings?: string[]; error?: string }>('setup:setBackup', [
        { ledgerDir: next.ledger, l0Dir: next.l0 },
      ]);
      if (!saved?.ok) { setErr(saved?.error ?? '备份设置没保存'); return; }
      setBkMsg(saved.warnings?.length
        ? `已保存，但 ${saved.warnings.join('；')}`
        : `已保存到 ${picked.dir}（并开启每日定时备份）`);
      await refresh();
    } catch (e) { setErr(errText(e)); }
  };

  const llmDraft = () => ({
    preset: llm.preset || undefined,
    name: llm.name || undefined,
    baseURL: llm.baseURL || undefined,
    model: llm.model || undefined,
    apiKey: llm.apiKey || undefined,
  });

  const testLlm = async () => {
    setProbeBusy(true); setErr(null); setLlmMsg(null); setProbe(null);
    try {
      const res = await hostCall<ProbeResult>('setup:llmTest', [llmDraft()]);
      setProbe(res);
      if (!res?.ok) setErr(res?.error ?? '测试未通过');
    } catch (e) { setProbe({ ok: false, error: errText(e) }); setErr(errText(e)); }
    finally { setProbeBusy(false); }
  };

  const saveLlm = async () => {
    setSaveBusy(true); setErr(null); setLlmMsg(null);
    try {
      // 主进程会**再拨测一次**才落盘：页面上的「通过」不能当作写盘许可
      const res = await hostCall<ProbeResult & { usable?: boolean }>('setup:llmSave', [llmDraft()]);
      if (!res?.ok) { setErr(res?.error ?? '保存失败'); setProbe({ ok: false, error: res?.error }); return; }
      setProbe(res);
      const cost = typeof res.latencyMs === 'number' ? `${res.latencyMs} ms` : '延迟未记录';
      setLlmMsg(`已保存并启用：${res.engine?.name ?? ''} · ${res.engine?.model ?? ''}（${cost}）。L2–L5 可生成。`);
      await refresh();
    } catch (e) { setErr(errText(e)); } finally { setSaveBusy(false); }
  };

  const finish = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<FinishResult>('setup:finish');
      if (!res?.ok || !res.next_url) { setErr(res?.error ?? '首启设置未完成'); setBusy(false); return; }
      (onNavigate ?? ((u: string) => window.location.replace(u)))(res.next_url);
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };

  /** 「不添加精炼大模型」：确认=记下跳过（必需项齐时直接进应用），否=回去继续配 */
  const confirmSkipLlm = async () => {
    setAskSkip(false);
    setErr(null);
    try {
      const res = await hostCall<{ ok: boolean; error?: string }>('setup:skipLlm');
      if (!res?.ok) { setErr(res?.error ?? '无法记录跳过'); return; }
      await refresh();
      if (requiredDone) await finish();
      else setLlmMsg(null);
    } catch (e) { setErr(errText(e)); }
  };

  const copyCode = async () => {
    const code = issued?.recovery_code ?? '';
    if (!code || !navigator.clipboard?.writeText) {
      setErr('本环境不能一键复制：请用「导出恢复卡」保存到文件。');
      return;
    }
    try { await navigator.clipboard.writeText(code); setCopied(true); setErr(null); }
    catch (e) { setErr(`复制失败：${errText(e)}`); }
  };

  if (!hostReady) {
    return (
      <div className="sw-page sw-page-solo">
        <div className="sw-card" data-testid="setup-unavailable">
          当前是纯浏览器模式，没有桌面主进程：库位置、L0 管理密码与恢复卡都要靠主进程的真文件与真密钥环，
          这里做不了，也不会假装设置成功。请打开桌面应用完成首启设置。
        </div>
      </div>
    );
  }

  const step1Done = Boolean(state?.dirs_set);
  const step2Done = Boolean(state?.has_admin_password);
  const step3Done = Boolean(state?.card_exported);
  const cardShown = Boolean(issued?.recovery_code);
  const backupDone = Boolean(state?.backup && (state.backup.ledger_dir || state.backup.l0_dir));
  const llmConfigured = Boolean(state?.llm?.usable);
  const llmSkipped = Boolean(state?.llm?.skipped);
  const engines = state?.llm?.engines ?? [];
  const presets = state?.llm?.presets ?? [];
  const activePreset = presets.find((p) => p.preset === llm.preset) ?? null;
  const custom = !activePreset;
  const pwOk = strongPw(pw) && pw === pw2;
  const pwChecks = [
    { label: '≥12 位', on: pw.length >= MIN_PW },
    { label: '大写', on: /[A-Z]/.test(pw) },
    { label: '小写', on: /[a-z]/.test(pw) },
    { label: '数字', on: /[0-9]/.test(pw) },
    { label: '符号', on: /[^A-Za-z0-9]/.test(pw) },
  ];
  const pwMissing = pwChecks.filter((c) => !c.on).map((c) => c.label);
  const pwHint = !pw ? '先输入密码' : pwMissing.length ? `还差 ${pwMissing.join(' / ')}` : pw !== pw2 ? '两次输入不一致' : '可以设置';

  // 门禁：数据位置（两库 + 至少一处备份）+ L0 管理密码 + 恢复卡导出。精炼模型可选。
  const requiredDone = step1Done && backupDone && step2Done && step3Done;
  const requiredCount = [step1Done && backupDone, step2Done, step3Done].filter(Boolean).length;
  const missingLabels = [
    step1Done && backupDone ? '' : '数据位置',
    step2Done ? '' : '密码',
    step3Done ? '' : '恢复卡',
  ].filter(Boolean);
  const nextHint = !step1Done
    ? '先选两库位置'
    : !backupDone
      ? '先设一处备份'
      : !step2Done
        ? '先设 L0 密码'
        : !step3Done
          ? '先导出恢复卡'
          : '';

  /** 三组进度：状态全部来自 setup:state 真值 */
  const progress = [
    { n: '①', ok: step1Done && backupDone },
    { n: '②', ok: step2Done },
    { n: '③', ok: step3Done },
  ];

  return (
    <div className="sw-page" data-testid="setup-page">
      {/* 顶栏与内容区分离：内容区独立滚动，必办条与状态栏是内容流末尾的普通节点。 */}
      <header className="sw-topbar">
        <span className="sw-logo" aria-hidden="true">MA</span>
        <span className="sw-product">MultiAgent Memory</span>
        <span className="sw-pill">首次设置</span>
        <span className="sw-topbar-right"><span>本机</span><span>v0.1.0</span></span>
      </header>
      <div className="sw-scroll" data-testid="setup-scroll">
      <div className="sw-pagehead">
        <h1>首次设置</h1>
        <p className="sw-subline" data-testid="setup-intro">
          <span className="sw-live-dot" aria-hidden="true" />
          <span>本机运行</span><span className="sw-sep" />
          <span>3 步必做 · 约 2 分钟</span><span className="sw-sep" />
          <span>已完成 <b className="sw-done" data-testid="setup-done-badge">{requiredCount} / 3</b></span>
        </p>
      </div>

      {err && <div className="sw-error" role="alert" data-testid="setup-error">⚠️ {err}</div>}

      {/* ── 下划线页签：前三步必做，精炼模型可选；状态来自 setup:state ── */}
      <nav className="sw-steps" data-testid="setup-progress" aria-label="首次设置步骤">
        <span className="sw-sr">进度 · 三步必做 · 备份至少一处</span>
        {[
          { n: '1', title: '数据位置', ok: step1Done && backupDone, skip: false, chip: 'setup-chip-①', opt: false },
          { n: '2', title: 'L0 密码', ok: step2Done, skip: false, chip: 'setup-chip-②', opt: false },
          { n: '3', title: '恢复卡', ok: step3Done, skip: false, chip: 'setup-chip-③', opt: false },
          { n: '4', title: '精炼模型', ok: llmConfigured, skip: llmSkipped && !llmConfigured, chip: null, opt: true },
        ].map((s, i) => (
          <button
            key={s.n} type="button" className={`sw-step${step === i ? ' active' : ''}${s.ok ? ' ok' : ''}${s.skip ? ' skip' : ''}`}
            onClick={() => setStep(i)} aria-current={step === i ? 'step' : undefined}
            data-testid={s.chip ?? `setup-step-tab-${i}`}
          >
            <span className="sw-step-n">{s.ok ? '✓' : s.n}</span>
            <span className="sw-step-txt"><b>{s.title}</b>{s.opt && <i className="sw-opt">可选</i>}</span>
            <span className={`sw-step-dot${s.ok ? ' ok' : s.skip ? ' skip' : ''}`} aria-hidden="true" />
          </button>
        ))}
      </nav>

      {/* ── ① 两个库的位置（图中：两列字段 + 橙色注记） ─────────── */}
      <section className="sw-card" data-testid="setup-step-dirs" hidden={step !== 0}>
        <div className="sw-card-head">
          <div className="sw-cap">① 两个库的位置（可同可不同）</div>
          <span className={`sw-state ${step1Done && backupDone ? 'ok' : ''}`}>{step1Done && backupDone ? '已设置' : '待设置'}</span>
        </div>
        <div className="sw-two-col">
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-dir-ledger">L1–L6 记忆库目录</label>
            <div className="sw-input-row">
              <input id="sw-dir-ledger" className="sw-input" data-testid="setup-dir-ledger" readOnly
                value={state?.ledger_dir ?? '读取中…'} />
              <button className="sw-btn" data-testid="setup-reselect-dirs" disabled={!step1Done || busy}
                onClick={() => void reselectDirs()}>选择目录</button>
            </div>
          </div>
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-dir-l0">L0 原数据库目录（密钥环同目录）</label>
            <div className="sw-input-row">
              <input id="sw-dir-l0" className="sw-input" data-testid="setup-dir-l0" readOnly
                value={state?.l0_dir ?? '读取中…'} />
              <button className="sw-btn" data-testid="setup-reselect-dirs-2" disabled={!step1Done || busy}
                onClick={() => void reselectDirs()}>选择目录</button>
            </div>
          </div>
        </div>
        <div className="sw-note-orange">改选目录需重启生效；校验不通过不写入。</div>
        {state && (
          <div className="sw-note" data-testid="setup-dir-files">
            记忆库 {state.ledger_file.path}（{state.ledger_file.exists ? '已有文件 · 沿用不覆盖' : '新库，首次写入时创建'}）；
            原数据库 {state.l0_file.path}（{state.l0_file.exists ? '已有文件 · 沿用不覆盖' : '新库，首次写入时创建'}）；
            {state.same_dir ? '同一目录 · 仍是两个文件' : '分开存放'}。
          </div>
        )}
        {!state && <div className="sw-note" data-testid="setup-dir-files">路径读取中…</div>}

        {/* 备份并入第①组：至少一处即可，两处可同可不同 */}
        <div className="sw-subhead" data-testid="setup-backup-head">
          <span>备份</span><span className="sw-tag">至少一处</span><span className="sw-subnote">二选一</span>
        </div>
        <div className="sw-two-col sw-backup-row" data-testid="setup-step-backup">
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-bk-ledger">记忆库备份目录</label>
            <div className="sw-input-row">
              <input id="sw-bk-ledger" className="sw-input" data-testid="setup-backup-ledger" readOnly
                value={bk.ledger || '未设置'} placeholder="未设置" />
              <button className="sw-btn" data-testid="setup-backup-choose-ledger" onClick={() => void chooseBackupDir('ledger')}>选择</button>
            </div>
          </div>
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-bk-l0">原数据库备份目录</label>
            <div className="sw-input-row">
              <input id="sw-bk-l0" className="sw-input" data-testid="setup-backup-l0" readOnly
                value={bk.l0 || '未设置'} placeholder="未设置" />
              <button className="sw-btn" data-testid="setup-backup-choose-l0" onClick={() => void chooseBackupDir('l0')}>选择</button>
            </div>
          </div>
        </div>
        {bkMsg && <div className="sw-note-orange" data-testid="setup-backup-msg">{bkMsg}</div>}
      </section>

      {/* ── ② 设置 L0 管理密码（图中：两列输入 + 主按钮 + 底注） ── */}
      <section className="sw-card" data-testid="setup-step-password" hidden={step !== 1}>
        <div className="sw-card-head">
          <div className="sw-cap">② 设置 L0 管理密码</div>
          <span className={`sw-state ${step2Done ? 'ok' : ''}`}>{step2Done ? '已设置' : '待设置'}</span>
        </div>
        {step2Done ? (
          <div className="sw-two-col" data-testid="setup-regen-form">
            <div className="sw-col">
              <label className="sw-label" htmlFor="sw-regen-pw" data-testid="setup-pw-set">本机已设置 L0 管理密码（旧码当场作废）</label>
              <div className="sw-input-row">
                <div className="sw-pw-wrap">
                  <input id="sw-regen-pw" className="sw-input" type={showPw ? 'text' : 'password'} data-testid="setup-regen-pw"
                    value={pw} placeholder="当前管理密码" onChange={(e) => setPw(e.target.value)} />
                  <button type="button" className="sw-eye" data-testid="setup-regen-eye"
                    aria-label={showPw ? '隐藏密码' : '显示密码'} onClick={() => setShowPw((v) => !v)}>{showPw ? '隐藏' : '显示'}</button>
                </div>
                <button className="sw-btn" data-testid="setup-regen" disabled={pw.length < 8 || busy}
                  onClick={() => void regenCode()}>重新生成</button>
              </div>
            </div>
            <div className="sw-col" />
          </div>
        ) : (
          <>
            <div className="sw-two-col" data-testid="setup-pw-form">
              <div className="sw-col">
                <label className="sw-label" htmlFor="sw-pw">管理密码</label>
                <div className="sw-input-row">
                  <div className="sw-pw-wrap">
                    <input id="sw-pw" className="sw-input" type={showPw ? 'text' : 'password'} data-testid="setup-pw"
                      value={pw} placeholder="••••••••••••" onChange={(e) => setPw(e.target.value)} />
                    <button type="button" className="sw-eye" data-testid="setup-pw-eye"
                      aria-label={showPw ? '隐藏密码' : '显示密码'} onClick={() => setShowPw((v) => !v)}>{showPw ? '隐藏' : '显示'}</button>
                  </div>
                </div>
              </div>
              <div className="sw-col">
                <label className="sw-label" htmlFor="sw-pw2">确认密码</label>
                <div className="sw-input-row">
                  <input id="sw-pw2" className="sw-input" type={showPw ? 'text' : 'password'} data-testid="setup-pw2"
                    value={pw2} placeholder="••••••••" onChange={(e) => setPw2(e.target.value)} />
                </div>
              </div>
            </div>
            <div className="sw-pw-aux">
              <div className="sw-checks" data-testid="setup-pw-checks">
                {pwChecks.map((c) => <span key={c.label} className={c.on ? 'on' : ''}>{c.on ? '●' : '○'} {c.label}</span>)}
              </div>
              <span className={`sw-hint${pwOk ? ' ok' : ''}`} data-testid="setup-pw-hint">{pwHint}</span>
            </div>
            <div className="sw-btn-row">
              <button className="sw-btn primary" data-testid="setup-pw-submit" disabled={!pwOk || busy}
                onClick={() => void submitPassword()}>设置密码并生成恢复码</button>
            </div>
          </>
        )}
        <div className="sw-note" data-testid="setup-pw-why">
          密码与恢复码都能解锁同一密钥；恢复码独立随机、互不替代。
        </div>
      </section>

      {/* ── ③ 恢复卡预览（图中：右对齐两行 + 代码块 + 按钮 + 红框） ── */}
      <section className="sw-card" data-testid="setup-step-card" hidden={step !== 2}>
        <div className="sw-card-head">
          <div className="sw-cap">③ 恢复卡预览 · 明文只出现这一次</div>
          <span className={`sw-state ${step3Done ? 'ok' : state?.card_pending ? 'warn' : ''}`}>
            {step3Done ? '已导出' : state?.card_pending ? '待导出' : '未生成'}
          </span>
        </div>
        {!cardShown && !state?.card_pending && !step3Done ? (
          <div className="sw-empty" data-testid="setup-card-none">
            {step2Done ? (
              <>
                <span>还没有恢复卡：输入管理密码重新生成。</span>
                <div className="sw-input-row sw-empty-regen">
                  <input className="sw-input" type="password" data-testid="setup-card-regen-pw"
                    value={pw} placeholder="当前管理密码" onChange={(e) => setPw(e.target.value)} />
                  <button type="button" className="sw-btn primary" data-testid="setup-card-regen"
                    disabled={pw.length < 8 || busy} onClick={() => void regenCode()}>重新生成</button>
                </div>
              </>
            ) : (
              <>
                <span>还没有恢复码：先设置 L0 管理密码。</span>
                <button type="button" className="sw-btn" data-testid="setup-card-back" onClick={() => setStep(1)}>去设密码</button>
              </>
            )}
          </div>
        ) : (
          <div className="sw-card3-grid">
            <div className="sw-card3-main">
              {cardShown ? (
                <pre className="sw-code" data-testid="setup-code">
{`MultiAgent Memory · L0 恢复卡
恢复码: ${issued?.recovery_code_grouped ?? ''}
密钥环: ${issued?.fingerprint ?? state?.fingerprint ?? '尚未生成'} · 生成: ${issued?.created_at ? new Date(issued.created_at).toLocaleString('zh-CN') : '本次会话'}
用途: 安全页 → L0 恢复（用后作废）`}
                </pre>
              ) : state?.card_pending ? (
                <div className="sw-state-pending" data-testid="setup-card-pending">本次待导出 · 码明文不再回显，可直接导出。</div>
              ) : (
                <div className="sw-state-pending" data-testid="setup-card-exported">本次已导出 · 码明文不再回显。</div>
              )}
              {cardShown && <div className="sw-note" data-testid="setup-code-once">这段明文只在这次生成时显示，关掉本页就再也看不到。</div>}
              <div className="sw-btn-row" data-testid={cardShown ? 'setup-card-body' : undefined}>
                <button className="sw-btn" data-testid="setup-copy" disabled={!cardShown} onClick={() => void copyCode()}>{copied ? '已复制' : '复制'}</button>
                <button className={`sw-btn${step3Done && !state?.card_pending ? '' : ' primary'}`} data-testid="setup-export" disabled={busy || (!cardShown && !state?.card_pending)} onClick={() => void exportCard()}>
                  {step3Done && !state?.card_pending ? '已导出' : '导出恢复卡'}
                </button>
                <span className="sw-subnote">{step3Done ? '已导出' : '另存为 .txt'}</span>
              </div>
              {exportMsg && <div className="sw-note" data-testid="setup-export-result">{exportMsg}</div>}
            </div>
            <aside className="sw-card3-side">
              <div className="sw-kv">
                <span>指纹</span><code className="sw-mono" data-testid="setup-fingerprint">{issued?.fingerprint || state?.fingerprint || '尚未生成'}</code>
              </div>
              <div className="sw-kv">
                <span>生成</span><code>{issued?.created_at ? new Date(issued.created_at).toLocaleString('zh-CN') : '本次会话'}</code>
              </div>
              <div className="sw-kv">
                <span>文件</span><code className="sw-mono" data-testid="setup-card-file">{exportedFile ?? (step3Done ? '已导出（文件名未记录）' : '尚未导出')}</code>
              </div>
            </aside>
          </div>
        )}
        {!step3Done && <div className="sw-note-orange" data-testid="setup-not-exported">尚未导出：不导出不能进入应用。</div>}
        <div className="sw-danger" data-testid="setup-card-warning">
          管理密码与恢复卡同时丢失 = L0 原数据库不可恢复；请分开保存。
        </div>
        {step === 2 && (
          <button type="button" className="sw-link sw-next-link" data-testid="setup-next-llm" onClick={() => setStep(3)}>
            下一步：精炼模型（可选）
          </button>
        )}
      </section>

      {/* ── ④ 精炼大模型（可选）：与图中步骤卡完全同款，不引入新视觉语言 ── */}
      <section className="sw-card" data-testid="setup-step-llm" hidden={step !== 3}>
        <div className="sw-card-head">
          <div className="sw-cap">④ 精炼大模型（可选 · 连通后才保存）</div>
          <span className={`sw-state ${llmConfigured ? 'ok' : llmSkipped ? 'warn' : ''}`}>
            {llmConfigured ? '已启用' : llmSkipped ? '已跳过' : '未配置'}
          </span>
        </div>
        {llmSkipped && !llmConfigured && !llmFormOpen ? (
          <div className="sw-state-row" data-testid="setup-llm-skipped">
            <span className="sw-state-badge">已跳过</span>
            <span className="sw-state-text">仅 L1 原文入库；L2–L5 不生成。</span>
            <button type="button" className="sw-btn" data-testid="setup-llm-configure" onClick={() => setLlmFormOpen(true)}>现在配置</button>
          </div>
        ) : (
          <>
        {llmConfigured && (
          <div className="sw-note" data-testid="setup-llm-existing">
            已有可用引擎：{engines.filter((e) => e.enabled).map((e) => `${e.name} · ${e.model || '(未填模型)'}`).join('；') || '（无已启用引擎）'}
          </div>
        )}
        <div className="sw-two-col">
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-llm-preset">厂商 / 端点</label>
            <div className="sw-input-row">
              <select id="sw-llm-preset" className="sw-input" data-testid="setup-llm-preset"
                value={activePreset ? activePreset.preset : ''}
                onChange={(e) => {
                  const p = presets.find((x) => x.preset === e.target.value) ?? null;
                  setProbe(null);
                  setLlm((c) => ({ ...c, preset: p?.preset ?? '', model: p?.model ?? '', baseURL: p?.baseURL ?? '', name: p?.name ?? '' }));
                }}>
                <option value="">自定义（OpenAI 兼容）</option>
                {presets.map((p) => <option key={p.preset} value={p.preset}>{p.name}</option>)}
              </select>
            </div>
          </div>
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-llm-model">模型名</label>
            <div className="sw-input-row">
              <input id="sw-llm-model" className="sw-input" data-testid="setup-llm-model" value={llm.model}
                placeholder={activePreset?.model || '例：deepseek-chat'}
                onChange={(e) => { setProbe(null); setLlm((c) => ({ ...c, model: e.target.value })); }} />
            </div>
          </div>
        </div>
        {custom && (
          <div className="sw-two-col">
            <div className="sw-col">
              <label className="sw-label" htmlFor="sw-llm-name">引擎名称</label>
              <div className="sw-input-row">
                <input id="sw-llm-name" className="sw-input" data-testid="setup-llm-name" value={llm.name}
                  placeholder="例：公司内网 vLLM" onChange={(e) => { setProbe(null); setLlm((c) => ({ ...c, name: e.target.value })); }} />
              </div>
            </div>
            <div className="sw-col">
              <label className="sw-label" htmlFor="sw-llm-base">服务地址（不含 /chat/completions）</label>
              <div className="sw-input-row">
                <input id="sw-llm-base" className="sw-input" data-testid="setup-llm-base" value={llm.baseURL}
                  placeholder="http://127.0.0.1:8000/v1" onChange={(e) => { setProbe(null); setLlm((c) => ({ ...c, baseURL: e.target.value })); }} />
              </div>
            </div>
          </div>
        )}
        <div className="sw-two-col">
          <div className="sw-col">
            <label className="sw-label" htmlFor="sw-llm-key">API Key</label>
            <div className="sw-input-row">
              <input id="sw-llm-key" className="sw-input" type="password" data-testid="setup-llm-key" value={llm.apiKey}
                placeholder={activePreset && !activePreset.needsKey ? '本地端点无需密钥，可留空' : '只存本机，不写日志'}
                onChange={(e) => { setProbe(null); setLlm((c) => ({ ...c, apiKey: e.target.value })); }} />
            </div>
          </div>
          <div className="sw-col" />
        </div>
        <div className="sw-btn-row">
          <button className="sw-btn" data-testid="setup-llm-test" disabled={probeBusy || saveBusy} onClick={() => void testLlm()}>
            {probeBusy ? '正在测试…' : '测试连通'}
          </button>
          <button className="sw-btn primary" data-testid="setup-llm-save" disabled={!probe?.ok || saveBusy || probeBusy} onClick={() => void saveLlm()}>
            {saveBusy ? '复测并保存…' : '保存并启用'}
          </button>
          {probe && (
            <span className={probe.ok ? 'sw-note sw-ok' : 'sw-note sw-bad'} data-testid="setup-llm-probe">
              {probe.ok
                ? `✅ 连通 · ${typeof probe.latencyMs === 'number' ? `${probe.latencyMs} ms` : '延迟未记录'}${probe.model ? ` · ${probe.model}` : ''}`
                : `❌ ${probe.error ?? '不通'}`}
            </span>
          )}
        </div>
        <div className="sw-btn-row">
          <button className="sw-link" data-testid="setup-llm-skip" onClick={() => setAskSkip(true)}>暂时跳过</button>
        </div>
          </>
        )}
        {llmMsg && <div className="sw-note" data-testid="setup-llm-msg">{llmMsg}</div>}
      </section>

      {/* ── 状态栏（内容流内、必办条之前；只写本机真回读） ───────── */}
      <div className="sw-status" data-testid="setup-statusbar">
        <span>数据根 · 备份 {backupDone ? '已设置' : '未设置'}</span>
        <span>本机运行</span>
      </div>

      {/* ── 底部单条导航（内容流最后一个节点：进度 + 提示 + 上一步/下一步/进入应用） ── */}
      <footer className="sw-foot" data-testid="setup-step-finish">
        <div className="sw-foot-l">
          <span className="sw-dots">
            {progress.map((p) => <span key={p.n} className={`sw-dot${p.ok ? ' ok' : ''}`}>{p.ok ? '✓' : p.n}</span>)}
          </span>
          <span className="sw-foot-txt">
            {requiredDone ? '必需 3 / 3 · 全部完成' : `必需 ${requiredCount} / 3 · 还差 ${missingLabels.join('、')}`}
            {llmSkipped && !llmConfigured ? ' · 精炼模型已跳过' : ''}
          </span>
        </div>
        <div className="sw-foot-r">
          {!requiredDone && <span className="sw-foot-hint" data-testid="setup-finish-hint">三项必做 · {nextHint}</span>}
          <button className="sw-btn" data-testid="setup-prev" disabled={step === 0} onClick={() => setStep((v) => Math.max(0, v - 1))}>上一步</button>
          {step < 2 && (
            <button className="sw-btn primary" data-testid="setup-next" onClick={() => setStep((v) => Math.min(3, v + 1))}>下一步 →</button>
          )}
          <button hidden={step < 2} className="sw-btn primary" data-testid="setup-finish" disabled={!requiredDone || busy} onClick={() => void finish()}>
            进入应用 →
          </button>
        </div>
      </footer>

      </div>

      {/* ── 跳过确认：同款白卡，不引入新控件语言 ───────────────── */}
      {askSkip && (
        <div className="sw-mask" data-testid="setup-skip-dialog" role="dialog" aria-modal="true">
          <div className="sw-card sw-modal">
            <div className="sw-cap">不添加精炼大模型？</div>
            <div className="sw-note">
              没有精炼模型，本次<b>无法生成 L2–L5 精炼记忆层</b>（会话摘要 / 得失分析 / 模式归纳 / 洞察提炼），
              检索用的 L6 投影索引同样生成不出来。
            </div>
            <div className="sw-note">
              记忆仍会以 <b>L1 原文</b>入库并可检索，只是没有逐层压缩后的高密度版本；之后可在「模型与成本」页补配。
            </div>
            <div className="sw-btn-row">
              <button className="sw-btn" data-testid="setup-skip-cancel" onClick={() => setAskSkip(false)}>否，继续设置大模型</button>
              <button className="sw-btn primary" data-testid="setup-skip-confirm" onClick={() => void confirmSkipLlm()}>确认，仍然进入应用</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
