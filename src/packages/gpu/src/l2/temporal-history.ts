/** Independent submission-owned history banks. Allocation and accounting stay with L1. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { createObjectPool } from '../../../core/src/infra/object-pool.ts';
import type { PostEffectSubmission } from '../../../core/src/types/render-submission.ts';
import type { TemporalHistoryAccess, TemporalHistoryController, TemporalHistoryInvalidation, TemporalHistoryTextureSpec } from '../../../core/src/types/temporal-history.ts';
import type { TextureManager, TextureHandle } from '../l1/texture-manager.ts';

/** A complete pair at one resolution, retired only after its last submission. */
interface Banks {
  /** Named channels in each bank. */ textures: readonly [Map<string, TextureHandle>, Map<string, TextureHandle>];
  /** Most recent submission using either bank. */ completion: Promise<void> | null;
}
/** Pooled host-only token; graph callers must not retain it beyond settlement. */
interface Lease extends PostEffectSubmission {
  /** Owning pair. */ banks: Banks | null;
  /** 0 encoding, 1 sealed, 2 submitted, 3 discarded/settled. */ phase: number;
  /** Local invalidation version at seal. */ version: number;
  /** Submitted frame metadata. */ frameIndex: number;
  /** Submitted scene version. */ sceneVersion: number;
  /** Submitted surface version. */ surfaceVersion: number;
  /** Encoded destination bank. */ write: number;
  /** Stable completion while the token is borrowed. */ completion: Promise<void> | null;
}
/** Formats required by scene TAA, cloud radiance/transmission/distance and validity. */
const FORMATS: readonly string[] = ['rgba16float', 'rg16float', 'r16float', 'r32float', 'rg32float', 'rgba32float', 'r8unorm', 'depth32float'];

/**
 * Own one effect's independent history group; constructors allocate no GPU textures.
 * @stability experimental
 * @example const history = new TemporalHistory(device, textures, specs);
 */
export class TemporalHistory implements TemporalHistoryController {
  private readonly queue: GPUQueue;
  /** Native device limit, checked before L1 allocation to avoid invalid GPU handles. */
  private readonly maxDimension: number;
  private readonly manager: TextureManager;
  private readonly specs: readonly TemporalHistoryTextureSpec[];
  private readonly owned = new Set<Banks>();
  private banks: Banks | null = null;
  private width = 0;
  private height = 0;
  private read = 0;
  private valid = false;
  private reason: TemporalHistoryInvalidation | null = 'first-frame';
  private version = 0;
  private lastFrame = -1;
  private sceneVersion = -1;
  private surfaceVersion = -1;
  private alive = true;
  private pending: Lease | null = null;
  /** Pool grows only with actual in-flight work; ordinary frames reuse tokens. */
  private readonly leases = createObjectPool<Lease>(() => this.createLease(), lease => { lease.banks = null; }, 0);
  /** Public view has no allocation or submission methods. @stability experimental */
  readonly access: TemporalHistoryAccess;

  /** @param device Actual submission device and limits. @param manager L1 owner. @param specs Complete named channels. @example new TemporalHistory(device, manager, [{name:'color',format:'rgba16float'}]); */
  constructor(device: GPUDevice, manager: TextureManager, specs: readonly TemporalHistoryTextureSpec[]) {
    this.queue = device.queue; this.manager = manager; this.maxDimension = device.limits.maxTextureDimension2D;
    const names = new Set<string>();
    if (!Array.isArray(specs) || specs.length === 0) this.fail('History requires at least one channel.');
    this.specs = Object.freeze(Array.from(specs, spec => {
      if (!spec || typeof spec.name !== 'string' || !spec.name.trim() || names.has(spec.name) || !FORMATS.includes(spec.format) ||
        (spec.scale !== undefined && (!Number.isFinite(spec.scale) || spec.scale <= 0))) this.fail('Invalid temporal history channel.');
      names.add(spec.name); return Object.freeze({ name: spec.name, format: spec.format, scale: spec.scale ?? 1 });
    }));
    const owner = this;
    this.access = Object.freeze({
      get valid() { return owner.valid; }, get previousFrameIndex() { return owner.lastFrame; }, get invalidation() { return owner.reason; },
      previous: (name: string) => owner.view(name, owner.read), current: (name: string) => owner.view(name, 1 - owner.read),
      invalidate: (reason?: TemporalHistoryInvalidation) => { owner.assertAlive(); owner.invalidate(reason); },
    });
  }

  /** Replace both banks atomically; zero dimensions release. @param width Physical width. @param height Physical height. @returns No value. @stability experimental @example history.resize(1280,720); */
  resize(width: number, height: number): void {
    this.assertAlive();
    if (this.pending) this.fail('Cannot resize a history during encoding.');
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0) this.fail('Invalid history viewport.');
    if (width === 0 || height === 0) { this.release(); return; }
    if (this.banks && this.width === width && this.height === height) return;
    const next: Banks = { textures: [new Map(), new Map()], completion: null };
    try {
      for (let bank = 0; bank < 2; bank++) for (const spec of this.specs) {
        const w = Math.max(1, Math.ceil(width * spec.scale!)), h = Math.max(1, Math.ceil(height * spec.scale!));
        if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w > this.maxDimension || h > this.maxDimension)
          this.fail('History extent exceeds the device texture limit.', { width: w, height: h, limit: this.maxDimension });
        next.textures[bank]!.set(spec.name, this.manager.create({ size: [w, h], format: spec.format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST },
        `TemporalHistory:${spec.name}:${bank}`));
      }
    } catch (error) {
      for (const bank of next.textures) for (const texture of bank.values()) this.manager.release(texture);
      throw error;
    }
    const previous = this.banks;
    this.owned.add(next); this.banks = next; this.width = width; this.height = height; this.read = 0; this.lastFrame = -1;
    this.invalidate(previous ? 'surface' : 'first-frame');
    if (previous) this.retire(previous);
  }

  /** Stage metadata without publishing a bank. @param frame Submission inputs. @returns No value. @stability internal @example history.begin(frame); */
  begin(frame: Parameters<TemporalHistoryController['begin']>[0]): void {
    this.assertAlive();
    if (!this.banks || this.pending) this.fail('History is unprepared or already encoding.');
    if (!frame || !Number.isSafeInteger(frame.frameIndex) || frame.frameIndex < 0 ||
      !Number.isSafeInteger(frame.sceneVersion) || frame.sceneVersion < 0 ||
      !Number.isSafeInteger(frame.surfaceVersion) || frame.surfaceVersion < 0 || typeof frame.historyValid !== 'boolean')
      this.fail('Invalid history frame metadata.');
    if (!frame.historyValid) this.invalidate(frame.historyInvalidation ?? 'first-frame');
    else if (frame.surfaceVersion !== this.surfaceVersion && this.lastFrame >= 0) this.invalidate('surface');
    else if (frame.sceneVersion !== this.sceneVersion && this.lastFrame >= 0) this.invalidate('scene');
    else if (this.lastFrame !== frame.frameIndex - 1) this.invalidate('first-frame');
    const lease = this.leases.acquire();
    lease.banks = this.banks; lease.phase = 0; lease.version = this.version; lease.frameIndex = frame.frameIndex;
    lease.sceneVersion = frame.sceneVersion; lease.surfaceVersion = frame.surfaceVersion; lease.write = 1 - this.read; lease.completion = null;
    this.pending = lease;
  }

  /** Close encoding before handing its token to the graph. @returns Borrowed token, valid through settlement only. @stability internal @example trackSubmission(history.seal()); */
  seal(): PostEffectSubmission {
    this.assertAlive(); const lease = this.pending;
    if (!lease || lease.phase !== 0) this.fail('History has no open encoding.');
    lease.phase = 1; lease.version = this.version; return lease;
  }

  /** Cancel a failed callback before its token reached the graph. @returns No value. @stability internal @example history.discard(); */
  discard(): void { this.pending?.discard(); }

  /** Retire active banks after queued work; later resize may recreate them. @returns No value. @stability experimental @example history.release(); */
  release(): void {
    this.discard(); this.invalidate('disabled');
    const previous = this.banks; this.banks = null; this.width = 0; this.height = 0; this.lastFrame = -1;
    if (previous) this.retire(previous);
  }

  /** Permanently release all generations, including retiring banks. @returns No value. @stability experimental @example history.dispose(); */
  dispose(): void {
    if (!this.alive) return;
    this.release(); this.alive = false;
    for (const banks of this.owned) this.free(banks);
  }

  /** @param reason Local discontinuity. @returns No value. @example this.invalidate('effect'); */
  private invalidate(reason: TemporalHistoryInvalidation = 'effect'): void { this.valid = false; this.reason = reason; this.version++; }
  /** @param name Declared channel. @param bank Current/previous bank index. @returns Borrowed view. @example this.view('color',0); */
  private view(name: string, bank: number): GPUTextureView {
    this.assertAlive(); const handle = this.banks?.textures[bank]?.get(name);
    if (!handle) this.fail('History channel is unavailable.', { name }); return handle.view;
  }
  /** @returns No value. @example this.assertAlive(); */
  private assertAlive(): void { if (!this.alive) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Temporal history is disposed.'); }
  /** @param message Failure description. @param context Optional details. @returns Never. @example this.fail('Invalid channel'); */
  private fail(message: string, context: Record<string, unknown> = {}): never { throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, message, context); }
  /** @param banks Retired pair. @returns No value. @example this.retire(previous); */
  private retire(banks: Banks): void {
    if (banks.completion) void banks.completion.then(() => this.free(banks), () => this.free(banks));
    else this.free(banks);
  }
  /** @param banks Retired pair. @returns No value. @example this.free(previous); */
  private free(banks: Banks): void {
    if (!this.owned.delete(banks)) return;
    for (const bank of banks.textures) for (const handle of bank.values()) this.manager.release(handle);
  }

  /** Create a reusable submission token; ordinary frames acquire it from the L0 pool. @returns Host-only token. @example this.createLease(); */
  private createLease(): Lease {
    const lease: Lease = { banks: null, phase: 3, version: 0, frameIndex: -1, sceneVersion: -1, surfaceVersion: -1, write: 1, completion: null,
      submitted: () => {
        if (lease.phase === 2) return lease.completion!;
        if (lease.phase !== 1) return Promise.resolve();
        const banks = lease.banks!, version = lease.version;
        lease.phase = 2; if (this.pending === lease) this.pending = null;
        // Queue ordering allows the next frame to read this bank while this submission is in flight.
        if (this.alive && this.banks === banks && this.version === version) {
          this.read = lease.write; this.lastFrame = lease.frameIndex; this.sceneVersion = lease.sceneVersion;
          this.surfaceVersion = lease.surfaceVersion; this.valid = true; this.reason = null;
        }
        try { lease.completion = this.queue.onSubmittedWorkDone(); }
        catch (error) { lease.completion = Promise.reject(error); }
        const completion = lease.completion.then(() => undefined, error => {
          if (this.alive && this.banks === banks && this.version === version) this.invalidate('failure');
          throw error;
        }).finally(() => { lease.phase = 3; this.leases.release(lease); });
        lease.completion = completion; banks.completion = completion; void completion.catch(() => undefined); return completion;
      },
      discard: () => {
        if (lease.phase !== 0 && lease.phase !== 1) return;
        lease.phase = 3; if (this.pending === lease) this.pending = null;
        this.invalidate('failure'); this.leases.release(lease);
      } };
    return lease;
  }
}
