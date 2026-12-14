// 知识库接入页独立入口（KB-MOUNT v1 §8）。
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/actionLog.ts';
import { KnowledgePage } from './KnowledgePage.tsx';
import '../shared/theme.css';
import '../shared/p0.css';
import '../shared/legacyLight.css';

const el = document.getElementById('root');
if (el) createRoot(el).render(<StrictMode><KnowledgePage /></StrictMode>);
