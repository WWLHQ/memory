import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
import { ReflectPage } from './ReflectPage.tsx';
import './reflectPage.css';
import '../shared/p0.css';
import '../shared/p5Page.css';

const el = document.getElementById('root');
if (el) createRoot(el).render(<StrictMode><ReflectPage /></StrictMode>);
