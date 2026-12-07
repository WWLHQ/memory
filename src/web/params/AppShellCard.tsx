// 阶段 A · 参数页「后台常驻」卡片：托盘常驻 + 开机自启两个二选一开关。
//
// 三条纪律（都来自本项目踩过的坑）：
//   ① 徽标显示主进程回执的**真值**（托盘是否真建了 / 系统登录项是否真写了），不是「你点了启用」；
//   ② 无常驻则自启禁用，并在页面说明原因——两者是联动关系，不是两个独立开关；
//   ③ 保存失败要报出来并回读真值，不能点了按钮就当生效。
//
// 没有对应原型（design/ui/ 下无「托盘/自启」原型）：交互沿用同页既有二选一组件（rh-pick / rh-choice），
// 保证与本页「硬前置召回」卡视觉一致，不另造一套控件。
// 2026-12-06 用户要求：这两组改成「带圆点的选择按钮」（单选观感），不再用连体分段；
// 于是加 rh-pick-radio 修饰类 + .rh-dot 圆点，语义同时改成 role=radio / aria-checked。
import { useCallback, useEffect, useState } from 'react';
import { appShellAvailable, appShellSet, appShellState, type AppShellStateView } from './appShell.ts';
import './recallHard.css';

function Pick(props: {
  label: string;
  on: boolean;
  disabled: boolean;
  testId: string;
  onPick: (on: boolean) => void;
}) {
  const { label, on, disabled, testId, onPick } = props;
  const opt = (v: boolean, text: string) => (
    <button
      type="button"
      role="radio"
      className={`rh-choice${on === v ? ' active' : ''}`}
      data-value={v ? 'on' : 'off'}
      aria-checked={on === v}
      disabled={disabled}
      onClick={() => onPick(v)}
    >
      <span className="rh-dot" aria-hidden="true" />
      {text}
    </button>
  );
  return (
    <span className="rh-pick rh-pick-radio" role="radiogroup" aria-label={label} data-testid={testId}>
      {opt(true, '启用')}
      {opt(false, '不启用')}
    </span>
  );
}

const errText = (e: unknown): string => String((e as Error)?.message ?? e);

export function AppShellCard() {
  const [state, setState] = useState<AppShellStateView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const available = appShellAvailable();

  const load = useCallback(async () => {
    if (!available) return;
    const r = await appShellState();
    if (r.ok && r.state) { setState(r.state); setErr(null); }
    else setErr(r.error);
  }, [available]);

  useEffect(() => { void load(); }, [load]);

  const pick = async (patch: { keepInTray?: boolean; autoStart?: boolean }) => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await appShellSet(patch);
      if (r.state) setState(r.state);          // 失败也要回填真值，绝不让按钮停在「看起来成功了」
      if (!r.ok) setErr(r.error);
    } catch (e) {
      setErr(errText(e));
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!available) {
    return (
      <div className="card rh-card" data-testid="app-shell-card">
        <div className="note" data-testid="app-shell-unavailable">
          浏览器模式不可用
        </div>
      </div>
    );
  }

  const st = state;
  const autoDisabled = busy || !st || st.keepInTray === false;

  return (
    <div className="card rh-card" data-testid="app-shell-card">
      {!st && !err && <div className="note" data-testid="app-shell-loading">正在读取本机真实状态…</div>}
      {err && <div className="rh-err" data-testid="app-shell-err">{err}</div>}

      {st && (
        <>
          <div className="rh-layer" data-testid="as-keep">
            <div className="rh-head">
              <span className="rh-name">关窗后留在托盘</span>
              <span className={`rh-st ${st.trayActive ? 'on' : 'idle'}`} data-testid="as-keep-st">
                {st.trayActive ? '托盘已建' : '托盘未建'}
              </span>
            </div>
            <div className="rh-desc">仅隐藏窗口</div>
            <div className="rh-foot">
              <Pick
                label="关窗后留在托盘"
                on={st.keepInTray}
                disabled={busy}
                testId="as-keep-pick"
                onPick={(on) => void pick({ keepInTray: on })}
              />
              <span className="rh-state" data-testid="as-keep-state">
                {st.keepInTray ? '当前：关窗只隐藏' : '当前：关窗即退出'}
              </span>
            </div>
          </div>

          <div className="rh-layer" data-testid="as-auto">
            <div className="rh-head">
              <span className="rh-name">开机自动启动</span>
              <span className={`rh-st ${st.autoStart ? 'on' : 'idle'}`} data-testid="as-auto-st">
                {st.applied === true ? '系统已写入' : st.applied === false ? '系统未写入' : '无法确认'}
              </span>
            </div>
            <div className="rh-desc">需先开托盘</div>
            <div className="rh-foot">
              <Pick
                label="开机自动启动"
                on={st.autoStart}
                disabled={autoDisabled}
                testId="as-auto-pick"
                onPick={(on) => void pick({ autoStart: on })}
              />
              <span className="rh-state" data-testid="as-auto-state">
                {st.keepInTray === false
                  ? '需先开启托盘常驻'
                  : st.autoStart ? '当前：开机自启已开' : '当前：不开机自启'}
              </span>
            </div>
            {st.autostartNote && <div className="rh-line" data-testid="as-auto-note">{st.autostartNote}</div>}
            {st.keepInTray && st.autoStart && st.applied === false && (
              <div className="rh-warn" data-testid="as-auto-mismatch">
                登录项未写入 · 请重存
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
