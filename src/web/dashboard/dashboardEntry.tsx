// 运行仪表盘独立入口（dashboard.html）。直接双击/直达也能看；作为首页时把 index.html
// 的 script 指到本文件，或让 main.tsx 渲染 <DashboardPage /> 即可（二者选一）。
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
import { installHostBridge } from '../../desktop/hostBridge.ts';
import { DashboardPage } from './DashboardPage.tsx';

installHostBridge();

const el = document.getElementById('root');
if (!el) throw new Error('#root 容器缺失（检查 dashboard.html）');

createRoot(el).render(
  <StrictMode>
    <DashboardPage />
  </StrictMode>,
);
