import type { GlobeEffectsOptions, GlobeEffectsQuality, GlobeEffectsUpdate } from '../../packages/core/src/index.ts';
import { GlobeEffectsState } from '../../packages/scene/src/index.ts';

/** Camera placement used by an application-level globe preset. */
export interface GlobePresetCamera {
    /** Camera altitude in metres. */
    readonly alt: number;
    /** Camera bearing in degrees. */
    readonly bearing: number;
    /** Camera pitch in degrees. */
    readonly pitch: number;
}

/** Complete visual and camera selection shown by the effects panel. */
export interface GlobePresetDefinition {
    /** Stable selection id. */
    readonly id: string;
    /** Chinese display label. */
    readonly label: string;
    /** Fixed UTC ISO timestamp used for deterministic screenshots. */
    readonly date: string;
    /** Camera placement in the public Globe3D degree-based API. */
    readonly camera: GlobePresetCamera;
    /** Partial effect override applied on top of the default target. */
    readonly update: GlobeEffectsUpdate;
    /** Whether the deterministic terrain/building scene should be enabled. */
    readonly demo?: boolean;
}

/** Application presets from doc/3d-effects/07-presets-and-assets.md. */
export const GLOBE_PRESETS: readonly GlobePresetDefinition[] = [
    { id: 'space', label: '太空地球', date: '2026-06-21T04:00:00Z', camera: { alt: 20_000_000, bearing: 0, pitch: -90 }, update: { clouds: { coverage: 0.25 } } },
    { id: 'clear', label: '晴空', date: '2026-06-21T04:00:00Z', camera: { alt: 8_000, bearing: 0, pitch: -10 }, update: { clouds: { enabled: false } } },
    { id: 'cloudy', label: '多云', date: '2026-06-21T04:00:00Z', camera: { alt: 20_000_000, bearing: 0, pitch: -90 }, update: {} },
    { id: 'sunset', label: '日落', date: '2026-06-21T11:35:00Z', camera: { alt: 8_000, bearing: 300, pitch: -5 }, update: { clouds: { coverage: 0.3, lightShafts: true } } },
    { id: 'night', label: '夜景', date: '2026-06-21T16:00:00Z', camera: { alt: 8_000, bearing: 0, pitch: -5 }, update: { clouds: { coverage: 0.15 }, postprocessing: { exposureEV: 1 } } },
    // The sample is centered beneath the camera. A near-nadir pitch keeps the whole 14 km
    // analytic patch and its 0.9-1.7 km buildings inside the finite 45 degree view cone.
    { id: 'building-shadow', label: '建筑阴影', date: '2026-06-21T08:00:00Z', camera: { alt: 2_500, bearing: 30, pitch: -80 }, update: { clouds: { coverage: 0.2, lightShafts: true }, fog: { enabled: true } }, demo: true },
] as const;

/** Resolve one preset to a complete target while retaining the caller's requested quality. */
export function resolveGlobePresetEffects(quality: GlobeEffectsQuality, update: GlobeEffectsUpdate): GlobeEffectsOptions {
    const state = new GlobeEffectsState({ quality });
    state.update(update);
    return state.current;
}
