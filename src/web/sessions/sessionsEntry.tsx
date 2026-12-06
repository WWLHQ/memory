import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
import { SessionsPage } from './SessionsPage.tsx';
import './sessions.css';
import '../shared/p0.css';
import '../shared/p5Page.css';

const el = document.getElementById('root');
if (el) createRoot(el).render(<StrictMode><SessionsPage /></StrictMode>);