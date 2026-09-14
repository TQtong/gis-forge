/** L3 coordinates cancellable device generations; the composition root supplies resource owners. */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { DeviceRecoveryStatus } from '../../core/src/types/device-recovery.ts';
import type { InternalBus } from '../../core/src/infra/internal-bus.ts';
import { createErrorRecovery, type RetryPolicy } from './error-recovery.ts';

/** Composition callbacks; build must check its signal after every asynchronous boundary. */
export interface DeviceRecoveryHooks {
  /** Create device, surface and required pipelines; obsolete acquired devices must be destroyed. */
  build(signal: AbortSignal): Promise<void>;
  /** Stop submissions and release the current generation, including partial initialization. */
  release(): void;
  /** Resume rendering after required resources are ready. */
  ready(): void;
  /** Report an actual build/cleanup failure; fatal means automatic retries ended. */
  error(error: GeoForgeError, fatal: boolean): void;
}

/**
 * Observe a native asynchronous operation without waiting forever after owner cancellation.
 * The original promise remains observed; its owner must discard any late result.
 * @param work Native work, including non-cancellable adapter/driver compilation.
 * @param signal Generation cancellation.
 * @returns The work result, or the actual cancellation reason.
 * @example await observe(build(signal), signal);
 */
function observe<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}

/**
 * Own serialized rebuilds, bounded retries, cancellation and truthful readiness.
 * @stability experimental
 * @example const recovery = new DeviceRecovery(hooks, bus); await recovery.start();
 */
export class DeviceRecovery {
  private state: DeviceRecoveryStatus['state'] = 'idle';
  private generation = 0;
  private attempt = 0;
  private lastError: GeoForgeError | null = null;
  private cycle: AbortController | null = null;
  private current: AbortController | null = null;
  private owned = false;
  private running = false;
  private wasLost = false;
  private completion: Promise<void> = Promise.resolve();
  private resolve: (() => void) | null = null;
  private reject: ((error: unknown) => void) | null = null;
  private readonly hooks: DeviceRecoveryHooks;
  private readonly bus: InternalBus;
  private readonly policy: Partial<RetryPolicy> | undefined;

  /** @param hooks Resource owners. @param bus Shared device notifications. @param policy Optional retry policy. @example new DeviceRecovery(hooks, bus); */
  constructor(hooks: DeviceRecoveryHooks, bus: InternalBus, policy?: Partial<RetryPolicy>) {
    this.hooks = hooks; this.bus = bus; this.policy = policy;
  }

  /** Independent immutable state; no GPU readiness inferred from configuration. @stability experimental */
  get status(): DeviceRecoveryStatus {
    return Object.freeze({ state: this.state, generation: this.generation, attempt: this.attempt, reason: this.lastError?.message ?? null });
  }

  /** Allocation-free submission gate for the host RAF. @stability internal */
  get isReady(): boolean { return this.state === 'ready'; }

  /**
   * Start initialization, await an existing recovery, or explicitly retry a terminal error.
   * @returns Completion of the current cycle; rejects after exhaustion or removal.
   * @stability experimental
   * @example await recovery.start();
   */
  start(): Promise<void> {
    if (this.state === 'destroyed') return Promise.reject(new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Device owner was destroyed.'));
    if (this.running || this.state === 'ready') return this.completion;
    this.running = true; this.attempt = 0; this.cycle = new AbortController();
    this.state = this.wasLost ? 'recovering' : 'initializing';
    this.completion = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    // Automatic recovery has no mandatory Promise consumer; errors also reach the explicit error hook.
    void this.completion.catch(() => undefined);
    void this.run(this.cycle.signal);
    return this.completion;
  }

  /**
   * Stop the lost generation immediately and rebuild without changing CPU targets.
   * @param message Browser loss reason; the host filters obsolete/intentional owner teardown.
   * @returns No value.
   * @stability experimental
   * @example recovery.lost(info.message);
   */
  lost(message: string): void {
    if (this.state === 'destroyed' || !this.owned) return;
    this.wasLost = true; this.state = 'recovering';
    this.lastError = new GeoForgeError(GeoForgeErrorCode.DEVICE_LOST, message || 'GPU device was lost.', { generation: this.generation });
    const cleanupError = this.retire(this.lastError);
    this.bus.emit('device:lost', { reason: this.lastError.message });
    if (this.cycle?.signal.aborted) return;
    if (cleanupError) {
      this.cycle?.abort(cleanupError); this.fail(cleanupError); return;
    }
    if (!this.running && !this.cycle?.signal.aborted) void this.start();
  }

  /** Cancel timers/builds and release all generation resources exactly once. @returns No value. @stability experimental @example recovery.destroy(); */
  destroy(): void {
    if (this.state === 'destroyed') return;
    this.state = 'destroyed';
    const error = new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Device owner was destroyed.');
    this.cycle?.abort(error); const cleanupError = this.retire(error);
    this.reject?.(error); this.resolve = null; this.reject = null;
    if (cleanupError) this.report(cleanupError, true);
  }

  /** @param reason Cancellation cause. @returns Cleanup failure, if any. @example this.retire(error); */
  private retire(reason: unknown): GeoForgeError | null {
    this.current?.abort(reason);
    if (!this.owned) return null;
    this.owned = false;
    try { this.hooks.release(); }
    catch (cause) { return new GeoForgeError(GeoForgeErrorCode.DEVICE_LOST, 'GPU generation cleanup failed.', {},
      cause instanceof Error ? cause : undefined); }
    return null;
  }

  /** @param cause Actual failure. @param fatal Whether retrying ended. @returns Structured error. @example this.report(error, true); */
  private report(cause: unknown, fatal: boolean): GeoForgeError {
    const error = cause instanceof GeoForgeError ? cause : new GeoForgeError(GeoForgeErrorCode.DEVICE_LOST,
      'GPU resource generation could not be prepared.', { generation: this.generation, attempt: this.attempt },
      cause instanceof Error ? cause : undefined);
    this.lastError = error;
    this.hooks.error(error, fatal);
    return error;
  }

  /** Publish terminal state before notifying listeners, which may immediately request retry. @param cause Actual failure. @returns No value. @example this.fail(error); */
  private fail(cause: unknown): void {
    this.state = 'error'; this.running = false;
    const reject = this.reject; this.resolve = null; this.reject = null;
    const error = this.report(cause, true); reject?.(error);
  }

  /**
   * Build one generation at a time, using the existing L3 retry policy and cancellable backoff.
   * @param signal Lifetime of the current retry cycle.
   * @returns Settlement after readiness, exhaustion or removal.
   * @example void this.run(controller.signal);
   */
  private async run(signal: AbortSignal): Promise<void> {
    const retry = createErrorRecovery(this.policy);
    while (!signal.aborted) {
      this.attempt++; this.generation++; this.current = new AbortController(); this.owned = true;
      const generationSignal = this.current.signal;
      try {
        await observe(this.hooks.build(generationSignal), generationSignal);
        if (signal.aborted) return;
        generationSignal.throwIfAborted();
        this.state = 'ready'; this.lastError = null;
        this.hooks.ready();
        // A synchronous ready listener may remove the owner or report another loss.
        if (signal.aborted) return;
        generationSignal.throwIfAborted();
        this.running = false;
        this.resolve?.(); this.resolve = null; this.reject = null;
        if (this.wasLost) this.bus.emit('device:restored', {});
        return;
      } catch (cause) {
        if (signal.aborted) return;
        this.state = this.wasLost ? 'recovering' : 'initializing';
        const cleanupError = this.retire(cause);
        retry.report({ category: 'gpu', source: 'DeviceRecovery', resourceId: 'generation',
          message: cause instanceof Error ? cause.message : String(cause), retryable: true, timestamp: Date.now() });
        const next = retry.shouldRetry('generation');
        if (signal.aborted) return;
        if (cleanupError || !next.retry) {
          this.fail(cleanupError ?? cause); return;
        }
        this.report(cause, false);
        if (signal.aborted) return;
        // Removing the owner cancels the actual timer, not merely the continuation after it.
        await new Promise<void>(resolve => {
          const finish = (): void => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
          const timer = setTimeout(finish, next.delayMs);
          signal.addEventListener('abort', finish, { once: true });
          if (signal.aborted) finish();
        });
      }
    }
  }
}
