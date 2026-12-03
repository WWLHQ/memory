// P3-3：效果证据 desc 只把 <b> 当强调，不把任意 HTML 注入 DOM
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Gains } from '../Gains.tsx';

const gain = (desc: string) => [{
  icon: '🪙', title: 'Token 节省', big: '-58%', desc, src: '内核账本',
}];

describe('Gains desc 安全渲染', () => {
  it('保留原型使用的 <b> 强调', () => {
    const { container } = render(<Gains gains={gain('共 <b>2 次</b> 召回')} />);
    expect(container.querySelector('.desc b')?.textContent).toBe('2 次');
    expect(container.querySelector('.desc')?.textContent).toBe('共 2 次 召回');
  });

  it('其它标签与事件属性按纯文本显示，不进入 DOM', () => {
    const { container } = render(
      <Gains gains={gain('安全 <img src=x onerror="alert(1)"> <b>重点</b>')} />,
    );
    expect(container.querySelector('.desc img')).toBeNull();
    expect(container.querySelector('.desc b')?.textContent).toBe('重点');
    expect(container.querySelector('.desc')?.textContent).toContain('<img src=x onerror="alert(1)">');
  });
});
