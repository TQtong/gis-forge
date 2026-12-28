/**
 * L3 调度层 — 网络请求调度：优先级队列、主机并发限制、超时/取消与统计。
 * 依赖 `ErrorRecovery` 做错误上报与全局重试策略对齐。
 */

import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { ErrorCategory, ErrorEvent, ErrorRecovery } from './error-recovery.ts';

/**
 * 请求调度器运行时配置（并发、每主机上限、超时与本地重试次数）。
 */
export interface RequestConfig {
  /** 全局最大并发请求数。 */
  readonly maxConcurrent: number;
  /** 单主机最大并发数，防止单域占满连接。 */
  readonly maxPerHost: number;
  /** 单次请求超时（毫秒），超时后中止 `fetch`。 */
  readonly timeout: number;
  /** 本地最大重试次数（与 `ErrorRecovery` 策略共同约束）。 */
  readonly retryCount: number;
  /** 本地重试基数（毫秒）；与指数退避组合时作为文档中的基数参考。 */
  readonly retryDelay: number;
}

/** 请求优先级：数值越小越优先（内部映射为 0..4）。 */
export type RequestPriority = 'critical' | 'high' | 'normal' | 'low' | 'prefetch';

/**
 * 已调度请求描述：调用方提供 `AbortController` 以便外部取消与调度器超时合并。
 */
export interface ScheduledRequest<T = unknown> {
  /** 唯一请求 id，用于取消、重试统计与 `ErrorRecovery` 关联。 */
  readonly id: string;
  /** 完整请求 URL。 */
  readonly url: string;
  /** 优先级。 */
  readonly priority: RequestPriority;
  /** 期望的响应解析方式。 */
  readonly responseType: 'arrayBuffer' | 'json' | 'blob' | 'text';
  /** 外部可触发的中止控制器。 */
  readonly abortController: AbortController;
  /** 可选额外请求头。 */
  readonly headers?: Record<string, string>;
}

/**
 * 网络请求调度器：入队、限流、优先级出队与统计。
 */
export interface RequestScheduler {
  /**
   * 将请求入队并在有空闲槽位时执行；返回解析后的响应体。
   *
   * @typeParam T - 响应体类型（由 `responseType` 决定）
   * @param request - 调度请求描述
   * @returns 解析后的结果 Promise
   *
   * @example
   * const ctrl = new AbortController();
   * const data = await scheduler.schedule<ArrayBuffer>({
   *   id: 't1',
   *   url: 'https://example.com/tile',
   *   priority: 'high',
   *   responseType: 'arrayBuffer',
   *   abortController: ctrl,
   * });
   */
  schedule<T>(request: ScheduledRequest<T>): Promise<T>;

  /**
   * 调整已排队请求的优先级；正在执行的请求不受影响。
   *
   * @param id - 请求 id
   * @param newPriority - 新优先级
   * @returns 是否找到并更新排队项
   *
   * @example
   * scheduler.reprioritize('t1', 'critical');
   */
  reprioritize(id: string, newPriority: RequestPriority): boolean;

  /**
   * 取消指定 id：排队项直接移除；进行中的请求通过 `AbortController` 中止。
   *
   * @param id - 请求 id
   * @returns 是否命中排队或进行中请求
   *
   * @example
   * scheduler.cancel('t1');
   */
  cancel(id: string): boolean;

  /**
   * 按 URL 模式批量取消（字符串包含匹配或正则测试）。
   *
   * @param urlPattern - 子串或正则
   * @returns 取消的请求数量
   *
   * @example
   * scheduler.cancelByUrl(/tiles\\//);
   */
  cancelByUrl(urlPattern: string | RegExp): number;

  /**
   * 取消所有排队与进行中的请求。
   *
   * @returns 取消的请求数量
   *
   * @example
   * scheduler.cancelAll();
   */
  cancelAll(): number;

  /** 调度统计（只读）。 */
  readonly stats: {
    /** 当前执行中的请求数。 */
    readonly active: number;
    /** 队列中等待数。 */
    readonly queued: number;
    /** 成功完成数。 */
    readonly completed: number;
    /** 最终失败数（重试用尽或不可恢复）。 */
    readonly failed: number;
    /** 累计下载字节（尽力估算）。 */
    readonly totalBytes: number;
    /** 成功请求的平均耗时（毫秒）。 */
    readonly averageLatencyMs: number;
  };

  /**
   * 当队列与活动槽同时为空时触发（每次从非空变为空时最多一次）。
   *
   * @param callback - 空队列回调
   * @returns 取消订阅函数
   *
   * @example
   * const off = scheduler.onQueueEmpty(() => loadHUD.hide());
   */
  onQueueEmpty(callback: () => void): () => void;
}

/** 默认配置，与 GIS-Forge L3 文档一致。 */
const DEFAULT_REQUEST_CONFIG: RequestConfig = {
  maxConcurrent: 6,
  maxPerHost: 6,
  timeout: 30_000,
  retryCount: 3,
  retryDelay: 1000,
};

/** 优先级到序数：越小越优先。 */
const PRIORITY_RANK: Record<RequestPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
  prefetch: 4,
};

/** 本地重试退避上限（毫秒），与 ErrorRecovery 文档「最大 30s」对齐。 */
const LOCAL_RETRY_MAX_DELAY_MS = 30_000;

/**
 * 合并请求配置并校验边界，避免并发为 0 导致死锁。
 *
 * @param partial - 部分配置
 * @returns 完整配置
 *
 * @example
 * mergeRequestConfig({ maxConcurrent: 2 });
 */
function mergeRequestConfig(partial: Partial<RequestConfig>): RequestConfig {
  const p = partial;
  const maxConcurrent =
    Number.isFinite(p.maxConcurrent) && (p.maxConcurrent as number) > 0 ? Math.floor(p.maxConcurrent as number) : DEFAULT_REQUEST_CONFIG.maxConcurrent;
  const maxPerHost =
    Number.isFinite(p.maxPerHost) && (p.maxPerHost as number) > 0 ? Math.floor(p.maxPerHost as number) : DEFAULT_REQUEST_CONFIG.maxPerHost;
  const timeout = Number.isFinite(p.timeout) && (p.timeout as number) > 0 ? (p.timeout as number) : DEFAULT_REQUEST_CONFIG.timeout;
  const retryCount =
    Number.isFinite(p.retryCount) && (p.retryCount as number) >= 0 ? Math.floor(p.retryCount as number) : DEFAULT_REQUEST_CONFIG.retryCount;
  const retryDelay =
    Number.isFinite(p.retryDelay) && (p.retryDelay as number) >= 0 ? (p.retryDelay as number) : DEFAULT_REQUEST_CONFIG.retryDelay;
  return { maxConcurrent, maxPerHost, timeout, retryCount, retryDelay };
}

/**
 * 解析 URL 的主机名，用于每主机限流；非法 URL 归入占位桶，避免抛异常中断调度。
 *
 * @param url - 请求地址
 * @returns 小写 host 或占位字符串
 *
 * @example
 * safeHost('https://tiles.example.com/z/x/y'); // → 'tiles.example.com'
 */
function safeHost(url: string): string {
  try {
    const u = new URL(url);
    const h = u.host;
    return h.length > 0 ? h : '__nohost__';
  } catch {
    return '__invalid_url__';
  }
}

/**
 * 判断是否为中止错误（用户取消或超时），此类错误不应按网络重试策略重试。
 *
 * @param err - 未知错误
 * @returns 是否中止
 *
 * @example
 * isAbortError(new DOMException('aborted', 'AbortError')); // → true
 */
function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return true;
  }
  return false;
}

/**
 * 将任意错误规范为 `Error`，便于统一传递。
 *
 * @param err - 未知错误
 * @returns Error 实例
 *
 * @example
 * toError('oops'); // → Error('oops')
 */
function toError(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new Error(String(err));
}

/**
 * 所有取消路径沿用 AbortError 契约，不把控制器传入的自定义 reason 当作可重试错误。
 * @returns 适用于请求 Promise 的取消原因。
 * @example reject(cancelledRequest());
 */
function cancelledRequest(): DOMException {
  return new DOMException('Request cancelled', 'AbortError');
}

/**
 * 在本次重试之前等待，源被移除时同步清除计时器。
 * @param ms 由本地与全局策略共同确定的退避毫秒数。
 * @param signal 贯穿入队、下载和退避阶段的外部信号。
 * @returns 等待完成，或取消时以 AbortError 拒绝。
 * @example await sleepMs(100, controller.signal);
 */
function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelledRequest());
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      clearTimeout(timer);
      reject(cancelledRequest());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, Number.isFinite(ms) && ms > 0 ? ms : 0);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** 下载和解析完成的单次结果，仅由仍然有效的调度项登记成功统计。 */
interface Download<T> {
  /** 请求约定的响应体。 */
  readonly body: T;
  /** 头部提供或按解析内容估算的字节数。 */
  readonly bytes: number;
}

/**
 * 下载并解析一次响应。信号已中止时不继续解析或估算字节。
 * @param request 当前请求。
 * @param signal 本次请求的超时和外部取消的合并信号。
 * @returns 解析后的内容及其大小，不修改调度器或错误恢复状态。
 * @example await download(request, controller.signal);
 */
async function download<T>(request: ScheduledRequest<T>, signal: AbortSignal): Promise<Download<T>> {
  signal.throwIfAborted();
  const response = await fetch(request.url, { signal, headers: request.headers });
  signal.throwIfAborted();
  if (!response.ok) {
    throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED,
      `HTTP ${response.status} ${response.statusText}`, { requestId: request.id, status: response.status });
  }

  // 某些网络适配器在收到 abort 后仍会返回完整响应体。
  const body = await parseBody(response, request.responseType);
  signal.throwIfAborted();
  return { body: body as T, bytes: estimateBytes(response, body, request.responseType) };
}

/**
 * 从响应头或解析后的体估算字节数。
 *
 * @param response - fetch 响应
 * @param body - 已解析体
 * @param responseType - 解析类型
 * @returns 字节数（非负整数）
 *
 * @example
 * estimateBytes(new Response('hi'), 'hi', 'text');
 */
function estimateBytes(
  response: Response,
  body: unknown,
  responseType: ScheduledRequest['responseType'],
): number {
  const cl = response.headers.get('Content-Length');
  if (cl !== null) {
    const n = Number.parseInt(cl, 10);
    if (Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  if (body instanceof ArrayBuffer) {
    return body.byteLength;
  }
  if (body instanceof Blob) {
    return body.size;
  }
  if (typeof body === 'string') {
    // TextEncoder 给出 UTF-8 字节长度，比 string.length 更接近网络字节
    return new TextEncoder().encode(body).length;
  }
  if (body !== null && typeof body === 'object') {
    try {
      const s = JSON.stringify(body);
      return new TextEncoder().encode(s).length;
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * 按 `responseType` 解析 `fetch` 响应体。
 *
 * @param response - HTTP 响应
 * @param responseType - 目标类型
 * @returns 解析后的体
 *
 * @example
 * await parseBody(new Response('{}'), 'json');
 */
async function parseBody(response: Response, responseType: ScheduledRequest['responseType']): Promise<unknown> {
  try {
    if (responseType === 'arrayBuffer') {
      return await response.arrayBuffer();
    }
    if (responseType === 'json') {
      return await response.json();
    }
    if (responseType === 'blob') {
      return await response.blob();
    }
    return await response.text();
  } catch (err) {
    // 解析失败向上抛，由上层统计为失败并触发重试策略
    throw toError(err);
  }
}

/**
 * 计算本地指数退避（与 L3 文档）：`retryDelay * 2^attempt`，封顶 30s。
 *
 * @param baseMs - 基数毫秒
 * @param attemptZeroBased - 第几次重试（0 起）
 * @returns 延迟毫秒
 *
 * @example
 * localBackoffMs(1000, 2); // 4000（封顶前）
 */
function localBackoffMs(baseMs: number, attemptZeroBased: number): number {
  const exp = Math.max(0, attemptZeroBased);
  const raw = baseMs * Math.pow(2, exp);
  const capped = Math.min(LOCAL_RETRY_MAX_DELAY_MS, raw);
  if (!Number.isFinite(capped) || capped < 0) {
    return 0;
  }
  return Math.floor(capped);
}

/**
 * 判断单次请求失败是否属于可重试的瞬态网络/服务端错误。
 * HTTP 4xx 客户端错误（如 Bing `&n=z` 缺失瓦片返回的 404/410）在重试后不会恢复，
 * 必须立即终止以释放并发槽位；仅 408（超时）、429（限流）、5xx 与无状态码的网络异常允许退避重试。
 *
 * @param error - 捕获到的错误对象
 * @returns 可重试返回 `true`，确定性客户端错误返回 `false`
 * @example isRetryableHttpError(new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, 'HTTP 404', { status: 404 })) // false
 */
function isRetryableHttpError(error: Error): boolean {
  if (error instanceof GeoForgeError) {
    const status = error.context?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return status === 408 || status === 429;
    }
  }
  return true;
}

/**
 * 构造网络类 `ErrorEvent`，供 `ErrorRecovery` 使用。
 *
 * @param message - 描述
 * @param resourceId - 资源 id
 * @param retryable - 是否可重试
 * @param source - 来源标签
 * @returns ErrorEvent
 *
 * @example
 * buildNetworkErrorEvent('timeout', 'r1', true, 'RequestScheduler');
 */
function buildNetworkErrorEvent(message: string, resourceId: string, retryable: boolean, source: string): ErrorEvent {
  return {
    category: 'network' as ErrorCategory,
    message,
    source,
    resourceId,
    retryable,
    timestamp: Date.now(),
  };
}

/**
 * 队列项：挂起 Promise、单调序号保证同优先级 FIFO。
 */
interface QueueItem<T> {
  /** 调度请求。 */
  readonly request: ScheduledRequest<T>;
  /** 仅在排队时可更新的优先级，不改变用户传入的请求对象。 */
  priority: RequestPriority;
  /** 仅排队阶段有效的外部中止回调，出队时解除监听。 */
  readonly cancelQueued: () => void;
  /** 成功回调。 */
  readonly resolve: (v: T) => void;
  /** 失败回调。 */
  readonly reject: (e: Error) => void;
  /** 入队序号，越小越早。 */
  readonly seq: number;
}

/**
 * 创建请求调度器实例。
 *
 * @param config - 部分请求配置
 * @param errorRecovery - 全局错误恢复（上报/重试策略）
 * @returns `RequestScheduler` 实现
 *
 * @example
 * const scheduler = createRequestScheduler({ maxConcurrent: 4 }, errorRecovery);
 * await scheduler.schedule({ id: 'a', url, priority: 'normal', responseType: 'json', abortController: new AbortController() });
 */
export function createRequestScheduler(config: Partial<RequestConfig>, errorRecovery: ErrorRecovery): RequestScheduler {
  const cfg = mergeRequestConfig(config);

  /** 等待队列。 */
  const queue: QueueItem<unknown>[] = [];
  /** 全局活跃请求数。 */
  let activeCount = 0;
  /** 每主机活跃数。 */
  const hostActive = new Map<string, number>();
  /** 已完成成功次数。 */
  let completed = 0;
  /** 最终失败次数。 */
  let failed = 0;
  /** 累计字节。 */
  let totalBytes = 0;
  /** 成功请求耗时总和（毫秒）。 */
  let latencySumMs = 0;
  /** 单调入队序号。 */
  let seqCounter = 0;
  /** 进行中请求句柄，便于取消与按 URL 匹配；键为 request id。 */
  const activeRequestById = new Map<string, ScheduledRequest<unknown>>();
  /** 空队列监听。 */
  const emptyListeners = new Set<() => void>();

  /**
   * 递增主机计数。
   *
   * @param host - 主机键
   * @returns void
   *
   * @example
   * incHost('a.example.com');
   */
  const incHost = (host: string): void => {
    hostActive.set(host, (hostActive.get(host) ?? 0) + 1);
  };

  /**
   * 递减主机计数并清理 0 项，避免 Map 无限增长。
   *
   * @param host - 主机键
   * @returns void
   *
   * @example
   * decHost('a.example.com');
   */
  const decHost = (host: string): void => {
    const v = (hostActive.get(host) ?? 0) - 1;
    if (v <= 0) {
      hostActive.delete(host);
    } else {
      hostActive.set(host, v);
    }
  };

  /**
   * 若当前无排队且无活跃，触发空队列回调（用于 UI 收尾）。
   *
   * @returns void
   *
   * @example
   * maybeEmitQueueEmpty();
   */
  const maybeEmitQueueEmpty = (): void => {
    if (queue.length > 0 || activeCount > 0) {
      return;
    }
    for (const cb of emptyListeners) {
      try {
        cb();
      } catch {
        // 监听者异常不得影响调度器
      }
    }
  };

  /**
   * 比较两个队列项：先比优先级，再比 seq FIFO。
   *
   * @param a - 队列项 a
   * @param b - 队列项 b
   * @returns 负数表示 a 更优先
   *
   * @example
   * compareItems(itemHigh, itemLow);
   */
  const compareItems = (a: QueueItem<unknown>, b: QueueItem<unknown>): number => {
    const pa = PRIORITY_RANK[a.priority];
    const pb = PRIORITY_RANK[b.priority];
    if (pa !== pb) {
      return pa - pb;
    }
    return a.seq - b.seq;
  };

  /**
   * 查找下一个可启动请求的下标（满足全局与主机并发）。
   *
   * @returns 下标或 null
   *
   * @example
   * const i = findRunnableIndex();
   */
  const findRunnableIndex = (): number | null => {
    if (queue.length === 0) {
      return null;
    }
    const indices = queue.map((_, i) => i);
    indices.sort((i, j) => compareItems(queue[i]!, queue[j]!));
    for (const i of indices) {
      const item = queue[i]!;
      const host = safeHost(item.request.url);
      const h = hostActive.get(host) ?? 0;
      if (h < cfg.maxPerHost && activeCount < cfg.maxConcurrent) {
        return i;
      }
    }
    return null;
  };

  /**
   * 仅对获得槽位的单次下载和响应体解析计时。底层无视中止也必须及时释放调度槽位。
   * @param request 当前请求，外部控制器在下一次重试时仍代表同一项。
   * @returns 解析结果，主动取消或超时均按 AbortError 结束。
   * @example await fetchOnce(request);
   */
  const fetchOnce = async <T>(request: ScheduledRequest<T>): Promise<Download<T>> => {
    const signal = request.abortController.signal;
    if (signal.aborted) throw cancelledRequest();

    const transfer = new AbortController();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => {
        transfer.abort();
        reject(cancelledRequest());
      };
    });
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, cfg.timeout);
    try {
      // 两个分支都由 race 接收拒绝，取消之后迟到的网络异常不再触发重试。
      return await Promise.race([cancelled, download(request, transfer.signal)]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  };

  /**
   * 带重试的执行：失败上报 `ErrorRecovery`，尊重 `shouldRetry` 与本地 `retryCount`。
   *
   * @typeParam T - 响应类型
   * @param item - 队列项
   * @returns void
   *
   * @example
   * void runItem(queueItem);
   */
  const runItem = async <T>(item: QueueItem<T>): Promise<void> => {
    const { request, resolve, reject } = item;
    const host = safeHost(request.url);
    activeRequestById.set(request.id, request as ScheduledRequest<unknown>);
    activeCount += 1;
    incHost(host);

    let attempt = 0;
    const signal = request.abortController.signal;
    try {
      while (true) {
        const start = globalThis.performance?.now?.() ?? Date.now();
        let result: Download<T>;
        try {
          result = await fetchOnce(request);
        } catch (err) {
          if (signal.aborted) throw cancelledRequest();
          const errObj = toError(err);
          if (isAbortError(errObj)) throw errObj;

          // 确定性 HTTP 4xx（除 408/429 外）立即失败不退避，避免缺失瓦片占满全部并发槽位。
          const retryable = isRetryableHttpError(errObj);
          // 错误订阅者也可能立即移除源，因此在退避和再次启动前都要检查信号。
          errorRecovery.report(buildNetworkErrorEvent(errObj.message, request.id, retryable, 'RequestScheduler'));
          if (signal.aborted) throw cancelledRequest();
          const decision = retryable && attempt < cfg.retryCount ? errorRecovery.shouldRetry(request.id) : null;
          if (!decision?.retry) {
            failed += 1;
            throw errObj;
          }

          const waitMs = Math.max(decision.delayMs, localBackoffMs(cfg.retryDelay, attempt));
          await sleepMs(waitMs, signal);
          attempt += 1;
          continue;
        }

        // 只有当前项可以计入完成、下载字节和重试成功；取消后的迟到结果没有副作用。
        if (signal.aborted) throw cancelledRequest();
        totalBytes += result.bytes;
        latencySumMs += Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - start);
        completed += 1;
        errorRecovery.markSuccess(request.id);
        resolve(result.body);
        break;
      }
    } catch (err) {
      // runItem 由 pump 启动；退避的拒绝也必须交给调用者的 Promise，不能逃逸到后台任务。
      reject(toError(err));
    } finally {
      activeRequestById.delete(request.id);
      activeCount -= 1;
      decHost(host);
      pump();
      maybeEmitQueueEmpty();
    }
  };

  /**
   * 从队列中尽可能启动新请求，直到并发或主机限制阻塞。
   *
   * @returns void
   *
   * @example
   * pump();
   */
  const pump = (): void => {
    while (activeCount < cfg.maxConcurrent && queue.length > 0) {
      const idx = findRunnableIndex();
      if (idx === null) {
        break;
      }
      const [item] = queue.splice(idx, 1);
      if (item === undefined) {
        break;
      }
      item.request.abortController.signal.removeEventListener('abort', item.cancelQueued);
      void runItem(item);
    }
  };

  /**
   * 快照匹配的控制器，再同步通知各阶段的取消监听。避免在移除队列项时跳过下一项。
   * @param match 以 URL 匹配要取消的请求。
   * @returns 取消前匹配的排队与活跃项数。
   * @example cancelMatching(url => url.includes('/tiles/'));
   */
  const cancelMatching = (match: (url: string) => boolean): number => {
    const requests = [...queue.map(item => item.request), ...activeRequestById.values()];
    const targets = requests.filter(request => match(request.url));
    for (const request of targets) request.abortController.abort();
    return targets.length;
  };

  const scheduler: RequestScheduler = {
    schedule<T>(request: ScheduledRequest<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (typeof request.id !== 'string' || request.id.length === 0) {
          reject(new Error('RequestScheduler.schedule: request.id must be a non-empty string'));
          return;
        }
        if (typeof request.url !== 'string' || request.url.length === 0) {
          reject(new Error('RequestScheduler.schedule: request.url must be non-empty'));
          return;
        }
        const signal = request.abortController.signal;
        if (signal.aborted) {
          reject(cancelledRequest());
          return;
        }

        // 等待期间也可能由外部直接 abort，无需依赖 scheduler.cancel(id) 或下一次 pump。
        const item: QueueItem<T> = {
          request, resolve, reject, seq: ++seqCounter, priority: request.priority,
          cancelQueued: () => {
            const index = queue.indexOf(item as QueueItem<unknown>);
            if (index < 0) return;
            queue.splice(index, 1);
            reject(cancelledRequest());
            maybeEmitQueueEmpty();
          },
        };
        signal.addEventListener('abort', item.cancelQueued, { once: true });
        queue.push(item as QueueItem<unknown>);
        pump();
      });
    },

    reprioritize(id: string, newPriority: RequestPriority): boolean {
      const item = queue.find(q => q.request.id === id);
      if (!item) return false;
      // 保留原队列项、序号和中止监听的对象身份，避免重排后外部取消找不到该项。
      item.priority = newPriority;
      return true;
    },

    cancel(id: string): boolean {
      const request = queue.find(q => q.request.id === id)?.request ?? activeRequestById.get(id);
      if (!request) return false;
      request.abortController.abort();
      return true;
    },

    cancelByUrl(urlPattern: string | RegExp): number {
      if (typeof urlPattern === 'string') return cancelMatching(url => url.includes(urlPattern));
      // 带 g/y 的表达式逐一匹配 URL 时从零开始，保留调用者原有的 lastIndex。
      const matcher = new RegExp(urlPattern);
      return cancelMatching(url => {
        matcher.lastIndex = 0;
        return matcher.test(url);
      });
    },

    cancelAll(): number {
      return cancelMatching(() => true);
    },

    get stats() {
      return {
        get active(): number {
          return activeCount;
        },
        get queued(): number {
          return queue.length;
        },
        get completed(): number {
          return completed;
        },
        get failed(): number {
          return failed;
        },
        get totalBytes(): number {
          return totalBytes;
        },
        get averageLatencyMs(): number {
          return completed > 0 ? latencySumMs / completed : 0;
        },
      };
    },

    onQueueEmpty(callback: () => void): () => void {
      emptyListeners.add(callback);
      return () => {
        emptyListeners.delete(callback);
      };
    },
  };

  return scheduler;
}
