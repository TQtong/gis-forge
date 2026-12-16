import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

// Load only the requested application. The legacy workbench stays available at ?classic=1.
const Scene = new URLSearchParams(location.search).has('classic')
    ? lazy(() => import('./App').then(({ App }) => ({ default: App })))
    : lazy(() => import('./native-scene/HarborScene').then(({ HarborScene }) => ({ default: HarborScene })));

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

createRoot(root).render(
    <StrictMode>
        <Suspense fallback={<div role="status">正在载入 GIS-Forge</div>}>
            <Scene />
        </Suspense>
    </StrictMode>,
);
