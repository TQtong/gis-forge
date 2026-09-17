/** Complete shared effects contracts; resource preparation and state ownership live above L0. */
import type { GPUTimingStatus, RenderPassStats } from './render-stats.ts';

/** Requested sampling budget, independent of artistic parameters. @stability experimental */
export type GlobeEffectsQuality = 'low' | 'medium' | 'high';
/** Actual lifecycle of an effect or the complete effects graph. @stability experimental */
export type GlobeEffectsStatus = 'initializing' | 'ready' | 'disabled' | 'error';
/** Physical atmosphere lookup table names shared by API debug controls and frame-owned borrowed views. @stability experimental */
export type GlobeAtmosphereLUTDebugName = 'transmittance' | 'multipleScattering' | 'irradiance' | 'scattering' | 'singleMieScattering' | 'higherOrderScattering';

/** Vertical density polynomial copied from the reference cloud layer model. @stability experimental */
export interface CloudDensityProfileOptions {
  /** Exponential coefficient applied before the height-dependent exponential term. */
  readonly expTerm: number;
  /** Exponential slope applied to normalized layer height. */
  readonly exponent: number;
  /** Linear coefficient applied to normalized layer height. */
  readonly linearTerm: number;
  /** Constant density offset for the layer. */
  readonly constantTerm: number;
}

/** One density layer in the weather texture; arrays replace whole layers. @stability experimental */
export interface CloudLayerOptions {
  /** Unique, nonempty layer identifier. */ readonly id: string;
  /** Weather density channel; multiple layers may share one channel. */ readonly channel: 'r' | 'g' | 'b' | 'a';
  /** Bottom altitude in metres, finite and nonnegative. */ readonly altitude: number;
  /** Layer thickness in metres, finite and positive. */ readonly height: number;
  /** Finite nonnegative multiplier of the reference layer medium density. */ readonly densityScale: number;
  /** Coverage multiplier in [0,1]. */ readonly coverageScale: number;
  /** Fraction of the coarse shape texture that carves local weather density. */
  readonly shapeAmount: number;
  /** Fraction of the detail texture that erodes the coarse cloud body. */
  readonly shapeDetailAmount: number;
  /** Exponent applied to the selected weather channel before coverage remap. */
  readonly weatherExponent: number;
  /** Semicircle vertical reshaping bias; positive finite values round cloud tops. */
  readonly shapeAlteringBias: number;
  /** Weather-density transition width in [0,1]. */
  readonly coverageFilterWidth: number;
  /** Height-density profile coefficients evaluated with normalized layer height. */
  readonly densityProfile: CloudDensityProfileOptions;
}

/** Normalized user target; all groups exist and all nested values are readonly. @stability experimental */
export interface GlobeEffectsOptions {
  /** Master switch; false retains the base globe and all child targets. Default true. */ readonly enabled: boolean;
  /** User quality selection; automatic degradation never overwrites it. Default medium. */ readonly quality: GlobeEffectsQuality;
  /** Physical atmospheric scattering. */ readonly atmosphere: {
    /** Atmosphere enabled, default true. */ readonly enabled: boolean;
    /** Physical density multiplier [0,5], default 1. */ readonly densityScale: number;
    /** Aerial perspective on scene surfaces, default true. */ readonly aerialPerspective: boolean;
  };
  /** Visible celestial background; lighting inputs remain available when hidden. */ readonly sky: {
    /** Background enabled, default true. */ readonly enabled: boolean;
    /** Visible sun, default true. */ readonly sun: boolean;
    /** Visible moon, default true. */ readonly moon: boolean;
    /** Visible stars, default true. */ readonly stars: boolean;
  };
  /** Volumetric cloud coverage, motion and density layers. */ readonly clouds: {
    /** Clouds enabled, default true. */ readonly enabled: boolean;
    /** Global coverage [0,1], default 0.4. */ readonly coverage: number;
    /** Clockwise from local north, radians normalized to [0,2π); default π/2. */ readonly windDirection: number;
    /** Wind speed [0,200] metres/second, default 10. */ readonly windSpeed: number;
    /** Zero to four complete layers, default low/middle/high. */ readonly layers: readonly CloudLayerOptions[];
    /** Occlusion-integrated light shafts, default false. */ readonly lightShafts: boolean;
  };
  /** Additional thin participating medium. */ readonly fog: {
    /** Extra fog enabled, default false. */ readonly enabled: boolean;
    /** Extinction per metre [0,0.01], default 0.00002. */ readonly density: number;
  };
  /** Shadow system switches; child selections survive disabling the group. */ readonly shadows: {
    /** Shadows enabled, default true. */ readonly enabled: boolean;
    /** Object cascaded shadows, default true. */ readonly objects: boolean;
    /** Cloud shadows, default true. */ readonly clouds: boolean;
    /** Contact shadows, default true. */ readonly contact: boolean;
  };
  /** Temporal reconstruction, optics and output transforms. */ readonly postprocessing: {
    /** Scene temporal antialiasing, default true; independent of MSAA. */ readonly taa: boolean;
    /** Linear HDR bloom. */ readonly bloom: {
      /** Bloom enabled, default true. */ readonly enabled: boolean;
      /** Intensity [0,5], default 0.15. */ readonly strength: number;
      /** Linear luminance threshold [0,20], default 1. */ readonly threshold: number;
      /** Relative radius [0,2], default 0.5. */ readonly radius: number;
    };
    /** Lens ghosts, halo and glare. */ readonly lensFlare: {
      /** Lens effects enabled, default true. */ readonly enabled: boolean;
      /** Ghost images enabled, default true. */ readonly ghosts: boolean;
      /** Halo enabled, default true. */ readonly halo: boolean;
      /** Glare enabled, default true. */ readonly glare: boolean;
      /** Intensity [0,5], default 0.15. */ readonly strength: number;
    };
    /** Exposure [-10,10] EV, default 0. */ readonly exposureEV: number;
    /** HDR mapping operator, default aces. */ readonly toneMapping: 'aces' | 'none';
    /** Display-domain Hald CLUT grading. */ readonly colorGrading: {
      /** Grading enabled, default false. */ readonly enabled: boolean;
      /** Nonempty asset URL; null selects identity, the default. */ readonly lutUrl: string | null;
      /** Grading blend [0,1], default 1. */ readonly strength: number;
    };
    /** Final debanding dithering, default true. */ readonly dithering: boolean;
    /** Optional image-space filter. */ readonly filter: {
      /** Filter algorithm, default none. */ readonly mode: 'none' | 'threshold' | 'gaussian' | 'kawase' | 'mipmap' | 'surface';
      /** Radius [0,32] physical pixels, default 4. */ readonly radius: number;
      /** Linear threshold [0,20], default 1. */ readonly threshold: number;
    };
  };
  /** Actual intermediate-buffer visualization, never a replacement scene depth. */ readonly debug: {
    /** Displayed intermediate, default none. */ readonly view: 'none' | 'color' | 'depth' | 'normal' | 'velocity' | 'shadow' | 'atmosphere-lut';
    /** Reversed raw or reconstructed linear depth, default linear. */ readonly depthMode: 'raw' | 'linear';
    /** Shadow producer to inspect, default objects. */ readonly shadowSource: 'objects' | 'clouds' | 'contact';
    /** Nonnegative safe integer; missing actual cascade displays no data. Default 0. */ readonly cascadeIndex: number;
    /** Atmospheric texture to inspect, default transmittance. */ readonly lutTexture: GlobeAtmosphereLUTDebugName;
    /** Normalized 3D LUT slice [0,1], ignored for 2D textures. Default 0.5. */ readonly lutSlice: number;
  };
}

/** Recursive optional objects; arrays and their complete elements are replaced together. */
type EffectsUpdate<T> = T extends readonly unknown[] ? T : T extends object
  ? { readonly [K in keyof T]?: EffectsUpdate<T[K]> | undefined } : T;
/** Atomic partial update; undefined skips a field and only lutUrl accepts null. @stability experimental */
export type GlobeEffectsUpdate = EffectsUpdate<GlobeEffectsOptions>;

/** Resource-owner state, separate from the last submitted graph measurements. @stability experimental */
export interface GlobeEffectsPassState {
  /** Registered effect identity. */ readonly id: string;
  /** Logical graph node whose measured commands belong to this effect. */ readonly nodeId: string;
  /** Actual resource and execution state. */ readonly state: GlobeEffectsStatus;
  /** True only when a requested effect is held off by its budget gate. */ readonly disabledByBudget: boolean;
  /** Current failure, initialization or suspension explanation. */ readonly reason: string | null;
  /** Live owned allocation bytes, including retirement; excludes borrowed scene attachments. */ readonly gpuMemoryBytes: number;
}

/** Actual pass state with canonical rendering measurements. @stability experimental */
export interface GlobeEffectsPassStats extends RenderPassStats {
  /** Initialization/visibility/error state, independent of timestamp availability. */ readonly status: GlobeEffectsStatus;
  /** Whether this pass is temporarily disabled by the performance budget. */ readonly disabledByBudget: boolean;
  /** Initialization, failure, degradation or unavailable-data explanation; null when none applies. */ readonly reason: string | null;
  /** Live owned allocation bytes, including retirement, for this effect owner. */ readonly gpuMemoryBytes: number;
}
/** Independent readonly snapshot of actual execution; never fabricate GPU timing. @stability experimental */
export interface GlobeEffectsStats {
  /** Actual built-in asset readiness and owned memory, separate from measured graph passes. */ readonly assets: readonly GlobeEffectsAssetStats[];
  /** Actual surface edge scale relative to requested DPR, independent of effect sampling quality. */ readonly renderScale: number;
  /** Actual graph lifecycle; a requested configuration is not proof of readiness. */ readonly status: GlobeEffectsStatus;
  /** Requested sampling quality. */ readonly requestedQuality: GlobeEffectsQuality;
  /** Actual selected sampling quality; null while no effect configuration is active. */ readonly effectiveQuality: GlobeEffectsQuality | null;
  /** True when the budget has disabled any requested effect. */ readonly disabledByBudget: boolean;
  /** CPU encoding time in milliseconds for the last submitted frame, zero before the first frame. */ readonly cpuFrameTimeMs: number;
  /** Actual GPU time in milliseconds; null unless the measurement is complete. */ readonly gpuFrameTimeMs: number | null;
  /** Availability of the actual GPU measurement. */ readonly gpuTimingStatus: GPUTimingStatus;
  /** GPU timing failure or unavailability explanation, null when available. */ readonly gpuTimingError: string | null;
  /** Live L1-accounted bytes owned by effects, including retiring resources. */ readonly effectsGpuMemoryBytes: number;
  /** Actual draw commands issued by effects in the last submitted frame. */ readonly effectDrawCalls: number;
  /** Last submitted frame index; -1 before the first successful submission. */ readonly frameIndex: number;
  /** Graph/pass state explanation, null when none applies. */ readonly reason: string | null;
  /** Independent snapshots, including initializing or disabled requested passes. */ readonly passes: readonly GlobeEffectsPassStats[];
}

/** Read-only built-in asset state; contains no GPU handles or image data. @stability experimental */
export interface GlobeEffectsAssetStats {
  /** Stable asset identity. */ readonly id: string;
  /** Whether the asset is requested and usable. */ readonly status: GlobeEffectsStatus;
  /** Most recent failure or preparation explanation, null when ready. */ readonly reason: string | null;
  /** Owned live and retiring GPU bytes; excludes shared fallback resources. */ readonly gpuMemoryBytes: number;
}
