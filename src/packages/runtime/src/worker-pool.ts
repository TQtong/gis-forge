// L3 WorkerPool 在每个调度槽首次使用时创建独立模块线程。
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import { handleWorkerMessage, type WorkerOutboundMessage } from './worker-entry.ts';

/**
 * 支持的 Worker 任务类型（与 TileScheduler / StyleEngine 等约定对齐）。
 * 共 16 种，含 `custom` 供扩展。
 */
export type WorkerTaskType =
  | 'mvt-decode'
  | 'raster-decode'
  | 'geojson-parse'
  | 'triangulate'
  | 'simplify'
  | 'rtree-build'
  | 'rtree-query'
  | 'label-collision'
  | 'text-shaping'
  | 'split-double'
  | 'terrain-mesh'
  | 'tiles3d-bvh'
  | 'antimeridian-cut'
  | 'cluster'
  | 'boolean-op'
  | 'custom';

/**
 * 提交到池中的单个任务描述。
 *
 * @typeParam TInput - 任务输入载荷类型
 * @typeParam TOutput - 任务输出载荷类型
 */
export interface WorkerTask<TInput = unknown, TOutput = unknown> {
  /** 调用方生成的全局唯一任务 ID，用于 cancel / reprioritize */
  readonly id: string;

  /** 任务类型，用于 cancelByType 与统计分组 */
  readonly type: WorkerTaskType;

  /**
   * 优先级；数值越大越先执行。
   * 范围建议 [0, 2^31-1]；相等时按入队顺序 FIFO。
   */
  readonly priority: number;

  /** 任务输入，入队时取得结构化克隆快照，重试沿用该快照。 */
  readonly input: TInput;

  /** 提交时即随输入移交所有权的对象列表，排队或取消不会退回已转移的缓冲区。 */
  readonly transferables?: Transferable[];

  /** 可选中止信号；已 aborted 的任务立即拒绝 */
  readonly abortSignal?: AbortSignal;
}

/**
 * 任务完成结果。
 *
 * @typeParam TOutput - 输出载荷类型
 */
export interface WorkerTaskResult<TOutput = unknown> {
  /** 对应 WorkerTask.id */
  readonly taskId: string;

  /** 任务处理器返回的计算结果 */
  readonly output: TOutput;

  /** 任务处理器返回的可转移对象，归结果接收方所有。 */
  readonly transferables?: Transferable[];

  /** 从调度开始到 resolve 的耗时（毫秒，performance.now） */
  readonly durationMs: number;
}

/**
 * Worker 池配置。
 */
export interface WorkerPoolConfig {
  /**
   * 并发“槽位”数量；`'auto'` 时取 `navigator.hardwareConcurrency` 启发式裁剪。
   * 限制同时运行的任务数量。
   */
  readonly workerCount: number | 'auto';

  /** 等待队列最大长度。0 仅允许直接运行，所有槽忙时返回 WORKER_QUEUE_FULL。 */
  readonly maxQueueSize: number;

  /**
   * 单任务超时（毫秒）；`<=0` 表示禁用超时。
   * 超时后 Promise reject，并计为 failed。
   */
  readonly taskTimeout: number;

  /**
   * 是否启用任务类型与 Worker 槽位的亲和路由（O4）。
   * 默认 `true`；为 `false` 时退化为按负载最少分配。
   */
  readonly enableTaskAffinity?: boolean;
}

/**
 * Worker 池对外能力。
 */
export interface WorkerPool {
  /**
   * 初始化池；可重复调用时若已初始化则幂等 resolve。
   *
   * @param config - 池配置
   * @returns 异步完成时池可用
   */
  initialize(config: WorkerPoolConfig): Promise<void>;

  /** 是否已 initialize 成功 */
  readonly isInitialized: boolean;

  /** 当前并发槽位数（initialize 后有效） */
  readonly workerCount: number;

  /**
   * 提交单个任务。
   *
   * @typeParam TInput - 输入类型
   * @typeParam TOutput - 输出类型
   * @param task - 任务描述
   * @returns 任务结果 Promise
   */
  submit<TInput, TOutput>(task: WorkerTask<TInput, TOutput>): Promise<WorkerTaskResult<TOutput>>;

  /**
   * 批量提交；顺序不保证完成顺序，全部独立入队。
   *
   * @typeParam TInput - 输入类型
   * @typeParam TOutput - 输出类型
   * @param tasks - 任务数组
   * @returns 与 tasks 同序的结果数组（任一失败则整批 reject）
   */
  submitBatch<TInput, TOutput>(
    tasks: WorkerTask<TInput, TOutput>[]
  ): Promise<WorkerTaskResult<TOutput>[]>;

  /**
   * 取消指定 ID：若在等待队列则移除并拒绝；若正在运行则标记取消（尽力）。
   *
   * @param taskId - 任务 ID
   * @returns 是否找到并处理了该任务
   */
  cancel(taskId: string): boolean;

  /**
   * 按类型批量取消。
   *
   * @param type - 任务类型
   * @returns 被取消的任务数量
   */
  cancelByType(type: WorkerTaskType): number;

  /**
   * 调整等待中任务的优先级；运行中任务返回 false。
   *
   * @param taskId - 任务 ID
   * @param newPriority - 新优先级
   * @returns 是否成功调整
   */
  reprioritize(taskId: string, newPriority: number): boolean;

  /** 运行时统计快照（只读） */
  readonly stats: {
    /** 当前正在执行任务所占用的槽位数 */
    readonly activeWorkers: number;
    /** 空闲槽位数 = workerCount - activeWorkers */
    readonly idleWorkers: number;
    /** 等待队列中的任务数 */
    readonly queuedTasks: number;
    /** 与 activeWorkers 相同（语义：正在运行的任务数） */
    readonly runningTasks: number;
    /** 历史成功完成数（累计） */
    readonly completedTasks: number;
    /** 历史失败数（超时、异常、取消，累计） */
    readonly failedTasks: number;
    /** 已完成任务的平均耗时（毫秒）；无完成记录时为 0 */
    readonly averageTaskTimeMs: number;

    /** 亲和路由命中次数：成功路由到偏好槽位（累计） */
    readonly affinityHitCount: number;

    /** 亲和路由未命中次数：存在偏好但因过载等原因改用其它槽位（累计） */
    readonly affinityMissCount: number;
  };

  /**
   * 终止池：清空队列、拒绝挂起任务、尽力取消运行中任务；之后 submit 会抛错。
   */
  terminate(): void;
}

// ===================== 内部常量 =====================

/** `'auto'` 时使用的默认并发数（无法读取硬件信息时） */
const AUTO_WORKER_FALLBACK = 4;

/** `'auto'` 模式的并发上限，兼顾多核并行与内存占用（避免 32 核机器拉起 31 条线程）。 */
const AUTO_MAX_WORKERS = 8;

/** 并发槽位下限，避免 0 导致死锁 */
const MIN_WORKER_SLOTS = 1;

/** 显式数值配置的并发槽位上限，避免创建过多并发任务 */
const MAX_WORKER_SLOTS = 32;

/** 连续同类型任务在同槽位完成达到该次数后锁定亲和（O4） */
const AFFINITY_LOCK_STREAK = 5;

/** 过载判定：偏好槽位等待队列长度超过平均队列长度的该倍数时退避 */
const AFFINITY_OVERLOAD_QUEUE_FACTOR = 3;

/** 单调递增序列，用于同优先级 FIFO */
let globalSequence = 0;

// ===================== 内部类型 =====================

/**
 * 内部任务节点：在 WorkerTask 基础上增加 Promise 控制与元数据。
 */
interface InternalTaskNode {
  /** 与 WorkerTask.id 一致 */
  readonly id: string;

  /** 任务类型 */
  readonly type: WorkerTaskType;

  /** 当前优先级（可被 reprioritize 修改） */
  priority: number;

  /** 入队序列，保证同优先级稳定排序 */
  readonly sequence: number;

  /** 输入载荷 */
  readonly input: unknown;

  /** 任务请求中转移的对象 */
  readonly transferables?: Transferable[];

  /** 用户传入的 AbortSignal（若有） */
  readonly userAbort?: AbortSignal;

  /** 内部取消用控制器（与 userAbort 合并） */
  readonly internalAbort: AbortController;

  /** 成功回调 */
  readonly resolve: (value: WorkerTaskResult<unknown>) => void;

  /** 失败回调 */
  readonly reject: (reason: Error) => void;

  /** 超时定时器 ID；无超时则为 undefined */
  timeoutId?: ReturnType<typeof setTimeout>;

  /** 排队时也可立即取消，结束后解除监听。 */
  abortListener?: () => void;
  /** 是否已从等待队列分配到执行槽。 */
  started: boolean;

  /**
   * 该任务绑定的 Worker 槽位索引 `[0, workerCount)`；
   * 在 `schedule` 出队时写入，用于亲和统计与完成回调。
   */
  assignedWorkerIndex?: number;
}

// ===================== 工具函数 =====================

/**
 * 判定 a 是否应比 b 先出队（优先级更高或同优先级先入队者优先）。
 *
 * @param a - 候选任务 a
 * @param b - 候选任务 b
 * @returns 若 a 应先于 b 出队则为 true
 */
function shouldDequeueBefore(a: InternalTaskNode, b: InternalTaskNode): boolean {
  // 高 priority 先执行；同 priority 时序号小者先（FIFO）
  if (a.priority !== b.priority) {
    return a.priority > b.priority;
  }
  return a.sequence < b.sequence;
}

/**
 * 将任务按优先级插入等待队列，保持队首为最高优先级。
 *
 * @param queue - 等待队列（可变）
 * @param node - 新任务节点
 */
function insertByPriority(queue: InternalTaskNode[], node: InternalTaskNode): void {
  // 线性查找插入点：对 MVP 足够；队列过长时可换二分堆
  let index = 0;
  while (index < queue.length && shouldDequeueBefore(queue[index], node)) {
    index += 1;
  }
  queue.splice(index, 0, node);
}

/**
 * 解析并发槽位数。
 *
 * @param workerCount - 配置项
 * @returns 实际槽位数
 */
function resolveWorkerCount(workerCount: number | 'auto'): number {
  if (typeof workerCount === 'number') {
    // 防御：非法数值回退到 fallback，避免 NaN/Infinity
    if (!Number.isFinite(workerCount) || workerCount < MIN_WORKER_SLOTS) {
      return AUTO_WORKER_FALLBACK;
    }
    return Math.min(MAX_WORKER_SLOTS, Math.floor(workerCount));
  }
  // 浏览器环境尝试 hardwareConcurrency；非浏览器或无该 API 时用 fallback
  if (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number') {
    const hc = navigator.hardwareConcurrency;
    if (Number.isFinite(hc) && hc >= 1) {
      // 留一核给主线程与 GPU 提交，自动模式封顶 AUTO_MAX_WORKERS 避免过多线程开销
      const suggested = Math.max(MIN_WORKER_SLOTS, Math.min(AUTO_MAX_WORKERS, hc - 1));
      return suggested;
    }
  }
  return AUTO_WORKER_FALLBACK;
}

/**
 * 创建按优先级调度的计算池。每个实例单独持有其工作线程。
 *
 * @returns WorkerPool 实现
 *
 * @example
 * const pool = createWorkerPool();
 * await pool.initialize({ workerCount: 2, maxQueueSize: 64, taskTimeout: 5000 });
 * const out = await pool.submit({
 *   id: 't1',
 *   type: 'split-double',
 *   priority: 10,
 *   input: { value: 6378137.1 },
 * });
 * console.log(out.durationMs);
 */
export function createWorkerPool(): WorkerPool {
  /** 是否已初始化 */
  let initialized = false;

  /** 是否已终止 */
  let terminated = false;
  // 模块线程按需创建。线程崩溃只重放一次，避免永久错误耗尽全部槽位。
  const workers: (Worker | undefined)[] = [];
  const maxRestarts = 1;

  /** 槽位数量 */
  let slots = AUTO_WORKER_FALLBACK;

  /** 配置副本 */
  let config: WorkerPoolConfig | undefined;

  /** 是否启用任务类型亲和（默认 true，由 initialize 写入） */
  let enableTaskAffinity = true;

  /**
   * 任务类型 → 偏好 Worker 槽位索引（O4 亲和表；连续同槽完成 5 次同类型任务后锁定）。
   */
  const _workerAffinityMap = new Map<string, number>();

  /** 各槽位上的等待队列（优先级队列，与原先全局队列语义一致，仅按亲和分片） */
  let pendingQueues: InternalTaskNode[][] = [];

  /** 各槽位当前是否正在执行任务（与 `runningById` 一致，便于 O(1) 定位槽位负载） */
  let runningByWorker: Array<InternalTaskNode | undefined> = [];

  /** 等待队列索引 id -> node（用于 O(1) cancel / reprioritize） */
  const pendingById = new Map<string, InternalTaskNode>();

  /** 运行中任务 id -> node */
  const runningById = new Map<string, InternalTaskNode>();

  /** 当前占用槽位数 */
  let runningCount = 0;

  /** 完成任务数 */
  let completedTasks = 0;

  /** 失败任务数 */
  let failedTasks = 0;

  /** 完成耗时总和（用于均值） */
  let totalDurationMs = 0;

  /** 亲和路由命中累计 */
  let affinityHitCount = 0;

  /** 亲和路由未命中累计 */
  let affinityMissCount = 0;

  /**
   * 任务类型 → 最近一次连续完成的槽位与连击数（用于锁定亲和）。
   */
  const affinityStreakByType = new Map<string, { readonly worker: number; streak: number }>();

  /**
   * 将 `pendingQueues` / `runningByWorker` 调整为当前 `slots` 长度（initialize 时调用）。
   * 槽位减少时，溢出等待队列合并至最后一个槽位，避免任务丢失。
   *
   * @param newSlots - 新的并发槽位数
   */
  function ensureWorkerStructures(newSlots: number): void {
    if (newSlots <= 0 || !Number.isFinite(newSlots)) {
      return;
    }
    if (pendingQueues.length === newSlots && runningByWorker.length === newSlots) {
      return;
    }
    const oldPending = pendingQueues;
    const oldRunning = runningByWorker;
    pendingQueues = [];
    runningByWorker = [];
    for (let i = 0; i < newSlots; i += 1) {
      pendingQueues.push(oldPending[i] ?? []);
      runningByWorker.push(oldRunning[i]);
    }
    if (oldPending.length > newSlots) {
      const sink = pendingQueues[newSlots - 1];
      if (sink) {
        for (let j = newSlots; j < oldPending.length; j += 1) {
          const overflow = oldPending[j];
          if (!overflow) {
            continue;
          }
          for (let k = 0; k < overflow.length; k += 1) {
            insertByPriority(sink, overflow[k]!);
          }
        }
      }
    }
  }

  /**
   * 计算所有槽位等待队列长度的算术平均（用于过载判定）。
   */
  function averagePendingQueueLength(): number {
    if (slots <= 0) {
      return 0;
    }
    let sum = 0;
    for (let i = 0; i < slots; i += 1) {
      sum += pendingQueues[i]?.length ?? 0;
    }
    return sum / slots;
  }

  /**
   * 选取负载最轻的槽位索引（等待数 + 是否运行中计 1）。
   *
   * @returns 槽位索引 `[0, slots)`
   */
  function pickLeastLoadedWorkerIndex(): number {
    let best = 0;
    let bestLoad = Number.POSITIVE_INFINITY;
    for (let i = 0; i < slots; i += 1) {
      const q = pendingQueues[i]?.length ?? 0;
      const run = runningByWorker[i] ? 1 : 0;
      const load = q + run;
      if (load < bestLoad) {
        bestLoad = load;
        best = i;
      }
    }
    return best;
  }

  /**
   * 为即将入队的任务选择槽位：亲和优先，过载时退避到最轻载槽位（O4）。
   *
   * @param taskType - 任务类型键（与 `WorkerTaskType` 字符串一致）
   * @returns 槽位索引
   */
  function pickWorkerIndexForTask(taskType: string): number {
    if (!enableTaskAffinity || slots <= 0) {
      return pickLeastLoadedWorkerIndex();
    }
    const preferred = _workerAffinityMap.get(taskType);
    if (
      preferred === undefined ||
      !Number.isFinite(preferred) ||
      preferred < 0 ||
      preferred >= slots
    ) {
      return pickLeastLoadedWorkerIndex();
    }
    const prefQueueLen = pendingQueues[preferred]?.length ?? 0;
    const avg = averagePendingQueueLength();
    const overloadThreshold = AFFINITY_OVERLOAD_QUEUE_FACTOR * avg;
    // 平均为 0 时仅当偏好槽位已有积压才视为过载，避免除零与误伤
    const isOverloaded =
      avg > 0 ? prefQueueLen > overloadThreshold : prefQueueLen > 0 && slots > 1;
    // 分片只决定等待位置。空槽可跨分片接手，故在实际出队时统计亲和命中率。
    return isOverloaded ? pickLeastLoadedWorkerIndex() : preferred;
  }

  /**
   * 任务成功完成后更新连续同槽计数，达到阈值则锁定亲和。
   *
   * @param node - 已完成节点
   */
  function updateAffinityAfterSuccess(node: InternalTaskNode): void {
    if (!enableTaskAffinity) {
      return;
    }
    const w = node.assignedWorkerIndex;
    if (w === undefined || !Number.isFinite(w) || w < 0 || w >= slots) {
      return;
    }
    const typeKey = node.type;
    const prev = affinityStreakByType.get(typeKey);
    if (prev && prev.worker === w) {
      const nextStreak = prev.streak + 1;
      affinityStreakByType.set(typeKey, { worker: w, streak: nextStreak });
      if (nextStreak >= AFFINITY_LOCK_STREAK) {
        _workerAffinityMap.set(typeKey, w);
      }
    } else {
      affinityStreakByType.set(typeKey, { worker: w, streak: 1 });
    }
  }

  /**
   * 从所有有序分片的队首选出下一项，跨槽比较优先级和全局 FIFO 序号。
   * @returns 最高优先级任务所在分片，全部为空时返回 -1。
   * @example const owner = nextPendingQueue()
   */
  function nextPendingQueue(): number {
    let best = -1;
    for (let i = 0; i < slots; i++) {
      const head = pendingQueues[i][0];
      if (head && (best < 0 || shouldDequeueBefore(head, pendingQueues[best][0]))) best = i;
    }
    return best;
  }

  /**
   * 调度下一批任务。偏好线程忙时允许其他空闲线程窃取任务。
   * @returns 无返回值。
   * @example schedule()
   */
  function schedule(): void {
    while (!terminated && runningCount < slots && pendingById.size > 0) {
      // 最多比较 32 个队首，不扫描任务内容。先查空闲槽，避免无槽可用时移除请求。
      const idle = runningByWorker.indexOf(undefined);
      const owner = nextPendingQueue();
      if (idle < 0 || owner < 0) return;
      const node = pendingQueues[owner].shift()!;

      // 排队期间偏好槽可能变化。命中统计以实际执行槽为准，取消排队不计入。
      const preferred = _workerAffinityMap.get(node.type);
      const target = preferred ?? owner;
      const w = runningByWorker[target] ? idle : target;
      if (preferred !== undefined) {
        if (w === preferred) affinityHitCount++;
        else affinityMissCount++;
      }
      pendingById.delete(node.id);
      runningCount += 1;
      runningByWorker[w] = node;
      node.assignedWorkerIndex = w;
      runningById.set(node.id, node);
      node.started = true;
      startRun(node, w);
    }
  }

  /**
   * 解除线程事件与任务的绑定。发生崩溃或中途取消时必须终止正在运行的计算。
   * @param index - 本池内的线程序号
   * @param discard - 是否淘汰线程
   * @example detach(0, true)
   */
  function detach(index: number, discard: boolean): void {
    const worker = workers[index];
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    if (discard) {
      workers[index] = undefined;
      worker.terminate();
    }
  }

  /**
   * 只接受仍占有该槽的任务回复，取消、超时或崩溃后的迟到结果一律失效。
   * @param node - 出队的任务
   * @param index - 分配到的线程序号
   * @example startRun(node, 0)
   */
  function startRun(node: InternalTaskNode, index: number): void {
    const startedAt = performance.now();
    const signal = node.internalAbort.signal;
    const live = (): boolean => runningByWorker[index] === node;
    const release = (discard: boolean): void => {
      detach(index, discard);
      clearTimeoutIfAny(node);
      signal.removeEventListener('abort', cancel);
      runningById.delete(node.id);
      runningByWorker[index] = undefined;
      runningCount--;
    };
    const fail = (cause: Error, discard = true): void => {
      if (!live()) return;
      release(discard);
      failedTasks++;
      node.reject(cause);
      schedule();
    };
    const cancel = (): void => fail(new DOMException('The task was aborted.', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted || node.userAbort?.aborted) { cancel(); return; }

    // 在所有重试中共用原始超时截止点，避免崩溃时无限延长请求。
    const context = { taskId: node.id, taskType: node.type };
    if (config && config.taskTimeout > 0) {
      node.timeoutId = setTimeout(() => fail(new GeoForgeError(
        GeoForgeErrorCode.WORKER_TIMEOUT, 'Worker task timed out.', context)), config.taskTimeout);
    }
    const complete = (message: WorkerOutboundMessage): void => {
      if (!live()) return;
      if (!message || message.id !== node.id || typeof message.ok !== 'boolean') {
        fail(new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Invalid worker response.', context));
        return;
      }
      if (!message.ok) {
        const code = Object.values(GeoForgeErrorCode).find(value => value === message.code);
        fail(new GeoForgeError(code ?? GeoForgeErrorCode.TILE_DECODE_FAILED, message.error, context), false);
        return;
      }
      release(false);
      const durationMs = performance.now() - startedAt;
      completedTasks++;
      totalDurationMs += durationMs;
      updateAffinityAfterSuccess(node);
      node.resolve({ taskId: node.id, output: message.result, transferables: message.transferables, durationMs });
      schedule();
    };

    const request = { id: node.id, type: node.type, payload: node.input };
    // 非浏览器测试宿主共享相同的算法入口，浏览器必须使用模块线程。
    if (typeof Worker === 'undefined' && typeof document === 'undefined') {
      queueMicrotask(() => {
        if (!live()) return;
        try { complete(handleWorkerMessage(request)); }
        catch (cause) { fail(new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Cannot execute worker request.',
          context, cause instanceof Error ? cause : undefined)); }
      });
      return;
    }

    let restarts = 0;
    const dispatch = (): void => {
      if (!live()) return;
      try {
        const worker = workers[index] ??= new Worker(new URL('./worker-thread.ts', import.meta.url), { type: 'module' });
        const crashed = (event: Event): void => {
          if (!live() || workers[index] !== worker) return;
          event.preventDefault();
          detach(index, true);
          if (restarts++ < maxRestarts) { dispatch(); return; }
          fail(new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Worker restart failed.', context));
        };
        worker.onerror = crashed;
        worker.onmessageerror = crashed;
        worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>): void => {
          if (workers[index] === worker) complete(event.data);
        };
        // 转移会使缓冲区失效。首发转移副本，保留入队快照供最后一次重试直接移交。
        // 普通对象由 postMessage 自行克隆，每次都读取相同快照。
        if (node.transferables?.length && restarts < maxRestarts) {
          const outgoing = structuredClone({ request, transferables: node.transferables });
          worker.postMessage(outgoing.request, outgoing.transferables);
        } else {
          worker.postMessage(request, node.transferables ?? []);
        }
      } catch (cause) {
        fail(new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Worker dispatch failed.', context,
          cause instanceof Error ? cause : undefined));
      }
    };
    dispatch();
  }

  /**
   * 清理节点上的超时定时器。
   *
   * @param node - 任务节点
   */
  function clearTimeoutIfAny(node: InternalTaskNode): void {
    if (node.abortListener) {
      node.userAbort?.removeEventListener('abort', node.abortListener);
      node.abortListener = undefined;
    }
    if (node.timeoutId !== undefined) {
      clearTimeout(node.timeoutId);
      node.timeoutId = undefined;
    }
  }

  /**
   * 拒绝队列中的节点（用于 cancel / terminate）。
   *
   * @param node - 节点
   * @param message - 错误信息
   */
  function rejectPending(node: InternalTaskNode, message: string): void {
    clearTimeoutIfAny(node);
    pendingById.delete(node.id);
    for (let w = 0; w < slots; w += 1) {
      const pq = pendingQueues[w];
      if (!pq) {
        continue;
      }
      const idx = pq.indexOf(node);
      if (idx >= 0) {
        pq.splice(idx, 1);
        break;
      }
    }
    failedTasks += 1;
    node.reject(new DOMException(message, 'AbortError'));
  }

  /**
   * 所有槽位等待队列长度之和。
   */
  function totalPendingCount(): number {
    let n = 0;
    for (let w = 0; w < slots; w += 1) {
      n += pendingQueues[w]?.length ?? 0;
    }
    return n;
  }

  /** 前向引用：submitBatch 需要调用同实例的 submit */
  let pool: WorkerPool;

  pool = {
    async initialize(initConfig: WorkerPoolConfig): Promise<void> {
      // 已终止则不允许再初始化，避免状态混乱
      if (terminated) {
        throw new Error('WorkerPool: cannot initialize after terminate().');
      }
      if (!initConfig || typeof initConfig !== 'object') {
        throw new TypeError('WorkerPool.initialize: config must be an object.');
      }
      if (!Number.isFinite(initConfig.maxQueueSize) || initConfig.maxQueueSize < 0) {
        throw new RangeError('WorkerPool.initialize: maxQueueSize must be a non-negative finite number.');
      }
      if (runningCount || pendingById.size) {
        throw new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Cannot resize an active worker pool.');
      }
      slots = resolveWorkerCount(initConfig.workerCount);
      for (let i = slots; i < workers.length; i++) detach(i, true);
      _workerAffinityMap.clear();
      affinityStreakByType.clear();
      config = initConfig;
      enableTaskAffinity = initConfig.enableTaskAffinity !== false;
      ensureWorkerStructures(slots);
      initialized = true;
      // 允许微任务链继续，保持 API 为 Promise
      await Promise.resolve();
    },

    get isInitialized(): boolean {
      return initialized && !terminated;
    },

    get workerCount(): number {
      return slots;
    },

    submit<TInput, TOutput>(task: WorkerTask<TInput, TOutput>): Promise<WorkerTaskResult<TOutput>> {
      if (!initialized || terminated) {
        return Promise.reject(new Error('WorkerPool: submit before initialize or after terminate.'));
      }
      if (!task || typeof task.id !== 'string' || task.id.length === 0) {
        return Promise.reject(new TypeError('WorkerPool.submit: task.id must be a non-empty string.'));
      }
      if (!Number.isFinite(task.priority)) {
        return Promise.reject(new RangeError('WorkerPool.submit: task.priority must be finite.'));
      }
      if (pendingById.has(task.id) || runningById.has(task.id)) {
        return Promise.reject(new Error(`WorkerPool.submit: duplicate task id "${task.id}".`));
      }
      // 容量只限制等待者。空槽可直接接收任务，队满拒绝必须发生在移交输入之前。
      if (config && runningCount >= slots && pendingById.size >= config.maxQueueSize) {
        return Promise.reject(new GeoForgeError(
          GeoForgeErrorCode.WORKER_QUEUE_FULL, 'WorkerPool.submit: queue is full (maxQueueSize exceeded).',
          { taskId: task.id, taskType: task.type, maxQueueSize: config.maxQueueSize },
        ));
      }
      if (task.abortSignal?.aborted) {
        return Promise.reject(new DOMException('The task was aborted.', 'AbortError'));
      }

      return new Promise<WorkerTaskResult<TOutput>>((resolve, reject) => {
        // 必须先接管载荷再占用队列或线程。把输入和转移列表一起克隆，
        // 使嵌套视图与列表中的 ArrayBuffer 在新对象图中仍指向同一内存。
        let snapshot: Pick<InternalTaskNode, 'input' | 'transferables'>;
        try {
          const transferables = task.transferables;
          snapshot = structuredClone({ input: task.input, transferables }, { transfer: transferables });
        } catch (cause) {
          failedTasks++;
          reject(new GeoForgeError(GeoForgeErrorCode.WORKER_CRASH, 'Cannot clone worker request.',
            { taskId: task.id, taskType: task.type }, cause instanceof Error ? cause : undefined));
          return;
        }

        const internalAbort = new AbortController();
        const sequence = globalSequence++;
        const node: InternalTaskNode = {
          id: task.id,
          type: task.type,
          priority: task.priority,
          sequence,
          input: snapshot.input,
          transferables: snapshot.transferables,
          userAbort: task.abortSignal,
          internalAbort,
          resolve: resolve as (v: WorkerTaskResult<unknown>) => void,
          reject,
          started: false,
        };
        pendingById.set(task.id, node);
        const workerIndex = pickWorkerIndexForTask(task.type);
        const pq = pendingQueues[workerIndex];
        if (!pq) {
          pendingById.delete(task.id);
          reject(new Error('WorkerPool.submit: internal worker queue is uninitialized.'));
          return;
        }
        if (task.abortSignal) {
          node.abortListener = () => { pool.cancel(node.id); };
          task.abortSignal.addEventListener('abort', node.abortListener, { once: true });
        }
        insertByPriority(pq, node);
        schedule();
      });
    },

    submitBatch<TInput, TOutput>(
      tasks: WorkerTask<TInput, TOutput>[]
    ): Promise<WorkerTaskResult<TOutput>[]> {
      // 批量语义：并行 submit；任一失败则整批 reject（Promise.all 行为）
      if (!Array.isArray(tasks)) {
        return Promise.reject(
          new TypeError('WorkerPool.submitBatch: tasks must be an array.')
        );
      }
      if (tasks.length === 0) {
        return Promise.resolve([]);
      }
      return Promise.all(tasks.map((t) => pool.submit(t)));
    },

    cancel(taskId: string): boolean {
      if (typeof taskId !== 'string' || taskId.length === 0) {
        return false;
      }
      const pending = pendingById.get(taskId);
      if (pending) {
        rejectPending(pending, 'Worker task cancelled.');
        schedule();
        return true;
      }
      const running = runningById.get(taskId);
      if (running) {
        running.internalAbort.abort();
        return true;
      }
      return false;
    },

    cancelByType(type: WorkerTaskType): number {
      let count = 0;
      for (let w = 0; w < slots; w += 1) {
        const pq = pendingQueues[w];
        if (!pq || pq.length === 0) {
          continue;
        }
        const snapshot = pq.slice();
        for (let i = 0; i < snapshot.length; i += 1) {
          const node = snapshot[i];
          if (node && node.type === type) {
            if (pendingById.has(node.id)) {
              rejectPending(node, 'Worker task cancelled by type.');
              count += 1;
            }
          }
        }
      }
      if (count > 0) {
        schedule();
      }
      // 运行中：abort 所有匹配类型（尽力）
      const runningSnapshot = Array.from(runningById.values());
      for (let j = 0; j < runningSnapshot.length; j += 1) {
        const r = runningSnapshot[j];
        if (r.type === type) {
          r.internalAbort.abort();
          count += 1;
        }
      }
      return count;
    },

    reprioritize(taskId: string, newPriority: number): boolean {
      if (!Number.isFinite(newPriority)) {
        return false;
      }
      const node = pendingById.get(taskId);
      if (!node) {
        return false;
      }
      for (let w = 0; w < slots; w += 1) {
        const pq = pendingQueues[w];
        if (!pq) {
          continue;
        }
        const idx = pq.indexOf(node);
        if (idx >= 0) {
          pq.splice(idx, 1);
          node.priority = newPriority;
          insertByPriority(pq, node);
          return true;
        }
      }
      return false;
    },

    get stats() {
      const activeWorkers = runningCount;
      const idleWorkers = Math.max(0, slots - activeWorkers);
      const averageTaskTimeMs = completedTasks > 0 ? totalDurationMs / completedTasks : 0;
      return {
        activeWorkers,
        idleWorkers,
        queuedTasks: totalPendingCount(),
        runningTasks: runningCount,
        completedTasks,
        failedTasks,
        averageTaskTimeMs,
        affinityHitCount,
        affinityMissCount,
      };
    },

    terminate(): void {
      if (terminated) {
        return;
      }
      terminated = true;
      initialized = false;

      // 清空各槽位等待队列（已 shift 出队，不可再走 `rejectPending` 的按队列查找逻辑）
      for (let w = 0; w < pendingQueues.length; w += 1) {
        const pq = pendingQueues[w];
        if (!pq) {
          continue;
        }
        while (pq.length > 0) {
          const node = pq.shift();
          if (node) {
            clearTimeoutIfAny(node);
            pendingById.delete(node.id);
            failedTasks += 1;
            node.reject(new DOMException('WorkerPool terminated.', 'AbortError'));
          }
        }
      }
      pendingById.clear();
      _workerAffinityMap.clear();
      affinityStreakByType.clear();

      // 取消运行中任务
      const running = Array.from(runningById.values());
      for (let i = 0; i < running.length; i += 1) {
        running[i].internalAbort.abort();
      }
      for (let i = 0; i < workers.length; i++) detach(i, true);
      workers.length = 0;
      runningById.clear();
      runningCount = 0;
    },
  };

  return pool;
}
