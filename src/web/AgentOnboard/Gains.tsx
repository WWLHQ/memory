// 效果证据 · 用户可感知的「省」与「快」（19.1 / 9.x / 2.4.x / 19.8 反代理）
// ⚠ 结构与文案严格对齐原型 renderGains() / GAINS。
import type { ReactNode } from 'react';
import type { Gain } from '../../types/agentOnboard.ts';

interface Props {
  gains: Gain[];
  /** 容器 id（首页同时存在累计四卡与效果证据五卡，避免重复 id） */
  id?: string;
}

/**
 * desc 只允许原型用到的 <b> 强调标记；其余尖括号内容一律按纯文本渲染。
 * 不走 dangerouslySetInnerHTML：即便未来 desc 混入 <img onerror> 或脚本，也只会显示成字面文本。
 */
export function renderGainDesc(desc: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /<b>(.*?)<\/b>/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(desc)) !== null) {
    if (m.index > last) out.push(desc.slice(last, m.index));
    out.push(<b key={`b-${m.index}`}>{m[1]}</b>);
    last = m.index + m[0].length;
  }
  if (last < desc.length) out.push(desc.slice(last));
  return out.length > 0 ? out : [desc];
}

export function Gains({ gains, id = 'gains' }: Props) {
  return (
    <div className="gains" id={id}>
      {gains.map((g) => (
        <div className="gain" key={g.title}>
          <h3>{g.icon} {g.title}</h3>
          <div className="big">{g.big}</div>
          <div className="desc">{renderGainDesc(g.desc)}</div>
          <div className="src">依据：{g.src}</div>
        </div>
      ))}
    </div>
  );
}
