// ── §6e 首启向导 IPC（批次37-B；批次161 QUAL-07 第三批从 main.ts 抽出）────────────
// 向导跑在登录之前，所以这几条通道**不带会话**：门禁换成「本机此刻还没有需要保护的东西」——
// 设 L0 管理密码只在密钥环尚无 admin_wrap 时放行（那时 L0 库里没有任何密文，设密码不是越权）；
// 一旦 admin_wrap 存在，改密码/换发码一律回到 l0:recovery* 的管理员口径，向导只剩「导出这一张卡」。
// 恢复码只在发那一次返回；日志只记指纹（8 位散列）与目录，绝不记密码、绝不记码。
//
// 批次58：向导新增两个**可选**步骤（两个备份路径 / 精炼大模型）。它们同样没有会话，
// 门禁统一用「向导还没走完」这条更硬的本机判据（指针 setupDone !== true）：
// 走完之后 setup:setBackup / setup:llm* 一律拒绝，正规入口回到 backup:*（需管理员）与 llm:*（需管理员）。
//
// main.ts 的运行期变量（llmGateway / pendingRecoveryCard / recoveryCardExported）经 deps getter/setter 读写；
// wizardOpen / trimStr / llmDraftInto 只服务本域，随函数一起搬到本模块。
import { app, dialog } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { IPC } from '../ipcChannels.ts';
import { actionLog } from '../actionLog.ts';
import { classifiedDir } from '../../shared/dataLayout.ts';
import { loadBackupConfig, saveBackupConfig } from '../backupService.ts';
import {
  DATA_ROOT_POINTER_VERSION, LEDGER_FILE_NAME, L0_FILE_NAME, ensureDirWritable, hasLibraryDirs,
  isSetupComplete, libraryFileState, resolveLibraryPaths, samePath, validateDataRootPath,
  type DataRootPointer, type LibraryPaths,
} from '../dataRoot.ts';
import {
  applyProbeResult, LLM_PRESETS, llmEngineViews, loadLlmConfig, loadLlmGateway, loadLlmKeys, mergeLlmConfig,
  saveLlmConfig, saveLlmKey, testEngine, type LlmGatewayConfig, type LlmGatewayProvider,
} from '../llmGateway.ts';
import type { L0Vault } from '../../core/memagent/l0vault.ts';

export interface SetupIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  l0Fail: (e: unknown) => { ok: false; code: string; error: string };
  actionLog: typeof actionLog;
  issueRecoveryCard: (i: { recovery_code: string; fingerprint: string; created_at: number }) => {
    recovery_code: string; recovery_code_grouped: string; fingerprint: string; created_at: number;
  };
  exportPendingRecoveryCard: (user: string) => Promise<
    { ok: true; file_name: string; inside_data_root: boolean; fingerprint: string }
    | { ok: false; canceled?: true; error: string }
  >;
  chooseLibraryDirs: (root: string) => Promise<{ ledgerDir: string; l0Dir: string } | null>;
  persistPointer: (pointer: DataRootPointer) => boolean;
  readSetupPointer: () => DataRootPointer | null;
  mainWindowUrl: (staticPort: number, wizardFirst: boolean) => string;
  vault: L0Vault;
  staticPort: number;
  LIB_PATHS: LibraryPaths;
  USER_DATA: string;
  getLlmGateway: () => LlmGatewayProvider | null;
  setLlmGateway: (g: LlmGatewayProvider | null) => void;
  getPendingRecoveryCard: () => { fingerprint: string; text: string } | null;
  isRecoveryCardExported: () => boolean;
}

const trimStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');



/** 精炼引擎草稿：预设厂商（preset）或自定义 OpenAI 兼容端点（name + baseURL），外加模型名与密钥 */
interface LlmSetupDraft {
  preset?: string;
  name?: string;
  baseURL?: string;
  model?: string;
  apiKey?: string;
}

/**
 * 把草稿折算成「如果现在保存，会得到什么配置」——**纯内存**，不落盘。
 * 拨测与保存都走这一条：先测后存，两次算法同一真源，不会出现「测的是 A 存的是 B」。
 * 自定义引擎按 baseURL 复用既有条目（重复点「测试」不会在配置里堆一串同地址副本）。
 */
function llmDraftInto(
  cfg: LlmGatewayConfig,
  draft: LlmSetupDraft,
): { ok: true; cfg: LlmGatewayConfig; id: string; apiKey: string } | { ok: false; error: string } {
  const model = trimStr(draft.model);
  const apiKey = trimStr(draft.apiKey);
  const preset = draft.preset ? LLM_PRESETS.find((p) => p.preset === draft.preset) ?? null : null;
  let id = '';
  let next = cfg;
  if (preset) {
    id = preset.preset;
    if (!cfg.engines.some((e) => e.id === id)) next = mergeLlmConfig(cfg, { add: { preset: id } }).cfg;
    if (!model) return { ok: false, error: '请填写模型名（精炼要指定具体模型，不能留空）' };
  } else {
    const name = trimStr(draft.name);
    const baseURL = trimStr(draft.baseURL);
    if (!name || !baseURL) return { ok: false, error: '自定义引擎请填写名称与 baseURL（OpenAI 兼容地址）' };
    if (!model) return { ok: false, error: '请填写模型名（精炼要指定具体模型，不能留空）' };
    const existing = cfg.engines.find((e) => e.baseURL === baseURL);
    if (existing) {
      id = existing.id;
      next = mergeLlmConfig(cfg, { engines: [{ id, name }] }).cfg;
    } else {
      const before = new Set(cfg.engines.map((e) => e.id));
      next = mergeLlmConfig(cfg, { add: { name, baseURL, model } }).cfg;
      id = next.engines.find((e) => !before.has(e.id))?.id ?? '';
    }
    if (!id) return { ok: false, error: '无法登记自定义引擎：请检查 baseURL 是否合法' };
  }
  // 模型名与（预设时允许改的）地址：预设引擎的 baseURL 以预设为准，用户只改模型
  next = mergeLlmConfig(next, { engines: [{ id, model }] }).cfg;
  const eng = next.engines.find((e) => e.id === id);
  if (eng?.needsKey && !apiKey) return { ok: false, error: '该厂商需要 API Key：请填写后再测试' };
  return { ok: true, cfg: next, id, apiKey };
}

/**
 * @param vault 主进程唯一的 L0 密钥环实例（向导里设密码/发码/导出卡都走它）
 * @param staticPort 主进程静态服务端口（setupFinish 回 next_url 用）
 */
export function registerSetupIpc(deps: SetupIpcDeps): void {
  const {
    handleIpc, l0Fail, actionLog, issueRecoveryCard, exportPendingRecoveryCard,
    chooseLibraryDirs, persistPointer, readSetupPointer, mainWindowUrl,
    vault, staticPort, LIB_PATHS, USER_DATA,
    getLlmGateway, setLlmGateway, getPendingRecoveryCard, isRecoveryCardExported,
  } = deps;
  /** 向导是否还开着（= 本机首启设置尚未完成）；所有 setup:* 写通道共用这一条 */
  const wizardOpen = (): boolean => !isSetupComplete(readSetupPointer());
  handleIpc(IPC.setupState, async () => {
    const pointer = readSetupPointer();
    const paths = pointer ? resolveLibraryPaths(pointer) : LIB_PATHS;
    // 密钥环读不动（损坏）时按「没设过密码」如实回显，让向导给出真实下一步，而不是把用户卡死
    const vaultStatus = await vault.status().catch(() => null);
    const recovery = await vault.recoveryStatus().catch(() => null);
    const backupCfg = loadBackupConfig();
    const llmView = llmEngineViews(loadLlmConfig(USER_DATA), loadLlmKeys(USER_DATA));
    return {
      ok: true,
      setup_done: isSetupComplete(pointer),
      dirs_set: hasLibraryDirs(pointer),
      ledger_dir: paths.ledgerDir,
      l0_dir: paths.l0Dir,
      same_dir: samePath(paths.ledgerDir, paths.l0Dir),
      ledger_file: libraryFileState(paths.ledgerDir, LEDGER_FILE_NAME),
      l0_file: libraryFileState(paths.l0Dir, L0_FILE_NAME),
      has_admin_password: Boolean(vaultStatus?.has_admin_wrap),
      write_unlocked: Boolean(vaultStatus?.write_unlocked),
      has_recovery: Boolean(recovery?.has_recovery),
      card_pending: Boolean(getPendingRecoveryCard()),
      card_exported: isRecoveryCardExported(),
      fingerprint: getPendingRecoveryCard()?.fingerprint ?? recovery?.fingerprint ?? '',
      // ── 批次58 新增两步的回显（可选步骤也要如实回显，页面不能自己猜「做没做」）──
      backup: {
        ledger_dir: backupCfg.ledgerDir ?? '',
        l0_dir: backupCfg.l0Dir ?? '',
        shared_dir: backupCfg.dir ?? '',
        default_dir: classifiedDir(USER_DATA, 'backups'),
        enabled: backupCfg.enabled,
        hour: backupCfg.hour,
        minute: backupCfg.minute,
        keep_count: backupCfg.keepCount,
      },
      llm: {
        usable: Boolean(getLlmGateway()),
        skipped: pointer?.llmSkipped === true,
        engines: llmView.engines.map((e) => ({
          id: e.id, name: e.name, model: e.model, enabled: e.enabled,
          keySet: e.keySet, lastProbeOk: e.lastProbeOk, lastLatencyMs: e.lastLatencyMs,
        })),
        presets: llmView.presets,
      },
    };
  });

  /**
   * 改选两库位置（向导里唯一的「选错了想重来」出口）：重跑第一段对话框 → 写指针 → 重启。
   * 只改位置，不动文件（下一轮启动的 `adoptLibraryFilesIntoPlace` 负责把库补送到新目录，不删源）。
   */
  handleIpc(IPC.setupReselectDirs, async () => {
    // P2-03（2026-12-18）：与其它 setup 写通道一致，首启向导完成后一律拒绝重选两库位置。
    // 旧实现无此门禁——已登录页面仍可写指针 → app.relaunch() → app.exit(0)，非预期重启并改库位置。
    if (!wizardOpen()) {
      actionLog('dataRoot', 'setup:dirs-reselect-denied', { reason: 'wizard_closed' }, { level: 'warn' });
      return { ok: false, error: '首启设置已完成，改选数据位置请走物理迁移' };
    }
    const pointer = readSetupPointer();
    const dirs = await chooseLibraryDirs(pointer?.root ?? USER_DATA);
    if (!dirs) return { ok: false, canceled: true, error: '未选择目录：保持原位置不变' };
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针：请检查该目录是否可写' };
    actionLog('dataRoot', 'setup:dirs-set', { ledgerDir: dirs.ledgerDir, l0Dir: dirs.l0Dir, reselect: true });
    try {
      app.relaunch();
    } catch (e) {
      console.error('[setup] relaunch failed', e);
    }
    app.exit(0);
    return { ok: true, relaunch: true };
  });

  /** 首启设 L0 管理密码：一次建好 DEK + 密码包 + 恢复码包，码只在这里出现一次 */
  handleIpc(IPC.setupSetL0Password, async (_e, password?: string) => {
    if (password !== undefined && typeof password !== 'string') {
      return { ok: false, error: '管理密码必须是字符串' };
    }
    if ((await vault.status().catch(() => null))?.has_admin_wrap) {
      actionLog('dataRoot', 'setup:set-password-denied', { reason: 'already_set' }, { level: 'warn' });
      return { ok: false, error: '本机已设过 L0 管理密码：请在「安全」页用恢复码找回，向导不再改密码' };
    }
    try {
      const issued = await vault.initL0WithRecovery({ password: password ?? '', admin_user_id: 'setup:first-run' });
      actionLog('kernel', 'l0:recovery-issued', { op: 'init', fingerprint: issued.fingerprint, user: 'setup:first-run' });
      actionLog('dataRoot', 'setup:l0-password-set', { fingerprint: issued.fingerprint });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 密码已设但恢复卡没导出就重启（码明文只给过一次，本进程已经没有了）：
   * 用管理密码当场解锁 → 换发一张**新**码 → 立刻锁回去。旧码随之作废，不留下「旧卡还能用」的窗口。
   */
  handleIpc(IPC.setupRegenCode, async (_e, password?: string) => {
    if ((await vault.status().catch(() => null))?.has_admin_wrap !== true) {
      return { ok: false, error: '尚未设置 L0 管理密码：请先完成上一步' };
    }
    try {
      await vault.unlockWrite({ password: password ?? '', admin_user_id: 'setup:first-run' });
      const issued = await vault.rotateRecoveryCode({ admin_user_id: 'setup:first-run' });
      await vault.lockWrite({ admin_user_id: 'setup:first-run' });
      actionLog('kernel', 'l0:recovery-issued', { op: 'rotate', fingerprint: issued.fingerprint, user: 'setup:first-run' });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) {
      void vault.lockWrite({ admin_user_id: 'setup:first-run' }).catch(() => undefined);
      return l0Fail(e);
    }
  });

  /** 导出恢复卡：与批次37-G 同一段实现（原生另存为，日志只有文件名/字节/指纹） */
  handleIpc(IPC.setupExportCard, async () => exportPendingRecoveryCard('setup:first-run'));

  /**
   * 批次58 可选步骤①：为某一组备份挑目录（记忆库组 / 原数据库组）。
   * 只回目录、不落配置——用户在页面上还可能改主意，真正落盘统一走 setup:setBackup。
   * 校验用与数据根同一真源（绝对路径、拒 UNC/相对、可写探针），不另立一套判据。
   */
  handleIpc(IPC.setupChooseBackupDir, async (_e, group?: string) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：备份位置请到「记忆库」页修改' };
    const g = group === 'l0' ? 'l0' : 'ledger';
    const cfg = loadBackupConfig();
    const current = (g === 'ledger' ? cfg.ledgerDir : cfg.l0Dir) || cfg.dir || classifiedDir(USER_DATA, 'backups');
    const pick = await dialog.showOpenDialog({
      title: g === 'ledger' ? '选择记忆库备份目录' : '选择原数据库备份目录',
      defaultPath: existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true, error: '未选择目录：保持原设置不变' };
    const v = validateDataRootPath(pick.filePaths[0]);
    if (!v.ok) return { ok: false, error: v.error };
    const w = ensureDirWritable(v.root);
    if (!w.ok) return { ok: false, error: `${v.root}\n${w.error}` };
    return { ok: true, group: g, dir: v.root };
  });

  /**
   * 批次58 可选步骤①落盘：两组备份目录 + 是否开启定时自动备份。
   * 空字符串 = 清空该组（回落到共用 dir / 默认目录），不是一个「空路径」。
   * 警告不阻断：备份目录与库同目录、或落在数据根里时如实提示「事故时会一起没」，但用户有权这么选。
   */
  handleIpc(IPC.setupSetBackup, async (_e, patch?: { ledgerDir?: unknown; l0Dir?: unknown; enabled?: unknown }) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：备份位置请到「记忆库」页修改' };
    const cfg = loadBackupConfig();
    const warnings: string[] = [];
    const next = { ...cfg };
    for (const key of ['ledgerDir', 'l0Dir'] as const) {
      if (patch?.[key] === undefined) continue;
      const raw = trimStr(patch[key]);
      if (!raw) { delete next[key]; continue; }
      const v = validateDataRootPath(raw);
      if (!v.ok) return { ok: false, error: `${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份目录不可用：${v.error}` };
      const w = ensureDirWritable(v.root);
      if (!w.ok) return { ok: false, error: `${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份目录不可写：${w.error}` };
      (next as Record<string, unknown>)[key] = v.root;
      const libDir = key === 'ledgerDir' ? LIB_PATHS.ledgerDir : LIB_PATHS.l0Dir;
      if (samePath(v.root, libDir)) warnings.push(`${key === 'ledgerDir' ? '记忆库' : '原数据库'}备份与库在同一目录：同一次事故里会一起没`);
      else if (samePath(v.root, USER_DATA)) warnings.push('备份目录就是数据根：整个目录出问题时备份也跟着没');
    }
    if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled;
    // 设了任一备份目录就默认把定时备份打开（否则「设了路径」等于没设，用户以为已在备份）
    if ((next.ledgerDir || next.l0Dir) && typeof patch?.enabled !== 'boolean') next.enabled = true;
    try {
      saveBackupConfig(next);
    } catch (e) {
      return { ok: false, error: `备份设置没保存：${String((e as Error)?.message ?? e)}` };
    }
    actionLog('dataRoot', 'setup:backup-set', {
      ledgerDir: next.ledgerDir ?? '', l0Dir: next.l0Dir ?? '', enabled: next.enabled,
      hour: next.hour, minute: next.minute, keep: next.keepCount,
    });
    return {
      ok: true,
      warnings,
      backup: {
        ledger_dir: next.ledgerDir ?? '', l0_dir: next.l0Dir ?? '', shared_dir: next.dir ?? '',
        enabled: next.enabled, hour: next.hour, minute: next.minute, keep_count: next.keepCount,
      },
    };
  });

  /**
   * 批次58 可选步骤②拨测：**不落盘**，只回答「这个厂商 + 这个模型 + 这把密钥此刻连通吗」。
   * 与参数页的 llm:test 同一条 testEngine，因此向导说「通」和页面说「通」是同一件事。
   */
  handleIpc(IPC.setupLlmTest, async (_e, draft?: LlmSetupDraft) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：模型请在参数页配置' };
    const built = llmDraftInto(loadLlmConfig(USER_DATA), draft ?? {});
    if (!built.ok) return { ok: false, error: built.error };
    const r = await testEngine(built.cfg, { [built.id]: built.apiKey }, built.id);
    const eng = built.cfg.engines.find((e) => e.id === built.id);
    actionLog('llm', 'setup-test', { engine: built.id, model: r.model ?? '', ok: r.ok, latencyMs: r.latencyMs ?? 0, ...(r.error ? { error: r.error } : {}) });
    return { ok: r.ok, model: r.model, latencyMs: r.latencyMs, error: r.error, engine: { id: built.id, name: eng?.name ?? '', model: eng?.model ?? '' } };
  });

  /**
   * 批次58 可选步骤②保存：**先在主进程再拨测一次**，通过才落盘并启用。
   * 为什么再测一次：页面上的「测试通过」只是几秒前的一次回执，不能当作写盘许可；
   * 主进程自己测过才写，「拨测通过才算已添加」这条口径不靠渲染层自觉。
   */
  handleIpc(IPC.setupLlmSave, async (_e, draft?: LlmSetupDraft) => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成：模型请在参数页配置' };
    const built = llmDraftInto(loadLlmConfig(USER_DATA), draft ?? {});
    if (!built.ok) return { ok: false, error: built.error };
    const probe = await testEngine(built.cfg, { [built.id]: built.apiKey }, built.id);
    if (!probe.ok) {
      actionLog('llm', 'setup-save-rejected', { engine: built.id, ok: false, ...(probe.error ? { error: probe.error } : {}) }, { level: 'warn' });
      return { ok: false, error: `连通性测试未通过，未保存：${probe.error ?? '未知原因'}`, probe };
    }
    const enabledCfg = mergeLlmConfig(built.cfg, { engines: [{ id: built.id, enabled: true }] }).cfg;
    const finalCfg = applyProbeResult(enabledCfg, built.id, probe);
    try {
      saveLlmConfig(USER_DATA, finalCfg);
      if (built.apiKey) saveLlmKey(USER_DATA, built.id, built.apiKey); // 密钥本体不进日志
    } catch (e) {
      return { ok: false, error: `模型配置没保存：${String((e as Error)?.message ?? e)}` };
    }
    setLlmGateway(loadLlmGateway(USER_DATA));
    const eng = finalCfg.engines.find((e) => e.id === built.id);
    actionLog('llm', 'setup-config-saved', {
      engine: built.id, name: eng?.name ?? '', model: eng?.model ?? '',
      latencyMs: probe.latencyMs ?? 0, usable: Boolean(getLlmGateway()),
    });
    return {
      ok: true,
      engine: { id: built.id, name: eng?.name ?? '', model: eng?.model ?? '' },
      latencyMs: probe.latencyMs,
      usable: Boolean(getLlmGateway()),
    };
  });

  /** 明确跳过精炼模型：只落一个标记（进度卡显示「已跳过」），门禁不变——这一步本来就是可选 */
  handleIpc(IPC.setupSkipLlm, async () => {
    if (!wizardOpen()) return { ok: false, error: '首启设置已完成' };
    const pointer = readSetupPointer();
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ...(LIB_PATHS.ledgerDir ? { ledgerDir: LIB_PATHS.ledgerDir } : {}),
      ...(LIB_PATHS.l0Dir ? { l0Dir: LIB_PATHS.l0Dir } : {}),
      llmSkipped: true,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针：请检查该目录是否可写' };
    actionLog('dataRoot', 'setup:llm-skipped', { usable: Boolean(getLlmGateway()) }, { level: 'warn' });
    return { ok: true, skipped: true };
  });

  /**
   * 走完向导：只有「两库位置已定 + 备份位置至少一处 + 密码已设 + 本次真导出过一张卡」才落 setupDone。
   * 备份是**必选**（用户 2026-11-10 拍板）：不设备份的机器上两库只有一份，坏一次就没了，
   * 所以这条闸门放在主进程，页面把按钮点亮也没用。精炼模型仍可选，不在此列。
   * 落不了指针就如实报错——下次启动照样被向导拦住，绝不假装配置成功。
   */
  handleIpc(IPC.setupFinish, async () => {
    const pointer = readSetupPointer();
    const status = await vault.status().catch(() => null);
    if (!status?.has_admin_wrap) return { ok: false, error: '还没设置 L0 管理密码：这一步不能跳' };
    const backupCfg = loadBackupConfig();
    if (!trimStr(backupCfg.ledgerDir) && !trimStr(backupCfg.l0Dir)) {
      return { ok: false, error: '备份位置还没设置：这一步不能跳（至少给记忆库或原数据库选一处备份目录）' };
    }
    const card = getPendingRecoveryCard();
    if (!isRecoveryCardExported() || !card) {
      return { ok: false, error: '恢复卡还没导出：没有这张卡，忘记管理密码时 L0 原文就找不回来' };
    }
    const next: DataRootPointer = {
      ...(pointer ?? { version: DATA_ROOT_POINTER_VERSION, root: USER_DATA, updatedAt: '' }),
      ledgerDir: LIB_PATHS.ledgerDir,
      l0Dir: LIB_PATHS.l0Dir,
      setupDone: true,
    };
    if (!persistPointer(next)) return { ok: false, error: '无法写入数据位置指针（首启设置没保存）：请检查该目录是否可写后重试' };
    actionLog('dataRoot', 'setup:done', {
      ledgerDir: LIB_PATHS.ledgerDir, l0Dir: LIB_PATHS.l0Dir, fingerprint: card.fingerprint,
      // 批次58：精炼模型是可选项，走完时如实记下用户是「配了」「明确跳过」还是「压根没碰」
      llm: getLlmGateway() ? 'configured' : (pointer?.llmSkipped ? 'skipped' : 'untouched'),
      backupEnabled: loadBackupConfig().enabled,
    });
    // 由主进程给下一步地址：端口参数只有它知道，页面自己拼会漏掉 backend/agentBackend
    return { ok: true, next_url: mainWindowUrl(staticPort, false) };
  });
}
