import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
import { FeedbackLoopPage } from './FeedbackLoopPage.tsx';
import './feedbackLoopPage.css';

const el = document.getElementById('root');
if (el) createRoot(el).render(<StrictMode><FeedbackLoopPage /></StrictMode>);
