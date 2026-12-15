// 派生画像卡（ECHO-LOOP v2 · E6 §7.4）：个人记忆页顶部的只读聚合。
// 数据来自主进程审计里最新的 `echo_profile_card`（每周一条，append-only）；
// 默认关闭时如实显示「未生成」，读取面不可用时不伪装成空画像。
import { useEffect, useState } from 'react';
import { getKernelStorage } from '../kernel.ts';
import { profileAgeHours, readLatestUserProfile, type UserProfileSnapshot } from '../../core/memagent/echoProfileCard.ts';
import './derivedProfile.css';

export function DerivedProfileStrip() {
  const [phase, setPhase] = useState<'loading' | 'ok' | 'error'>('loading');
  const [snap, setSnap] = useState<UserProfileSnapshot | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await readLatestUserProfile(getKernelStorage());
        if (!alive) return;
        setSnap(s);
        setPhase('ok');
      } catch (e) {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase('error');
      }
    })();
    return () => { alive = false; };
  }, []);

  if (phase === 'loading') return null;
  if (phase === 'error') {
    return (
      <div className="dp-strip dp-muted" data-testid="derived-profile-unavailable">
        派生画像读取不可用：{error}
      </div>
    );
  }
  if (!snap || snap.cards.length === 0) {
    return (
      <div className="dp-strip dp-muted" data-testid="derived-profile-empty">
        派生画像未生成：默认关闭（增长参数「用户/项目画像」），开启后每周从「被采用/被纠正」的偏好与决策记忆生成，只读展示、不覆盖原记忆。
      </div>
    );
  }
  const age = profileAgeHours(snap, Date.now());
  return (
    <section className="dp-strip" data-testid="derived-profile">
      <div className="dp-head">
        <b>派生画像</b>
        <span className="dp-sub">
          {snap.cards.length} 个项目 · 证据口径 {snap.evidence_rule}
          {age !== null ? ` · ${age} 小时前生成` : ''} · 只读，不参与召回
        </span>
      </div>
      <div className="dp-cards">
        {snap.cards.map((c) => (
          <article className="dp-card" key={c.project_id} data-testid={`dp-card-${c.project_id}`}>
            <div className="dp-title">{c.title}</div>
            <ul className="dp-list">
              {c.statements.map((s) => (
                <li key={s.mem_id}>
                  <span className="dp-text">{s.text}</span>
                  <span className="dp-ev">
                    {s.category === 'preference' ? '偏好' : '决策'}
                    {s.adopted > 0 ? ` · 采用 ${s.adopted}` : ''}
                    {s.corrected > 0 ? ` · 纠正 ${s.corrected}` : ''}
                    {' · '}{s.mem_id.slice(-8)}
                  </span>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
