import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
// Default route enters the GIS-Forge Product Home Portal & Studio.
// Explicit ?harbor, ?classic, and ?legacy-workbench routes remain intact for backward compatibility.
const query = new URLSearchParams(location.search);
const Scene = query.has('harbor')
    ? lazy(() => import('./native-scene/HarborScene').then(({ HarborScene: Scene }) => ({ default: Scene })))
    : query.has('classic')
        ? lazy(() => import('./App').then(({ App: Scene }) => ({ default: Scene })))
        : query.has('legacy-workbench')
            ? lazy(() => import('./UnifiedWorkbench').then(({ UnifiedWorkbench: Scene }) => ({ default: Scene })))
            : lazy(() => import('./studio/StudioApp').then(({ StudioApp: Scene }) => ({ default: Scene })));

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

let initialFallbackText = '正在载入 GIS-Forge…';
try {
    if (window.localStorage.getItem('gis-forge.studio.locale') === 'en') {
        initialFallbackText = 'Loading GIS-Forge…';
    }
} catch {
    // Ignore storage restriction in private browsing mode
}

createRoot(root).render(
    <StrictMode>
        <Suspense fallback={<div role="status">{initialFallbackText}</div>}>
            <Scene />
        </Suspense>
    </StrictMode>,
);
