import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
// The unified workbench is the default. The accepted standalone globe demo remains available explicitly.
const Scene = new URLSearchParams(location.search).has('harbor')
    ? lazy(() => import('./native-scene/HarborScene').then(({ HarborScene: Scene }) => ({ default: Scene })))
    : lazy(() => import('./UnifiedWorkbench').then(({ UnifiedWorkbench: Scene }) => ({ default: Scene })));

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

createRoot(root).render(
    <StrictMode>
        <Suspense fallback={<div role="status">正在载入 GIS-Forge</div>}>
            <Scene />
        </Suspense>
    </StrictMode>,
);
