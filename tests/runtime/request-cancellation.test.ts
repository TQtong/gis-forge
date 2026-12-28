import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGeoJSONSource } from '../../src/packages/scene/src/geojson-source.ts';
import { createRequestScheduler, type ScheduledRequest } from '../../src/packages/runtime/src/request-scheduler.ts';
import { createErrorRecovery } from '../../src/packages/runtime/src/error-recovery.ts';
import { createWorkerPool } from '../../src/packages/runtime/src/worker-pool.ts';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Use a deterministic retry policy to distinguish immediate cancellation from a retry wake-up.
 * @param maxConcurrent Number of concurrent requests for this test.
 * @returns Actual scheduler and recovery counters.
 * @example const { scheduler } = createScheduler();
 */
function createScheduler(maxConcurrent = 1) {
  const recovery = createErrorRecovery({ jitter: false, baseDelay: 1000 });
  const scheduler = createRequestScheduler({ maxConcurrent, maxPerHost: 1, retryDelay: 1000, timeout: 500 }, recovery);
  return { scheduler, recovery };
}

/**
 * Create a cancellable same-host request for queue and slot assertions.
 * @param id Distinct resource key within a scheduler.
 * @returns Text request with an externally accessible controller.
 * @example const req = request('north');
 */
function request(id: string): ScheduledRequest<string> {
  return {
    id, url: 'https://tiles.invalid/' + id, abortController: new AbortController(),
    priority: 'normal', responseType: 'text',
  };
}

describe('request cancellation throughout the scheduler lifecycle', () => {
  it('disposes a GeoJSON source during HTTP 503 backoff and immediately releases its host slot', async () => {
    const { scheduler, recovery } = createScheduler(2);
    const workers = createWorkerPool();
    const submit = vi.spyOn(workers, 'submit');
    const fetch = vi.fn(async (_url: string) => new Response('next'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const source = createGeoJSONSource('geo-1', 'https://tiles.invalid/places.json', scheduler, workers);
    const rejection = source.ready.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(recovery.stats.totalErrors).toBe(1);
    const next = scheduler.schedule(request('next'));
    expect(scheduler.stats).toMatchObject({ active: 1, queued: 1 });

    source.dispose();
    source.dispose();
    await vi.advanceTimersByTimeAsync(0);
    const immediate = { active: scheduler.stats.active, queued: scheduler.stats.queued };
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://tiles.invalid/places.json', 'https://tiles.invalid/next']);
    expect(immediate).toEqual({ active: 0, queued: 0 });
    await expect(rejection).resolves.toHaveProperty('name', 'AbortError');
    await expect(next).resolves.toBe('next');
    expect(source.data).toBeUndefined();
    expect(submit).not.toHaveBeenCalled();
    expect(scheduler.stats).toMatchObject({ completed: 1, failed: 0, totalBytes: 4 });
    expect(recovery.stats).toMatchObject({ totalErrors: 1, retriedSuccess: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects already-aborted work before it can start or enter the queue', async () => {
    const { scheduler } = createScheduler();
    const fetch = vi.fn(async () => new Response('late'));
    vi.stubGlobal('fetch', fetch);
    const req = request('cancelled');
    req.abortController.abort();
    await expect(scheduler.schedule(req)).rejects.toHaveProperty('name', 'AbortError');
    expect(fetch).not.toHaveBeenCalled();
    expect(scheduler.stats).toMatchObject({ queued: 0, active: 0, failed: 0, completed: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('removes a directly aborted queue item immediately after reprioritizing and preserves the remaining priority order', async () => {
    const { scheduler } = createScheduler();
    const empty = vi.fn();
    scheduler.onQueueEmpty(empty);
    const fetch = vi.fn(async (url: string) => new Response(url));
    vi.stubGlobal('fetch', fetch);
    const first = scheduler.schedule(request('first'));
    const waiting = request('waiting');
    const pending = scheduler.schedule(waiting).catch((error: unknown) => error);
    const normal = scheduler.schedule(request('normal'));
    const critical = scheduler.schedule(request('critical'));
    expect(scheduler.reprioritize('waiting', 'critical')).toBe(true);
    expect(scheduler.reprioritize('critical', 'critical')).toBe(true);
    expect(scheduler.stats.queued).toBe(3);

    waiting.abortController.abort('removed');
    expect(scheduler.stats.queued).toBe(2);
    expect(scheduler.cancel('waiting')).toBe(false);
    await expect(pending).resolves.toHaveProperty('name', 'AbortError');
    await Promise.all([first, normal, critical]);
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/first', '/critical', '/normal']);
    expect(empty).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['fetch', 'user'], ['body', 'user'], ['fetch', 'timeout'], ['body', 'timeout'],
  ])('discards a late %s result after %s cancellation and starts the next request', async (stage, trigger) => {
    const { scheduler, recovery } = createScheduler();
    const markSuccess = vi.spyOn(recovery, 'markSuccess');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('ok'));
    fetch.mockImplementationOnce(async () => {
      if (stage === 'fetch') await gate;
      const response = new Response('late');
      response.text = async () => {
        if (stage === 'body') await gate;
        return 'late';
      };
      return response;
    });
    vi.stubGlobal('fetch', fetch);
    const stale = request('old');
    const rejected = scheduler.schedule(stale).catch((error: unknown) => error);
    const next = scheduler.schedule(request('new'));
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.stats).toMatchObject({ active: 1, queued: 1 });

    if (trigger === 'user') stale.abortController.abort();
    await vi.advanceTimersByTimeAsync(trigger === 'user' ? 0 : 500);
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(stale.abortController.signal.aborted).toBe(trigger === 'user');
    expect(scheduler.stats).toMatchObject({ active: 0, queued: 0, failed: 0, completed: 1, totalBytes: 2 });
    await expect(rejected).resolves.toHaveProperty('name', 'AbortError');
    await expect(next).resolves.toBe('ok');

    release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(markSuccess).toHaveBeenCalledExactlyOnceWith('new');
    expect(scheduler.stats).toMatchObject({ completed: 1, failed: 0, totalBytes: 2 });
    expect(recovery.stats.totalErrors).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a snapshot of queued and running requests by URL and then drains the rest exactly once', async () => {
    const { scheduler } = createScheduler();
    const empty = vi.fn();
    scheduler.onQueueEmpty(empty);
    let rejectNetwork!: (error: unknown) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((_resolve, reject) => { rejectNetwork = reject; })));
    const pending = Promise.allSettled(['match1', 'match2', 'match3', 'other'].map(id => scheduler.schedule(request(id))));
    const pattern = /match/g;
    pattern.lastIndex = 2;
    expect(scheduler.cancelByUrl(pattern)).toBe(3);
    expect(pattern.lastIndex).toBe(2);
    expect(scheduler.stats.queued).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.cancelAll()).toBe(1);
    expect((await pending).every(result => result.status === 'rejected' && result.reason.name === 'AbortError')).toBe(true);

    // Even after the user-facing promises settle, a transport can still reject its own promise.
    rejectNetwork(new TypeError('late network failure'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(scheduler.stats).toMatchObject({ active: 0, queued: 0, completed: 0, failed: 0 });
    expect(empty).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels an active retry wait by scheduler ID without a second download', async () => {
    const { scheduler } = createScheduler();
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const result = scheduler.schedule(request('retry')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(scheduler.cancel('retry')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(scheduler.stats.active).toBe(0);
    await expect(result).resolves.toHaveProperty('name', 'AbortError');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries an active GeoJSON source at the configured delay and publishes one parsed result', async () => {
    const { scheduler, recovery } = createScheduler();
    vi.stubGlobal('Worker', undefined);
    const workers = createWorkerPool();
    await workers.initialize({ workerCount: 1, maxQueueSize: 8, taskTimeout: 5000 });
    const submit = vi.spyOn(workers, 'submit');
    const geoJSON = JSON.stringify({ type: 'Feature', id: 'origin',
      geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} });
    const fetch = vi.fn(async () => new Response(geoJSON))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const source = createGeoJSONSource('geo-ok', 'https://tiles.invalid/places.json', scheduler, workers);
    try {
      await vi.advanceTimersByTimeAsync(999);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(source.data).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      const result = await source.ready;
      expect(result.features[0].id).toBe('origin');
      expect(result).toBe(source.data);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(scheduler.stats).toMatchObject({ active: 0, queued: 0, completed: 1, failed: 0, totalBytes: geoJSON.length });
      expect(recovery.stats).toMatchObject({ totalErrors: 1, retriedSuccess: 1 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      source.dispose();
      workers.terminate();
    }
  });

  it('still reports a single terminal failure when all retry attempts fail', async () => {
    const { scheduler, recovery } = createScheduler();
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const result = scheduler.schedule(request('unavailable')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(8000);
    await expect(result).resolves.toMatchObject({ code: 'DATA_TILE_LOAD', context: { status: 503 } });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(scheduler.stats).toMatchObject({ active: 0, queued: 0, completed: 0, failed: 1 });
    expect(recovery.stats).toMatchObject({ totalErrors: 4, retriedSuccess: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails immediately on non-retryable HTTP 404 client errors while still retrying HTTP 429 rate limits', async () => {
    const { scheduler, recovery } = createScheduler();
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/missing-tile')) return new Response(null, { status: 404, statusText: 'Not Found' });
      return new Response('recovered');
    });
    vi.stubGlobal('fetch', fetch);

    // HTTP 404（如 Bing &n=z 缺失瓦片）不得进入 7 秒退避重试循环，必须 1 次即失败释放槽位。
    const notFound = scheduler.schedule(request('missing-tile')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    await expect(notFound).resolves.toMatchObject({ code: 'DATA_TILE_LOAD', context: { status: 404 } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(scheduler.stats).toMatchObject({ active: 0, queued: 0, failed: 1, completed: 0 });
    expect(vi.getTimerCount()).toBe(0);

    // HTTP 429（限流）属于可恢复 4xx，仍必须遵守指数退避重试策略。
    fetch.mockResolvedValueOnce(new Response(null, { status: 429, statusText: 'Too Many Requests' }));
    const throttled = scheduler.schedule(request('rate-limited'));
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(throttled).resolves.toBe('recovered');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(recovery.stats).toMatchObject({ retriedSuccess: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
