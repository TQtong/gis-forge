/** Production EP5 lifecycle and encoder adapters; GPU submission belongs to the host graph. */
import type { ExtensionRegistry, ExtensionLifecycle } from './contracts.ts';
import type { PostProcessPass, PostProcessContext, PostProcessIntermediateTextureSpec } from './custom-postprocess.ts';
import type { RenderResourceScope } from '../../scene/src/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { TemporalHistoryController } from '../../core/src/types/temporal-history.ts';
import type { PostEffectSubmission } from '../../core/src/types/render-submission.ts';
import type { GlobeEffectsPassState } from '../../core/src/types/globe-effects.ts';

/** CPU controls captured for the same registered factory across device replacement. */
export interface PostProcessTarget {
  /** Registry identity. */ readonly id: string;
  /** Factory identity prevents restoring settings into a different registration with the same id. */
  readonly factory: NonNullable<ReturnType<ExtensionRegistry['getPostProcess']>>;
  /** Most recently observed enabled state, or undefined while no instance was ready. */ readonly enabled: boolean | undefined;
  /** Successful explicit uniform updates, with independent immutable vector copies. */
  readonly uniforms: readonly (readonly [string, number | readonly number[]])[];
}

/** Stable encoder adapter structurally consumable by L2 without an upward dependency. */
export interface PostProcessEncoder {
  /** Registered pass id. */ readonly id: string;
  /** Internal host adapter; public PostProcessPass.execute keeps its four arguments. */
  execute(encoder: GPUCommandEncoder, color: GPUTextureView, depth: GPUTextureView, output: GPUTextureView,
    frame?: import('../../core/src/types/globe-effects-frame.ts').GlobeEffectsFrameContext,
    trackSubmission?: (submission: PostEffectSubmission) => void): void;
}
/** Read-only lifecycle summary; GPU resources stay private. */
export interface PostProcessStatus extends GlobeEffectsPassState {
  /** Last callback error, or null. */ readonly error: Error | null;
}
/** One registered pass and its isolated device-generation resources. */
interface Entry {
  /** Successful CPU controls; separate from driver resources. */ uniforms: Map<string, number | readonly number[]>;
  /** Factory that owns the captured controls. */ factory: PostProcessTarget['factory'];
  /** Enabled target retained while setup is pending. */ enabledTarget: boolean | undefined;
  /** Validated per-pass intermediate declarations. */ specs: readonly PostProcessIntermediateTextureSpec[];
  /** Current resolution-owned intermediate handles. */ intermediates: Map<string, ReturnType<RenderResourceScope['services']['textureManager']['create']>>;
  /** Registry id. */ id: string;
  /** Error boundary key. */ key: string;
  /** Cancellation signal for setup and assets. */ abort: AbortController;
  /** Scope lifetime. */ scope: RenderResourceScope;
  /** Independent history owner; null for stateless effects. */ history: TemporalHistoryController | null;
  /** Constructed payload, null before factory invocation. */ pass: PostProcessPass | null;
  /** Whether setup completed successfully. */ ready: boolean;
  /** Whether this entry was removed. */ removed: boolean;
  /** Whether destroy was invoked. */ destroyed: boolean;
  /** Last physical width. */ width: number;
  /** Last physical height. */ height: number;
  /** Current callback error. */ error: Error | null;
  /** Setup settlement. */ setup: Promise<void>;
  /** Stable graph adapter. */ encoder: PostProcessEncoder;
}

/**
 * Manage registered EP5 passes with asynchronous setup and stable frame-graph callbacks.
 * @stability experimental
 * @example const chain = new PostProcessChain(registry, lifecycle, context, makeScope);
 */
export class PostProcessChain {
  private readonly entries = new Map<string, Entry>();
  private active: readonly PostProcessEncoder[] = [];
  private readonly unlisten: (() => void)[];
  private alive = true;
  /** Independent budget gate never overwrites a user's pass.enabled target. */
  private budgetEnabled = true;
  private revision = 0;
  private readonly registry: ExtensionRegistry;
  private readonly lifecycle: ExtensionLifecycle;
  private readonly context: Pick<PostProcessContext, 'device' | 'format' | 'depthFormat'>;
  private readonly makeScope: () => RenderResourceScope;
  private readonly restoredTargets: Map<string, PostProcessTarget>;

  /**
   * Attach to an existing registry and initialize its registered passes.
   * @param registry Borrowed public registry.
   * @param lifecycle Borrowed error boundary.
   * @param context Device and linear HDR/depth formats.
   * @param makeScope Factory for independent, accounted allocation owners.
   * @param targets Previously captured CPU controls, if rebuilding the same registrations.
   * @example const chain = new PostProcessChain(registry, life, context, makeScope);
   */
  constructor(registry: ExtensionRegistry, lifecycle: ExtensionLifecycle,
    context: Pick<PostProcessContext, 'device' | 'format' | 'depthFormat'>,
    makeScope: () => RenderResourceScope, targets: readonly PostProcessTarget[] = []) {
    this.restoredTargets = new Map(targets.map(target => [target.id, target]));
    this.registry = registry; this.lifecycle = lifecycle; this.context = context; this.makeScope = makeScope;
    this.unlisten = [registry.on('registered', info => { if (info.type === 'postProcess') this.add(info.id); }),
      registry.on('unregistered', info => { if (info.type === 'postProcess') this.remove(info.id); }),
      lifecycle.onError((key, error) => {
        for (const entry of this.entries.values()) if (entry.key === key) entry.error = error;
      })];
    for (const info of registry.listByType('postProcess')) this.add(info.id);
  }

  /** Configuration/registry revision for temporal invalidation. @stability experimental */
  get version(): number { return this.revision; }

  /** Whether a ready requested pass can actually be suspended. @stability internal */
  get hasEnabledPasses(): boolean {
    for (const entry of this.entries.values()) if (entry.ready && entry.pass?.enabled && !this.lifecycle.isDisabled(entry.key)) return true;
    return false;
  }

  /** Check one pass without allocating a status snapshot; used by frame-time projection gates.
   * @param id Registered postprocess id.
   * @returns True only when the pass is ready, enabled and not budget-suspended.
   * @stability internal
   * @example chain.isReadyAndEnabled('globe-taa');
   */
  isReadyAndEnabled(id: string): boolean {
    this.assertAlive();
    const entry = this.entries.get(id);
    return this.budgetEnabled && !!entry?.ready && !!entry.pass?.enabled && !this.lifecycle.isDisabled(entry.key);
  }

  /** Suspend or restore the group without invoking user setters. @param enabled Budget permission. @returns No value. @stability internal @example chain.setBudgetEnabled(false); */
  setBudgetEnabled(enabled: boolean): void {
    this.assertAlive();
    if (typeof enabled !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Budget gate must be boolean.');
    if (this.budgetEnabled === enabled) return;
    this.budgetEnabled = enabled; this.revision++;
    if (!enabled) for (const entry of this.entries.values()) this.releaseSizedResources(entry);
  }

  /**
   * Resize ready passes and return a stable, sorted list of active encoders.
   * @param width Physical output width; zero pauses.
   * @param height Physical output height; zero pauses.
   * @returns Borrowed list, replaced only when membership/order changes.
   * @stability experimental
   * @example renderer.prepare(camera, viewport, chain.prepare(1280, 720));
   */
  prepare(width: number, height: number): readonly PostProcessEncoder[] {
    this.assertAlive();
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0) throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid postprocess viewport.', { width, height });
    if (!this.budgetEnabled || width === 0 || height === 0) {
      for (const entry of this.entries.values()) this.releaseHistory(entry);
      if (this.active.length) this.active = [];
      return this.active;
    }
    // Keep the same list on ordinary frames; allocation occurs only when registration/order changes.
    let changed = false, count = 0;
    for (const entry of this.entries.values()) {
      const pass = entry.pass;
      if (!entry.ready || !pass || !pass.enabled || this.lifecycle.isDisabled(entry.key)) {
        this.releaseHistory(entry); continue;
      }
      if (entry.width !== width || entry.height !== height) {
        const ok = this.lifecycle.safeExecute(entry.key, () => { this.resize(entry, width, height); return true; }, false);
        if (!ok || entry.removed) continue;
        entry.width = width; entry.height = height;
      }
      if (!this.active.includes(entry.encoder)) changed = true;
      count++;
    }
    if (count !== this.active.length) changed = true;
    if (!changed) {
      for (let i = 1; i < this.active.length; i++) {
        if (this.entries.get(this.active[i - 1]!.id)!.pass!.order > this.entries.get(this.active[i]!.id)!.pass!.order) changed = true;
      }
    }
    if (changed) this.active = [...this.entries.values()].filter(e => e.ready && e.pass?.enabled &&
      !this.lifecycle.isDisabled(e.key) && e.width === width && e.height === height)
      .sort((a, b) => a.pass!.order - b.pass!.order || a.id.localeCompare(b.id)).map(e => e.encoder);
    return this.active;
  }

  /**
   * Retry a failed setup or manually reenable a callback-disabled pass.
   * @param id Registered id.
   * @returns Whether the pass is ready after retry.
   * @stability experimental
   * @example await chain.reenable('color');
   */
  async reenable(id: string): Promise<boolean> {
    this.assertAlive();
    if (!this.registry.has('postProcess', id)) return false;
    const entry = this.entries.get(id);
    if (entry?.ready) { await this.lifecycle.reenable('postProcess', id); entry.error = null; return true; }
    const target = this.captureTargets().find(target => target.id === id);
    this.remove(id); if (target) this.restoredTargets.set(id, target); this.add(id);
    const next = this.entries.get(id);
    await next?.setup;
    return next?.ready === true && !next.removed;
  }

  /**
   * Invoke an enabled-state change through the error boundary.
   * @param id Ready registered id.
   * @param enabled Requested flag.
   * @returns Whether the callback completed.
   * @stability experimental
   * @example chain.setEnabled('color', false);
   */
  setEnabled(id: string, enabled: boolean): boolean {
    this.assertAlive();
    if (typeof enabled !== 'boolean') throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Postprocess enabled must be boolean.', { id });
    const entry = this.entries.get(id);
    if (!entry?.ready || !entry.pass) return false;
    // Globe calls this gate from every frame. Treat an unchanged target as a no-op;
    // otherwise the graph revision changes every frame and invalidates all histories.
    if (entry.pass.enabled === enabled && entry.enabledTarget === enabled) return true;
    return this.lifecycle.safeExecute(entry.key, () => {
      entry.pass!.setEnabled(enabled); entry.enabledTarget = enabled; this.revision++;
      if (!enabled) this.releaseHistory(entry);
      return true;
    }, false);
  }

  /**
   * Update a ready pass uniform through lifecycle isolation.
   * @param id Registered id.
   * @param name Shader-specific uniform name.
   * @param value Finite scalar or vector.
   * @returns Whether the callback completed.
   * @stability experimental
   * @example chain.setUniform('color', 'strength', 0.5);
   */
  setUniform(id: string, name: string, value: number | readonly number[]): boolean {
    this.assertAlive();
    const valid = typeof value === 'number' ? Number.isFinite(value)
      : Array.isArray(value) && value.every(component => typeof component === 'number' && Number.isFinite(component));
    if (!valid || typeof name !== 'string' || !name.trim()) throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid postprocess uniform.', { id, name });
    const entry = this.entries.get(id);
    if (!entry?.ready || !entry.pass) return false;
    const copy = typeof value === 'number' ? value : [...value];
    return this.lifecycle.safeExecute(entry.key, () => {
      entry.pass!.setUniform(name, typeof copy === 'number' ? copy : [...copy]);
      entry.uniforms.set(name, typeof copy === 'number' ? copy : Object.freeze(copy)); this.revision++; return true;
    }, false);
  }

  /** Read a copied uniform value. @param id Registered id. @param name Uniform name. @returns Scalar/vector or undefined. @stability experimental @example chain.getUniform('color', 'strength'); */
  getUniform(id: string, name: string): number | readonly number[] | undefined {
    this.assertAlive();
    const entry = this.entries.get(id);
    if (!entry?.ready || !entry.pass) return undefined;
    return this.lifecycle.safeExecute(entry.key, () => {
      const value = entry.pass!.getUniform(name);
      return typeof value === 'number' || value === undefined ? value : [...value];
    });
  }

  /** Return independent status snapshots. @returns States and actual failures. @stability experimental @example chain.getStatus(); */
  getStatus(): readonly PostProcessStatus[] {
    return Object.freeze([...this.entries.values()].map(e => {
      const failed = this.lifecycle.isDisabled(e.key);
      const requested = e.ready && !!e.pass?.enabled;
      const disabledByBudget = requested && !failed && !this.budgetEnabled;
      return Object.freeze({ id: e.id, nodeId: `globe-postprocess:${e.id}`, error: e.error,
        state: failed || (e.ready && (!requested || disabledByBudget)) ? 'disabled' as const
          : e.error ? 'error' as const : e.ready ? 'ready' as const : 'initializing' as const,
        disabledByBudget, gpuMemoryBytes: e.scope.gpuMemoryBytes,
        reason: e.error?.message ?? (disabledByBudget ? 'Suspended by performance budget.' :
          !e.ready ? 'Preparing effect resources.' : !requested ? 'Disabled by user.' : null) });
    }));
  }

  /** Capture successful controls for resource recovery, without GPU references. @returns Immutable targets. @stability internal @example nextTargets = chain.captureTargets(); */
  captureTargets(): readonly PostProcessTarget[] {
    this.assertAlive();
    return Object.freeze([...this.entries.values()].map(entry => Object.freeze({ id: entry.id, factory: entry.factory,
      enabled: entry.ready ? this.lifecycle.safeExecute(entry.key, () => entry.pass!.enabled, entry.enabledTarget) : entry.enabledTarget,
      uniforms: Object.freeze([...entry.uniforms].map(([name, value]) => Object.freeze([name,
        typeof value === 'number' ? value : Object.freeze([...value])] as const))) })));
  }

  /** Detach registry events and cancel every owned pass. @returns No value. @stability experimental @example chain.destroy(); */
  destroy(): void {
    if (!this.alive) return;
    this.alive = false;
    for (const unsubscribe of this.unlisten) unsubscribe();
    for (const id of this.entries.keys()) this.remove(id);
    this.active = [];
  }

  /** Reject access after host teardown. @returns No value. @example this.assertAlive(); */
  private assertAlive(): void {
    if (!this.alive) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Postprocess chain is destroyed.');
  }

  /** Start one generation of setup. @param id Registered id. @returns No value. @example this.add('color'); */
  private add(id: string): void {
    if (!this.alive || this.entries.has(id)) return;
    const factory = this.registry.getPostProcess(id);
    if (!factory) return;
    const scope = this.makeScope();
    const saved = this.restoredTargets.get(id), target = saved?.factory === factory ? saved : undefined;
    // Consume restoration once. Explicit unregister/re-register starts a fresh user lifetime.
    this.restoredTargets.delete(id);
    this.revision++;
    const entry: Entry = { id, key: `postProcess:${id}`, abort: new AbortController(), scope, pass: null,
      factory, uniforms: new Map(target?.uniforms), enabledTarget: target?.enabled,
      specs: [], intermediates: new Map(), history: null,
      ready: false, removed: false, destroyed: false, width: 0, height: 0, error: null, setup: Promise.resolve(),
      encoder: { id, execute: (encoder, color, depth, output, frame, trackSubmission) => {
        if (!this.budgetEnabled || entry.removed || !entry.ready || !entry.pass?.enabled) throw new GeoForgeError(
          GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Postprocess membership changed during frame encoding.', { id });
        const revision = this.revision;
        const ok = this.lifecycle.safeExecute(entry.key, () => {
          const pass = entry.pass!;
          if (entry.history) {
            if (!frame || !trackSubmission) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
              'Temporal postprocess requires frame inputs and submission ownership.', { id });
            entry.history.begin(frame);
          }
          if (pass.update) {
            if (!frame) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
              'This postprocess requires a complete Globe frame context.', { id });
            pass.update(frame);
          }
          // An update may unregister itself or change the chain. Never execute its disposed resources.
          if (revision !== this.revision || entry.removed || !pass.enabled || this.lifecycle.isDisabled(entry.key))
            throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Postprocess changed during update.', { id });
          pass.execute(encoder, color, depth, output);
          if (revision !== this.revision || entry.removed || !pass.enabled) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
            'Postprocess registry changed during frame encoding.', { id });
          if (entry.history) trackSubmission!(entry.history.seal());
          return true;
        }, false);
        if (!ok) {
          entry.history?.discard();
          throw new GeoForgeError(GeoForgeErrorCode.EXTENSION_RENDER_FAILED,
            'Postprocess encoding failed; discard this frame.', { id }, entry.error ?? undefined);
        }
        entry.error = null;
      } } };
    this.entries.set(id, entry);
    entry.setup = this.lifecycle.safeExecuteAsync(entry.key, async () => {
      entry.pass = factory();
      if (entry.pass.id !== id || !Number.isFinite(entry.pass.order)) throw new GeoForgeError(
        GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Postprocess id/order is invalid.', { id });
      const names = new Set<string>();
      entry.specs = (entry.pass.intermediateTextures ?? []).map(spec => {
        if (!spec.name.trim() || names.has(spec.name) || !Number.isFinite(spec.scale ?? 1) || (spec.scale ?? 1) <= 0)
          throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, 'Invalid intermediate texture declaration.', { id, name: spec.name });
        names.add(spec.name); return { ...spec };
      });
      const historySpecs = entry.pass.historyTextures;
      if (historySpecs !== undefined && (!Array.isArray(historySpecs) || historySpecs.length > 0))
        entry.history = scope.createTemporalHistory(historySpecs);
      await entry.pass.setup({ ...this.context, ...scope.services, signal: entry.abort.signal,
        temporalHistory: entry.history?.access,
        getIntermediateTexture: name => {
          const texture = entry.intermediates.get(name);
          if (!texture || entry.removed) throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH,
            'Postprocess intermediate is not available for this frame.', { id, name });
          return texture.view;
        } });
      if (entry.removed) return false;
      for (const [name, value] of entry.uniforms) entry.pass.setUniform(name, typeof value === 'number' ? value : [...value]);
      if (entry.enabledTarget !== undefined) entry.pass.setEnabled(entry.enabledTarget);
      return true;
    }, false).then(ok => {
      if (entry.removed) { this.cleanup(entry); return; }
      entry.ready = ok;
      if (!ok) this.cleanup(entry);
    });
  }

  /** Cancel an entry before a new generation can reuse its key. @param id Registered id. @returns No value. @example this.remove('color'); */
  private remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.removed = true; entry.abort.abort(); this.entries.delete(id);
    this.revision++;
    this.lifecycle.destroy('postProcess', id);
    // Already-submitted WebGPU commands retain resources; destruction only prevents future submissions.
    if (entry.ready) this.cleanup(entry);
    else entry.scope.dispose();
  }

  /** Call destroy once, including partial asynchronous setup. @param entry Retired or failed entry. @returns No value. @example this.cleanup(entry); */
  private cleanup(entry: Entry): void {
    if (entry.destroyed) return;
    entry.destroyed = true;
    entry.abort.abort();
    // Separate cleanup key allows teardown even after render callbacks exhausted their budget.
    this.lifecycle.safeExecute(`${entry.key}:destroy`, () => entry.pass?.destroy());
    this.lifecycle.destroy('postProcess', `${entry.id}:destroy`);
    entry.scope.dispose();
  }

  /** Retire disabled histories once; reactivation must rebuild and notify the pass. @param entry Owner. @returns No value. @example this.releaseHistory(entry); */
  private releaseHistory(entry: Entry): void {
    if (!entry.history || (entry.width === 0 && entry.height === 0)) return;
    entry.history.release(); entry.width = 0; entry.height = 0;
  }

  /** Retire resolution-dependent allocations after their last queued use. @param entry Resource owner. @returns No value. @example this.releaseSizedResources(entry); */
  private releaseSizedResources(entry: Entry): void {
    this.releaseHistory(entry); entry.width = 0; entry.height = 0;
    if (!entry.intermediates.size) return;
    const previous = entry.intermediates, manager = entry.scope.services.textureManager;
    entry.intermediates = new Map();
    const release = (): void => { for (const handle of previous.values()) manager.release(handle); };
    void this.context.device.queue.onSubmittedWorkDone().then(release, release);
  }

  /**
   * Replace declared intermediate attachments atomically before the resize callback.
   * @param entry Ready owner.
   * @param width Full physical width.
   * @param height Full physical height.
   * @returns No value; failures retain prior intermediates and invalidate history preparation.
   * @example this.resize(entry, 1280, 720);
   */
  private resize(entry: Entry, width: number, height: number): void {
    const manager = entry.scope.services.textureManager;
    const previous = entry.intermediates, next: Entry['intermediates'] = new Map();
    try {
      for (const spec of entry.specs) next.set(spec.name, manager.create({
        size: [Math.max(1, Math.ceil(width * (spec.scale ?? 1))), Math.max(1, Math.ceil(height * (spec.scale ?? 1)))],
        format: spec.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      }, `EP5:${entry.id}:${spec.name}`));
      entry.intermediates = next;
      entry.history?.resize(width, height);
      entry.pass!.onResize(width, height);
    } catch (error) {
      // A failed resize cannot expose a partly prepared history on a later reenable.
      entry.history?.release();
      if (entry.history) { entry.width = 0; entry.height = 0; }
      entry.intermediates = previous;
      for (const handle of next.values()) manager.release(handle);
      throw error;
    }
    // Old views may still be referenced by already submitted work; release on its completion.
    void this.context.device.queue.onSubmittedWorkDone().then(
      () => { for (const handle of previous.values()) manager.release(handle); },
      () => { for (const handle of previous.values()) manager.release(handle); });
  }
}
