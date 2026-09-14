/** L2 frame statistics and native timestamp queries, owned by the actual graph submitter. */
import type { FrameStats, RenderPassStats, GPUTimingStatus } from '../../../core/src/types/render-stats.ts';
import type { PerformanceSample } from '../../../core/src/types/performance.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';
import { uniqueId } from '../../../core/src/infra/id.ts';
import type { GPUCapabilities } from '../l1/device.ts';
import { createBufferPool, type BufferPool, type BufferHandle } from '../l1/buffer-pool.ts';
import { createGPUMemoryTracker, type GPUMemoryTracker } from '../l1/memory-tracker.ts';
import type { PostEffectSubmission } from './screen-space-effect.ts';
export type { FrameStats, RenderPassStats, GPUTimingStatus } from '../../../core/src/types/render-stats.ts';

/** Caller capability declaration is checked against the actual device. */
export type RenderStatsCapabilities = Readonly<Pick<GPUCapabilities, 'supportsTimestampQuery'>>;
/** Optional shared L1 allocator; the statistics owner never destroys a borrowed pool. */
export interface RenderStatsServices {
  /** Shared, accounted allocation service. */ readonly bufferPool: BufferPool;
  /** Shared query-set accounting; omitted callers receive a private tracker for query metadata. */ readonly memoryTracker?: GPUMemoryTracker;
}
/** Manual scene counters have explicit injection rather than hidden scene dependencies. */
export interface RenderSceneCounts {
  /** Outstanding tile requests. */ readonly tileLoadsInFlight: number;
  /** Visible tiles. */ readonly visibleTileCount: number;
  /** Visible labels. */ readonly visibleLabelCount: number;
  /** Visible features. */ readonly visibleFeatureCount: number;
}
/** Statistics API. Native graph users use instrumentEncoder and encodeGPUTimers before submission. @stability experimental */
export interface RenderStats {
  /** Start a frame. @param frameIndex Nonnegative integer. @returns No value. @example stats.beginFrame(0); */ beginFrame(frameIndex: number): void;
  /** Add explicitly known geometry counts. @param triangles Triangle count. @param instances Instance count. @returns No value. @example stats.recordDrawCall(2, 1); */ recordDrawCall(triangles: number, instances: number): void;
  /** Record an uninstrumented native pass. @returns No value. @example stats.recordPass(); */ recordPass(): void;
  /** Add upload bytes. @param type Resource kind. @param bytes Byte count. @returns No value. @example stats.recordUpload('buffer', 64); */ recordUpload(type: 'texture' | 'buffer', bytes: number): void;
  /** Inject scene counts. @param counts Current scene values. @returns No value. @example stats.setSceneCounts(counts); */ setSceneCounts(counts: RenderSceneCounts): void;
  /** Publish CPU statistics only after successful queue submission. @returns No value. @example stats.endFrame(); */ endFrame(): void;
  /** Discard an unsubmitted frame without replacing the last successful snapshot. @returns No value. @example stats.discardFrame(); */ discardFrame(): void;
  /** Latest successful frame; independent frozen snapshot. */ readonly currentFrame: FrameStats;
  /** Latest known draw count without allocating a snapshot. */ readonly drawCallCount: number;
  /** Copy the newest settled submitted measurement without allocating a snapshot. @param out Reused sample. @returns False when no settled frame exists. @example stats.readPerformanceSample(sample); */ readPerformanceSample(out: PerformanceSample): boolean;
  /** Mean CPU encoding duration over at most sixty frames. */ readonly averageFrameTime: number;
  /** Legacy reciprocal of CPU duration; this is not the displayed presentation rate. */ readonly fps: number;
  /** Historical frozen snapshots in chronological order. @param count Maximum frames. @returns Independent snapshots. @example stats.getHistory(60); */ getHistory(count: number): FrameStats[];
  /** Start a logical node's CPU interval. @param id Node id. @returns No value. @example stats.beginPass('clouds'); */ beginPass(id: string): void;
  /** End the current logical node's CPU interval. @returns No value. @example stats.endPass(); */ endPass(): void;
  /** Observe actual native passes and draw/dispatch calls. @param encoder Borrowed graph encoder. @returns Frame-scoped facade. @example const observed = stats.instrumentEncoder(encoder); */ instrumentEncoder(encoder: GPUCommandEncoder): GPUCommandEncoder;
  /** Observe bundle recording without altering other device methods. @param device Owning device. @returns Device facade. @example const observed = stats.instrumentDevice(device); */ instrumentDevice(device: GPUDevice): GPUDevice;
  /** Encode query resolve and copy in the graph encoder. @param encoder Graph encoder. @returns Submit/discard lease. @example const lease = stats.encodeGPUTimers(encoder); */ encodeGPUTimers(encoder: GPUCommandEncoder): PostEffectSubmission;
  /** Legacy boundary timer; records an empty native compute pass. @param encoder Command encoder. @param label Interval id. @returns No value. @example stats.beginGPUTimer(encoder, 'main'); */ beginGPUTimer(encoder: GPUCommandEncoder, label: string): void;
  /** Close a legacy boundary timer. @param encoder Same command encoder. @param label Same interval id. @returns No value. @example stats.endGPUTimer(encoder, 'main'); */ endGPUTimer(encoder: GPUCommandEncoder, label: string): void;
  /** Legacy standalone resolution after commands were submitted; graph users use the lease. @returns Label durations in milliseconds; rejects on readback failure. @example await stats.resolveGPUTimers(); */ resolveGPUTimers(): Promise<Record<string, number>>;
  /** Cancel pending reads and release all owned GPU resources; idempotent. @returns No value. @example stats.destroy(); */ destroy(): void;
}

/** History is bounded; mutable storage is reused, snapshots are allocated only when requested. */
const HISTORY = 120, AVERAGE = 60;
/** Three in-flight query/readback sets prevent a slow mapper from overwriting newer frames. */
const FLIGHTS = 3, QUERY_COUNT = 512, QUERY_BYTES = QUERY_COUNT * 8;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type PassRecord = Mutable<RenderPassStats> & { /** CPU interval start. */ started: number };
interface FrameRecord {
  /** Mutable CPU counters. */ data: Mutable<Omit<FrameStats, 'passes'>>;
  /** Reusable logical-node storage. */ passes: PassRecord[];
  /** Number of live entries this frame. */ used: number;
  /** Generation prevents a late mapper patching a reused history slot. */ serial: number;
  /** Optional query reservation. */ batch: Batch | null;
  /** Idempotent graph submission lease. */ lease: PostEffectSubmission | null;
  /** Label results observed by legacy callers. */ result: Record<string, number>;
}
interface Interval {
  /** Destination logical node. */ owner: PassRecord;
  /** Query index at interval start. */ begin: number;
  /** Query index at interval end. */ end: number;
}
interface Batch {
  /** Lifetime record in the GPU memory tracker. */ id: string;
  /** Timestamp query set. */ queries: GPUQuerySet;
  /** QUERY_RESOLVE | COPY_SRC buffer. */ resolve: BufferHandle;
  /** COPY_DST | MAP_READ buffer. */ readback: BufferHandle;
  /** Reserved intervals, immutable while submitted. */ intervals: Interval[];
  /** Number of reserved query slots. */ count: number;
  /** In-flight or recorded reservation. */ busy: boolean;
  /** True while referenced commands may still be submitted. */ encoded: boolean;
  /** Owning frame generation. */ serial: number;
}
interface LegacyTimer {
  /** Expected matching label. */ label: string;
  /** Same encoder is required at both boundaries. */ encoder: GPUCommandEncoder;
  /** Null when timers are unavailable. */ interval: Interval | null;
}
/** Actual bundle command counts, collected when recording through the context device. */
interface BundleCounts { /** Draw commands. */ draws: number; /** Indirect draw commands. */ indirect: number; }

/** @param value Input count. @returns Finite nonnegative value. @example nonnegative(2); */
function nonnegative(value: number): number { return Number.isFinite(value) && value >= 0 ? value : 0; }
/** @param message Invalid lifecycle input. @returns Never. @example invalid('Frame is already open'); */
function invalid(message: string): never { throw new GeoForgeError(GeoForgeErrorCode.INVALID_RENDER_GRAPH, message); }
/** @returns Reusable zero frame data. @example const frame = emptyFrame(); */
function emptyFrame(): FrameRecord {
  return { data: { frameIndex: -1, frameDurationMs: 0, gpuTimingStatus: 'unavailable', gpuTimingError: null,
    drawCallCount: 0, drawCallsComplete: true, triangleCount: 0, instanceCount: 0, geometryCountsComplete: true,
    passCount: 0, textureUploadBytes: 0, bufferUploadBytes: 0, tileLoadsInFlight: 0,
    visibleTileCount: 0, visibleLabelCount: 0, visibleFeatureCount: 0 },
    passes: [], used: 0, serial: 0, batch: null, lease: null, result: {} };
}
/** Bind native methods to their real receiver; a Proxy must not fail WebIDL brand checks.
 * @param target Native object. @param methods Observed methods. @returns Typed facade.
 * @example forward(device, { createRenderBundleEncoder });
 */
function forward<T extends object>(target: T, methods: Record<string, unknown>): T {
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(target, { get(object, key) {
    if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(methods, key)) return methods[key];
    const value: unknown = Reflect.get(object, key, object);
    if (typeof value !== 'function') return value;
    if (!bound.has(key)) bound.set(key, value.bind(object));
    return bound.get(key);
  } });
}

/** Collect reusable CPU history and generation-safe GPU samples.
 * @param device Owning native device.
 * @param capabilities Requested optional timestamp capability.
 * @param services Shared L1 pool; omitted callers receive a private pool.
 * @returns Disposable statistics service.
 * @stability experimental
 * @example const stats = createRenderStats(device, capabilities, { bufferPool });
 */
export function createRenderStats(device: GPUDevice, capabilities: RenderStatsCapabilities,
  services?: RenderStatsServices): RenderStats {
  const tracker = services?.memoryTracker ?? createGPUMemoryTracker();
  const pool = services?.bufferPool ?? createBufferPool(device, tracker);
  const supported = capabilities.supportsTimestampQuery && device.features.has('timestamp-query');
  const frames = Array.from({ length: HISTORY }, emptyFrame), batches: Batch[] = [];
  const bundles = new WeakMap<GPURenderBundle, BundleCounts>(), devices = new WeakMap<GPUDevice, GPUDevice>();
  const legacy: LegacyTimer[] = [];
  let spare = emptyFrame();
  const empty = snapshot(emptyFrame());
  let alive = true, writing = 0, recorded = 0, serial = 0, open: FrameRecord | null = null;
  let last: FrameRecord | null = null, activePass: PassRecord | null = null, started = 0;

  /** @returns No value. @example assertAlive(); */
  function assertAlive(): void {
    if (!alive) throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_DESTROYED, 'Render statistics are destroyed.');
  }
  /** @returns Current frame. @example const frame = requireFrame(); */
  function requireFrame(): FrameRecord { assertAlive(); return open ?? invalid('Begin a statistics frame before encoding.'); }
  /** @param frame Stored frame. @returns Independent immutable snapshot. @example snapshot(frame); */
  function snapshot(frame: FrameRecord): FrameStats {
    return Object.freeze({ ...frame.data, passes: Object.freeze(frame.passes.slice(0, frame.used).map(pass => {
      const { started: _started, ...data } = pass; return Object.freeze(data);
    })) });
  }
  /** @param id Logical id. @returns Reused record for this frame. @example node('lighting'); */
  function node(id: string): PassRecord {
    const frame = requireFrame();
    for (let i = 0; i < frame.used; i++) if (frame.passes[i]!.id === id) return frame.passes[i]!;
    const pass = frame.passes[frame.used] ?? {} as PassRecord;
    Object.assign(pass, { id, started: 0, cpuDurationMs: 0, gpuDurationMs: null, drawCallCount: 0,
      indirectDrawCallCount: 0, dispatchCount: 0, renderPassCount: 0, computePassCount: 0,
      untrackedBundleCount: 0, gpuTimingStatus: 'unavailable' });
    frame.passes[frame.used++] = pass; return pass;
  }
  /** Allocate at most three complete L1-backed query sets, atomically.
   * @param frame Current frame. @returns Reservation or null when unavailable.
   * @example const batch = reserve(frame);
   */
  function reserve(frame: FrameRecord): Batch | null {
    if (frame.batch) return frame.batch;
    if (!supported || frame.data.gpuTimingStatus === 'error' || frame.data.gpuTimingStatus === 'busy') return null;
    let batch = batches.find(candidate => !candidate.busy);
    if (!batch && batches.length < FLIGHTS) {
      const id = uniqueId('query');
      let queries: GPUQuerySet | null = null, resolve: BufferHandle | null = null, readback: BufferHandle | null = null;
      try {
        queries = device.createQuerySet({ type: 'timestamp', count: QUERY_COUNT, label: 'RenderStats:timestamps' });
        // Logical result storage is measurable; backend query-heap overhead remains an estimate.
        tracker.track({ id, type: 'querySet', size: QUERY_BYTES, label: 'RenderStats:timestamps' });
        resolve = pool.acquire(QUERY_BYTES, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC, 'RenderStats:resolve');
        readback = pool.acquire(QUERY_BYTES, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, 'RenderStats:readback');
        batch = { id, queries, resolve, readback, intervals: [], count: 0, busy: false, encoded: false, serial: 0 };
        batches.push(batch);
      } catch (error) {
        queries?.destroy(); tracker.untrack(id); if (resolve) pool.destroy(resolve); if (readback) pool.destroy(readback);
        frame.data.gpuTimingStatus = 'error'; frame.data.gpuTimingError = String(error); return null;
      }
    }
    if (!batch) { frame.data.gpuTimingStatus = 'busy'; frame.data.gpuTimingError = 'All timestamp readbacks are in flight.'; return null; }
    batch.busy = true; batch.encoded = false; batch.count = 0; batch.intervals.length = 0; batch.serial = frame.serial;
    frame.batch = batch;
    tracker.markUsed(batch.id, frame.data.frameIndex);
    if (frame.data.gpuTimingStatus !== 'incomplete') frame.data.gpuTimingStatus = 'pending';
    return batch;
  }
  /** @param owner Logical node. @returns Timestamp interval or null. @example interval(pass); */
  function interval(owner: PassRecord): Interval | null {
    const frame = requireFrame(), batch = reserve(frame);
    if (!batch) { owner.gpuTimingStatus = frame.data.gpuTimingStatus; return null; }
    if (batch.count + 2 > QUERY_COUNT) {
      owner.gpuTimingStatus = 'incomplete'; frame.data.gpuTimingStatus = 'incomplete';
      frame.data.gpuTimingError = 'Timestamp query capacity exceeded.'; return null;
    }
    const item = { owner, begin: batch.count, end: batch.count + 1 };
    batch.count += 2; batch.intervals.push(item);
    if (owner.gpuTimingStatus !== 'incomplete') owner.gpuTimingStatus = 'pending';
    return item;
  }
  /** @param pass Owner. @param descriptor User pass options. @returns Descriptor with owned timestamps.
   * @example timed(pass, descriptor);
   */
  function timed<T extends GPUComputePassDescriptor | GPURenderPassDescriptor>(pass: PassRecord, descriptor: T): T {
    const frame = requireFrame();
    if (descriptor.timestampWrites) {
      pass.gpuTimingStatus = 'incomplete'; frame.data.gpuTimingStatus = 'incomplete';
      frame.data.gpuTimingError = 'A pass owns external timestamp writes.'; return descriptor;
    }
    const item = interval(pass);
    return item ? { ...descriptor, timestampWrites: { querySet: frame.batch!.queries,
      beginningOfPassWriteIndex: item.begin, endOfPassWriteIndex: item.end } } : descriptor;
  }
  /** @param frame Current frame. @param pass Logical node. @param indirect Whether indirect. @param count Commands.
   * @returns No value. @example draw(frame, pass, false, 1);
   */
  function draw(frame: FrameRecord, pass: PassRecord, indirect: boolean, count = 1): void {
    frame.data.drawCallCount += count; pass.drawCallCount += count;
    if (count) frame.data.geometryCountsComplete = false;
    if (indirect) pass.indirectDrawCallCount += count;
  }
  /** @param native Native render pass. @param frame Captured frame. @param pass Logical node.
   * @returns Observed native-compatible pass. @example renderPass(native, frame, pass);
   */
  function renderPass(native: GPURenderPassEncoder, frame: FrameRecord, pass: PassRecord): GPURenderPassEncoder {
    return forward(native, {
      draw: (...args: Parameters<GPURenderPassEncoder['draw']>) => { native.draw(...args); draw(frame, pass, false); },
      drawIndexed: (...args: Parameters<GPURenderPassEncoder['drawIndexed']>) => { native.drawIndexed(...args); draw(frame, pass, false); },
      drawIndirect: (...args: Parameters<GPURenderPassEncoder['drawIndirect']>) => { native.drawIndirect(...args); draw(frame, pass, true); },
      drawIndexedIndirect: (...args: Parameters<GPURenderPassEncoder['drawIndexedIndirect']>) => { native.drawIndexedIndirect(...args); draw(frame, pass, true); },
      executeBundles: (input: Iterable<GPURenderBundle>) => {
        // Consume a generator only once; native WebIDL and our counters see the same bundle sequence.
        const list = Array.isArray(input) ? input : Array.from(input);
        native.executeBundles(list);
        for (const bundle of list) {
          const counts = bundles.get(bundle);
          if (counts) { draw(frame, pass, false, counts.draws); pass.indirectDrawCallCount += counts.indirect; }
          else { pass.untrackedBundleCount++; frame.data.drawCallsComplete = false; frame.data.geometryCountsComplete = false; }
        }
      },
    });
  }
  /** Resolve a batch in the same command buffer; the lease alone determines submit/discard.
   * @param frame Captured CPU frame. @param encoder Actual queue owner's encoder.
   * @returns Idempotent submission lease. @example encode(frame, encoder);
   */
  function encode(frame: FrameRecord, encoder: GPUCommandEncoder): PostEffectSubmission {
    if (frame.lease) return frame.lease;
    if (legacy.length) invalid('GPU timers must be paired before resolving.');
    const batch = frame.batch, generation = frame.serial;
    let completion: Promise<void> | null = null, discarded = false;
    if (batch && batch.count) {
      encoder.resolveQuerySet(batch.queries, 0, batch.count, batch.resolve.buffer, 0);
      encoder.copyBufferToBuffer(batch.resolve.buffer, 0, batch.readback.buffer, 0, batch.count * 8);
      batch.encoded = true;
    }
    /** @returns Readback completion without a second submit. @example await read(); */
    const read = async (): Promise<void> => {
      if (!batch || !batch.count) return;
      try {
        await batch.readback.buffer.mapAsync(GPUMapMode.READ, 0, batch.count * 8);
        if (!alive) return;
        const ticks = new BigUint64Array(batch.readback.buffer.getMappedRange(0, batch.count * 8));
        if (frame.serial !== generation) return;
        const output: Record<string, number> = {};
        for (const item of batch.intervals) {
          const start = ticks[item.begin]!, end = ticks[item.end]!;
          if (end < start) throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'Nonmonotonic GPU timestamps.');
          const ms = Number(end - start) / 1e6;
          output[item.owner.id] = (output[item.owner.id] ?? 0) + ms;
        }
        let complete = frame.data.gpuTimingStatus === 'pending';
        for (let i = 0; i < frame.used; i++) {
          const pass = frame.passes[i]!, ms = output[pass.id];
          if (pass.gpuTimingStatus === 'pending' && ms !== undefined) {
            pass.gpuTimingStatus = 'ready'; pass.gpuDurationMs = ms;
          } else if (pass.renderPassCount + pass.computePassCount > 0 || ms !== undefined) complete = false;
        }
        frame.result = output;
        if (complete) {
          // Legacy boundary timers may nest. Merge measured intervals so frame totals never double-count them.
          const measured = batch.intervals.map(item => [ticks[item.begin]!, ticks[item.end]!] as const)
            .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
          let total = 0n, frontier = 0n;
          for (const [begin, end] of measured) {
            if (end > frontier) { total += end - (begin > frontier ? begin : frontier); frontier = end; }
          }
          frame.data.gpuDurationMs = Number(total) / 1e6; frame.data.gpuTimingStatus = 'ready';
        } else if (frame.data.gpuTimingStatus === 'pending') {
          frame.data.gpuTimingStatus = 'incomplete'; frame.data.gpuTimingError = 'One or more native passes were not measured.';
        }
      } catch (error) {
        if (!alive) return;
        if (frame.serial === generation) {
          frame.data.gpuTimingStatus = 'error'; frame.data.gpuTimingError = String(error);
          for (let i = 0; i < frame.used; i++) if (frame.passes[i]!.gpuTimingStatus === 'pending') frame.passes[i]!.gpuTimingStatus = 'error';
        }
        throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED, 'GPU statistics readback failed.',
          { frameIndex: frame.data.frameIndex }, error instanceof Error ? error : undefined);
      } finally {
        if (alive && batch.readback.buffer.mapState === 'mapped') batch.readback.buffer.unmap();
        batch.busy = false; batch.encoded = false;
        if (frame.serial === generation) frame.batch = null;
      }
    };
    frame.lease = {
      submitted(): Promise<void> {
        if (discarded || !alive) return Promise.resolve();
        // A diagnostic mapping failure is visible in the snapshot, but does not invalidate valid scene commands.
        return completion ??= read().catch(() => undefined);
      },
      discard(): void {
        if (completion || discarded) return;
        discarded = true;
        if (batch) { batch.busy = false; batch.encoded = false; }
        if (frame.serial === generation) frame.batch = null;
      },
    };
    return frame.lease;
  }

  const api: RenderStats = {
    beginFrame(frameIndex): void {
      assertAlive(); if (open) invalid('A statistics frame is already open.');
      if (!Number.isSafeInteger(frameIndex) || frameIndex < 0) invalid('Statistics frame index must be a nonnegative integer.');
      const frame = spare;
      if (frame.batch && !frame.batch.encoded) { frame.batch.busy = false; frame.batch = null; }
      const data = frame.data;
      data.frameIndex = frameIndex; data.frameDurationMs = 0; data.gpuDurationMs = undefined;
      data.gpuTimingStatus = 'unavailable'; data.gpuTimingError = supported ? null : 'timestamp-query is not enabled.';
      data.drawCallCount = 0; data.drawCallsComplete = true; data.triangleCount = 0; data.instanceCount = 0;
      data.geometryCountsComplete = true; data.passCount = 0; data.textureUploadBytes = 0; data.bufferUploadBytes = 0;
      data.tileLoadsInFlight = 0; data.visibleTileCount = 0; data.visibleLabelCount = 0; data.visibleFeatureCount = 0;
      frame.serial = ++serial; frame.used = 0; frame.batch = null; frame.lease = null; frame.result = {};
      open = frame; activePass = null; legacy.length = 0; started = performance.now();
    },
    recordDrawCall(triangles, instances): void {
      if (!open) return;
      open.data.drawCallCount++; open.data.triangleCount += nonnegative(triangles); open.data.instanceCount += nonnegative(instances);
      if (activePass) activePass.drawCallCount++;
    },
    recordPass(): void { if (open) open.data.passCount++; },
    recordUpload(type, bytes): void {
      if (!open) return;
      if (type === 'texture') open.data.textureUploadBytes += nonnegative(bytes);
      else open.data.bufferUploadBytes += nonnegative(bytes);
    },
    setSceneCounts(counts): void {
      const frame = requireFrame();
      frame.data.tileLoadsInFlight = nonnegative(counts.tileLoadsInFlight); frame.data.visibleTileCount = nonnegative(counts.visibleTileCount);
      frame.data.visibleLabelCount = nonnegative(counts.visibleLabelCount); frame.data.visibleFeatureCount = nonnegative(counts.visibleFeatureCount);
    },
    endFrame(): void {
      const frame = requireFrame(); if (activePass) api.endPass();
      if (legacy.length) invalid('GPU timers must be paired before ending the frame.');
      frame.data.frameDurationMs = Math.max(0, performance.now() - started);
      // Only submitted work enters history. Failed attempts reuse the spare without mutating an older frame.
      spare = frames[writing]!; frames[writing] = frame;
      last = frame; open = null; writing = (writing + 1) % HISTORY; recorded = Math.min(recorded + 1, HISTORY);
    },
    discardFrame(): void {
      if (!open) return;
      if (open.lease) open.lease.discard();
      else if (open.batch) { open.batch.busy = false; open.batch.encoded = false; open.batch = null; }
      open = null; activePass = null; legacy.length = 0;
    },
    get currentFrame(): FrameStats { return last ? snapshot(last) : empty; },
    readPerformanceSample(out): boolean {
      for (let i = 0; i < recorded; i++) {
        const data = frames[(writing - 1 - i + HISTORY) % HISTORY]!.data;
        if (data.gpuTimingStatus === 'pending') continue;
        out.frameIndex = data.frameIndex; out.frameDurationMs = data.frameDurationMs;
        out.gpuDurationMs = data.gpuTimingStatus === 'ready' ? data.gpuDurationMs : undefined;
        out.gpuTimingStatus = data.gpuTimingStatus; out.drawCallCount = data.drawCallCount;
        out.triangleCount = data.triangleCount; out.drawCallsComplete = data.drawCallsComplete;
        out.geometryCountsComplete = data.geometryCountsComplete;
        // In-flight requests are not newly started requests. Neither full CPU work nor loads is measured here.
        out.cpuDurationMs = undefined; out.tileLoadCount = undefined; return true;
      }
      return false;
    },
    get drawCallCount(): number { return last?.data.drawCallCount ?? 0; },
    get averageFrameTime(): number {
      const count = Math.min(recorded, AVERAGE); let sum = 0;
      for (let i = 0; i < count; i++) sum += frames[(writing - 1 - i + HISTORY) % HISTORY]!.data.frameDurationMs;
      return count ? sum / count : 0;
    },
    get fps(): number { const average = api.averageFrameTime; return average > 0 ? 1000 / average : 0; },
    getHistory(count): FrameStats[] {
      const take = Math.min(Math.floor(nonnegative(count)), recorded), output: FrameStats[] = [];
      for (let i = take; i > 0; i--) output.push(snapshot(frames[(writing - i + HISTORY) % HISTORY]!));
      return output;
    },
    beginPass(id): void {
      if (requireFrame().lease) invalid('No graph nodes may be encoded after timestamp resolution.');
      if (typeof id !== 'string' || !id.trim() || activePass) invalid('Statistics nodes require a nonempty id and sequential callbacks.');
      activePass = node(id); activePass.started = performance.now();
    },
    endPass(): void {
      if (!activePass) invalid('No statistics node is open.');
      activePass.cpuDurationMs += Math.max(0, performance.now() - activePass.started); activePass = null;
    },
    instrumentEncoder(encoder): GPUCommandEncoder {
      const frame = requireFrame(), generation = frame.serial;
      /** @returns Current node, rejecting a retained encoder. @example owner(); */
      const owner = (): PassRecord => {
        if (open !== frame || frame.serial !== generation) invalid('A statistics encoder cannot outlive its frame.');
        if (frame.lease) invalid('No native passes may be encoded after timestamp resolution.');
        return activePass ?? node('frame');
      };
      return forward(encoder, {
        beginRenderPass: (descriptor: GPURenderPassDescriptor): GPURenderPassEncoder => {
          const pass = owner(), native = encoder.beginRenderPass(timed(pass, descriptor));
          frame.data.passCount++; pass.renderPassCount++; return renderPass(native, frame, pass);
        },
        beginComputePass: (descriptor: GPUComputePassDescriptor = {}): GPUComputePassEncoder => {
          const pass = owner(), native = encoder.beginComputePass(timed(pass, descriptor));
          frame.data.passCount++; pass.computePassCount++;
          return forward(native, {
            dispatchWorkgroups: (...args: Parameters<GPUComputePassEncoder['dispatchWorkgroups']>) => { native.dispatchWorkgroups(...args); pass.dispatchCount++; },
            dispatchWorkgroupsIndirect: (...args: Parameters<GPUComputePassEncoder['dispatchWorkgroupsIndirect']>) => { native.dispatchWorkgroupsIndirect(...args); pass.dispatchCount++; },
          });
        },
      });
    },
    instrumentDevice(input): GPUDevice {
      assertAlive(); if (input !== device) invalid('Render statistics must observe their owning device.');
      let wrapped = devices.get(input); if (wrapped) return wrapped;
      wrapped = forward(input, {
        createRenderBundleEncoder: (descriptor: GPURenderBundleEncoderDescriptor): GPURenderBundleEncoder => {
          assertAlive(); const native = input.createRenderBundleEncoder(descriptor), counts = { draws: 0, indirect: 0 };
          return forward(native, {
            draw: (...args: Parameters<GPURenderBundleEncoder['draw']>) => { native.draw(...args); counts.draws++; },
            drawIndexed: (...args: Parameters<GPURenderBundleEncoder['drawIndexed']>) => { native.drawIndexed(...args); counts.draws++; },
            drawIndirect: (...args: Parameters<GPURenderBundleEncoder['drawIndirect']>) => { native.drawIndirect(...args); counts.draws++; counts.indirect++; },
            drawIndexedIndirect: (...args: Parameters<GPURenderBundleEncoder['drawIndexedIndirect']>) => { native.drawIndexedIndirect(...args); counts.draws++; counts.indirect++; },
            finish: (descriptor?: GPURenderBundleDescriptor): GPURenderBundle => {
              const bundle = native.finish(descriptor); bundles.set(bundle, { ...counts }); return bundle;
            },
          });
        },
      });
      devices.set(input, wrapped); return wrapped;
    },
    encodeGPUTimers(encoder): PostEffectSubmission { return encode(requireFrame(), encoder); },
    beginGPUTimer(encoder, label): void {
      if (!open) return;
      if (typeof label !== 'string' || !label.trim()) invalid('GPU timer labels must be nonempty.');
      const owner = node(label), item = interval(owner);
      if (item) encoder.beginComputePass({ timestampWrites: { querySet: open.batch!.queries, beginningOfPassWriteIndex: item.begin } }).end();
      legacy.push({ label, encoder, interval: item });
    },
    endGPUTimer(encoder, label): void {
      if (!open) return;
      const timer = legacy[legacy.length - 1];
      if (!timer || timer.label !== label || timer.encoder !== encoder) invalid('GPU timer boundaries must match in stack order.');
      legacy.pop();
      if (timer.interval) encoder.beginComputePass({ timestampWrites: { querySet: open.batch!.queries, endOfPassWriteIndex: timer.interval.end } }).end();
    },
    async resolveGPUTimers(): Promise<Record<string, number>> {
      assertAlive(); if (open) invalid('End the frame after submitting commands before legacy GPU resolution.');
      const frame = last; if (!frame) return {};
      if (!frame.lease) {
        if (!frame.batch) return {};
        const encoder = device.createCommandEncoder({ label: 'RenderStats:legacy-resolve' });
        const lease = encode(frame, encoder);
        try { device.queue.submit([encoder.finish()]); } catch (error) { lease.discard(); throw error; }
      }
      await frame.lease!.submitted();
      if (frame.data.gpuTimingStatus === 'error') throw new GeoForgeError(GeoForgeErrorCode.READBACK_FAILED,
        'GPU statistics are unavailable.', { frameIndex: frame.data.frameIndex, reason: frame.data.gpuTimingError });
      return { ...frame.result };
    },
    destroy(): void {
      if (!alive) return;
      api.discardFrame(); alive = false;
      for (const batch of batches) {
        batch.queries.destroy(); tracker.untrack(batch.id);
        pool.destroy(batch.resolve); pool.destroy(batch.readback); batch.busy = false;
      }
      batches.length = 0;
      frames.length = 0; recorded = 0; last = null; spare = emptyFrame(); legacy.length = 0;
      if (!services) pool.destroyAll();
    },
  };
  // Device loss retires private and borrowed-pool allocations even when the generic L2 owner is not Globe.
  void device.lost.then(() => api.destroy());
  return api;
}
