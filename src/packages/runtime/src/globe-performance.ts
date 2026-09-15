/** L3 policy for actual Globe host capabilities; no scene or extension implementation dependencies. */
import type { PerformanceBudget, PerformanceSample } from '../../core/src/types/performance.ts';
import { createPerformanceManager, type PerformanceManager } from './performance-manager.ts';

/** Host callbacks operate on the current device generation, including after recovery. */
export interface GlobePerformanceHost {
  /** Whether a ready requested EP5 pass exists. */ canDisablePostprocess(): boolean;
  /** Set the group's budget permission without changing user controls. */ setPostprocessBudgetEnabled(enabled: boolean): void;
  /** Whether a complete physical atmosphere is currently active. */ canDisableAtmosphere?():boolean;
  /** Independently suspend/rebuild physical atmosphere resources. */ setAtmosphereBudgetEnabled?(enabled:boolean):void;
}
/** Public adaptive controls; effect sampling quality remains owned by the scene configuration. @stability experimental */
export interface GlobePerformanceControls extends Pick<PerformanceManager,
  'budget' | 'isAdaptiveEnabled' | 'setAdaptiveEnabled' | 'activeDowngrades'> {
  /** Actual edge scale relative to requested pixel ratio. */ readonly renderScale: number;
}
/**
 * Register only capabilities wired into the current production renderer.
 * Unsupported MSAA, label and shadow switches do not produce pretend downgrade records.
 * @stability internal
 * @example const control = new GlobePerformanceController(host, budget);
 */
export class GlobePerformanceController implements GlobePerformanceControls {
  private scale = 1;
  private readonly manager: PerformanceManager;

  /** @param host Current-generation callbacks. @param budget Optional independent measurement limits. @example new GlobePerformanceController(host); */
  constructor(host: GlobePerformanceHost, budget?: Partial<PerformanceBudget>) {
    this.manager = createPerformanceManager(budget, [
      { id: 'globe-postprocess', order: 20, action: { type: 'disable-postprocess', passId: 'globe-postprocess' },
        canApply: () => host.canDisablePostprocess(), apply: () => host.setPostprocessBudgetEnabled(false),
        restore: () => host.setPostprocessBudgetEnabled(true) },
      { id: 'globe-resolution-075', order: 30, action: { type: 'reduce-resolution', scale: 0.75 },
        canApply: () => this.scale === 1, apply: () => { this.scale = 0.75; }, restore: () => { this.scale = 1; } },
      { id: 'globe-resolution-050', order: 31, action: { type: 'reduce-resolution', scale: 0.5 },
        canApply: () => this.scale === 0.75, apply: () => { this.scale = 0.5; }, restore: () => { this.scale = 0.75; } },
      {id:'globe-atmosphere',order:60,action:{type:'disable-atmosphere'},
        canApply:()=>!!host.setAtmosphereBudgetEnabled&&!!host.canDisableAtmosphere?.(),
        apply:()=>host.setAtmosphereBudgetEnabled?.(false),restore:()=>host.setAtmosphereBudgetEnabled?.(true)},
    ]);
  }

  /** Resolved independent measurement limits. @stability experimental */
  get budget(): PerformanceBudget { return this.manager.budget; }
  /** Current output scale. @stability experimental */
  get renderScale(): number { return this.scale; }
  /** Whether new measurements can change execution. @stability experimental */
  get isAdaptiveEnabled(): boolean { return this.manager.isAdaptiveEnabled; }
  /** Actual successfully applied capabilities. @stability experimental */
  get activeDowngrades(): PerformanceManager['activeDowngrades'] { return this.manager.activeDowngrades; }
  /** Disable restores requested output and pass targets. @param enabled Adaptive permission. @returns No value. @stability experimental @example control.setAdaptiveEnabled(false); */
  setAdaptiveEnabled(enabled: boolean): void { this.manager.setAdaptiveEnabled(enabled); }
  /** Consume one settled submission. @param sample Actual measurement. @returns No value. @stability internal @example control.evaluate(sample); */
  evaluate(sample: PerformanceSample): void { this.manager.evaluate(sample); }
  /** Restore before destroying the old device owners. @returns No value. @stability internal @example control.reset(); */
  reset(): void { this.manager.reset(); }
}
