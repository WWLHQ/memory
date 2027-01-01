import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
// 候选明细分页用 PageNav（.p0-pager）；p0.css 的令牌只作用于未在 .p7-page 内覆写的元素
import '../shared/p0.css';
import { FeedbackLoopPage } from './FeedbackLoopPage.tsx';
import './feedbackLoopPage.css';

const el = document.getElementById('root');
if (el) createRoot(el).render(<StrictMode><FeedbackLoopPage /></StrictMode>);
