# GIS-Forge API 参考 — L0 核心内核、空间分析与平台兼容

> 全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、空间索引、9 类空间分析与移动端适配。

> 本文档由 `npm run docs:api`（`scripts/generate-api-docs.ts`）直接基于 TypeScript 源码 AST 自动生成，禁止手动篡改。

## 包索引

| 包名 | 架构层 | 公共符号数 | 职责说明 |
| --- | --- | ---: | --- |
| [`@gis-forge/core`](#gis-forgecore) | `L0` | 186 | 全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、R-Tree、Split-Double 与事件总线 |
| [`@gis-forge/analysis`](#gis-forgeanalysis) | `L0` | 14 | 9 大纯浏览器端空间分析模块（缓冲、布尔、插值、分类、网格、栅格、变换、聚合、拓扑） |
| [`@gis-forge/compat-mobile`](#gis-forgecompat-mobile) | `L0` | 6 | 移动端 WebGPU 能力探测、触控适配与自动画质降级策略 |
| [`@gis-forge/compat-hidpi`](#gis-forgecompat-hidpi) | `L0` | 4 | 高 DPI / Retina 屏幕像素比检测与画布缩放适配 |

---

## `@gis-forge/core`

- **架构层**: `L0`（分组 `L0`）
- **入口文件**: [`src/packages/core/src/index.ts`](../../src/packages/core/src/index.ts)
- **职责**: 全局共享类型、零分配向量矩阵数学、WGS84/Mercator、算法、R-Tree、Split-Double 与事件总线

### `EventEmitter` `class`

类型安全的事件发射器。
泛型参数 T 是一个事件映射类型，键为事件名称，值为事件数据类型。
编译时确保事件名和回调参数类型匹配，拼写错误在编译期即可捕获。

内部使用 Map<string, Set<Function>> 存储处理器，
Set 保证同一处理器不会被重复注册，且移除操作 O(1)。

```ts
class EventEmitter<T extends Record<string, unknown>>
```

源码定位: [`src/packages/core/src/infra/event.ts#L42`](../../src/packages/core/src/infra/event.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `on` | `method` | `on<K extends string & keyof T>(event: K, handler: EventHandler<T[K]>): this` | 注册事件处理器。 同一个函数引用对同一事件只会注册一次（Set 语义）。 |
| `off` | `method` | `off<K extends string & keyof T>(event: K, handler?: EventHandler<T[K]>): this` | 移除事件处理器。 如果未指定 handler，移除该事件的所有处理器。 |
| `once` | `method` | `once<K extends string & keyof T>(event: K, handler: EventHandler<T[K]>): this` | 注册一次性事件处理器。 处理器在第一次触发后自动移除，不会再次触发。 |
| `emit` | `method` | `emit<K extends string & keyof T>(event: K, data: T[K]): this` | 触发事件，按注册顺序调用所有处理器。 处理器执行过程中的异常会被捕获并通过 console.error 输出， 不会阻止后续处理器的执行。 |
| `hasListeners` | `method` | `hasListeners<K extends string & keyof T>(event: K): boolean` | 检查指定事件是否有注册的处理器。 |
| `listenerCount` | `method` | `listenerCount<K extends string & keyof T>(event: K): number` | 获取指定事件的处理器数量。 |
| `removeAllListeners` | `method` | `removeAllListeners(): void` | 移除所有事件的所有处理器。 用于销毁时清理资源。 |

**示例**:

```ts
// 定义事件映射类型
interface MyEvents {
  click: { x: number; y: number };
  resize: { width: number; height: number };
  close: void;
}

const emitter = new EventEmitter<MyEvents>();

emitter.on('click', (data) => {
  console.log(data.x, data.y); // data 自动推导为 { x: number; y: number }
});

emitter.emit('click', { x: 100, y: 200 });
```

### `GeoForgeError` `class`

GIS-Forge 结构化错误。
在标准 Error 上附加 `code` 与可选 `context`，便于上层按类型恢复或降级。

```ts
class GeoForgeError extends Error
```

源码定位: [`src/packages/core/src/infra/errors.ts#L104`](../../src/packages/core/src/infra/errors.ts#L104)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: GeoForgeErrorCodeType` | 稳定错误码（见 {@link GeoForgeErrorCode}）。 |
| `context` | `property` | `readonly context: Record<string, any>` | 附加上下文（图层 ID、瓦片坐标、资源名等），不得包含敏感凭据。 |
| `cause` | `property` | `readonly cause?: Error` | 可选的底层原因（如 DOMException、网络错误）。 |
| `constructor` | `constructor` | `constructor(code: GeoForgeErrorCodeType, message: string, context?: Record<string, any>, cause?: Error)` |  |

### `Logger` `class`

日志记录器类。
每个实例带有固定前缀，输出格式为 `[前缀] 消息`。
支持 debug/info/warn/error 四个级别，受全局日志级别控制。
可通过 performance.mark 集成性能标记。

```ts
class Logger
```

源码定位: [`src/packages/core/src/infra/logger.ts#L84`](../../src/packages/core/src/infra/logger.ts#L84)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(prefix: string)` | 构造日志记录器。 |
| `debug` | `method` | `debug(message: string, ...args: unknown[]): void` | 输出调试级别日志。 用于开发时的详细状态跟踪，生产环境应禁用。 |
| `info` | `method` | `info(message: string, ...args: unknown[]): void` | 输出信息级别日志。 用于记录重要的运行状态变更（初始化完成、配置加载等）。 |
| `warn` | `method` | `warn(message: string, ...args: unknown[]): void` | 输出警告级别日志。 用于记录非致命问题（性能降级、兼容性回退、配置覆盖等）。 |
| `error` | `method` | `error(message: string, ...args: unknown[]): void` | 输出错误级别日志。 用于记录操作失败、异常捕获等严重问题。 |
| `mark` | `method` | `mark(label: string): void` | 创建 performance.mark 标记点。 用于性能分析——在 DevTools Performance 面板中显示自定义标记。 如果 `performance` API 不可用（如 Worker 中），静默忽略。 |
| `measure` | `method` | `measure(label: string, startMark: string, endMark: string): void` | 测量两个标记之间的耗时。 结果以 debug 级别输出。 |

**示例**:

```ts
const log = new Logger('TileScheduler');
log.info('Loading tile', { x: 3, y: 5, z: 14 });
// 输出: [TileScheduler] Loading tile {x: 3, y: 5, z: 14}
```

### `batchGeodeticToECEF` `function`

批量将大地坐标数组（经纬度+高程）转换为 ECEF 笛卡尔坐标。
性能关键路径：瓦片解码时需要一次性转换大量坐标。

输入输出均为紧凑排列的 Float64Array（stride = 3），
避免中间对象分配，对 V8 GC 友好。

```ts
function batchGeodeticToECEF(lonLatAlt: Float64Array, outECEF: Float64Array): void
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L476`](../../src/packages/core/src/geo/ellipsoid.ts#L476)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lonLatAlt` | `Float64Array` | 必填 | 输入坐标数组，紧凑排列 [lon1, lat1, alt1, lon2, lat2, alt2, ...]（弧度+米） |
| `outECEF` | `Float64Array` | 必填 | 输出 ECEF 数组，紧凑排列 [x1, y1, z1, x2, y2, z2, ...]（米） |

**返回值**: `void` — void — 结果直接写入 outECEF

**示例**:

```ts
const input = new Float64Array([0, 0, 0, Math.PI/2, 0, 0]);
const output = new Float64Array(6);
batchGeodeticToECEF(input, output);
// output ≈ [6378137, 0, 0, 0, 6378137, 0]
```

### `bboxOverlap` `function`

检测两个 2D 轴对齐包围盒（BBox2D）是否重叠。
使用分离轴定理的简化版本：如果在任何轴上两个盒子没有重叠，则不相交。

BBox2D 使用 { west, south, east, north } 格式（与 GIS-Forge 类型定义一致）。

```ts
function bboxOverlap(a: BBox2D, b: BBox2D): boolean
```

源码定位: [`src/packages/core/src/algorithm/intersect.ts#L256`](../../src/packages/core/src/algorithm/intersect.ts#L256)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `a` | `BBox2D` | 必填 | 第一个包围盒 { west, south, east, north } |
| `b` | `BBox2D` | 必填 | 第二个包围盒 { west, south, east, north } |

**返回值**: `boolean` — 两个包围盒是否重叠（含边界相切）

**示例**:

```ts
const a = { west: 0, south: 0, east: 4, north: 4 };
const b = { west: 2, south: 2, east: 6, north: 6 };
bboxOverlap(a, b); // → true（部分重叠）
```

```ts
const a = { west: 0, south: 0, east: 1, north: 1 };
const b = { west: 2, south: 2, east: 3, north: 3 };
bboxOverlap(a, b); // → false（完全分离）
```

### `clampLatitude` `function`

将纬度钳制（clamp）到 Web Mercator 有效范围 [-MAX_LATITUDE, +MAX_LATITUDE]。
超出此范围的纬度会导致 Mercator Y 值趋向 ±∞。

```ts
function clampLatitude(lat: number): number
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L103`](../../src/packages/core/src/geo/mercator.ts#L103)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lat` | `number` | 必填 | 输入纬度（度） |

**返回值**: `number` — 钳制后的纬度（度），保证在 [-85.0511, +85.0511] 范围内

**示例**:

```ts
clampLatitude(90);   // → 85.051128779806604
clampLatitude(-90);  // → -85.051128779806604
clampLatitude(40);   // → 40（不变）
```

### `computeRTCCenter` `function`

计算一组 3D 位置的质心作为 RTC 中心。
质心是所有顶点坐标分量的算术平均值。
使用质心作为 RTC 中心可以最大化所有顶点偏移量的精度——
偏移量的绝对值最小化，Float32 的有效位数利用最充分。

```ts
function computeRTCCenter(positions: Float64Array): Float64Array
```

源码定位: [`src/packages/core/src/precision/rtc.ts#L29`](../../src/packages/core/src/precision/rtc.ts#L29)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `positions` | `Float64Array` | 必填 | 平铺的 3D 坐标数组 [x1,y1,z1, x2,y2,z2, ...]，   长度必须是 3 的倍数 |

**返回值**: `Float64Array` — 质心坐标 Float64Array [cx, cy, cz]，作为 RTC 中心传给 GPU uniform

**示例**:

```ts
const positions = new Float64Array([
  -2187110.0, 4524060.0, 4069060.0,  // ECEF 坐标 1
  -2187120.0, 4524070.0, 4069050.0,  // ECEF 坐标 2
]);
const center = computeRTCCenter(positions);
// center ≈ [-2187115.0, 4524065.0, 4069055.0]（两个点的中点）
```

### `createDefaultConfig` `function`

创建具有合理默认值的引擎配置。
默认值针对中端桌面设备优化。
移动端建议降低 devicePixelRatio、gpuMemoryBudget，增大 maxWorkers。

```ts
function createDefaultConfig(): EngineConfig
```

源码定位: [`src/packages/core/src/infra/config.ts#L168`](../../src/packages/core/src/infra/config.ts#L168)

**返回值**: `EngineConfig` — 完整的默认配置对象

**示例**:

```ts
const config = createDefaultConfig();
// config.maxWorkers === 4
// config.tileSize === 512
// config.logLevel === 'warn'
```

### `createGlobeCelestialState` `function` `@experimental`

Allocate one reusable celestial state and initialize it to the requested instant.

```ts
function createGlobeCelestialState(simulationTimeMs: number, observerECEF?: ArrayLike<number>): GlobeCelestialState
```

源码定位: [`src/packages/core/src/geo/celestial.ts#L146`](../../src/packages/core/src/geo/celestial.ts#L146)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `simulationTimeMs` | `number` | 必填 | Initial UTC Unix milliseconds; no implicit wall clock. |
| `observerECEF` | `ArrayLike<number>` | 可选 | Initial observer ECEF metres, default Earth centre. |

**返回值**: `GlobeCelestialState` — Fully evaluated state; reuse with updateGlobeCelestialState each frame.

**示例**:

```ts
const celestial = createGlobeCelestialState(Date.UTC(2026, 5, 21, 4));
```

### `createInternalBus` `function`

创建内部事件总线实例。

```ts
function createInternalBus(): InternalBus
```

源码定位: [`src/packages/core/src/infra/internal-bus.ts#L230`](../../src/packages/core/src/infra/internal-bus.ts#L230)

**返回值**: `InternalBus` — 满足 InternalBus 的实例

**示例**:

```ts
const bus = createInternalBus();
bus.on('frame:begin', ({ frameIndex }) => {
  if (frameIndex < 0) return;
});
```

### `createLogger` `function`

创建一个带前缀的日志记录器实例。
工厂函数，与 `new Logger(prefix)` 等价，但更符合函数式风格。

```ts
function createLogger(prefix: string): Logger
```

源码定位: [`src/packages/core/src/infra/logger.ts#L248`](../../src/packages/core/src/infra/logger.ts#L248)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `prefix` | `string` | 必填 | 日志前缀（建议使用模块/类名） |

**返回值**: `Logger` — 新的 Logger 实例

**示例**:

```ts
const log = createLogger('DeviceManager');
log.info('WebGPU device acquired');
```

### `createObjectPool` `function`

创建对象池。

```ts
function createObjectPool<T>(factory: () => T, reset: (obj: T) => void, initialSize?: number): ObjectPool<T>
```

源码定位: [`src/packages/core/src/infra/object-pool.ts#L88`](../../src/packages/core/src/infra/object-pool.ts#L88)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `factory` | `() => T` | 必填 | 无参工厂，在池为空时创建新实例 |
| `reset` | `(obj: T) => void` | 必填 | 归还前将对象重置到可复用状态（须幂等） |
| `initialSize` | `number` | 可选 | 可选初始预分配数量（>=0） |

**返回值**: `ObjectPool<T>`

**示例**:

```ts
const pool = createObjectPool(
  () => ({ x: 0, y: 0 }),
  (o) => { o.x = 0; o.y = 0; },
  8,
);
```

### `createRTree` `function`

创建一个新的 R-Tree 空间索引。
R-Tree 是一种用于空间数据的平衡树结构，支持高效的矩形范围查询。

```ts
function createRTree<T = unknown>(maxEntries: number = DEFAULT_MAX_ENTRIES): RTree<T>
```

源码定位: [`src/packages/core/src/index/rtree.ts#L150`](../../src/packages/core/src/index/rtree.ts#L150)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `maxEntries` | `number` | 可选 | 每个节点的最大子节点数（默认 16）。   较大值减少树高但增加节点搜索时间，16 是 cache-line 友好的折中值。 |

**返回值**: `RTree<T>` — 新的 R-Tree 实例

**示例**:

```ts
const tree = createRTree<string>(16);
tree.insert({ minX: 0, minY: 0, maxX: 1, maxY: 1, data: "a" });
const results = tree.search({ minX: 0, minY: 0, maxX: 2, maxY: 2 });
```

### `createSpatialHash` `function`

创建一个空间哈希网格。
空间哈希将无限 2D 平面分割为边长为 cellSize 的正方形单元格，
使用哈希表存储每个单元格内的元素。

性能特点：
- 插入 O(k)，k = 项覆盖的单元格数
- 查询 O(k)，k = 查询矩形覆盖的单元格数 + 命中元素数
- 内存与已使用单元格数成正比（未使用的单元格不占内存）

```ts
function createSpatialHash<T>(cellSize: number): SpatialHash<T>
```

源码定位: [`src/packages/core/src/index/spatial-hash.ts#L101`](../../src/packages/core/src/index/spatial-hash.ts#L101)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `cellSize` | `number` | 必填 | 单元格边长，应约等于数据项的平均大小。   太小导致大项覆盖太多单元格，太大导致查询不精确。 |

**返回值**: `SpatialHash<T>` — 新的空间哈希实例

**示例**:

```ts
const hash = createSpatialHash<string>(100);
hash.insert(50, 50, 150, 150, "building");
const results = hash.query(0, 0, 200, 200); // → ["building"]
```

### `deviation` `function`

计算三角剖分结果与原始多边形面积之间的偏差。
返回值为归一化偏差：|多边形面积 - 三角形面积之和| / 多边形面积。
理想三角剖分返回 0，值越大说明剖分质量越差。

```ts
function deviation(data: ArrayLike<number>, holeIndices: number[] | undefined, dim: number, triangles: number[]): number
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L819`](../../src/packages/core/src/algorithm/earcut.ts#L819)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `ArrayLike<number>` | 必填 | 平铺的顶点坐标数组（与 earcut 输入相同） |
| `holeIndices` | `number[] \| undefined` | 必填 | 孔洞起始顶点索引数组 |
| `dim` | `number` | 必填 | 每个顶点的维度 |
| `triangles` | `number[]` | 必填 | earcut 返回的三角形索引数组 |

**返回值**: `number` — 归一化面积偏差（0 = 完美，>0 = 有误差）

**示例**:

```ts
const data = [0,0, 4,0, 4,4, 0,4];
const tri = earcut(data);
const dev = deviation(data, undefined, 2, tri); // 应接近 0
```

### `douglasPeucker` `function`

Douglas-Peucker 线简化算法。
递归地找到离线段最远的点，如果距离超过容差则保留该点并递归处理两侧。
时间复杂度 O(n log n) 平均，O(n²) 最坏。
适合保持线的整体形状特征。

```ts
function douglasPeucker(points: number[][], tolerance: number): number[][]
```

源码定位: [`src/packages/core/src/algorithm/simplify.ts#L26`](../../src/packages/core/src/algorithm/simplify.ts#L26)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `points` | `number[][]` | 必填 | 输入点序列 [[x1,y1], [x2,y2], ...] |
| `tolerance` | `number` | 必填 | 简化容差（与点到线段的垂直距离比较），   单位与坐标系一致。值越大简化越激进。 |

**返回值**: `number[][]` — 简化后的点序列（首尾点始终保留）

**示例**:

```ts
const line = [[0,0], [1,0.1], [2,0], [3,0.2], [4,0]];
const simplified = douglasPeucker(line, 0.5);
// → [[0,0], [4,0]]（中间点偏差均小于 0.5，被移除）
```

### `earcut` `function`

将平铺坐标数组表示的多边形（可含孔洞）三角剖分为三角形索引数组。
使用 ear-clipping 算法：迭代寻找并切除"耳朵"三角形，
对大多边形使用 z-order 曲线空间哈希加速点在三角形内的检测。

```ts
function earcut(data: ArrayLike<number>, holeIndices?: number[], dim: number = 2): number[]
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L149`](../../src/packages/core/src/algorithm/earcut.ts#L149)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `ArrayLike<number>` | 必填 | 平铺的顶点坐标数组 [x1,y1, x2,y2, ...] 或 [x1,y1,z1, x2,y2,z2, ...] |
| `holeIndices` | `number[]` | 可选 | 孔洞起始顶点索引数组 [h1Start, h2Start, ...]，   每个值是 data 中孔洞第一个顶点的序号（非坐标索引） |
| `dim` | `number` | 可选 | 每个顶点的维度（默认 2），3D 坐标时取前两维做 2D 投影剖分 |

**返回值**: `number[]` — 三角形顶点索引数组 [i1,i2,i3, i4,i5,i6, ...]，
每三个连续索引构成一个三角形。索引为顶点序号（data 索引 / dim）。

**示例**:

```ts
// 简单三角形
const tri = earcut([0,0, 1,0, 0,1]); // → [0, 1, 2] 或等效排列
```

```ts
// 带孔洞的正方形
const sq = earcut([0,0, 4,0, 4,4, 0,4,  1,1, 3,1, 3,3, 1,3], [4]);
```

### `earcutChunked` `function`

对超大**无孔洞**多边形自动分四象限裁剪后分别三角剖分并合并索引。
若顶点数不超过 {@link CHUNK_THRESHOLD}、存在孔洞、或 `dim`<2，则行为与 {@link earcut} 一致。

```ts
function earcutChunked(data: ArrayLike<number>, holeIndices?: number[], dim: number = 2): number[]
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L584`](../../src/packages/core/src/algorithm/earcut.ts#L584)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `ArrayLike<number>` | 必填 | 平铺坐标 |
| `holeIndices` | `number[]` | 可选 | 孔洞起始顶点序号；存在孔洞时直接调用 `earcut`（保证拓扑正确） |
| `dim` | `number` | 可选 | 顶点维度，默认 2 |

**返回值**: `number[]` — 三角形索引；直通路径下为输入顶点序号。分块路径下序号指向 earcutChunkedStats.mergedVertices

**示例**:

```ts
const tri = earcutChunked(flat, undefined, 2);
const verts = earcutChunkedStats.mergedVertices ?? flat;
```

### `ecefToGeodetic` `function`

将 ECEF 地心地固笛卡尔坐标转换回大地坐标（经度、纬度、高程）。
使用 Bowring 迭代法（1985），5 次迭代可达 <1mm 精度。

算法概述：
  1. 经度由 atan2(Y, X) 直接求得（无需迭代）
  2. 纬度由 Bowring 公式迭代求解：给定初始近似值，
     每次利用当前纬度计算新的卯酉圈半径 N，再反算纬度
  3. 高程从纬度和水平距离推算

```ts
function ecefToGeodetic(out: Vec3d, x: number, y: number, z: number): Vec3d
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L153`](../../src/packages/core/src/geo/ellipsoid.ts#L153)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec3d` | 必填 | 预分配的 Float64Array(3) 输出，存储 [lonRad, latRad, alt] |
| `x` | `number` | 必填 | ECEF X 坐标（米） |
| `y` | `number` | 必填 | ECEF Y 坐标（米） |
| `z` | `number` | 必填 | ECEF Z 坐标（米） |

**返回值**: `Vec3d` — out 引用，便于链式调用

**示例**:

```ts
const geo = new Float64Array(3);
ecefToGeodetic(geo, 6378137, 0, 0);
// geo ≈ [0, 0, 0]  （赤道与本初子午线交点，高程 0）
```

```ts
const geo2 = new Float64Array(3);
ecefToGeodetic(geo2, 0, 0, 6356752.314245179);
// geo2 ≈ [0, π/2, 0]  （北极点）
```

### `eciToECEFRotation` `function` `@experimental`

Write GCRS/J2000 → Earth-fixed rotation for stars and both orbit solutions.

```ts
function eciToECEFRotation(out: Float64Array, ut1Days: number, ttDays: number): Float64Array
```

源码定位: [`src/packages/core/src/geo/celestial-time.ts#L151`](../../src/packages/core/src/geo/celestial-time.ts#L151)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float64Array` | 必填 | Column-major Float64 matrix, length nine. |
| `ut1Days` | `number` | 必填 | Earth rotation time in days since J2000. |
| `ttDays` | `number` | 必填 | Dynamical time in days since J2000. |

**返回值**: `Float64Array` — out. Includes IAU 2006 bias/precession; omits nutation and polar motion.

**示例**:

```ts
eciToECEFRotation(new Float64Array(9), 0, 64.184 / 86400);
```

### `finalBearing` `function`

计算从起点到终点的终点方位角（Final Bearing）。

终点方位角是大圆弧在终点处的切线方向角，
从正北顺时针量度，范围 [0, 2π)。

实现方式：计算从终点到起点的初始方位角，然后加 π（反转 180°）。

```ts
function finalBearing(lon1: number, lat1: number, lon2: number, lat2: number): number
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L303`](../../src/packages/core/src/geo/geodesic.ts#L303)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `lon2` | `number` | 必填 | 终点经度（弧度） |
| `lat2` | `number` | 必填 | 终点纬度（弧度） |

**返回值**: `number` — 终点方位角（弧度），范围 [0, 2π)

**示例**:

```ts
// 赤道上向东的测地线，终点方位角仍为东（因为赤道是大圆）
finalBearing(0, 0, Math.PI / 2, 0);
// → π/2（正东）
```

### `flatten` `function`

将嵌套的 GeoJSON 风格坐标数组展平为 earcut 所需的平铺格式。
GeoJSON Polygon 的 coordinates 格式为 [[[x,y], [x,y], ...], [[hx,hy], ...]]，
第一个子数组为外环，后续为孔洞环。

```ts
function flatten(data: number[][][]): { vertices: number[]; holes: number[]; dimensions: number }
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L765`](../../src/packages/core/src/algorithm/earcut.ts#L765)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `number[][][]` | 必填 | 嵌套坐标数组 [外环, 孔洞1, 孔洞2, ...]，   每个环为 [[x,y], [x,y], ...] 或 [[x,y,z], ...] |

**返回值**: `{ vertices: number[]; holes: number[]; dimensions: number }` — 展平结果：
- vertices: 平铺坐标 [x1,y1, x2,y2, ...]
- holes: 孔洞起始顶点索引数组
- dimensions: 检测到的坐标维度

**示例**:

```ts
const polygon = [[[0,0],[4,0],[4,4],[0,4]], [[1,1],[3,1],[3,3],[1,3]]];
const { vertices, holes, dimensions } = flatten(polygon);
const triangles = earcut(vertices, holes, dimensions);
```

### `flattenChunk` `function`

从平铺外环中提取落在给定轴对齐盒内的子顶点序列（先按 XY 裁剪再恢复 `dim` 维）。
仅用于**无孔洞**外环；孔洞需完整 `earcut`，不在此函数处理。

```ts
function flattenChunk(data: ArrayLike<number>, dim: number, bbox: EarcutChunkBBox): { vertices: number[]; holes: number[] }
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L537`](../../src/packages/core/src/algorithm/earcut.ts#L537)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `data` | `ArrayLike<number>` | 必填 | 平铺坐标（单外环） |
| `dim` | `number` | 必填 | 顶点维度（≥2） |
| `bbox` | `EarcutChunkBBox` | 必填 | 目标包围盒 |

**返回值**: `{ vertices: number[]; holes: number[] }` — `vertices` 为裁剪后可送 `earcut` 的平铺数组；`holes` 恒为空

**示例**:

```ts
const { vertices } = flattenChunk(flat, 2, { minX: 0, minY: 0, maxX: 5, maxY: 5 });
```

### `formatErrorWithHint` `function`

将错误格式化为多行可读字符串（含码、消息、建议、文档与上下文）。

```ts
function formatErrorWithHint(error: GeoForgeError): string
```

源码定位: [`src/packages/core/src/infra/errors.ts#L374`](../../src/packages/core/src/infra/errors.ts#L374)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `error` | `GeoForgeError` | 必填 | GeoForgeError 实例；若运行时传入非该类型，将退化为通用字符串 |

**返回值**: `string` — 多行文本，适合日志与 DevTools 展示

**示例**:

```ts
try {
  throw new GeoForgeError(GeoForgeErrorCode.TILE_LOAD_FAILED, '404', { url: 'https://x' });
} catch (e) {
  console.log(formatErrorWithHint(e as GeoForgeError));
}
```

### `fromECEF` `function`

将 ECEF（Earth-Centered Earth-Fixed）坐标转换为相对于 RTC 中心的 Float32 坐标。
与 offsetPositions 功能相同，但语义更明确——
输入是 ECEF 笛卡尔坐标（通常由 ellipsoid.geodeticToECEF 生成），
输出是相对于 RTC 中心的 Float32 偏移量。

ECEF 坐标值可达数百万米量级（如 X ≈ -2,187,110），
直接用 Float32 会丢失有效精度（Float32 在该量级仅约 0.125m 精度），
减去 RTC 中心后偏移量通常在 ±数千米范围内，Float32 精度可达 ±0.001m。

```ts
function fromECEF(ecef: Float64Array, rtcCenter: Float64Array, out: Float32Array): Float32Array
```

源码定位: [`src/packages/core/src/precision/rtc.ts#L162`](../../src/packages/core/src/precision/rtc.ts#L162)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ecef` | `Float64Array` | 必填 | 输入 ECEF 坐标 Float64Array [x1,y1,z1, ...] |
| `rtcCenter` | `Float64Array` | 必填 | RTC 中心 ECEF 坐标 Float64Array [cx, cy, cz] |
| `out` | `Float32Array` | 必填 | 输出 Float32Array（必须预分配） |

**返回值**: `Float32Array` — out 引用

**示例**:

```ts
const ecef = new Float64Array([-2187110.0, 4524060.0, 4069060.0]);
const center = new Float64Array([-2187115.0, 4524065.0, 4069055.0]);
const out = new Float32Array(3);
fromECEF(ecef, center, out);
// out ≈ [5.0, -5.0, 5.0]
```

### `geodeticToECEF` `function`

将大地坐标（经度、纬度、高程）转换为 ECEF 地心地固笛卡尔坐标。

ECEF (Earth-Centered Earth-Fixed) 坐标系：
  X 轴指向 0°经度（本初子午线）与赤道交点
  Y 轴指向 90°E 经度与赤道交点
  Z 轴指向北极

公式来源：标准大地测量学（Torge & Müller, 2012）

```ts
function geodeticToECEF(out: Vec3d, lonRad: number, latRad: number, alt: number): Vec3d
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L99`](../../src/packages/core/src/geo/ellipsoid.ts#L99)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec3d` | 必填 | 预分配的 Float64Array(3) 输出，存储 [X, Y, Z]（米） |
| `lonRad` | `number` | 必填 | 经度（弧度），范围 [-π, π] |
| `latRad` | `number` | 必填 | 纬度（弧度），范围 [-π/2, π/2] |
| `alt` | `number` | 必填 | 椭球面上方高程（米），即海拔高度 |

**返回值**: `Vec3d` — out 引用，便于链式调用

**示例**:

```ts
const ecef = new Float64Array(3);
geodeticToECEF(ecef, 0, 0, 0);
// ecef ≈ [6378137, 0, 0]  （赤道与本初子午线交点）
```

```ts
const ecef2 = new Float64Array(3);
geodeticToECEF(ecef2, 0, Math.PI / 2, 0);
// ecef2 ≈ [0, 0, 6356752.31]  （北极点）
```

### `getCRS` `function`

查询已注册的 CRS 定义。

```ts
function getCRS(id: string): CRSDefinition | undefined
```

源码定位: [`src/packages/core/src/infra/coordinate.ts#L216`](../../src/packages/core/src/infra/coordinate.ts#L216)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 必填 | CRS 标识符（如 "EPSG:4326"） |

**返回值**: `CRSDefinition | undefined` — CRS 定义，或 undefined（未注册）

**示例**:

```ts
const wgs84 = getCRS('EPSG:4326');
if (wgs84) {
  console.log(wgs84.unit); // → 'degrees'
}
```

### `getLogLevel` `function`

获取当前全局日志级别。

```ts
function getLogLevel(): LogLevel
```

源码定位: [`src/packages/core/src/infra/logger.ts#L69`](../../src/packages/core/src/infra/logger.ts#L69)

**返回值**: `LogLevel` — 当前日志级别

### `greenwichMeanSidereal06` `function` `@experimental`

IAU 2000 Earth rotation plus IAU 2006 precession in right ascension.

```ts
function greenwichMeanSidereal06(ut1Days: number, ttDays: number): number
```

源码定位: [`src/packages/core/src/geo/celestial-time.ts#L108`](../../src/packages/core/src/geo/celestial-time.ts#L108)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ut1Days` | `number` | 必填 | UT1 days since J2000 (production uses UTC as a UT1 estimate). |
| `ttDays` | `number` | 必填 | TT days since J2000, keeping the two time scales separate. |

**返回值**: `number` — Greenwich mean sidereal angle in [0, 2π).

**示例**:

```ts
greenwichMeanSidereal06(0, 64.184 / 86400);
```

### `groundResolution` `function`

计算给定纬度和缩放级别下的地面分辨率（米/像素）。

Mercator 投影的特性：同一缩放级别下，靠近极点的像素代表更少的地面距离。
公式：resolution = C·cos(lat) / (tileSize·2^zoom)

```ts
function groundResolution(lat: number, zoom: number): number
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L313`](../../src/packages/core/src/geo/mercator.ts#L313)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lat` | `number` | 必填 | 纬度（度），范围 [-85.0511, 85.0511] |
| `zoom` | `number` | 必填 | 缩放级别 |

**返回值**: `number` — 地面分辨率，单位：米/像素

**示例**:

```ts
groundResolution(0, 0);   // ≈ 78271.52 米/像素（赤道，zoom=0）
groundResolution(0, 10);  // ≈ 76.44 米/像素（赤道，zoom=10）
groundResolution(60, 10); // ≈ 38.22 米/像素（60°N，zoom=10）
```

### `haversineDistance` `function`

使用 Haversine 公式计算两点间的球面大圆距离。
以 WGS84 长半轴 a 为球体半径（赤道近似），精度约 0.5%。
速度远快于 Vincenty，适用于短距离或精度要求不高的场景。

Haversine 公式利用半正矢函数（haversine = sin²(θ/2)）来避免浮点精度问题，
在短距离时比余弦球面公式更稳定。

```ts
function haversineDistance(lon1: number, lat1: number, lon2: number, lat2: number): number
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L432`](../../src/packages/core/src/geo/ellipsoid.ts#L432)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `lon2` | `number` | 必填 | 终点经度（弧度） |
| `lat2` | `number` | 必填 | 终点纬度（弧度） |

**返回值**: `number` — 球面大圆距离（米），基于 WGS84_A 半径

**示例**:

```ts
// 北京 → 上海（粗略坐标，弧度）
const d = haversineDistance(
  116.4 * Math.PI / 180, 39.9 * Math.PI / 180,
  121.5 * Math.PI / 180, 31.2 * Math.PI / 180,
);
// d ≈ 1067 km
```

### `initialBearing` `function`

计算从起点到终点的初始方位角（Initial Bearing）。

初始方位角是在起点处沿大圆弧出发的方向角，
从正北顺时针量度，范围 [0, 2π)。

使用球面三角学公式（非 Vincenty），精度足够用于 GIS 可视化。

```ts
function initialBearing(lon1: number, lat1: number, lon2: number, lat2: number): number
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L255`](../../src/packages/core/src/geo/geodesic.ts#L255)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `lon2` | `number` | 必填 | 终点经度（弧度） |
| `lat2` | `number` | 必填 | 终点纬度（弧度） |

**返回值**: `number` — 初始方位角（弧度），范围 [0, 2π)

**示例**:

```ts
// 从赤道本初子午线到北极
initialBearing(0, 0, 0, Math.PI / 2);
// → 0（正北）
```

```ts
// 从赤道本初子午线向东
initialBearing(0, 0, Math.PI / 2, 0);
// → π/2（正东）
```

### `intermediatePoint` `function`

计算大圆弧上给定分数位置处的中间点。

使用球面线性插值（SLERP）在大圆弧上精确插值。
fraction = 0 返回起点，fraction = 1 返回终点，fraction = 0.5 返回中点。

公式基于单位球面上的 SLERP：
  P(f) = sin((1-f)·d)/sin(d) · P1 + sin(f·d)/sin(d) · P2
其中 d 是两点间的角距离（弧度）。

```ts
function intermediatePoint(lon1: number, lat1: number, lon2: number, lat2: number, fraction: number): { lon: number; lat: number }
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L403`](../../src/packages/core/src/geo/geodesic.ts#L403)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `lon2` | `number` | 必填 | 终点经度（弧度） |
| `lat2` | `number` | 必填 | 终点纬度（弧度） |
| `fraction` | `number` | 必填 | 沿大圆弧的分数位置，范围 [0, 1] |

**返回值**: `{ lon: number; lat: number }` — 中间点坐标 {lon, lat}（弧度）

**示例**:

```ts
// 大圆弧的 1/4 位置
intermediatePoint(0, 0, Math.PI / 2, 0, 0.25);
// → { lon: ≈π/8, lat: 0 }（赤道上约 22.5°E）
```

```ts
// fraction=0 返回起点
intermediatePoint(0, 0, 1, 1, 0);
// → { lon: 0, lat: 0 }
```

### `lngLatToMercator` `function`

将经纬度（度）转换为 Web Mercator 投影坐标（米）。

X 方向：线性缩放，1° 经度 = (赤道周长 / 360) 米
Y 方向：非线性缩放，使用 Mercator 对数公式：
  Y = R · ln(tan(π/4 + φ/2))

纬度会被自动钳制到 [-85.0511°, +85.0511°] 范围。

```ts
function lngLatToMercator(out: Vec2d, lng: number, lat: number): Vec2d
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L136`](../../src/packages/core/src/geo/mercator.ts#L136)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec2d` | 必填 | 预分配的 Float64Array(2) 输出，存储 [x_meters, y_meters] |
| `lng` | `number` | 必填 | 经度（度），范围 [-180, 180] |
| `lat` | `number` | 必填 | 纬度（度），范围 [-90, 90]（超出 MAX_LATITUDE 会被钳制） |

**返回值**: `Vec2d` — out 引用，便于链式调用

**示例**:

```ts
const m = new Float64Array(2);
lngLatToMercator(m, 0, 0);
// m ≈ [0, 0]  （原点在赤道与本初子午线交点）
```

```ts
const m2 = new Float64Array(2);
lngLatToMercator(m2, 180, 0);
// m2 ≈ [20037508.34, 0]  （赤道周长的一半）
```

### `lngLatToPixel` `function`

将经纬度（度）转换为世界像素坐标。

世界像素坐标系：原点在左上角（180°W, ≈85°N），
X 向右递增，Y 向下递增。
总范围：[0, tileSize × 2^zoom] × [0, tileSize × 2^zoom]。

```ts
function lngLatToPixel(out: Vec2d, lng: number, lat: number, zoom: number): Vec2d
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L340`](../../src/packages/core/src/geo/mercator.ts#L340)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec2d` | 必填 | 预分配的 Float64Array(2) 输出，存储 [px, py] |
| `lng` | `number` | 必填 | 经度（度），范围 [-180, 180] |
| `lat` | `number` | 必填 | 纬度（度），范围 [-85.0511, 85.0511] |
| `zoom` | `number` | 必填 | 缩放级别 |

**返回值**: `Vec2d` — out 引用，便于链式调用

**示例**:

```ts
const px = new Float64Array(2);
lngLatToPixel(px, 0, 0, 0);
// px ≈ [256, 256]  （zoom=0 时世界中心在 512/2 = 256）
```

### `lngLatToTile` `function`

将经纬度（度）转换为 XYZ 瓦片坐标。

瓦片编号规则（Web / Slippy Map）：
  x: 从 0（180°W）到 2^z - 1（180°E），向东递增
  y: 从 0（≈85°N）到 2^z - 1（≈85°S），向南递增

```ts
function lngLatToTile(lng: number, lat: number, zoom: number): TileCoord
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L209`](../../src/packages/core/src/geo/mercator.ts#L209)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lng` | `number` | 必填 | 经度（度），范围 [-180, 180] |
| `lat` | `number` | 必填 | 纬度（度），范围 [-85.0511, 85.0511] |
| `zoom` | `number` | 必填 | 缩放级别，非负整数 |

**返回值**: `TileCoord` — 瓦片坐标 {x, y, z}

**示例**:

```ts
lngLatToTile(0, 0, 0);
// → { x: 0, y: 0, z: 0 }  （缩放级别 0 只有 1 个瓦片）
```

```ts
lngLatToTile(0, 0, 1);
// → { x: 1, y: 1, z: 1 }  （缩放级别 1 有 4 个瓦片，(0,0)在右下象限）
```

### `mercatorToLngLat` `function`

将 Web Mercator 投影坐标（米）转换回经纬度（度）。
这是 {@link lngLatToMercator} 的逆运算。

X → 经度：线性反算
Y → 纬度：逆 Mercator 公式，lat = 2·atan(exp(y/R)) - π/2

```ts
function mercatorToLngLat(out: Vec2d, x: number, y: number): Vec2d
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L174`](../../src/packages/core/src/geo/mercator.ts#L174)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec2d` | 必填 | 预分配的 Float64Array(2) 输出，存储 [lng_degrees, lat_degrees] |
| `x` | `number` | 必填 | Mercator X 坐标（米） |
| `y` | `number` | 必填 | Mercator Y 坐标（米） |

**返回值**: `Vec2d` — out 引用，便于链式调用

**示例**:

```ts
const ll = new Float64Array(2);
mercatorToLngLat(ll, 0, 0);
// ll ≈ [0, 0]
```

```ts
const ll2 = new Float64Array(2);
mercatorToLngLat(ll2, 20037508.342789244, 0);
// ll2 ≈ [180, 0]
```

### `mergeConfig` `function`

合并基础配置和用户覆盖配置。
用户只需提供想修改的字段，其余使用基础配置的值。
会对关键字段进行范围校验和修正。

```ts
function mergeConfig(base: EngineConfig, overrides: Partial<EngineConfig>): EngineConfig
```

源码定位: [`src/packages/core/src/infra/config.ts#L214`](../../src/packages/core/src/infra/config.ts#L214)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `base` | `EngineConfig` | 必填 | 基础配置（通常由 createDefaultConfig() 创建） |
| `overrides` | `Partial<EngineConfig>` | 必填 | 用户覆盖配置（Partial，所有字段可选） |

**返回值**: `EngineConfig` — 合并后的完整配置

**示例**:

```ts
const config = mergeConfig(createDefaultConfig(), {
  maxWorkers: 8,
  logLevel: 'debug',
  devicePixelRatio: 2,
});
```

### `midpoint` `function`

计算两点间大圆弧上的地理中点。

使用球面三角学的中点公式，将两点转换为 3D 单位向量，
取中点后转回经纬度。比 intermediatePoint(f=0.5) 更高效，
因为避免了角距离计算。

```ts
function midpoint(lon1: number, lat1: number, lon2: number, lat2: number): { lon: number; lat: number }
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L342`](../../src/packages/core/src/geo/geodesic.ts#L342)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 第一点经度（弧度） |
| `lat1` | `number` | 必填 | 第一点纬度（弧度） |
| `lon2` | `number` | 必填 | 第二点经度（弧度） |
| `lat2` | `number` | 必填 | 第二点纬度（弧度） |

**返回值**: `{ lon: number; lat: number }` — 中点坐标 {lon, lat}（弧度）

**示例**:

```ts
// 赤道上两点的中点
midpoint(0, 0, Math.PI / 2, 0);
// → { lon: π/4, lat: 0 }
```

```ts
// 北极与赤道点的中点
midpoint(0, 0, 0, Math.PI / 2);
// → { lon: 0, lat: π/4 }（约 45°N）
```

### `moonFixedToECI` `function` `@experimental`

Lunar body-fixed → GCRS rotation from the complete 13-term IAU lunar model.

```ts
function moonFixedToECI(out: Float64Array, ttDays: number): Float64Array
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L124`](../../src/packages/core/src/geo/celestial-orbits.ts#L124)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float64Array` | 必填 | Column-major Float64 3×3 output; columns are prime meridian/east/north. |
| `ttDays` | `number` | 必填 | TT days from J2000 (TDB approximation for PCK orientation). |

**返回值**: `Float64Array` — out. Texture longitude zero follows the physical prime meridian.

**示例**:

```ts
moonFixedToECI(new Float64Array(9), 0);
```

### `moonPositionECI` `function` `@experimental`

Full Meeus/Moon98 position series: 60 longitude/distance plus 60 latitude terms.

```ts
function moonPositionECI(out: Float64Array, ttDays: number, matrixScratch: Float64Array): Float64Array
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L76`](../../src/packages/core/src/geo/celestial-orbits.ts#L76)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float64Array` | 必填 | Float64 position output, length three, GCRS/J2000 metres. |
| `ttDays` | `number` | 必填 | TT days since J2000; the same TT used by the Sun and precession. |
| `matrixScratch` | `Float64Array` | 必填 | Caller-owned Float64 length-nine scratch; not shared globally. |

**返回值**: `Float64Array` — out. Geometric geocentric position, without atmospheric refraction.

**示例**:

```ts
moonPositionECI(new Float64Array(3), 0, new Float64Array(9));
```

### `nanoid` `function`

生成 URL 安全的随机 ID（自研 nanoid 实现）。
使用 `crypto.getRandomValues()` 生成密码学安全的随机字节，
然后映射到 64 字符的 URL 安全字母表。

碰撞概率：
- 21 字符（默认）：~126 位熵，需要生成 ~10^18 个 ID 才有 1% 碰撞概率
- 10 字符：~60 位熵，~10^9 个 ID 有 1% 碰撞概率

如果 `crypto.getRandomValues` 不可用（如非安全上下文），
回退到 Math.random（安全性降低但功能不受影响）。

```ts
function nanoid(size: number = DEFAULT_NANOID_SIZE): string
```

源码定位: [`src/packages/core/src/infra/id.ts#L102`](../../src/packages/core/src/infra/id.ts#L102)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `size` | `number` | 可选 | ID 长度（默认 21）。越长碰撞概率越低，但占用更多空间。 |

**返回值**: `string` — URL 安全的随机字符串

**示例**:

```ts
nanoid();   // → "V1StGXR8_Z5jdHi6B-myT"（21 字符）
nanoid(10); // → "IRFa-VaY2b"（10 字符）
```

### `nearestPointOnLine` `function`

计算折线上距给定点最近的点。

对折线的每一段，在单位球面上将其视为大圆弧，
利用 3D 向量投影找到弧上距查询点最近的点。
返回全局最近点的坐标、距离、所在线段索引和线段内分数位置。

算法概述（球面几何）：
  1. 将所有点转换为单位球面上的 3D 笛卡尔坐标
  2. 对每段大圆弧，计算大圆平面的法线 n = A × B
  3. 将查询点投影到大圆平面上，然后在弧上参数化定位
  4. 将投影点钳制到弧的 [0, 1] 范围内
  5. 计算角距离并选择全局最近的

使用球面近似（非椭球面），对于 GIS 可视化和交互场景精度足够。

```ts
function nearestPointOnLine(point: readonly [number, number], lineCoords: ReadonlyArray<readonly [number, number]>): NearestPointResult
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L496`](../../src/packages/core/src/geo/geodesic.ts#L496)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `point` | `readonly [number, number]` | 必填 | 查询点坐标 [lonRad, latRad] |
| `lineCoords` | `ReadonlyArray<readonly [number, number]>` | 必填 | 折线坐标数组，每个元素为 [lonRad, latRad] |

**返回值**: `NearestPointResult` — 最近点结果，包含坐标、距离、线段索引和分数

**示例**:

```ts
const result = nearestPointOnLine(
  [0.1, 0.1],                          // 查询点
  [[0, 0], [1, 0], [1, 1]],            // 折线（3 个顶点，2 段）
);
// result.index = 0（最近点在第一段上）
// result.fraction ≈ 0.1（距第一段起点约 10%）
```

### `offsetPositions` `function`

将 3D 坐标从绝对坐标偏移为相对于 RTC 中心的 Float32 坐标。
对每个顶点执行 out[i] = Float32(positions[i] - center[i % 3])。
偏移后的值通常很小（瓦片范围内几百到几千米），Float32 精度完全足够。

```ts
function offsetPositions(positions: Float64Array, center: Float64Array, out: Float32Array): Float32Array
```

源码定位: [`src/packages/core/src/precision/rtc.ts#L102`](../../src/packages/core/src/precision/rtc.ts#L102)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `positions` | `Float64Array` | 必填 | 输入 Float64Array，平铺 3D 坐标 [x1,y1,z1, x2,y2,z2, ...] |
| `center` | `Float64Array` | 必填 | RTC 中心 Float64Array [cx, cy, cz]（通常由 computeRTCCenter 计算） |
| `out` | `Float32Array` | 必填 | 输出 Float32Array（必须预分配，长度 ≥ positions.length） |

**返回值**: `Float32Array` — out 引用，便于链式调用

**示例**:

```ts
const positions = new Float64Array([-2187110, 4524060, 4069060]);
const center = new Float64Array([-2187115, 4524065, 4069055]);
const out = new Float32Array(3);
offsetPositions(positions, center, out);
// out ≈ [5.0, -5.0, 5.0]（相对于中心的小偏移量，Float32 精度足够）
```

### `pixelToLngLat` `function`

将世界像素坐标转换回经纬度（度）。
这是 {@link lngLatToPixel} 的逆运算。

```ts
function pixelToLngLat(out: Vec2d, px: number, py: number, zoom: number): Vec2d
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L373`](../../src/packages/core/src/geo/mercator.ts#L373)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec2d` | 必填 | 预分配的 Float64Array(2) 输出，存储 [lng_degrees, lat_degrees] |
| `px` | `number` | 必填 | 世界像素 X 坐标 |
| `py` | `number` | 必填 | 世界像素 Y 坐标 |
| `zoom` | `number` | 必填 | 缩放级别 |

**返回值**: `Vec2d` — out 引用，便于链式调用

**示例**:

```ts
const ll = new Float64Array(2);
pixelToLngLat(ll, 256, 256, 0);
// ll ≈ [0, 0]  （zoom=0 时像素中心 = 赤道本初子午线）
```

### `pointInBBox` `function`

判断点 (x, y) 是否在轴对齐包围盒（AABB）内部。
简单的范围检查，含边界。

```ts
function pointInBBox(x: number, y: number, minX: number, minY: number, maxX: number, maxY: number): boolean
```

源码定位: [`src/packages/core/src/algorithm/contain.ts#L141`](../../src/packages/core/src/algorithm/contain.ts#L141)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `x` | `number` | 必填 | 测试点 x 坐标 |
| `y` | `number` | 必填 | 测试点 y 坐标 |
| `minX` | `number` | 必填 | 包围盒最小 x |
| `minY` | `number` | 必填 | 包围盒最小 y |
| `maxX` | `number` | 必填 | 包围盒最大 x |
| `maxY` | `number` | 必填 | 包围盒最大 y |

**返回值**: `boolean` — 点是否在包围盒内（含边界）

**示例**:

```ts
pointInBBox(2, 3, 0, 0, 4, 4); // → true
pointInBBox(5, 3, 0, 0, 4, 4); // → false
```

### `pointInPolygon` `function`

使用射线法（Ray Casting / Even-Odd Rule）判断点是否在多边形内部。
从测试点向 +x 方向发射水平射线，统计与多边形边的交点数。
奇数交点 = 在内部，偶数交点 = 在外部。

注意：对于点恰好在多边形边上的情况，结果取决于边的方向，
建议使用 pointOnLine 先排除边界情况。

```ts
function pointInPolygon(point: [number, number], polygon: number[][]): boolean
```

源码定位: [`src/packages/core/src/algorithm/contain.ts#L24`](../../src/packages/core/src/algorithm/contain.ts#L24)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `point` | `[number, number]` | 必填 | 测试点 [x, y] |
| `polygon` | `number[][]` | 必填 | 多边形顶点数组 [[x1,y1], [x2,y2], ...]，首尾可以不闭合 |

**返回值**: `boolean` — 点是否在多边形内部

**示例**:

```ts
const poly = [[0,0], [4,0], [4,4], [0,4]];
pointInPolygon([2, 2], poly); // → true（正方形中心）
pointInPolygon([5, 5], poly); // → false（正方形外部）
```

### `pointInTriangle` `function`

使用重心坐标法（Barycentric Coordinates）判断点是否在三角形内部。
将点表示为三角形三个顶点的加权组合 P = u*A + v*B + w*C，
当 u、v、w 均在 [0,1] 范围内时点在三角形内。

此方法数值稳定，且天然处理退化三角形（面积为 0 时返回 false）。

```ts
function pointInTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean
```

源码定位: [`src/packages/core/src/algorithm/contain.ts#L85`](../../src/packages/core/src/algorithm/contain.ts#L85)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `px` | `number` | 必填 | 测试点 x 坐标 |
| `py` | `number` | 必填 | 测试点 y 坐标 |
| `ax` | `number` | 必填 | 三角形顶点 A 的 x 坐标 |
| `ay` | `number` | 必填 | 三角形顶点 A 的 y 坐标 |
| `bx` | `number` | 必填 | 三角形顶点 B 的 x 坐标 |
| `by` | `number` | 必填 | 三角形顶点 B 的 y 坐标 |
| `cx` | `number` | 必填 | 三角形顶点 C 的 x 坐标 |
| `cy` | `number` | 必填 | 三角形顶点 C 的 y 坐标 |

**返回值**: `boolean` — 点是否在三角形内部（含边界）

**示例**:

```ts
pointInTriangle(0.5, 0.5, 0,0, 1,0, 0,1); // → true
pointInTriangle(2.0, 2.0, 0,0, 1,0, 0,1); // → false
```

### `pointOnLine` `function`

判断点 (px, py) 是否在线段 (x1,y1)-(x2,y2) 上（在容差范围内）。
先计算点到线段的最短距离，如果小于容差则判定为在线段上。

```ts
function pointOnLine(px: number, py: number, x1: number, y1: number, x2: number, y2: number, tolerance: number = 1e-6): boolean
```

源码定位: [`src/packages/core/src/algorithm/contain.ts#L172`](../../src/packages/core/src/algorithm/contain.ts#L172)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `px` | `number` | 必填 | 测试点 x 坐标 |
| `py` | `number` | 必填 | 测试点 y 坐标 |
| `x1` | `number` | 必填 | 线段起点 x |
| `y1` | `number` | 必填 | 线段起点 y |
| `x2` | `number` | 必填 | 线段终点 x |
| `y2` | `number` | 必填 | 线段终点 y |
| `tolerance` | `number` | 可选 | 判定容差（默认 1e-6），单位与坐标系一致 |

**返回值**: `boolean` — 点是否在线段上（距离 ≤ 容差）

**示例**:

```ts
pointOnLine(0.5, 0, 0, 0, 1, 0, 0.001); // → true（在水平线段上）
pointOnLine(0.5, 1, 0, 0, 1, 0, 0.001); // → false（距离线段太远）
```

### `rayAABB` `function`

射线与轴对齐包围盒（AABB）的相交检测。
使用 slab method（平板法）：对每个轴计算射线进入和离开平板的参数 t，
取所有轴进入时间的最大值和离开时间的最小值。

射线表示为 P(t) = origin + t * direction, t >= 0。

```ts
function rayAABB(originX: number, originY: number, originZ: number, dirX: number, dirY: number, dirZ: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number
```

源码定位: [`src/packages/core/src/algorithm/intersect.ts#L145`](../../src/packages/core/src/algorithm/intersect.ts#L145)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `originX` | `number` | 必填 | 射线起点 x |
| `originY` | `number` | 必填 | 射线起点 y |
| `originZ` | `number` | 必填 | 射线起点 z |
| `dirX` | `number` | 必填 | 射线方向 x（无需归一化） |
| `dirY` | `number` | 必填 | 射线方向 y |
| `dirZ` | `number` | 必填 | 射线方向 z |
| `minX` | `number` | 必填 | AABB 最小角 x |
| `minY` | `number` | 必填 | AABB 最小角 y |
| `minZ` | `number` | 必填 | AABB 最小角 z |
| `maxX` | `number` | 必填 | AABB 最大角 x |
| `maxY` | `number` | 必填 | AABB 最大角 y |
| `maxZ` | `number` | 必填 | AABB 最大角 z |

**返回值**: `number` — 射线参数 t（>= 0 表示相交，交点 = origin + t*dir），-1 表示不相交

**示例**:

```ts
// 射线从原点沿 +z 方向射向 z=5 到 z=10 的盒子
rayAABB(0,0,0, 0,0,1, -1,-1,5, 1,1,10);
// → 5（在 z=5 处进入盒子）
```

```ts
// 射线方向与盒子平行，不相交
rayAABB(0,0,0, 1,0,0, 2,2,2, 3,3,3); // → -1
```

### `recombine` `function`

将拆分后的高位和低位重组为近似原始 Float64 值。
用于调试和验证——在 CPU 端检查拆分精度。
GPU 端在 shader 中直接做 `high + low` 即可。

```ts
function recombine(high: number, low: number): number
```

源码定位: [`src/packages/core/src/precision/split-double.ts#L139`](../../src/packages/core/src/precision/split-double.ts#L139)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `high` | `number` | 必填 | 高位 Float32 值 |
| `low` | `number` | 必填 | 低位 Float32 值 |

**返回值**: `number` — 重组后的 Float64 值（high + low）

**示例**:

```ts
const [h, l] = splitDouble(116.3912757);
const restored = recombine(h, l);
Math.abs(restored - 116.3912757) < 1e-7; // → true
```

### `registerCRS` `function`

注册一个自定义坐标参考系。
注册后可以通过 getCRS() 查询定义，
但要支持 transform() 还需要额外注册转换函数。

```ts
function registerCRS(def: CRSDefinition): void
```

源码定位: [`src/packages/core/src/infra/coordinate.ts#L188`](../../src/packages/core/src/infra/coordinate.ts#L188)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `def` | `CRSDefinition` | 必填 | CRS 定义 |

**返回值**: `void`

**示例**:

```ts
registerCRS({
  id: 'EPSG:2154',
  proj4String: '+proj=lcc +lat_1=49 +lat_2=44 ...',
  bounds: { west: -9.86, south: 41.15, east: 10.38, north: 51.56 },
  unit: 'meters',
});
```

### `registerTransform` `function`

注册自定义坐标转换函数。
允许用户为任意两个 CRS 之间注册正向和反向转换。

```ts
function registerTransform(from: string, to: string, fn: (x: number, y: number) => [number, number]): void
```

源码定位: [`src/packages/core/src/infra/coordinate.ts#L295`](../../src/packages/core/src/infra/coordinate.ts#L295)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `from` | `string` | 必填 | 源 CRS 标识符 |
| `to` | `string` | 必填 | 目标 CRS 标识符 |
| `fn` | `(x: number, y: number) => [number, number]` | 必填 | 转换函数 (x, y) → [x', y'] |

**返回值**: `void`

**示例**:

```ts
registerTransform('EPSG:4326', 'EPSG:2154', (lon, lat) => {
  // 自定义 Lambert 投影实现
  return [lambertX, lambertY];
});
```

### `segmentSegment` `function`

计算两条线段的交点。
使用参数方程法：P = P1 + t*(P2-P1), Q = P3 + u*(P4-P3)，
解线性方程组求 t 和 u。当 t、u 均在 [0,1] 内时线段相交。

处理的特殊情况：
- 平行线段（行列式为 0）→ 返回 null
- 共线线段（即使有重叠部分）→ 返回 null（不返回重叠段）
- 端点相交 → 正常返回交点

```ts
function segmentSegment(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number): SegmentIntersection | null
```

源码定位: [`src/packages/core/src/algorithm/intersect.ts#L56`](../../src/packages/core/src/algorithm/intersect.ts#L56)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `x1` | `number` | 必填 | 第一条线段起点 x |
| `y1` | `number` | 必填 | 第一条线段起点 y |
| `x2` | `number` | 必填 | 第一条线段终点 x |
| `y2` | `number` | 必填 | 第一条线段终点 y |
| `x3` | `number` | 必填 | 第二条线段起点 x |
| `y3` | `number` | 必填 | 第二条线段起点 y |
| `x4` | `number` | 必填 | 第二条线段终点 x |
| `y4` | `number` | 必填 | 第二条线段终点 y |

**返回值**: `SegmentIntersection | null` — 交点信息，或 null（不相交/平行/共线）

**示例**:

```ts
// 十字交叉
segmentSegment(0,0, 2,2, 0,2, 2,0);
// → { x: 1, y: 1, t: 0.5, u: 0.5 }
```

```ts
// 平行线段
segmentSegment(0,0, 1,0, 0,1, 1,1); // → null
```

### `sequentialId` `function`

生成简单的递增整数 ID。
每次调用返回上一次返回值 + 1，从 1 开始。
与 uniqueId 使用独立的计数器。

用途：需要数字 ID 的场景（如 Feature ID、GPU picking 编码）。

```ts
function sequentialId(): number
```

源码定位: [`src/packages/core/src/infra/id.ts#L78`](../../src/packages/core/src/infra/id.ts#L78)

**返回值**: `number` — 递增整数（1, 2, 3, ...）

**示例**:

```ts
sequentialId(); // → 1
sequentialId(); // → 2
sequentialId(); // → 3
```

### `setLogLevel` `function`

设置全局日志级别。
影响所有通过 createLogger 创建的 Logger 实例。
级别从低到高：debug < info < warn < error < none。

```ts
function setLogLevel(level: LogLevel): void
```

源码定位: [`src/packages/core/src/infra/logger.ts#L53`](../../src/packages/core/src/infra/logger.ts#L53)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `level` | `LogLevel` | 必填 | 目标日志级别 |

**返回值**: `void`

**示例**:

```ts
setLogLevel('debug'); // 开发时启用所有日志
setLogLevel('none');  // 生产环境完全静默
```

### `splitDouble` `function`

将一个 Float64 值拆分为两个 Float32 值（高位 + 低位）。
拆分使用 Veltkamp splitting 算法：
  temp = value × (2^12 + 1)
  high = temp - (temp - value)
  low = value - high

用途：GPU 上使用两个 f32 uniform 传递高精度坐标，
在 vertex shader 中 `position = a_positionHigh + a_positionLow - u_eyeHigh - u_eyeLow`
可以消除浮点抖动（jitter）。

```ts
function splitDouble(value: number): [high: number, low: number]
```

源码定位: [`src/packages/core/src/precision/split-double.ts#L44`](../../src/packages/core/src/precision/split-double.ts#L44)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `value` | `number` | 必填 | 要拆分的 Float64 值 |

**返回值**: `[high: number, low: number]` — [high, low] 元组，high 为高位 Float32，low 为低位 Float32。
满足 Math.fround(high) + Math.fround(low) ≈ value。

**示例**:

```ts
const [high, low] = splitDouble(116.3912757);
// high ≈ 116.390625（Float32 可精确表示）
// low ≈ 0.0006507（差值，也可用 Float32 表示）
// high + low ≈ 116.3912757（接近原始精度）
```

### `splitDoubleArray` `function`

批量将 Float64Array 拆分为两个 Float32Array（高位 + 低位）。
这是性能关键路径——用于处理瓦片顶点坐标的 RTC 拆分。
对每个元素应用 Veltkamp splitting。

用途：将地理坐标（Float64 精度）拆分后分别上传到 GPU，
在 shader 中用 SplitDouble 方式重组，消除远距离渲染抖动。

```ts
function splitDoubleArray(input: Float64Array, outHigh: Float32Array, outLow: Float32Array): void
```

源码定位: [`src/packages/core/src/precision/split-double.ts#L91`](../../src/packages/core/src/precision/split-double.ts#L91)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `input` | `Float64Array` | 必填 | 输入 Float64Array（原始双精度值） |
| `outHigh` | `Float32Array` | 必填 | 输出高位 Float32Array（必须预分配，长度 ≥ input.length） |
| `outLow` | `Float32Array` | 必填 | 输出低位 Float32Array（必须预分配，长度 ≥ input.length） |

**返回值**: `void`

**示例**:

```ts
const positions = new Float64Array([116.3912757, 39.906217, 0.0]);
const high = new Float32Array(3);
const low = new Float32Array(3);
splitDoubleArray(positions, high, low);
// high ≈ [116.390625, 39.90625, 0]
// low  ≈ [0.0006507, -0.0000330, 0]
```

### `sunPositionECI` `function` `@experimental`

Geometric Earth-centred Sun position from all EPV00 heliocentric terms.

```ts
function sunPositionECI(out: Float64Array, ttDays: number): Float64Array
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L36`](../../src/packages/core/src/geo/celestial-orbits.ts#L36)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Float64Array` | 必填 | Float64 position output, length three, metres in GCRS/J2000 axes. |
| `ttDays` | `number` | 必填 | TT days since J2000, used as TDB (periodic difference ≤ about 2 ms). |

**返回值**: `Float64Array` — out. Geometric position; no observer aberration or refraction.

**示例**:

```ts
sunPositionECI(new Float64Array(3), 0);
```

### `surfaceNormal` `function`

计算椭球面上指定大地坐标处的外法线向量（单位向量）。

在球面上，法线就是从球心到地表点的方向。
在椭球面上，法线不再精确指向球心，而是垂直于椭球面的切平面。
但对于 WGS84 椭球（扁率很小），法线与球心方向的偏差 < 0.2°。

此处返回的是**球面近似**法线（即归一化的球面坐标方向），
对于 GIS 渲染中的光照/法线贴图场景足够精确。

```ts
function surfaceNormal(out: Vec3d, lonRad: number, latRad: number): Vec3d
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L230`](../../src/packages/core/src/geo/ellipsoid.ts#L230)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `Vec3d` | 必填 | 预分配的 Float64Array(3) 输出，存储单位法线 [nx, ny, nz] |
| `lonRad` | `number` | 必填 | 经度（弧度），范围 [-π, π] |
| `latRad` | `number` | 必填 | 纬度（弧度），范围 [-π/2, π/2] |

**返回值**: `Vec3d` — out 引用，便于链式调用

**示例**:

```ts
const normal = new Float64Array(3);
surfaceNormal(normal, 0, 0);
// normal ≈ [1, 0, 0]  （赤道本初子午线处，法线指向 +X）
```

```ts
const normalPole = new Float64Array(3);
surfaceNormal(normalPole, 0, Math.PI / 2);
// normalPole ≈ [0, 0, 1]  （北极，法线指向 +Z）
```

### `terrestrialTimeOffsetSeconds` `function` `@experimental`

Convert UTC to TT without allocating a Date or losing fractional milliseconds.

```ts
function terrestrialTimeOffsetSeconds(utcMs: number): number
```

源码定位: [`src/packages/core/src/geo/celestial-time.ts#L76`](../../src/packages/core/src/geo/celestial-time.ts#L76)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `utcMs` | `number` | 必填 | Unix UTC milliseconds; pre-1960 dates are interpreted as UT1. |

**返回值**: `number` — TT−UTC seconds (TT−UT1 before UTC), with the last known offset held in future dates.

**示例**:

```ts
terrestrialTimeOffsetSeconds(Date.UTC(2026, 0, 1)); // 69.184
```

### `tileCount` `function`

计算给定缩放级别下的瓦片总数（单轴）。

在缩放级别 z 下，每条轴有 2^z 个瓦片，总瓦片数 = (2^z)²。
此函数返回单轴瓦片数 2^z，总数可由调用方平方得到。

```ts
function tileCount(zoom: number): number
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L289`](../../src/packages/core/src/geo/mercator.ts#L289)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `zoom` | `number` | 必填 | 缩放级别，非负整数 |

**返回值**: `number` — 单轴瓦片数 2^zoom

**示例**:

```ts
tileCount(0);  // → 1
tileCount(1);  // → 2
tileCount(10); // → 1024
tileCount(20); // → 1048576
```

### `tileQuadkey` `function` `@stable`

把 Web Mercator 北向 XYZ 编码为从根到叶的四叉树路径。

```ts
function tileQuadkey(z: number, x: number, y: number): string
```

源码定位: [`src/packages/core/src/geo/tile-source.ts#L35`](../../src/packages/core/src/geo/tile-source.ts#L35)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `z` | `number` | 必填 | 层级整数 0～21；数学根的空串不用于发出影像请求。 |
| `x` | `number` | 必填 | 从西向东的列号，范围 [0, 2^z)。 |
| `y` | `number` | 必填 | 从北向南的行号，范围 [0, 2^z)。 |

**返回值**: `string` — 每级一个象限数字，依次为西北 0、东北 1、西南 2、东南 3。

**示例**:

```ts
tileQuadkey(3, 3, 5) // '213'
```

### `tileToBBox` `function`

将瓦片坐标转换为经纬度范围（BBox2D）。

返回该瓦片覆盖的地理范围，单位为度。
边界为瓦片的四条边对应的经纬度值。

```ts
function tileToBBox(x: number, y: number, z: number): BBox2D
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L253`](../../src/packages/core/src/geo/mercator.ts#L253)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `x` | `number` | 必填 | 瓦片列号 |
| `y` | `number` | 必填 | 瓦片行号 |
| `z` | `number` | 必填 | 缩放级别 |

**返回值**: `BBox2D` — 瓦片的经纬度范围 {west, south, east, north}（度）

**示例**:

```ts
tileToBBox(0, 0, 0);
// → { west: -180, south: -85.0511..., east: 180, north: 85.0511... }
```

```ts
tileToBBox(0, 0, 1);
// → { west: -180, south: 0, east: 0, north: 85.0511... }
```

### `transform` `function`

在两个坐标系之间转换坐标。
支持内置的 4326↔3857 转换，以及通过 4326 中转的链式转换。

```ts
function transform(from: string, to: string, x: number, y: number): [number, number]
```

源码定位: [`src/packages/core/src/infra/coordinate.ts#L239`](../../src/packages/core/src/infra/coordinate.ts#L239)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `from` | `string` | 必填 | 源 CRS 标识符 |
| `to` | `string` | 必填 | 目标 CRS 标识符 |
| `x` | `number` | 必填 | 源坐标 x（经度/投影 x） |
| `y` | `number` | 必填 | 源坐标 y（纬度/投影 y） |

**返回值**: `[number, number]` — [x, y] 目标坐标

**示例**:

```ts
// 经纬度 → 墨卡托
const [mx, my] = transform('EPSG:4326', 'EPSG:3857', 116.39, 39.91);
```

```ts
// 墨卡托 → 经纬度
const [lon, lat] = transform('EPSG:3857', 'EPSG:4326', 12958175, 4852834);
```

### `uniqueId` `function`

生成带前缀的单调递增唯一 ID。
格式为 `{prefix}_{counter}`，其中 counter 从 1 开始全局递增。
同一运行时内保证唯一性，但跨进程/Worker 不保证。

用途：引擎内部对象标识（图层、数据源、渲染通道等），
需要确定性和可预测性的场景。

```ts
function uniqueId(prefix: string = 'id'): string
```

源码定位: [`src/packages/core/src/infra/id.ts#L56`](../../src/packages/core/src/infra/id.ts#L56)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `prefix` | `string` | 可选 | ID 前缀（默认 'id'），建议使用对象类型名如 'layer'、'source' |

**返回值**: `string` — 格式为 `prefix_N` 的字符串

**示例**:

```ts
uniqueId('layer');  // → "layer_1"
uniqueId('layer');  // → "layer_2"
uniqueId('source'); // → "source_3"（计数器全局共享）
```

### `updateGlobeCelestialState` `function` `@experimental`

Update the common celestial solution without allocating temporary vectors or Dates.

```ts
function updateGlobeCelestialState(out: GlobeCelestialState, simulationTimeMs: number, observerECEF?: ArrayLike<number>): GlobeCelestialState
```

源码定位: [`src/packages/core/src/geo/celestial.ts#L76`](../../src/packages/core/src/geo/celestial.ts#L76)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `out` | `GlobeCelestialState` | 必填 | Persistent state returned by createGlobeCelestialState. |
| `simulationTimeMs` | `number` | 必填 | UTC Unix milliseconds from the simulation clock. |
| `observerECEF` | `ArrayLike<number>` | 可选 | Observer ECEF metres; omit for an Earth-centred observer. |

**返回值**: `GlobeCelestialState` — out, valid until its next update. Borrowed arrays must not be retained as history.

**示例**:

```ts
updateGlobeCelestialState(state, clock.timeMs, cameraPosition);
```

### `vincentyDirect` `function`

Vincenty 正解：给定起点、初始方位角和距离，计算终点坐标和终点方位角。

算法概述（Vincenty, 1975）：
  1. 将大地纬度换算为归化纬度
  2. 计算初始辅助参数（赤道方位角、椭球修正因子 A/B）
  3. 迭代求解辅助球面角距离 σ 直至收敛
  4. 从 σ 推算终点的大地坐标和方位角

精度 <0.5mm，适合长距离高精度计算（航线规划、测量控制网等）。

```ts
function vincentyDirect(lon1: number, lat1: number, initialBearing: number, distance: number): VincentyDirectResult
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L95`](../../src/packages/core/src/geo/geodesic.ts#L95)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `initialBearing` | `number` | 必填 | 初始方位角（弧度），从正北顺时针量度，范围 [0, 2π) |
| `distance` | `number` | 必填 | 测地线距离（米），必须非负 |

**返回值**: `VincentyDirectResult` — 终点坐标和终点方位角

**示例**:

```ts
// 从伦敦出发，方位角 45°（东北），走 1000km
const result = vincentyDirect(
  -0.1278 * Math.PI / 180,
  51.5074 * Math.PI / 180,
  45 * Math.PI / 180,
  1000000,
);
// result.lat ≈ 57.6°N, result.lon ≈ 17.5°E（大致在瑞典南部）
```

### `vincentyDistance` `function`

使用 Vincenty 反算公式计算两点间的椭球面测地线距离。
精度 <0.5mm，适合任意距离的高精度计算。

算法概述（Vincenty, 1975）：
  1. 将大地纬度换算为归化纬度（reduced latitude）
  2. 迭代求解辅助球面上的经度差 λ 直至收敛
  3. 从收敛的 λ 推算椭球面上的真实测地线长度

注意：对于近对跖点（nearly antipodal），迭代可能缓慢收敛或不收敛。
若 100 次迭代仍未收敛，返回 NaN。

```ts
function vincentyDistance(lon1: number, lat1: number, lon2: number, lat2: number): number
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L275`](../../src/packages/core/src/geo/ellipsoid.ts#L275)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `lon1` | `number` | 必填 | 起点经度（弧度） |
| `lat1` | `number` | 必填 | 起点纬度（弧度） |
| `lon2` | `number` | 必填 | 终点经度（弧度） |
| `lat2` | `number` | 必填 | 终点纬度（弧度） |

**返回值**: `number` — 两点间的测地线距离（米），若不收敛返回 NaN

**示例**:

```ts
// 纽约 → 伦敦（粗略坐标，弧度）
const d = vincentyDistance(
  -74.006 * Math.PI / 180, 40.7128 * Math.PI / 180,
  -0.1278 * Math.PI / 180, 51.5074 * Math.PI / 180,
);
// d ≈ 5570226 米（≈5570 km）
```

### `visvalingam` `function`

Visvalingam-Whyatt 线简化算法（面积-based）。
迭代移除"有效面积"最小的顶点，直到所有剩余顶点的有效面积都大于容差。
有效面积 = 该顶点与前后两个顶点构成的三角形面积。
时间复杂度 O(n²)（可用优先队列优化到 O(n log n)，此处为简单实现）。
适合保持区域面积特征。

```ts
function visvalingam(points: number[][], tolerance: number): number[][]
```

源码定位: [`src/packages/core/src/algorithm/simplify.ts#L81`](../../src/packages/core/src/algorithm/simplify.ts#L81)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `points` | `number[][]` | 必填 | 输入点序列 [[x1,y1], [x2,y2], ...] |
| `tolerance` | `number` | 必填 | 最小面积容差，面积小于此值的顶点将被移除。   注意这里是三角形面积，不是距离。 |

**返回值**: `number[][]` — 简化后的点序列（首尾点始终保留）

**示例**:

```ts
const line = [[0,0], [1,0.1], [2,0], [3,0.2], [4,0]];
const simplified = visvalingam(line, 0.5);
// 移除面积最小的中间点
```

### `bbox` `namespace`

math/bbox.ts — 2D/3D 包围盒（Bounding Box）
BBox2D 是 L0 的共享类型，被 L1~L6 全局引用
使用 interface 而非 TypedArray，因为包围盒是语义化数据结构

```ts
export * as bbox from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/bbox.ts#L1`](../../src/packages/core/src/math/bbox.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `area2D` | `function` | `function area2D(bbox: BBox2D): number` | 计算 2D 包围盒的面积。 若包围盒为空则返回 0。 |
| `center2D` | `function` | `function center2D(bbox: BBox2D): [number, number]` | 计算包围盒的中心点。 |
| `contains2D` | `function` | `function contains2D(a: BBox2D, b: BBox2D): boolean` | 判断包围盒 a 是否完全包含包围盒 b。 |
| `containsPoint2D` | `function` | `function containsPoint2D(bbox: BBox2D, x: number, y: number): boolean` | 判断 2D 包围盒是否包含给定点。 |
| `create2D` | `function` | `function create2D(west: number, south: number, east: number, north: number): BBox2D` | 创建一个 2D 包围盒。 |
| `create3D` | `function` | `function create3D(west: number, south: number, east: number, north: number, minAlt: number, maxAlt: number): BBox3D` | 创建一个 3D 包围盒。 |
| `equals2D` | `function` | `function equals2D(a: BBox2D, b: BBox2D, epsilon: number = 1e-10): boolean` | 判断两个包围盒是否相等（精确比较）。 |
| `expand2D` | `function` | `function expand2D(bbox: BBox2D, amount: number): BBox2D` | 向四个方向均匀扩展包围盒。 |
| `fromPoints2D` | `function` | `function fromPoints2D(points: ArrayLike<number>): BBox2D` | 从一组 2D 点构建最小包围盒。 遍历所有点找到各轴的极值。 |
| `intersect2D` | `function` | `function intersect2D(a: BBox2D, b: BBox2D): BBox2D` | 计算两个 2D 包围盒的交集。 若不相交，返回的 BBox2D 中 west > east 或 south > north（空盒）。 |
| `isEmpty2D` | `function` | `function isEmpty2D(bbox: BBox2D): boolean` | 判断包围盒是否为空（无效）。 空盒的特征是 west > east 或 south > north。 |
| `overlap2D` | `function` | `function overlap2D(a: BBox2D, b: BBox2D): boolean` | 判断两个 2D 包围盒是否有重叠。 比 intersect2D + isEmpty2D 更高效（无需创建中间对象）。 |
| `size2D` | `function` | `function size2D(bbox: BBox2D): [number, number]` | 计算包围盒的尺寸（宽度和高度）。 |
| `union2D` | `function` | `function union2D(a: BBox2D, b: BBox2D): BBox2D` | 计算两个 2D 包围盒的并集（最小外接矩形）。 返回能包含 a 和 b 的最小包围盒。 |
| `BBox2D` | `type` | `interface BBox2D` | 2D 轴对齐包围盒（AABB）。 在 GIS 上下文中表示经纬度范围，在屏幕/瓦片上下文中表示像素/坐标范围。 这是全局共享类型的唯一定义位置，L1~L6 全部从此处 import。 |
| `BBox3D` | `type` | `interface BBox3D` | 3D 轴对齐包围盒，在 2D 基础上增加高度范围。 用于 3D 场景中的建筑、地形等具有高度信息的对象。 |

### `frustum` `namespace`

Finite WebGPU Reversed-Z frustum: left/right/bottom/top/physical near/physical far.

```ts
export * as frustum from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/frustum.ts#L1`](../../src/packages/core/src/math/frustum.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `containsPoint` | `function` | `function containsPoint(planes: Frustum, point: Vec3f): boolean` | 测试一个 3D 点是否在视锥体内。 |
| `extractPlanes` | `function` | `function extractPlanes(vp: Mat4f \| Float64Array, out?: Frustum): Frustum` | Extract finite reversed frustum planes; retain the original allocating convenience entry. |
| `intersectsBBox` | `function` | `function intersectsBBox(planes: Frustum, bbox: BBox2D \| BBox3D): boolean` | 测试轴对齐包围盒（AABB）是否与视锥体相交。 使用"正顶点/负顶点"优化：对每个平面只测试 AABB 离平面最远的角点。  支持 BBox2D（z 范围默认 [-Infinity, Infinity]）和 BBox3D。 |
| `intersectsSphere` | `function` | `function intersectsSphere(planes: Frustum, center: Vec3f, radius: number): boolean` | 测试球体是否与视锥体相交。 对每个平面计算球心到平面的有符号距离，若距离 < -radius 则球体完全在外。 |
| `normalizePlane` | `function` | `function normalizePlane(plane: Vec4f): Vec4f` | Normalize a finite nonzero plane in place; no epsilon may discard a small valid normal. |
| `writeReversedFrustumPlanes` | `function` | `function writeReversedFrustumPlanes(out: Frustum, vp: Float32Array \| Float64Array): Frustum` | Write the six physical planes of a finite reversed view-projection matrix, without allocations. |
| `Frustum` | `type` | `type Frustum = Vec4f[]` | Six normalized planes in left/right/bottom/top/near/far order. |
| `Mat4f` | `type` | `type Mat4f = Float32Array` | Column-major Float32 matrix. |
| `Vec3f` | `type` | `type Vec3f = Float32Array` | Float32 point. |
| `Vec4f` | `type` | `type Vec4f = Float32Array` | Float32 plane [a,b,c,d], inward unit normal. |

### `interpolate` `namespace`

math/interpolate.ts — 插值与缓动函数
用于动画系统、相机过渡、样式渐变等场景
所有函数均为纯函数，零依赖，零分配

```ts
export * as interpolate from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/interpolate.ts#L1`](../../src/packages/core/src/math/interpolate.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `bezierCubic` | `function` | `function bezierCubic(p0: number, p1: number, p2: number, p3: number, t: number): number` | 三次贝塞尔曲线求值（4 个控制点）。 使用 De Casteljau 算法的展开式。 |
| `catmullRom` | `function` | `function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number` | Catmull-Rom 样条插值。 经过所有控制点的光滑曲线（与贝塞尔不同，CatmullRom 过控制点）。 给定 4 个点 p0~p3，在 p1 和 p2 之间插值。 |
| `clamp` | `function` | `function clamp(value: number, min: number, max: number): number` | 将值钳位到 [min, max] 范围内。 |
| `easeInCubic` | `function` | `function easeInCubic(t: number): number` | 三次缓入（加速）：t³ |
| `easeInOutCubic` | `function` | `function easeInOutCubic(t: number): number` | 三次缓入缓出：前半段加速，后半段减速，比二次更明显。 |
| `easeInOutQuad` | `function` | `function easeInOutQuad(t: number): number` | 二次缓入缓出：前半段加速，后半段减速。 |
| `easeInQuad` | `function` | `function easeInQuad(t: number): number` | 二次缓入（加速）：t² |
| `easeOutCubic` | `function` | `function easeOutCubic(t: number): number` | 三次缓出（减速）：1 - (1-t)³ |
| `easeOutQuad` | `function` | `function easeOutQuad(t: number): number` | 二次缓出（减速）：1 - (1-t)² |
| `hermite` | `function` | `function hermite(p0: number, m0: number, p1: number, m1: number, t: number): number` | 三次 Hermite 插值：给定两个端点的值和切线，计算中间值。 用于样条曲线的逐段求值。 |
| `inverseLerp` | `function` | `function inverseLerp(a: number, b: number, value: number): number` | 逆线性插值：给定值在 [a, b] 中的位置，返回 t 因子。 即 linear(a, b, t) = value 时求 t。 |
| `linear` | `function` | `function linear(a: number, b: number, t: number): number` | 线性插值（Lerp）：a + t * (b - a)。 最基础的插值函数，恒速过渡。 |
| `remap` | `function` | `function remap(value: number, inMin: number, inMax: number, outMin: number, outMax: number): number` | 重新映射值从一个范围到另一个范围。 先做 inverseLerp 再做 lerp。 |
| `smootherstep` | `function` | `function smootherstep(edge0: number, edge1: number, x: number): number` | Smootherstep（Ken Perlin 改进版）：五阶多项式，一阶和二阶导数在边缘均为零。 公式：6t⁵ - 15t⁴ + 10t³ 比 smoothstep 更平滑，适合高质量动画。 |
| `smoothstep` | `function` | `function smoothstep(edge0: number, edge1: number, x: number): number` | Smoothstep：三阶 Hermite 插值，输出在 [0, 1] 范围内平滑过渡。 在边缘处一阶导数为零（起止速度为零），比线性更自然。 公式：3t² - 2t³ |
| `springDamper` | `function` | `function springDamper(current: number, target: number, velocity: number, stiffness: number, damping: number, dt: number): [number, number]` | 弹簧阻尼模型：模拟物理弹簧的衰减振荡。 用于弹性动画效果（如惯性滚动回弹）。 |

### `mat3` `namespace`

math/mat3.ts — 3x3 矩阵运算（列主序 Column-Major，Float32 版本）
用于 2D 仿射变换、法线变换（normalFromMat4）
列主序索引：

```ts
export * as mat3 from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/mat3.ts#L1`](../../src/packages/core/src/math/mat3.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `create` | `function` | `function create(): Mat3f` | 创建一个新的 3x3 单位矩阵。 仅在初始化阶段调用。 |
| `determinant` | `function` | `function determinant(a: Mat3f): number` | 计算 3x3 矩阵的行列式。 使用 Sarrus 法则（按第一列展开）。 |
| `fromMat4` | `function` | `function fromMat4(out: Mat3f, a: Mat4f): Mat3f` | 从 4x4 矩阵中提取左上角 3x3 子矩阵。 常用于从模型矩阵中提取旋转+缩放部分。  4x4 列主序索引映射到 3x3：   m4[0] → m3[0],  m4[1] → m3[1],  m4[2] → m3[2]    （列 0）   m4[4] → m3[3],  m4[5] → m3[4],  m4[6] → m3[5]    （列 1）   m4[8] → m3[6],  m4[9] → m3[7],  m4[10]→ m3[8]    （列 2） |
| `fromRotation` | `function` | `function fromRotation(out: Mat3f, rad: number): Mat3f` | 创建 2D 旋转矩阵（绕原点，列主序 3x3）。 结果矩阵仿射部分为旋转，平移为零。 |
| `fromScaling` | `function` | `function fromScaling(out: Mat3f, v: Vec2f): Mat3f` | 创建 2D 缩放矩阵（列主序 3x3）。 |
| `fromTranslation` | `function` | `function fromTranslation(out: Mat3f, v: Vec2f): Mat3f` | 创建 2D 平移矩阵（列主序 3x3）。 平移值存储在第三列的前两个元素。 |
| `identity` | `function` | `function identity(out: Mat3f): Mat3f` | 将矩阵重置为单位矩阵。 |
| `invert` | `function` | `function invert(out: Mat3f, a: Mat3f): Mat3f \| null` | 3x3 矩阵求逆。 使用伴随矩阵法：adj(A) / det(A)。若行列式接近零则返回 null。 |
| `multiply` | `function` | `function multiply(out: Mat3f, a: Mat3f, b: Mat3f): Mat3f` | 3x3 矩阵乘法：out = a × b。 列主序下，out 的第 j 列 = a × b 的第 j 列。 |
| `normalFromMat4` | `function` | `function normalFromMat4(out: Mat3f, a: Mat4f): Mat3f \| null` | 从 4x4 矩阵计算法线变换矩阵（逆转置的左上角 3x3）。 法线不能直接用模型矩阵变换（非均匀缩放时方向会歪）， 需要使用 (M^-1)^T 即模型矩阵逆的转置。 |
| `transpose` | `function` | `function transpose(out: Mat3f, a: Mat3f): Mat3f` | 3x3 矩阵转置。 列主序下转置即交换 m[i][j] 和 m[j][i]。 |
| `Mat3f` | `type` | `type Mat3f = Float32Array` | Float32 3x3 矩阵，列主序，长度为 9 的 Float32Array |
| `Mat4f` | `type` | `type Mat4f = Float32Array` | Float32 4x4 矩阵类型前向声明（fromMat4/normalFromMat4 用） |
| `Vec2f` | `type` | `type Vec2f = Float32Array` | Float32 二维向量类型前向声明（fromScaling/fromTranslation 用） |

### `mat4` `namespace`

math/mat4.ts — 4x4 矩阵运算（列主序 Column-Major，Float32 版本）
引擎最关键的数学模块，用于 MVP 变换、投影、视图矩阵等
列主序索引（与 WGSL mat4x4<f32> 内存布局一致）：

```ts
export * as mat4 from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/mat4.ts#L1`](../../src/packages/core/src/math/mat4.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `clone` | `function` | `function clone(a: Mat4f): Mat4f` | 克隆矩阵（分配新内存）。 仅在需要独立副本时调用，热路径应使用 copy 到预分配矩阵。 |
| `copy` | `function` | `function copy(out: Mat4f, a: Mat4f): Mat4f` | 将矩阵 a 的值复制到 out 中。 |
| `create` | `function` | `function create(): Mat4f` | 创建一个新的 4x4 单位矩阵。 仅在初始化阶段调用。 |
| `determinant` | `function` | `function determinant(a: Mat4f): number` | 计算 4x4 矩阵的行列式。 |
| `fromRotationTranslation` | `function` | `function fromRotationTranslation(out: Mat4f, q: Quatf, v: Vec3f): Mat4f` | 从四元数和平移向量构建变换矩阵。 等价于 T(v) × R(q)，无缩放。 |
| `fromRotationTranslationScale` | `function` | `function fromRotationTranslationScale(out: Mat4f, q: Quatf, v: Vec3f, s: Vec3f): Mat4f` | 从四元数、平移和缩放向量构建完整变换矩阵。 等价于 T(v) × R(q) × S(s)。 |
| `getRotation` | `function` | `function getRotation(out: Quatf, a: Mat4f): Quatf` | 从 4x4 矩阵中提取旋转四元数。 先消除缩放影响（除以列向量长度），再从纯旋转矩阵提取四元数。 使用 Shepperd 方法（数值稳定）。 |
| `getScaling` | `function` | `function getScaling(out: Vec3f, a: Mat4f): Vec3f` | 从 4x4 矩阵中提取各轴缩放因子。 缩放 = 每列向量的长度。 |
| `getTranslation` | `function` | `function getTranslation(out: Vec3f, a: Mat4f): Vec3f` | 从 4x4 矩阵中提取平移分量（列 3 的前 3 个元素）。 |
| `identity` | `function` | `function identity(out: Mat4f): Mat4f` | 将矩阵重置为单位矩阵。 |
| `invert` | `function` | `function invert(out: Mat4f, a: Mat4f): Mat4f \| null` | 4x4 矩阵求逆（伴随矩阵/余子式方法）。 若行列式接近零（\|det\| < 1e-8）则返回 null 表示不可逆。 |
| `lookAt` | `function` | `function lookAt(out: Mat4f, eye: Vec3f, center: Vec3f, up: Vec3f): Mat4f` | 构建视图矩阵（lookAt）。 将世界坐标系变换到相机坐标系：Z 轴朝向 eye→center 的反方向（右手系）。 |
| `multiply` | `function` | `function multiply(out: Mat4f, a: Mat4f, b: Mat4f): Mat4f` | 4x4 矩阵乘法：out = a × b（列主序）。 64 次乘法 + 48 次加法。 支持 out === a 或 out === b（就地运算安全）。 |
| `ortho` | `function` | `function ortho(out: Mat4f, left: number, right: number, bottom: number, top: number, near: number, far: number): Mat4f` | 正交投影矩阵（2D 模式，WebGPU NDC Z[0,1]）。 |
| `perspective` | `function` | `function perspective(out: Mat4f, fovY: number, aspect: number, near: number, far: number): Mat4f` | 标准透视投影矩阵（WebGPU NDC：X[-1,1], Y[-1,1], Z[0,1]）。 注意 WebGPU 的 Z 范围是 [0,1] 而非 OpenGL 的 [-1,1]。 |
| `perspectiveReversedZ` | `function` | `function perspectiveReversedZ(out: Mat4f, fovY: number, aspect: number, near: number, far: number): Mat4f` | Reversed-Z 透视投影矩阵（近平面 → Z=1，远平面 → Z=0）。 反转深度映射可极大提升浮点深度缓冲精度（远处精度提升 ~100 倍）。 配合 depthCompare:'greater' 和 clear 0.0 使用。 |
| `perspectiveReversedZInfinite` | `function` | `function perspectiveReversedZInfinite(out: Mat4f, fovY: number, aspect: number, near: number): Mat4f` | Reversed-Z 无限远透视投影矩阵（far → ∞）。 适用于地球级场景，远裁剪面推到无穷远，结合 Reversed-Z 保证近处精度。 far → ∞ 时 near/(far-near) → 0, near*far/(far-near) → near。 |
| `rotateAxis` | `function` | `function rotateAxis(out: Mat4f, a: Mat4f, rad: number, axis: Vec3f): Mat4f` | 绕任意轴旋转矩阵：out = a × R(axis, rad)。 使用 Rodrigues 旋转公式构造旋转矩阵再乘以 a。 |
| `rotateX` | `function` | `function rotateX(out: Mat4f, a: Mat4f, rad: number): Mat4f` | 绕 X 轴旋转矩阵：out = a × Rx(rad)。 |
| `rotateY` | `function` | `function rotateY(out: Mat4f, a: Mat4f, rad: number): Mat4f` | 绕 Y 轴旋转矩阵：out = a × Ry(rad)。 |
| `rotateZ` | `function` | `function rotateZ(out: Mat4f, a: Mat4f, rad: number): Mat4f` | 绕 Z 轴旋转矩阵：out = a × Rz(rad)。 |
| `scaleBy` | `function` | `function scaleBy(out: Mat4f, a: Mat4f, v: Vec3f): Mat4f` | 对矩阵施加非均匀缩放：out = a × S(v)。 |
| `translate` | `function` | `function translate(out: Mat4f, a: Mat4f, v: Vec3f): Mat4f` | 对矩阵施加平移变换：out = a × T(v)。 等价于在 a 的基础上追加一个平移。 |
| `transpose` | `function` | `function transpose(out: Mat4f, a: Mat4f): Mat4f` | 4x4 矩阵转置。 |
| `Mat4d` | `type` | `type Mat4d = Float64Array` | Float64 4x4 矩阵，列主序，长度为 16 的 Float64Array（CPU 精确计算用） |
| `Mat4f` | `type` | `type Mat4f = Float32Array` | Float32 4x4 矩阵，列主序，长度为 16 的 Float32Array |
| `Quatf` | `type` | `type Quatf = Float32Array` | Float32 四元数 [x,y,z,w]，长度为 4 的 Float32Array |
| `Vec3f` | `type` | `type Vec3f = Float32Array` | Float32 三维向量，长度为 3 的 Float32Array |

### `quat` `namespace`

math/quat.ts — 四元数运算（Float32 版本）
存储格式 [x, y, z, w]，Hamilton 约定，Float32Array 长度 4
用于 3D 旋转、球面线性插值（slerp）、相机控制等

```ts
export * as quat from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/quat.ts#L1`](../../src/packages/core/src/math/quat.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `conjugate` | `function` | `function conjugate(out: Quatf, a: Quatf): Quatf` | 四元数共轭：q* = [-x, -y, -z, w]。 对于单位四元数，共轭等于逆。 |
| `create` | `function` | `function create(): Quatf` | 创建一个新的四元数（默认为单位四元数 [0,0,0,1]）。 仅在初始化阶段调用。 |
| `dot` | `function` | `function dot(a: Quatf, b: Quatf): number` | 计算两个四元数的点积。 dot(a,b) = cos(两旋转之间半角)，用于判断旋转相似度。 |
| `equals` | `function` | `function equals(a: Quatf, b: Quatf, epsilon: number = 1e-6): boolean` | 判断两个四元数是否在误差范围内相等。 注意：q 和 -q 表示相同旋转，此函数不处理此等价关系。 |
| `fromAxisAngle` | `function` | `function fromAxisAngle(out: Quatf, axis: Vec3f, rad: number): Quatf` | 从旋转轴和角度构建四元数。 q = [axis * sin(angle/2), cos(angle/2)] |
| `fromEuler` | `function` | `function fromEuler(out: Quatf, yaw: number, pitch: number, roll: number): Quatf` | 从欧拉角（yaw/pitch/roll）构建四元数。 旋转顺序为 ZYX（先 roll，再 pitch，最后 yaw）。 所有角度单位为弧度。 |
| `fromMat3` | `function` | `function fromMat3(out: Quatf, m: Mat3f): Quatf` | 从 3x3 旋转矩阵（列主序）提取四元数。 使用 Shepperd 方法，选择对角线最大元素的分支以保证数值稳定。  列主序 3x3 索引： \| m[0] m[3] m[6] \| \| m[1] m[4] m[7] \| \| m[2] m[5] m[8] \| |
| `identity` | `function` | `function identity(out: Quatf): Quatf` | 将四元数重置为单位四元数（无旋转）。 |
| `invert` | `function` | `function invert(out: Quatf, a: Quatf): Quatf` | 四元数求逆：q^-1 = q* / \|q\|²。 对于单位四元数，等同于共轭。 |
| `length` | `function` | `function length(a: Quatf): number` | 计算四元数的长度（模）。 单位四元数的长度应为 1。 |
| `lerp` | `function` | `function lerp(out: Quatf, a: Quatf, b: Quatf, t: number): Quatf` | 四元数线性插值（Lerp）然后归一化（NLerp）。 比 slerp 更快，但插值速度不恒定。适用于小角度或不需要恒速的场景。 |
| `multiply` | `function` | `function multiply(out: Quatf, a: Quatf, b: Quatf): Quatf` | 四元数乘法：out = a × b（Hamilton 乘积）。 表示先旋转 b 再旋转 a 的复合旋转。 支持 out === a 或 out === b。 |
| `normalize` | `function` | `function normalize(out: Quatf, a: Quatf): Quatf` | 将四元数归一化为单位四元数。 累积旋转运算后四元数可能漂移，需要定期归一化。 |
| `rotateVec3` | `function` | `function rotateVec3(out: Vec3f, q: Quatf, v: Vec3f): Vec3f` | 用四元数旋转 3D 向量：v' = q × v × q*。 使用优化公式避免完整的四元数乘法链。 |
| `slerp` | `function` | `function slerp(out: Quatf, a: Quatf, b: Quatf, t: number): Quatf` | 球面线性插值（Slerp）：在两个四元数之间进行恒速旋转插值。 t=0 返回 a，t=1 返回 b。 自动处理 dot<0 的情况（取短弧）。 |
| `Mat3f` | `type` | `type Mat3f = Float32Array` | Float32 3x3 矩阵（列主序），长度为 9 的 Float32Array |
| `Quatf` | `type` | `type Quatf = Float32Array` | Float32 四元数 [x,y,z,w]，长度为 4 的 Float32Array |
| `Vec3f` | `type` | `type Vec3f = Float32Array` | Float32 三维向量，长度为 3 的 Float32Array |

### `trigonometry` `namespace`

math/trigonometry.ts — 三角函数工具
GIS 引擎中度/弧度转换、角度归一化等高频操作
所有常量和函数零依赖，纯函数，可 tree-shake

```ts
export * as trigonometry from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/trigonometry.ts#L1`](../../src/packages/core/src/math/trigonometry.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `angleDiff` | `function` | `function angleDiff(a: number, b: number): number` | 计算两个角度之间的最短差值。 结果在 [-π, π] 范围内，正值表示从 a 到 b 逆时针转动。 用于旋转动画插值时选择最短路径。 |
| `atan2Deg` | `function` | `function atan2Deg(y: number, x: number): number` | 计算 atan2 并返回结果为度数。 方便 GIS 场景中直接用度数表示方位角。 |
| `degToRad` | `function` | `function degToRad(deg: number): number` | 将角度从度转换为弧度。 GIS 中经纬度常以度为单位，GPU/数学计算需要弧度。 |
| `normalizeAngle` | `function` | `function normalizeAngle(rad: number): number` | 将角度归一化到 [-π, π] 范围。 处理旋转累积导致的角度溢出，保证比较和插值的一致性。 |
| `radToDeg` | `function` | `function radToDeg(rad: number): number` | 将角度从弧度转换为度。 |
| `wrapLatitude` | `function` | `function wrapLatitude(lat: number): number` | 将纬度钳位到 [-90, 90] 范围。 纬度不能"环绕"（到了极点就停止），只能钳位。 |
| `wrapLongitude` | `function` | `function wrapLongitude(lng: number): number` | 将经度归一化到 [-180, 180] 范围。 处理跨越日期变更线（±180°）的情况。 |
| `DEG_TO_RAD` | `const` | `const DEG_TO_RAD: number` | 度到弧度的转换因子：π/180 ≈ 0.017453292519943295 |
| `EPSILON` | `const` | `const EPSILON: number = 1e-6` | 浮点比较容差，用于判断两个角度是否"足够接近" |
| `HALF_PI` | `const` | `const HALF_PI: number` | π/2（四分之一圆周，直角），≈ 1.5707963267948966 |
| `RAD_TO_DEG` | `const` | `const RAD_TO_DEG: number` | 弧度到度的转换因子：180/π ≈ 57.29577951308232 |
| `TWO_PI` | `const` | `const TWO_PI: number` | 2π（一个完整圆周），≈ 6.283185307179586 |

### `vec2` `namespace`

math/vec2.ts — 2D 向量运算（Float32 版本）
所有函数采用 out 参数模式，零内存分配（create/fromArray 除外）
TypedArray 底层存储，直传 GPU Buffer，零 GC 压力

```ts
export * as vec2 from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/vec2.ts#L1`](../../src/packages/core/src/math/vec2.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `add` | `function` | `function add(out: Vec2f, a: Vec2f, b: Vec2f): Vec2f` | 逐分量相加：out = a + b。 |
| `copy` | `function` | `function copy(out: Vec2f, a: Vec2f): Vec2f` | 将向量 a 的值复制到 out 中。 用于在不分配新内存的情况下保存向量快照。 |
| `create` | `function` | `function create(x: number = 0, y: number = 0): Vec2f` | 创建一个新的 2D 向量。 这是唯一允许 new Float32Array 的地方——用于初始化阶段，不在热路径调用。 |
| `distance` | `function` | `function distance(a: Vec2f, b: Vec2f): number` | 计算两点之间的欧几里得距离。 |
| `dot` | `function` | `function dot(a: Vec2f, b: Vec2f): number` | 计算两个 2D 向量的点积（内积）。 点积 = \|a\|\|b\|cos(θ)，可用于判断方向关系。 |
| `equals` | `function` | `function equals(a: Vec2f, b: Vec2f, epsilon: number = 1e-6): boolean` | 判断两个向量是否在误差范围内相等。 使用逐分量绝对误差比较，适用于浮点精度场景。 |
| `fromArray` | `function` | `function fromArray(arr: ArrayLike<number>, offset: number = 0): Vec2f` | 从任意类数组中提取 2 个连续元素构造 Vec2f。 常用于从交错顶点数组中提取坐标。 |
| `length` | `function` | `function length(a: Vec2f): number` | 计算 2D 向量的欧几里得长度（模）。 内部使用 Math.sqrt，如果只需比较大小请用 squaredLength 避免开方。 |
| `lerp` | `function` | `function lerp(out: Vec2f, a: Vec2f, b: Vec2f, t: number): Vec2f` | 线性插值（Lerp）：out = a + t * (b - a)。 t=0 返回 a，t=1 返回 b，t=0.5 返回中点。 |
| `max` | `function` | `function max(out: Vec2f, a: Vec2f, b: Vec2f): Vec2f` | 逐分量取最大值：out[i] = max(a[i], b[i])。 常用于计算 AABB 包围盒的最大角点。 |
| `min` | `function` | `function min(out: Vec2f, a: Vec2f, b: Vec2f): Vec2f` | 逐分量取最小值：out[i] = min(a[i], b[i])。 常用于计算 AABB 包围盒的最小角点。 |
| `multiply` | `function` | `function multiply(out: Vec2f, a: Vec2f, b: Vec2f): Vec2f` | 逐分量相乘（Hadamard 积）：out[i] = a[i] * b[i]。 注意这不是点积，而是逐元素乘法。 |
| `negate` | `function` | `function negate(out: Vec2f, a: Vec2f): Vec2f` | 取反：out = -a，即每个分量取负。 |
| `normalize` | `function` | `function normalize(out: Vec2f, a: Vec2f): Vec2f` | 将向量归一化为单位向量（长度为 1）。 若输入接近零向量（长度 < 1e-6），则输出零向量以避免 NaN。 |
| `rotate` | `function` | `function rotate(out: Vec2f, a: Vec2f, rad: number): Vec2f` | 将 2D 向量绕原点旋转指定弧度。 使用 2D 旋转矩阵公式：   x' = x*cos(θ) - y*sin(θ)   y' = x*sin(θ) + y*cos(θ) |
| `scale` | `function` | `function scale(out: Vec2f, a: Vec2f, s: number): Vec2f` | 标量缩放：out = a * s。 将向量每个分量乘以标量 s。 |
| `set` | `function` | `function set(out: Vec2f, x: number, y: number): Vec2f` | 用标量值设置向量的各分量。 |
| `squaredDistance` | `function` | `function squaredDistance(a: Vec2f, b: Vec2f): number` | 计算两点之间距离的平方。 避免 sqrt 开销，适用于距离比较排序。 |
| `squaredLength` | `function` | `function squaredLength(a: Vec2f): number` | 计算 2D 向量长度的平方。 避免 sqrt 开销，适用于距离比较等场景。 |
| `sub` | `function` | `function sub(out: Vec2f, a: Vec2f, b: Vec2f): Vec2f` | 逐分量相减：out = a - b。 |
| `transformMat3` | `function` | `function transformMat3(out: Vec2f, a: Vec2f, m: Mat3f): Vec2f` | 用 3x3 矩阵变换 2D 向量（齐次坐标 w=1）。 矩阵为列主序存储，适用于 2D 仿射变换（平移、旋转、缩放、错切）。  列主序 3x3 矩阵索引： \| m[0] m[3] m[6] \| \| m[1] m[4] m[7] \| \| m[2] m[5] m[8] \|  齐次坐标：[x, y, 1] * M = [x', y', w']，最终 x''/=w', y''/=w' |
| `Mat3f` | `type` | `type Mat3f = Float32Array` | 3x3 矩阵类型前向声明（transformMat3 用），列主序 Float32Array 长度 9 |
| `Vec2d` | `type` | `type Vec2d = Float64Array` | Float64 二维向量，长度为 2 的 Float64Array（CPU 精确计算用） |
| `Vec2f` | `type` | `type Vec2f = Float32Array` | Float32 二维向量，长度为 2 的 Float32Array |

### `vec3` `namespace`

math/vec3.ts — 3D 向量运算（Float32 版本）
所有函数采用 out 参数模式，零内存分配（create/fromArray 除外）
TypedArray 底层存储，与 WGSL vec3<f32> 内存布局对齐

```ts
export * as vec3 from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/vec3.ts#L1`](../../src/packages/core/src/math/vec3.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `add` | `function` | `function add(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 逐分量相加：out = a + b。 |
| `copy` | `function` | `function copy(out: Vec3f, a: Vec3f): Vec3f` | 将向量 a 的值复制到 out 中。 |
| `create` | `function` | `function create(x: number = 0, y: number = 0, z: number = 0): Vec3f` | 创建一个新的 3D 向量。 仅在初始化阶段调用，热路径应复用预分配的向量。 |
| `cross` | `function` | `function cross(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 计算两个 3D 向量的叉积（Cross Product）。 结果向量垂直于 a 和 b 所在平面，方向遵循右手定则。 |
| `distance` | `function` | `function distance(a: Vec3f, b: Vec3f): number` | 计算两点之间的欧几里得距离。 |
| `dot` | `function` | `function dot(a: Vec3f, b: Vec3f): number` | 计算两个 3D 向量的点积。 结果为标量，等于 \|a\|\|b\|cos(θ)。 |
| `equals` | `function` | `function equals(a: Vec3f, b: Vec3f, epsilon: number = 1e-6): boolean` | 判断两个向量是否在误差范围内相等。 |
| `fromArray` | `function` | `function fromArray(arr: ArrayLike<number>, offset: number = 0): Vec3f` | 从任意类数组中提取 3 个连续元素构造 Vec3f。 用于从交错顶点数据或平铺坐标数组中提取 3D 坐标。 |
| `length` | `function` | `function length(a: Vec3f): number` | 计算 3D 向量的欧几里得长度（模）。 |
| `lerp` | `function` | `function lerp(out: Vec3f, a: Vec3f, b: Vec3f, t: number): Vec3f` | 线性插值：out = a + t * (b - a)。 |
| `max` | `function` | `function max(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 逐分量取最大值。 |
| `min` | `function` | `function min(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 逐分量取最小值。 |
| `multiply` | `function` | `function multiply(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 逐分量相乘（Hadamard 积）。 |
| `negate` | `function` | `function negate(out: Vec3f, a: Vec3f): Vec3f` | 取反：out = -a。 |
| `normalize` | `function` | `function normalize(out: Vec3f, a: Vec3f): Vec3f` | 将向量归一化为单位向量（长度为 1）。 若输入接近零向量（长度 < 1e-6），则输出零向量以避免 NaN。 |
| `scale` | `function` | `function scale(out: Vec3f, a: Vec3f, s: number): Vec3f` | 标量缩放：out = a * s。 |
| `set` | `function` | `function set(out: Vec3f, x: number, y: number, z: number): Vec3f` | 用标量值设置向量的各分量。 |
| `squaredDistance` | `function` | `function squaredDistance(a: Vec3f, b: Vec3f): number` | 计算两点之间距离的平方。 |
| `squaredLength` | `function` | `function squaredLength(a: Vec3f): number` | 计算 3D 向量长度的平方。 避免 sqrt 开销，适用于距离比较场景。 |
| `sub` | `function` | `function sub(out: Vec3f, a: Vec3f, b: Vec3f): Vec3f` | 逐分量相减：out = a - b。 |
| `transformMat4` | `function` | `function transformMat4(out: Vec3f, a: Vec3f, m: Mat4f): Vec3f` | 用 4x4 列主序矩阵变换 3D 向量（齐次坐标 w=1，带透视除法）。 适用于 MVP 变换后的顶点投影。  列主序 4x4 矩阵索引： \| m[0]  m[4]  m[8]   m[12] \| \| m[1]  m[5]  m[9]   m[13] \| \| m[2]  m[6]  m[10]  m[14] \| \| m[3]  m[7]  m[11]  m[15] \| |
| `transformQuat` | `function` | `function transformQuat(out: Vec3f, a: Vec3f, q: Quatf): Vec3f` | 用四元数旋转 3D 向量。 使用优化公式 v' = v + 2w(q×v) + 2(q×(q×v))，避免构造旋转矩阵。 q = [x, y, z, w]（Hamilton 约定） |
| `Mat4f` | `type` | `type Mat4f = Float32Array` | 4x4 矩阵类型前向声明（transformMat4 用），列主序 Float32Array 长度 16 |
| `Quatf` | `type` | `type Quatf = Float32Array` | 四元数类型前向声明（transformQuat 用），Float32Array 长度 4 [x,y,z,w] |
| `Vec3d` | `type` | `type Vec3d = Float64Array` | Float64 三维向量，长度为 3 的 Float64Array（CPU 精确计算用） |
| `Vec3f` | `type` | `type Vec3f = Float32Array` | Float32 三维向量，长度为 3 的 Float32Array |

### `vec4` `namespace`

math/vec4.ts — 4D 向量运算（Float32 版本）
用于齐次坐标、颜色 RGBA、视锥体平面等场景
所有函数采用 out 参数模式，零内存分配（create/fromArray 除外）

```ts
export * as vec4 from '@gis-forge/core'
```

源码定位: [`src/packages/core/src/math/vec4.ts#L1`](../../src/packages/core/src/math/vec4.ts#L1)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `add` | `function` | `function add(out: Vec4f, a: Vec4f, b: Vec4f): Vec4f` | 逐分量相加：out = a + b。 |
| `copy` | `function` | `function copy(out: Vec4f, a: Vec4f): Vec4f` | 将向量 a 的值复制到 out 中。 |
| `create` | `function` | `function create(x: number = 0, y: number = 0, z: number = 0, w: number = 0): Vec4f` | 创建一个新的 4D 向量。 仅在初始化阶段调用，热路径应复用预分配的向量。 |
| `dot` | `function` | `function dot(a: Vec4f, b: Vec4f): number` | 计算两个 4D 向量的点积。 |
| `equals` | `function` | `function equals(a: Vec4f, b: Vec4f, epsilon: number = 1e-6): boolean` | 判断两个向量是否在误差范围内相等。 |
| `fromArray` | `function` | `function fromArray(arr: ArrayLike<number>, offset: number = 0): Vec4f` | 从任意类数组中提取 4 个连续元素构造 Vec4f。 |
| `length` | `function` | `function length(a: Vec4f): number` | 计算 4D 向量的欧几里得长度。 |
| `lerp` | `function` | `function lerp(out: Vec4f, a: Vec4f, b: Vec4f, t: number): Vec4f` | 线性插值：out = a + t * (b - a)。 |
| `multiply` | `function` | `function multiply(out: Vec4f, a: Vec4f, b: Vec4f): Vec4f` | 逐分量相乘（Hadamard 积）。 |
| `negate` | `function` | `function negate(out: Vec4f, a: Vec4f): Vec4f` | 取反：out = -a。 |
| `normalize` | `function` | `function normalize(out: Vec4f, a: Vec4f): Vec4f` | 将向量归一化为单位向量。 若输入接近零向量，输出零向量以避免 NaN。 |
| `scale` | `function` | `function scale(out: Vec4f, a: Vec4f, s: number): Vec4f` | 标量缩放：out = a * s。 |
| `set` | `function` | `function set(out: Vec4f, x: number, y: number, z: number, w: number): Vec4f` | 用标量值设置向量的各分量。 |
| `squaredLength` | `function` | `function squaredLength(a: Vec4f): number` | 计算 4D 向量长度的平方。 |
| `sub` | `function` | `function sub(out: Vec4f, a: Vec4f, b: Vec4f): Vec4f` | 逐分量相减：out = a - b。 |
| `transformMat4` | `function` | `function transformMat4(out: Vec4f, a: Vec4f, m: Mat4f): Vec4f` | 用 4x4 列主序矩阵变换 4D 向量：out = M * a。 不做透视除法（保留齐次坐标 w 分量）。 |
| `Mat4f` | `type` | `type Mat4f = Float32Array` | 4x4 矩阵类型前向声明（transformMat4 用），列主序 Float32Array 长度 16 |
| `Vec4d` | `type` | `type Vec4d = Float64Array` | Float64 四维向量，长度为 4 的 Float64Array（CPU 精确计算用） |
| `Vec4f` | `type` | `type Vec4f = Float32Array` | Float32 四维向量，长度为 4 的 Float32Array |

### `ASTRONOMICAL_UNIT_METRES` `const`

IAU 2012 astronomical unit, exact metres.

```ts
const ASTRONOMICAL_UNIT_METRES: 149597870700 = 149597870700
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L9`](../../src/packages/core/src/geo/celestial-orbits.ts#L9)

### `CHUNK_THRESHOLD` `const`

触发分块剖分的顶点数阈值（不含孔洞时外环顶点数）。
超过该值时启用四象限裁剪 + 分块 earcut，以降低单次 earcut 的 CPU 峰值。

```ts
const CHUNK_THRESHOLD: 10000 = 10000
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L20`](../../src/packages/core/src/algorithm/earcut.ts#L20)

### `DEVELOPER_HINTS` `const`

为每个 {@link GeoForgeErrorCode} 预置的排查提示映射。
Key 为错误码字符串值。

```ts
const DEVELOPER_HINTS: ReadonlyMap<string, DeveloperHint>
```

源码定位: [`src/packages/core/src/infra/errors.ts#L186`](../../src/packages/core/src/infra/errors.ts#L186)

### `earcutChunkedStats` `const`

最近一次 `earcutChunked` 调用的统计（模块级单例，便于调用方读取而无需闭包）。

```ts
const earcutChunkedStats: { chunkCount, totalVertices, triangulationTimeMs, mergedVertices }
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L59`](../../src/packages/core/src/algorithm/earcut.ts#L59)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `chunkCount` | `property` | `chunkCount: 0` |  |
| `totalVertices` | `property` | `totalVertices: 0` |  |
| `triangulationTimeMs` | `property` | `triangulationTimeMs: 0` |  |
| `mergedVertices` | `property` | `mergedVertices: null` |  |

### `EARTH_CIRCUMFERENCE` `const`

地球赤道周长（米）。
由 WGS84 长半轴计算：C = 2π × a ≈ 40075016.686 米。
这也是 Web Mercator 投影在缩放级别 0 时的世界宽度（米）。

```ts
const EARTH_CIRCUMFERENCE: number
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L64`](../../src/packages/core/src/geo/mercator.ts#L64)

### `GeoForgeErrorCode` `const`

引擎统一错误码字面量表。
值字符串为稳定标识符，可用于遥测与国际化 key。

```ts
const GeoForgeErrorCode: { EFFECT_ASSET_LOAD_FAILED, INVALID_PERFORMANCE_BUDGET, INVALID_PERFORMANCE_QUALITY, INVALID_PERFORMANCE_STATS, PERFORMANCE_ACTION_FAILED, …+36 }
```

源码定位: [`src/packages/core/src/infra/errors.ts#L13`](../../src/packages/core/src/infra/errors.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `EFFECT_ASSET_LOAD_FAILED` | `property` | `EFFECT_ASSET_LOAD_FAILED: 'DATA_EFFECT_ASSET_LOAD'` | A requested effects asset could not be loaded, decoded, validated or uploaded. |
| `INVALID_PERFORMANCE_BUDGET` | `property` | `INVALID_PERFORMANCE_BUDGET: 'CONFIG_INVALID_BUDGET'` | Performance budget contains invalid limits. |
| `INVALID_PERFORMANCE_QUALITY` | `property` | `INVALID_PERFORMANCE_QUALITY: 'CONFIG_INVALID_QUALITY'` | Runtime performance quality name is unsupported. |
| `INVALID_PERFORMANCE_STATS` | `property` | `INVALID_PERFORMANCE_STATS: 'CONFIG_INVALID_STATS'` | Performance measurement has invalid units or values. |
| `PERFORMANCE_ACTION_FAILED` | `property` | `PERFORMANCE_ACTION_FAILED: 'RUNTIME_PERFORMANCE_ACTION'` | A registered performance capability could not be applied/restored. |
| `INVALID_EFFECTS_CONFIG` | `property` | `INVALID_EFFECTS_CONFIG: 'CONFIG_INVALID_EFFECTS'` | An effects target has an unknown field, invalid structure, enum or numeric range. |
| `INVALID_SIMULATION_TIME` | `property` | `INVALID_SIMULATION_TIME: 'CONFIG_INVALID_SIMULATION_TIME'` | UTC timestamp, clock rate or scheduler interval is invalid. |
| `INVALID_CELESTIAL_INPUT` | `property` | `INVALID_CELESTIAL_INPUT: 'CONFIG_INVALID_CELESTIAL_INPUT'` | Invalid celestial vector, observer or astronomical time argument. |
| `INVALID_STENCIL_CONFIG` | `property` | `INVALID_STENCIL_CONFIG: 'CONFIG_INVALID_STENCIL'` | Stencil attachment options, ownership or pass load operation is invalid. |
| `INVALID_RENDER_GRAPH` | `property` | `INVALID_RENDER_GRAPH: 'CONFIG_INVALID_RENDER_GRAPH'` | Render graph resource descriptions or queue ownership conflict. |
| `INVALID_POST_EFFECT` | `property` | `INVALID_POST_EFFECT: 'CONFIG_INVALID_POST_EFFECT'` | A depth-consuming post effect has invalid inputs or lifecycle state. |
| `INVALID_FOG_CONFIG` | `property` | `INVALID_FOG_CONFIG: 'CONFIG_INVALID_FOG'` | Distance fog configuration or frame depth metadata is invalid. |
| `INVALID_COMPOSITOR_CONFIG` | `property` | `INVALID_COMPOSITOR_CONFIG: 'CONFIG_INVALID_COMPOSITOR'` | Compositor inputs, attachments or submission lifecycle is invalid. |
| `SUBMISSION_FAILED` | `property` | `SUBMISSION_FAILED: 'GPU_SUBMISSION_FAILED'` | GPU queue completion failed for an encoded rendering operation. |
| `INVALID_DEPTH_CONFIG` | `property` | `INVALID_DEPTH_CONFIG: 'CONFIG_INVALID_DEPTH'` | Depth attachment policy contains an invalid option or missing device. |
| `TEXTURE_CREATE_FAILED` | `property` | `TEXTURE_CREATE_FAILED: 'GPU_TEXTURE_CREATE'` | A managed texture or its default view could not be created. |
| `INVALID_SHADOW_CONFIG` | `property` | `INVALID_SHADOW_CONFIG: 'CONFIG_INVALID_SHADOW'` | Shadow quality, bias, or attachment configuration is invalid. |
| `RESOURCE_DESTROYED` | `property` | `RESOURCE_DESTROYED: 'GPU_RESOURCE_DESTROYED'` | A GPU service or pass was used after its resources were released. |
| `RESOURCE_CREATE_FAILED` | `property` | `RESOURCE_CREATE_FAILED: 'GPU_RESOURCE_CREATE'` | A group of GPU resources could not be fully allocated, uploaded or bound. |
| `UNSUPPORTED_OPERATION` | `property` | `UNSUPPORTED_OPERATION: 'CONFIG_UNSUPPORTED_OPERATION'` | The requested operation has no supported implementation in this configuration. |
| `REVERSED_Z_REQUIRED` | `property` | `REVERSED_Z_REQUIRED: 'CONFIG_REVERSED_Z_REQUIRED'` | Scene rendering cannot disable reversed depth. |
| `INVALID_PROJECTION` | `property` | `INVALID_PROJECTION: 'CONFIG_INVALID_PROJECTION'` | Projection inputs or depth values cannot produce a valid matrix/position. |
| `READBACK_FAILED` | `property` | `READBACK_FAILED: 'GPU_READBACK_FAILED'` | GPU readback failed or its source/range cannot be copied. |
| `READBACK_CANCELLED` | `property` | `READBACK_CANCELLED: 'GPU_READBACK_CANCELLED'` | A pending GPU readback was explicitly cancelled by its owner. |
| `DEVICE_LOST` | `property` | `DEVICE_LOST: 'GPU_DEVICE_LOST'` | WebGPU 设备丢失（上下文需重建） |
| `SHADER_COMPILE_FAILED` | `property` | `SHADER_COMPILE_FAILED: 'GPU_SHADER_COMPILE'` | WGSL 或管线编译失败 |
| `BUFFER_OOM` | `property` | `BUFFER_OOM: 'GPU_BUFFER_OOM'` | GPU 缓冲区分配失败或超出限制 |
| `TEXTURE_SIZE_EXCEEDED` | `property` | `TEXTURE_SIZE_EXCEEDED: 'GPU_TEXTURE_SIZE'` | 纹理尺寸超过硬件或实现上限 |
| `TILE_LOAD_FAILED` | `property` | `TILE_LOAD_FAILED: 'DATA_TILE_LOAD'` | 瓦片网络或 I/O 加载失败 |
| `TILE_DECODE_FAILED` | `property` | `TILE_DECODE_FAILED: 'DATA_TILE_DECODE'` | 瓦片字节解码失败 |
| `GEOJSON_PARSE_FAILED` | `property` | `GEOJSON_PARSE_FAILED: 'DATA_GEOJSON_PARSE'` | GeoJSON 文本解析失败 |
| `SOURCE_NOT_FOUND` | `property` | `SOURCE_NOT_FOUND: 'DATA_SOURCE_NOT_FOUND'` | 引用的数据源不存在或未注册 |
| `INVALID_LAYER_SPEC` | `property` | `INVALID_LAYER_SPEC: 'CONFIG_INVALID_LAYER'` | 图层规范字段缺失或类型不合法 |
| `UNKNOWN_PROJECTION` | `property` | `UNKNOWN_PROJECTION: 'CONFIG_UNKNOWN_PROJECTION'` | 投影标识无法识别 |
| `UNKNOWN_LAYER_TYPE` | `property` | `UNKNOWN_LAYER_TYPE: 'CONFIG_UNKNOWN_LAYER_TYPE'` | 图层类型未注册 |
| `EXTENSION_INIT_FAILED` | `property` | `EXTENSION_INIT_FAILED: 'EXT_INIT_FAILED'` | 扩展初始化失败 |
| `EXTENSION_RENDER_FAILED` | `property` | `EXTENSION_RENDER_FAILED: 'EXT_RENDER_FAILED'` | 扩展渲染阶段失败 |
| `EXTENSION_DISABLED` | `property` | `EXTENSION_DISABLED: 'EXT_DISABLED'` | 扩展因安全策略被禁用 |
| `WORKER_CRASH` | `property` | `WORKER_CRASH: 'WORKER_CRASH'` | Worker 进程崩溃或被终止 |
| `WORKER_TIMEOUT` | `property` | `WORKER_TIMEOUT: 'WORKER_TIMEOUT'` | Worker 任务超时 |
| `WORKER_QUEUE_FULL` | `property` | `WORKER_QUEUE_FULL: 'WORKER_QUEUE_FULL'` | 没有空闲 Worker 且等待队列已满，任务尚未接收。 |

### `LUNAR_RADIUS_METRES` `const`

NASA PCK00011 mean lunar radius, metres.

```ts
const LUNAR_RADIUS_METRES: 1737400 = 1737400
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L13`](../../src/packages/core/src/geo/celestial-orbits.ts#L13)

### `MAX_LATITUDE` `const`

Web Mercator 投影的最大纬度（度）。
超过此纬度，墨卡托投影 Y 值趋向无穷大。
精确值 = atan(sinh(π)) × (180/π) ≈ 85.051128779806604°。
这使得缩放级别 0 的世界地图是一个正方形。

```ts
const MAX_LATITUDE: number = 85.051128779806604
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L72`](../../src/packages/core/src/geo/mercator.ts#L72)

### `SOLAR_RADIUS_METRES` `const`

IAU 2015 nominal solar radius, metres.

```ts
const SOLAR_RADIUS_METRES: 695700000 = 695700000
```

源码定位: [`src/packages/core/src/geo/celestial-orbits.ts#L11`](../../src/packages/core/src/geo/celestial-orbits.ts#L11)

### `TILE_SIZE` `const`

默认瓦片尺寸（像素）。
512×512 是现代矢量瓦片的标准尺寸（Mapbox GL / MapLibre GL）。
比传统的 256 像素更高效：同等视觉效果下瓦片数量减半。

```ts
const TILE_SIZE: number = 512
```

源码定位: [`src/packages/core/src/geo/mercator.ts#L57`](../../src/packages/core/src/geo/mercator.ts#L57)

### `WGS84_A` `const`

WGS84 长半轴（赤道半径），单位：米。定义值，无误差

```ts
const WGS84_A: number = 6378137.0
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L26`](../../src/packages/core/src/geo/ellipsoid.ts#L26)

### `WGS84_B` `const`

WGS84 短半轴（极半径），单位：米。
由 b = a × (1 - f) 精确推导而来，值 ≈ 6356752.314245179

```ts
const WGS84_B: number = 6356752.314245179
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L32`](../../src/packages/core/src/geo/ellipsoid.ts#L32)

### `WGS84_E2` `const`

WGS84 第一偏心率的平方 e² = 2f - f²，无量纲。
值 ≈ 0.00669437999014，描述椭球体偏离正球体的程度

```ts
const WGS84_E2: number
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L44`](../../src/packages/core/src/geo/ellipsoid.ts#L44)

### `WGS84_F` `const`

WGS84 扁率（flattening），无量纲。
定义值 f = 1 / 298.257223563

```ts
const WGS84_F: number
```

源码定位: [`src/packages/core/src/geo/ellipsoid.ts#L38`](../../src/packages/core/src/geo/ellipsoid.ts#L38)

### `AnimationOptions` `interface`

通用动画选项。
用于 easeTo、zoomTo、rotateTo 等简单过渡动画。
相比 FlyToOptions 更轻量，不含飞行曲线参数。

```ts
interface AnimationOptions
```

源码定位: [`src/packages/core/src/types/events.ts#L300`](../../src/packages/core/src/types/events.ts#L300)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `duration` | `property` | `readonly duration?: number` | 动画持续时间。 单位：毫秒（ms）。 可选，默认 300ms。 设为 0 可立即生效（无动画）。 范围 [0, +∞)。 |
| `easing` | `property` | `readonly easing?: (t: number) => number` | 缓动函数。 接受参数 t（归一化时间 [0, 1]），返回进度值 [0, 1]。 可选，默认 ease-out（三次贝塞尔）。 |

**示例**:

```ts
map.easeTo({
  duration: 500,
  easing: (t) => t,  // 线性
});
```

### `BBox2D` `interface`

2D 包围盒（Bounding Box）。
在地理语境下表示经纬度矩形范围，在投影语境下表示投影坐标矩形范围。

注意：此定义为临时内联版本。BBox2D 的权威定义位于 `math/bbox.ts`，
待该模块创建后，此处将改为从 `math/bbox.ts` re-export。

```ts
interface BBox2D
```

源码定位: [`src/packages/core/src/types/tile.ts#L25`](../../src/packages/core/src/types/tile.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `west` | `property` | `readonly west: number` | 西边界（最小经度或最小 X），单位度或投影单位 |
| `south` | `property` | `readonly south: number` | 南边界（最小纬度或最小 Y），单位度或投影单位 |
| `east` | `property` | `readonly east: number` | 东边界（最大经度或最大 X），单位度或投影单位 |
| `north` | `property` | `readonly north: number` | 北边界（最大纬度或最大 Y），单位度或投影单位 |

**示例**:

```ts
const beijing: BBox2D = {
  west: 116.0, south: 39.5, east: 117.0, north: 40.5
};
```

### `CameraState` `interface`

相机状态快照。
由 CameraController（2D/2.5D/3D）在每帧 UPDATE 阶段计算后生成。
包含相机的地理位置、姿态参数和预计算的变换矩阵。
此为只读快照——修改相机需通过 CameraController 的方法。

**关键设计决策**：
- 旋转角统一使用 `bearing`（非 heading），单位弧度
- 俯仰角 `pitch` 单位弧度
- 矩阵为列主序（Column-Major），与 WGSL mat4x4 对齐
- 位置 `position` 为世界坐标（ECEF 或投影坐标系，取决于投影模式）

```ts
interface CameraState
```

源码定位: [`src/packages/core/src/types/viewport.ts#L103`](../../src/packages/core/src/types/viewport.ts#L103)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `nearPlane` | `property` | `readonly nearPlane?: number` | Actual finite near clip distance used for this camera snapshot, in world units. |
| `farPlane` | `property` | `readonly farPlane?: number` | Actual finite far clip distance used for this camera snapshot, in world units. |
| `targetElevation` | `property` | `readonly targetElevation?: number` | Elevation of the 2.5D orbit target, in rendered metres above sea level. |
| `terrainElevationRange` | `property` | `readonly terrainElevationRange?: readonly [number, number]` | Conservative bounds of the unified terrain surface, after exaggeration, in metres. |
| `center` | `property` | `readonly center: [number, number]` | 相机注视点的经纬度坐标 [longitude, latitude]。 单位：度（°）。 longitude 范围 [-180, 180]，latitude 范围 [-90, 90]。 在 2D 模式下为地图中心点，在 3D 模式下为相机俯视目标点。 |
| `zoom` | `property` | `readonly zoom: number` | 缩放级别。 连续值（支持小数），范围通常 [0, 22]。 z=0 为全球视图，每增加 1 级分辨率翻倍（地面分辨率减半）。 实际最大值受数据源的 maxzoom 限制。 |
| `bearing` | `property` | `readonly bearing: number` | 旋转角 / 方位角（弧度）。 0 = 正北（默认），正值顺时针旋转。 范围 [-π, π] 或 [0, 2π]，引擎内部会归一化。  **注意**：统一使用 `bearing` 名称（非 heading / rotation / azimuth）， 这是审计报告不一致 #3 的修复。 |
| `pitch` | `property` | `readonly pitch: number` | 俯仰角 / 倾斜角（弧度）。 0 = 正俯视（2D 模式），正值向地平线方向倾斜。 2D 模式下固定为 0，2.5D 模式下范围 [0, π/3]（约 0~60°）， 3D 模式下范围 [0, π/2)（0~90°，不含 90° 以避免奇异）。 |
| `viewMatrix` | `property` | `readonly viewMatrix: Float32Array` | 视图矩阵（View Matrix / Camera Matrix）。 将世界坐标变换到相机坐标系（Eye Space）。 Float32Array 长度 16，列主序存储。 由 CameraController 通过 lookAt 或相机姿态参数每帧计算。 |
| `projectionMatrix` | `property` | `readonly projectionMatrix: Float32Array` | 投影矩阵（Projection Matrix）。 将相机坐标变换到裁剪空间（Clip Space）。 Float32Array 长度 16，列主序存储。 2D 模式使用正交投影（ortho），3D 模式使用透视投影（perspective）。 GIS-Forge 默认使用 Reversed-Z 投影以获得更好的深度精度。 |
| `vpMatrix` | `property` | `readonly vpMatrix: Float32Array` | 视图投影矩阵（View-Projection Matrix）。 vpMatrix = projectionMatrix × viewMatrix，将世界坐标直接变换到裁剪空间。 Float32Array 长度 16，列主序存储。 预乘合矩阵避免每个顶点重复矩阵乘法，提升 GPU 顶点着色器性能。 |
| `inverseVPMatrix` | `property` | `readonly inverseVPMatrix: Float32Array` | 视图投影逆矩阵（Inverse View-Projection Matrix）。 将裁剪空间坐标反变换回世界坐标。 Float32Array 长度 16，列主序存储。 用于屏幕坐标→世界坐标反投影（如鼠标拾取、射线投射）。 如果 vpMatrix 不可逆（退化情况），此矩阵为上一帧的有效值。 |
| `position` | `property` | `readonly position: Float32Array` | 相机在世界坐标系中的位置。 Float32Array 长度 3，布局 [x, y, z]。 坐标系取决于投影模式： - 墨卡托投影：投影坐标（米） - Globe 模式：ECEF 坐标（米） 用于距离计算、LOD 判断、大气散射等。 |
| `altitude` | `property` | `readonly altitude: number` | 相机海拔高度（米）。 相机到地球表面（或投影平面）的垂直距离。 2D 模式下由 zoom 换算得出：altitude = earthCircumference / (2^zoom × tileSize)。 3D 模式下为相机实际高度。 范围 (0, +∞)，值越小越接近地面。 |
| `fov` | `property` | `readonly fov: number` | 视场角（Field of View, FOV），单位弧度。 透视投影的垂直视场角。 典型值 π/4（45°）到 π/3（60°）。 2D 正交投影模式下此值无实际意义但仍保留（默认 π/4）。 范围 (0, π)。 |
| `roll` | `property` | `readonly roll: number` | 翻滚角（Roll），单位弧度。 绕相机前方向轴（look direction）的旋转角。 正值为顺时针旋转（从相机后方观察）。 通常为 0（地图应用几乎不使用翻滚）， 仅在特殊 3D 可视化或飞行模拟场景中使用。 范围 [-π, π]。 |

**示例**:

```ts
const camera: CameraState = {
  center: [116.39, 39.91],
  zoom: 12,
  bearing: 0,
  pitch: 0,
  viewMatrix: mat4.create(),
  projectionMatrix: mat4.create(),
  vpMatrix: mat4.create(),
  inverseVPMatrix: mat4.create(),
  position: vec3.create(),
  altitude: 5000,
  fov: Math.PI / 4,
  roll: 0,
};
```

### `CloudDensityProfileOptions` `interface` `@experimental`

Vertical density polynomial copied from the reference cloud layer model.

```ts
interface CloudDensityProfileOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L12`](../../src/packages/core/src/types/globe-effects.ts#L12)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `expTerm` | `property` | `readonly expTerm: number` | Exponential coefficient applied before the height-dependent exponential term. |
| `exponent` | `property` | `readonly exponent: number` | Exponential slope applied to normalized layer height. |
| `linearTerm` | `property` | `readonly linearTerm: number` | Linear coefficient applied to normalized layer height. |
| `constantTerm` | `property` | `readonly constantTerm: number` | Constant density offset for the layer. |

### `CloudLayerOptions` `interface` `@experimental`

One density layer in the weather texture; arrays replace whole layers.

```ts
interface CloudLayerOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L24`](../../src/packages/core/src/types/globe-effects.ts#L24)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Unique, nonempty layer identifier. |
| `channel` | `property` | `readonly channel: 'r' \| 'g' \| 'b' \| 'a'` | Weather density channel; multiple layers may share one channel. |
| `altitude` | `property` | `readonly altitude: number` | Bottom altitude in metres, finite and nonnegative. |
| `height` | `property` | `readonly height: number` | Layer thickness in metres, finite and positive. |
| `densityScale` | `property` | `readonly densityScale: number` | Finite nonnegative multiplier of the reference layer medium density. |
| `coverageScale` | `property` | `readonly coverageScale: number` | Coverage multiplier in [0,1]. |
| `shapeAmount` | `property` | `readonly shapeAmount: number` | Fraction of the coarse shape texture that carves local weather density. |
| `shapeDetailAmount` | `property` | `readonly shapeDetailAmount: number` | Fraction of the detail texture that erodes the coarse cloud body. |
| `weatherExponent` | `property` | `readonly weatherExponent: number` | Exponent applied to the selected weather channel before coverage remap. |
| `shapeAlteringBias` | `property` | `readonly shapeAlteringBias: number` | Semicircle vertical reshaping bias; positive finite values round cloud tops. |
| `coverageFilterWidth` | `property` | `readonly coverageFilterWidth: number` | Weather-density transition width in [0,1]. |
| `densityProfile` | `property` | `readonly densityProfile: CloudDensityProfileOptions` | Height-density profile coefficients evaluated with normalized layer height. |

### `CRSDefinition` `interface`

坐标参考系（CRS）定义。
描述一个坐标系的标识、投影参数、有效范围和计量单位。

```ts
interface CRSDefinition
```

源码定位: [`src/packages/core/src/infra/coordinate.ts#L36`](../../src/packages/core/src/infra/coordinate.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | CRS 标识符，通常为 EPSG 代码（如 "EPSG:4326"） |
| `proj4String` | `property` | `readonly proj4String: string` | Proj4 字符串格式的投影定义。 用于描述投影参数，但本引擎不使用 proj4 库—— 内置的投影（4326/3857）直接用公式实现。 此字段保留用于未来自定义 CRS 的参数传递。 |
| `bounds` | `property` | `readonly bounds: BBox2D` | 该 CRS 的有效范围（在目标 CRS 坐标下的包围盒）。 用于确定投影的有效区域，避免在范围外使用导致畸变。 |
| `unit` | `property` | `readonly unit: 'degrees' \| 'meters'` | 坐标单位。 degrees = 经纬度坐标系，meters = 投影坐标系。 |

### `DeveloperHint` `interface`

与错误码绑定的开发者提示条目。

```ts
interface DeveloperHint
```

源码定位: [`src/packages/core/src/infra/errors.ts#L171`](../../src/packages/core/src/infra/errors.ts#L171)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `code` | `property` | `readonly code: GeoForgeErrorCodeType` | 错误码（与 {@link GeoForgeError.code} 对齐） |
| `message` | `property` | `readonly message: string` | 简短标题或摘要 |
| `suggestion` | `property` | `readonly suggestion: string` | 可执行的排查建议 |
| `docUrl` | `property` | `readonly docUrl?: string` | 可选文档 URL |

### `DeviceRecoveryStatus` `interface`

Device/resource readiness, independent of optional effect readiness.

```ts
interface DeviceRecoveryStatus
```

源码定位: [`src/packages/core/src/types/device-recovery.ts#L2`](../../src/packages/core/src/types/device-recovery.ts#L2)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `state` | `property` | `readonly state: 'idle' \| 'initializing' \| 'ready' \| 'recovering' \| 'error' \| 'destroyed'` | idle before start; error after exhausted retries; destroyed after owner removal. |
| `generation` | `property` | `readonly generation: number` | Monotonic resource generation; zero before the first build. |
| `attempt` | `property` | `readonly attempt: number` | Build attempts in the current initialization/recovery cycle, starting at one. |
| `reason` | `property` | `readonly reason: string \| null` | Actual last failure; cleared only by a successful build. |

### `EarcutChunkBBox` `interface`

轴对齐包围盒（用于分块裁剪与 `flattenChunk`）。
坐标单位与输入 `data` 的 x/y 一致（通常为投影或经纬度）。

```ts
interface EarcutChunkBBox
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L26`](../../src/packages/core/src/algorithm/earcut.ts#L26)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `minX` | `property` | `readonly minX: number` | 最小 x |
| `minY` | `property` | `readonly minY: number` | 最小 y |
| `maxX` | `property` | `readonly maxX: number` | 最大 x |
| `maxY` | `property` | `readonly maxY: number` | 最大 y |

### `EarcutChunkedStats` `interface`

`earcutChunked` 最近一次调用的统计信息（每次调用开始时会重置）。
当未走分块路径时，`mergedVertices` 为 `null`，三角形索引语义与 `earcut` 相同（指向输入 `data`）。
当走分块路径时，返回的三角形索引指向 `mergedVertices` 平铺数组（步长 `dim`）。

```ts
interface EarcutChunkedStats
```

源码定位: [`src/packages/core/src/algorithm/earcut.ts#L42`](../../src/packages/core/src/algorithm/earcut.ts#L42)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `chunkCount` | `property` | `chunkCount: number` | 实际执行 earcut 的分块数量（空分块不计入） |
| `totalVertices` | `property` | `totalVertices: number` | 合并后顶点数（= mergedVertices.length / dim，分块路径）或输入顶点数（直通路径） |
| `triangulationTimeMs` | `property` | `triangulationTimeMs: number` | 三角剖分耗时（毫秒，`performance.now` 差值；不可用则为 0） |
| `mergedVertices` | `property` | `mergedVertices: number[] \| null` | 分块路径下合并后的平铺顶点坐标；与 `earcutChunked` 返回的三角形索引一致。 直通路径或未启用分块时为 `null`。 |

### `EngineConfig` `interface`

GIS-Forge 引擎全局配置接口。
所有字段都有合理的默认值，使用者只需覆盖需要修改的部分。

```ts
interface EngineConfig
```

源码定位: [`src/packages/core/src/infra/config.ts#L43`](../../src/packages/core/src/infra/config.ts#L43)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `devicePixelRatio` | `property` | `readonly devicePixelRatio: number` | 设备像素比（DPR）。 控制渲染分辨率：physicalWidth = logicalWidth × DPR。 设为 1 可降低渲染分辨率提升性能（移动端常用策略）。 默认值：取 window.devicePixelRatio 或 1。 有效范围：[0.5, 4] |
| `maxWorkers` | `property` | `readonly maxWorkers: number` | 最大 Worker 线程数。 Worker 用于 CPU 密集任务（MVT 解码、earcut 三角剖分、宽线生成等）。 设太大会抢占主线程资源，设太小会导致 Worker 队列积压。 默认值：Math.max(2, navigator.hardwareConcurrency - 2) 或 4。 有效范围：[1, 32] |
| `gpuMemoryBudget` | `property` | `readonly gpuMemoryBudget: number` | GPU 内存预算（字节）。 超出预算时触发 LRU 淘汰：不可见瓦片 → 远处瓦片 → 纹理 > Buffer > Pipeline。 默认值：256 MB。 有效范围：[32MB, 4GB] |
| `cpuMemoryBudget` | `property` | `readonly cpuMemoryBudget: number` | CPU 内存预算（字节）。 包括 Worker 端缓存、瓦片解码缓冲区、GeoJSON 数据等。 默认值：512 MB。 有效范围：[64MB, 8GB] |
| `tileSize` | `property` | `readonly tileSize: number` | 瓦片大小（像素）。 影响瓦片请求粒度和 GPU 纹理大小。512 是 WebGPU 友好的默认值。 矢量瓦片通常使用 512，栅格瓦片可能使用 256。 默认值：512。 有效范围：[128, 1024]，必须是 2 的幂 |
| `maxTileCacheSize` | `property` | `readonly maxTileCacheSize: number` | 最大瓦片缓存数量。 缓存已加载的瓦片数据，避免重复请求。 LRU 策略淘汰最久未使用的瓦片。 默认值：500。 有效范围：[50, 10000] |
| `logLevel` | `property` | `readonly logLevel: LogLevel` | 日志级别。 控制控制台输出的日志量。 默认值：'warn'（只显示警告和错误）。 |
| `antialias` | `property` | `readonly antialias: boolean` | 是否启用多重采样抗锯齿（MSAA）。 启用后使用 4x MSAA（WebGPU 标准值）， 会增加约 4 倍的帧缓冲内存消耗。 默认值：true。 |
| `maxZoom` | `property` | `readonly maxZoom: number` | 最大缩放级别。 限制用户可以放大到的最大级别，超过此级别使用过采样。 默认值：22。 有效范围：[0, 30] |
| `minZoom` | `property` | `readonly minZoom: number` | 最小缩放级别。 限制用户可以缩小到的最小级别。 默认值：0。 有效范围：[0, maxZoom] |
| `powerPreference` | `property` | `readonly powerPreference: 'high-performance' \| 'low-power'` | GPU 电源偏好。 'high-performance' 优先选择独立显卡（桌面端推荐）， 'low-power' 优先选择集成显卡（移动端推荐以节省电量）。 默认值：'high-performance'。 |
| `reversedZ` | `property` | `readonly reversedZ: true` | 是否启用 Reversed-Z 深度缓冲。 Reversed-Z 将近平面映射到 1.0、远平面映射到 0.0， 大幅改善远处物体的深度精度。GIS-Forge 强制启用。 固定为 true；JavaScript 调用传入 false 会抛出结构化配置错误。 |
| `renderScale` | `property` | `readonly renderScale: number` | 渲染分辨率缩放因子。 1.0 = 完整分辨率，0.5 = 半分辨率（4 倍性能提升）。 用于移动端或性能受限设备的自适应降质。 默认值：1.0。 有效范围：[0.25, 2.0] |

**示例**:

```ts
const config = mergeConfig(createDefaultConfig(), {
  maxWorkers: 8,
  logLevel: 'debug',
});
```

### `Feature` `interface`

GeoJSON Feature（RFC 7946 §3.2）。
表示一个带有几何形状和属性的地理要素。

除标准 GeoJSON 字段外，GIS-Forge 引擎在运行时会附加以 `_` 前缀的内部字段，
用于跟踪要素的来源、归属和状态。这些字段不会序列化到 GeoJSON 输出中。

```ts
interface Feature<G extends Geometry = Geometry, P = Record<string, unknown>>
```

源码定位: [`src/packages/core/src/types/feature.ts#L36`](../../src/packages/core/src/types/feature.ts#L36)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'Feature'` | GeoJSON 对象类型鉴别字面量，固定为 `'Feature'`。 用于在 GeoJSON 联合类型中进行类型窄化。 |
| `id` | `property` | `readonly id?: string \| number` | 要素的唯一标识符（RFC 7946 §3.2）。 可以是字符串或数值类型，在同一 FeatureCollection 内应唯一。 用于 FeatureStateManager 的状态关联和拾取（Picking）结果匹配。 可选，GeoJSON 标准允许省略。 |
| `geometry` | `property` | `readonly geometry: G` | 要素的几何形状。 描述要素在地理空间中的位置和形状。 可以是 Point、LineString、Polygon 等任意 Geometry 类型。 RFC 7946 允许 null（无几何的属性要素），但 GIS-Forge 渲染管线 会跳过 geometry 为 null 的要素。 |
| `properties` | `property` | `readonly properties: P` | 要素的属性集合。 包含非几何的业务数据（如名称、人口、类别等）。 StyleEngine 通过 `['get', 'propertyName']` 表达式访问这些属性。 RFC 7946 允许 null，但 GIS-Forge 内部始终保证为对象（至少为空对象 `{}`）。 |
| `_sourceId` | `property` | `readonly _sourceId?: string` | 要素所属的数据源 ID。 由 SourceManager 在数据解码后填充。 用于 queryRenderedFeatures 结果中追溯数据来源。 引擎内部字段，非 GeoJSON 标准。 |
| `_layerId` | `property` | `readonly _layerId?: string` | 要素当前归属的图层 ID。 由 LayerManager 在要素与图层关联后填充。 同一数据源的要素可能被多个图层引用（通过 source-layer）。 引擎内部字段，非 GeoJSON 标准。 |
| `_tileCoord` | `property` | `readonly _tileCoord?: TileCoord` | 要素来自的瓦片坐标。 对于瓦片化数据源（vector/raster），标识此要素解码自哪个瓦片。 用于 TileScheduler 的瓦片卸载逻辑和跨瓦片要素去重。 对于非瓦片化数据源（如内嵌 GeoJSON），此字段为 undefined。 引擎内部字段，非 GeoJSON 标准。 |
| `_state` | `property` | `readonly _state?: Record<string, unknown>` | 要素的交互状态。 由 FeatureStateManager 管理，存储动态状态（如 hover、selected、custom）。 StyleEngine 通过 `['feature-state', 'stateName']` 表达式读取这些状态 以实现数据驱动的样式交互（如悬停高亮、选中变色）。 引擎内部字段，非 GeoJSON 标准。 |

**示例**:

```ts
const feature: Feature<PointGeometry, { name: string }> = {
  type: 'Feature',
  id: 'poi-001',
  geometry: { type: 'Point', coordinates: [116.39, 39.91] },
  properties: { name: '天安门' },
};
```

### `FeatureCollection` `interface`

GeoJSON FeatureCollection（RFC 7946 §3.3）。
表示一组 Feature 的有序集合。
是 GeoJSON 最常用的顶层容器，addSource 的 `data` 字段通常接受此类型。

```ts
interface FeatureCollection<G extends Geometry = Geometry, P = Record<string, unknown>>
```

源码定位: [`src/packages/core/src/types/feature.ts#L127`](../../src/packages/core/src/types/feature.ts#L127)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'FeatureCollection'` | GeoJSON 对象类型鉴别字面量，固定为 `'FeatureCollection'`。 用于在 GeoJSON 联合类型中进行类型窄化。 |
| `features` | `property` | `readonly features: Feature<G, P>[]` | 要素数组。 按加载/添加顺序排列。数组可为空（零要素的合法 FeatureCollection）。 渲染顺序取决于图层类型和排序策略，不一定与此数组顺序一致。 |

**示例**:

```ts
const fc: FeatureCollection<PointGeometry> = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 1] }, properties: {} },
  ],
};
```

### `FlyToOptions` `interface`

flyTo 飞行动画选项。
控制相机从当前位置平滑过渡到目标位置的飞行动画参数。
飞行曲线基于 van Wijk & Nuij (2003) 算法，
实现"先缩小→飞行→再放大"的自然缩放效果。

```ts
interface FlyToOptions
```

源码定位: [`src/packages/core/src/types/events.ts#L207`](../../src/packages/core/src/types/events.ts#L207)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `center` | `property` | `readonly center?: [number, number]` | 目标中心点 [longitude, latitude]。 单位：度（°）。 可选，省略时保持当前中心点不变。 |
| `zoom` | `property` | `readonly zoom?: number` | 目标缩放级别。 连续值，范围 [0, 22]。 可选，省略时保持当前缩放级别不变。 |
| `bearing` | `property` | `readonly bearing?: number` | 目标旋转角 / 方位角。 单位：弧度。0 = 正北，正值顺时针旋转。 可选，省略时保持当前方位角不变。 |
| `pitch` | `property` | `readonly pitch?: number` | 目标俯仰角。 单位：弧度。0 = 正俯视。 可选，省略时保持当前俯仰角不变。 |
| `duration` | `property` | `readonly duration?: number` | 动画持续时间。 单位：毫秒（ms）。 可选，默认由引擎根据飞行距离自动计算（约 2000~5000ms）。 设为 0 可立即跳转（无动画）。 范围 [0, +∞)。 |
| `easing` | `property` | `readonly easing?: (t: number) => number` | 缓动函数。 接受参数 t（归一化时间 [0, 1]），返回进度值 [0, 1]。 用于控制动画速度曲线（如 ease-in-out、弹性等）。 可选，默认 ease-in-out（三次贝塞尔）。 |
| `curve` | `property` | `readonly curve?: number` | 飞行曲线弧度系数（van Wijk & Nuij 参数）。 控制飞行过程中的缩放弧度。 值越大，飞行时"拉远"越多，视觉上飞行弧度越大。 范围 (0, +∞)，典型值 1.42（默认）。 可选，默认 1.42。 |
| `padding` | `property` | `readonly padding?: { readonly top?: number; readonly bottom?: number; readonly left?: number; readonly right?: number; }` | 视口内边距。 飞行动画结束后，确保目标在考虑 padding 后仍然可见。 用于在 UI 面板遮挡部分地图时将目标偏移到可见区域。 单位：CSS 像素。每个方向可选，默认 0。 可选。 |

**示例**:

```ts
map.flyTo({
  center: [116.39, 39.91],
  zoom: 15,
  bearing: 45,
  pitch: 60,
  duration: 3000,
  curve: 1.42,
});
```

### `FrameStats` `interface`

Independent frozen frame snapshot; later GPU completion changes only future snapshots.

```ts
interface FrameStats
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L25`](../../src/packages/core/src/types/render-stats.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `frameIndex` | `property` | `readonly frameIndex: number` | Caller-supplied frame index; discarded attempts do not replace the latest successful frame. |
| `frameDurationMs` | `property` | `readonly frameDurationMs: number` | CPU time between beginFrame and endFrame, in milliseconds. |
| `gpuDurationMs` | `property` | `readonly gpuDurationMs?: number` | Sum of measured non-overlapping native pass intervals; excludes copies and query resolve. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Availability of GPU timing for the complete frame. |
| `gpuTimingError` | `property` | `readonly gpuTimingError: string \| null` | Failure details or the reason a full measurement is unavailable. |
| `drawCallCount` | `property` | `readonly drawCallCount: number` | Known draw commands, including draws executed from observed bundles. |
| `drawCallsComplete` | `property` | `readonly drawCallsComplete: boolean` | False when an opaque external bundle prevents an exact total. |
| `triangleCount` | `property` | `readonly triangleCount: number` | Triangles explicitly reported with recordDrawCall; not inferred from opaque pipelines. |
| `instanceCount` | `property` | `readonly instanceCount: number` | Instances explicitly reported with recordDrawCall. |
| `geometryCountsComplete` | `property` | `readonly geometryCountsComplete: boolean` | False when automatically observed draws lack explicit geometry annotations. |
| `passCount` | `property` | `readonly passCount: number` | Actual native render/compute passes, or manually reported passes. |
| `textureUploadBytes` | `property` | `readonly textureUploadBytes: number` | Explicitly reported texture upload bytes. |
| `bufferUploadBytes` | `property` | `readonly bufferUploadBytes: number` | Explicitly reported buffer upload bytes. |
| `tileLoadsInFlight` | `property` | `readonly tileLoadsInFlight: number` | Tile requests reported by the scene. |
| `visibleTileCount` | `property` | `readonly visibleTileCount: number` | Visible tiles reported by the scene. |
| `visibleLabelCount` | `property` | `readonly visibleLabelCount: number` | Visible labels reported by the scene. |
| `visibleFeatureCount` | `property` | `readonly visibleFeatureCount: number` | Visible features reported by the scene. |
| `passes` | `property` | `readonly passes: readonly RenderPassStats[]` | Logical graph node statistics in execution order. |

### `GeometryCollectionGeometry` `interface`

GeoJSON 几何集合（RFC 7946 §3.1.8）。
表示异构几何对象的有序集合，可包含任意类型的几何对象。
GeometryCollection 自身不含 coordinates 字段，而是通过 geometries 聚合子几何。

```ts
interface GeometryCollectionGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L213`](../../src/packages/core/src/types/geometry.ts#L213)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'GeometryCollection'` | 几何类型鉴别字面量，固定为 `'GeometryCollection'` |
| `geometries` | `property` | `readonly geometries: Geometry[]` | 子几何对象数组。 每个元素可以是任意 Geometry 类型（包括嵌套的 GeometryCollection， 但 RFC 7946 不推荐嵌套）。 |

**示例**:

```ts
const collection: GeometryCollectionGeometry = {
  type: 'GeometryCollection',
  geometries: [
    { type: 'Point', coordinates: [100, 0] },
    { type: 'LineString', coordinates: [[101, 0], [102, 1]] }
  ]
};
```

### `GlobeAtmosphereLUTDebugViews` `interface` `@experimental`

Borrowed physical atmosphere LUTs for debug visualization; null means the resource is not ready or disabled.

```ts
interface GlobeAtmosphereLUTDebugViews
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L9`](../../src/packages/core/src/types/globe-effects-frame.ts#L9)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `sampler` | `property` | `readonly sampler: GPUSampler` | Filtering sampler owned by the published physical atmosphere generation. |
| `textures` | `property` | `readonly textures: Readonly<Record<GlobeAtmosphereLUTDebugName, GPUTextureView>>` | Texture views keyed by the public debug texture names. |

### `GlobeCelestialState` `interface`

Persistent, caller-owned celestial frame data; metre positions use Float64.

```ts
interface GlobeCelestialState
```

源码定位: [`src/packages/core/src/geo/celestial.ts#L8`](../../src/packages/core/src/geo/celestial.ts#L8)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `simulationTimeMs` | `property` | `simulationTimeMs: number` | UTC milliseconds used by every result; fractional milliseconds are retained. |
| `terrestrialTimeOffsetSeconds` | `property` | `terrestrialTimeOffsetSeconds: number` | TT−UTC seconds; pre-1960 calendar dates use estimated TT−UT1. |
| `ttDaysSinceJ2000` | `property` | `ttDaysSinceJ2000: number` | Days in TT since J2000; avoids precision loss from adding a large Julian date. |
| `timeStatus` | `property` | `timeStatus: 'historical-ut1' \| 'utc-drift' \| 'utc-leap-table' \| 'predicted-utc'` | Time conversion provenance; future offsets are predictions, not known leap seconds. |
| `ephemerisStatus` | `property` | `ephemerisStatus: 'nominal-range' \| 'extrapolated'` | Application's nominal 1900–2100 range; it is not a uniform accuracy guarantee. |
| `sunPositionECI` | `property` | `readonly sunPositionECI: Float64Array` | Geometric Sun centre in GCRS/J2000, metres. |
| `moonPositionECI` | `property` | `readonly moonPositionECI: Float64Array` | Geometric Moon centre in GCRS/J2000, metres. |
| `sunPositionECEF` | `property` | `readonly sunPositionECEF: Float64Array` | Geometric Sun centre in the common ECEF axes, metres. |
| `moonPositionECEF` | `property` | `readonly moonPositionECEF: Float64Array` | Geometric Moon centre in the common ECEF axes, metres. |
| `sunDirectionECEF` | `property` | `readonly sunDirectionECEF: Float64Array` | Earth-centred Sun unit direction for global directional lighting. |
| `sunObserverDirectionECEF` | `property` | `readonly sunObserverDirectionECEF: Float64Array` | Observer-to-Sun unit direction for the solar disc and lens effects. |
| `moonDirectionECEF` | `property` | `readonly moonDirectionECEF: Float64Array` | Observer-to-Moon unit direction, including parallax. |
| `moonSunDirectionECEF` | `property` | `readonly moonSunDirectionECEF: Float64Array` | Moon-to-Sun unit direction for evaluating the lit lunar hemisphere. |
| `eciToECEF` | `property` | `readonly eciToECEF: Float64Array` | J2000 star/ECI → ECEF, column-major 3×3; includes bias and precession. |
| `moonFixedToECEF` | `property` | `readonly moonFixedToECEF: Float64Array` | Lunar prime-meridian/east/north basis in ECEF, column-major 3×3. |
| `observerECEF` | `property` | `readonly observerECEF: Float64Array` | Observer ECEF used for parallax and angular radius, metres. |
| `sunDistanceMetres` | `property` | `sunDistanceMetres: number` | Observer-to-Sun distance, metres. |
| `moonDistanceMetres` | `property` | `moonDistanceMetres: number` | Observer-to-Moon distance, metres. |
| `sunAngularRadius` | `property` | `sunAngularRadius: number` | Angular radius of the Sun as seen by this observer, radians. |
| `moonAngularRadius` | `property` | `moonAngularRadius: number` | Angular radius of the Moon as seen by this observer, radians. |
| `moonIlluminatedFraction` | `property` | `moonIlluminatedFraction: number` | Visible lunar illuminated fraction in [0, 1], from Sun/Moon/observer geometry. |
| `ephemerisRevision` | `property` | `ephemerisRevision: number` | Orbit evaluation count; paused time reuses the ephemeris while parallax updates. |

### `GlobeEffectsAssetStats` `interface` `@experimental`

Read-only built-in asset state; contains no GPU handles or image data.

```ts
interface GlobeEffectsAssetStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L160`](../../src/packages/core/src/types/globe-effects.ts#L160)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Stable asset identity. |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Whether the asset is requested and usable. |
| `reason` | `property` | `readonly reason: string \| null` | Most recent failure or preparation explanation, null when ready. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Owned live and retiring GPU bytes; excludes shared fallback resources. |

### `GlobeEffectsFrameContext` `interface` `@experimental`

Data borrowed only during this frame's synchronous update/execute callbacks.
Do not mutate arrays or retain GPU views across frames; asynchronous readback copies CPU inputs.
Previous values refer to the last successful submission; invalid history substitutes current values.

```ts
interface GlobeEffectsFrameContext extends Omit<GlobeEffectsFrameInput, 'sceneVersion' | 'jitter'>
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L34`](../../src/packages/core/src/types/globe-effects-frame.ts#L34)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `frameIndex` | `property` | `readonly frameIndex: number` | Index of the submission being encoded; a discarded frame does not advance it. |
| `camera` | `property` | `readonly camera: Readonly<CameraState>` | Shared public camera state; use the explicit Float64 RTE matrices below for reconstruction. |
| `viewport` | `property` | `readonly viewport: Readonly<Viewport>` | CSS/physical size and pixel ratio for this submission. |
| `vpMatrix` | `property` | `readonly vpMatrix: Float64Array` | Current unjittered RTE VP, column-major Float64[16]. |
| `previousVPMatrix` | `property` | `readonly previousVPMatrix: Float64Array` | Previous unjittered RTE VP, column-major Float64[16]. |
| `previousInverseVPMatrix` | `property` | `readonly previousInverseVPMatrix: Float64Array` | Previous inverse unjittered RTE VP, column-major Float64[16]. |
| `previousProjectionMatrix` | `property` | `readonly previousProjectionMatrix: Float64Array` | Previous finite reversed projection, column-major Float64[16]. |
| `previousNearPlane` | `property` | `readonly previousNearPlane: number` | Previous finite near distance in metres. |
| `previousFarPlane` | `property` | `readonly previousFarPlane: number` | Previous finite far distance in metres. |
| `jitter` | `property` | `readonly jitter: Float64Array` | Actual current projection offset, physical pixels right/down. |
| `previousJitter` | `property` | `readonly previousJitter: Float64Array` | Previous submitted projection offset, same units and axes. |
| `cameraOriginECEF` | `property` | `readonly cameraOriginECEF: Float64Array` | Current absolute camera ECEF origin, Float64[3], metres. |
| `previousCameraOriginECEF` | `property` | `readonly previousCameraOriginECEF: Float64Array` | Previous absolute camera ECEF origin, Float64[3], metres. |
| `cameraOriginHigh` | `property` | `readonly cameraOriginHigh: Float32Array` | Float32 high component of the current ECEF origin. |
| `cameraOriginLow` | `property` | `readonly cameraOriginLow: Float32Array` | Float32 residual of the current ECEF origin minus its high component. |
| `originDelta` | `property` | `readonly originDelta: Float64Array` | Current minus previous origin, computed in Float64, metres. |
| `color` | `property` | `readonly color: GPUTextureView` | Actual input HDR view for this pass; follows HDR A/B routing. |
| `colorFormat` | `property` | `readonly colorFormat: GPUTextureFormat` | Linear HDR color format. |
| `depth` | `property` | `readonly depth: GPUTextureView` | Borrowed geometry depth view; finite reversed Z, clear zero. |
| `depthFormat` | `property` | `readonly depthFormat: GPUTextureFormat` | Geometry depth format. |
| `normal` | `property` | `readonly normal: GPUTextureView` | ECEF normal RGB, previous-projection validity A. |
| `normalFormat` | `property` | `readonly normalFormat: GPUTextureFormat` | Geometry normal format. |
| `velocity` | `property` | `readonly velocity: GPUTextureView` | Previous unjittered UV minus current unjittered UV. |
| `velocityFormat` | `property` | `readonly velocityFormat: GPUTextureFormat` | Motion-vector format. |
| `atmosphereLuts` | `property` | `readonly atmosphereLuts: GlobeAtmosphereLUTDebugViews \| null` | Ready physical-atmosphere LUT views for debug display, or null when disabled/unavailable. |
| `width` | `property` | `readonly width: number` | Full-resolution attachment width in physical pixels. |
| `height` | `property` | `readonly height: number` | Full-resolution attachment height in physical pixels. |
| `historyValid` | `property` | `readonly historyValid: boolean` | Whether temporal consumers may use the preceding submission. |
| `cameraCut` | `property` | `readonly cameraCut: boolean` | Explicit discontinuous camera move; other invalidations use the reason below. |
| `historyInvalidation` | `property` | `readonly historyInvalidation: GlobeHistoryInvalidation \| null` | Last invalidation reason, null while history is continuous. |
| `sceneVersion` | `property` | `readonly sceneVersion: number` | Host revision incorporating scene content and active graph membership. |
| `surfaceVersion` | `property` | `readonly surfaceVersion: number` | Revision of CSS/physical dimensions or pixel ratio, beginning at one. |

### `GlobeEffectsFrameInput` `interface` `@internal`

CPU inputs supplied by the composition root before camera uniform upload.

```ts
interface GlobeEffectsFrameInput
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L15`](../../src/packages/core/src/types/globe-effects-frame.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `deltaTimeSeconds` | `property` | `readonly deltaTimeSeconds: number` | Wall-clock frame interval, seconds, finite and nonnegative. |
| `simulationTimeMs` | `property` | `readonly simulationTimeMs: number` | UTC simulation timestamp in milliseconds; exactly the celestial epoch. |
| `clockMultiplier` | `property` | `readonly clockMultiplier: number` | Finite, nonnegative simulation rate; zero pauses. |
| `sceneVersion` | `property` | `readonly sceneVersion: number` | Revision of successfully published scene content, including asynchronous imagery. |
| `projectionMatrix` | `property` | `readonly projectionMatrix: Float64Array` | Actual unjittered finite reversed projection, column-major Float64[16]. |
| `inverseVPMatrix` | `property` | `readonly inverseVPMatrix: Float64Array` | Actual inverse unjittered relative-to-eye VP, column-major Float64[16]. |
| `nearPlane` | `property` | `readonly nearPlane: number` | Finite positive near distance in metres. |
| `farPlane` | `property` | `readonly farPlane: number` | Finite far distance in metres, greater than near. |
| `jitter` | `property` | `readonly jitter: ArrayLike<number>` | Projection offset in physical pixels, x right/y down; [0,0] without TAA. |
| `celestial` | `property` | `readonly celestial: Readonly<GlobeCelestialState>` | Evaluated celestial solution at this frame's epoch and camera origin. |

### `GlobeEffectsOptions` `interface` `@experimental`

Normalized user target; all groups exist and all nested values are readonly.

```ts
interface GlobeEffectsOptions
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L46`](../../src/packages/core/src/types/globe-effects.ts#L46)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `property` | `readonly enabled: boolean` | Master switch; false retains the base globe and all child targets. Default true. |
| `quality` | `property` | `readonly quality: GlobeEffectsQuality` | User quality selection; automatic degradation never overwrites it. Default medium. |
| `atmosphere` | `property` | `readonly atmosphere: { readonly enabled: boolean; readonly densityScale: number; readonly aerialPerspective: boolean; }` | Physical atmospheric scattering. |
| `sky` | `property` | `readonly sky: { readonly enabled: boolean; readonly sun: boolean; readonly moon: boolean; readonly stars: boolean; }` | Visible celestial background; lighting inputs remain available when hidden. |
| `clouds` | `property` | `readonly clouds: { readonly enabled: boolean; readonly coverage: number; readonly windDirection: number; readonly windSpeed: number; readonly layers: readonly CloudLayerOptions[]; readonly lightShafts: boolean; }` | Volumetric cloud coverage, motion and density layers. |
| `fog` | `property` | `readonly fog: { readonly enabled: boolean; readonly density: number; }` | Additional thin participating medium. |
| `shadows` | `property` | `readonly shadows: { readonly enabled: boolean; readonly objects: boolean; readonly clouds: boolean; readonly contact: boolean; }` | Shadow system switches; child selections survive disabling the group. |
| `postprocessing` | `property` | `readonly postprocessing: { readonly taa: boolean; readonly bloom: { readonly enabled: boolean; readonly strength: number; readonly threshold: number; readonly radius: number; }; readonly lensFlare: { readonly enabled: boolean; readonly ghosts: boolean; readonly halo: boolean; readonl…` | Temporal reconstruction, optics and output transforms. |
| `debug` | `property` | `readonly debug: { readonly view: 'none' \| 'color' \| 'depth' \| 'normal' \| 'velocity' \| 'shadow' \| 'atmosphere-lut'; readonly depthMode: 'raw' \| 'linear'; readonly shadowSource: 'objects' \| 'clouds' \| 'contact'; readonly cascadeIndex: number; readonly lutTexture: GlobeAtmosphe…` | Actual intermediate-buffer visualization, never a replacement scene depth. |

### `GlobeEffectsPassState` `interface` `@experimental`

Resource-owner state, separate from the last submitted graph measurements.

```ts
interface GlobeEffectsPassState
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L124`](../../src/packages/core/src/types/globe-effects.ts#L124)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registered effect identity. |
| `nodeId` | `property` | `readonly nodeId: string` | Logical graph node whose measured commands belong to this effect. |
| `state` | `property` | `readonly state: GlobeEffectsStatus` | Actual resource and execution state. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | True only when a requested effect is held off by its budget gate. |
| `reason` | `property` | `readonly reason: string \| null` | Current failure, initialization or suspension explanation. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Live owned allocation bytes, including retirement; excludes borrowed scene attachments. |

### `GlobeEffectsPassStats` `interface` `@experimental`

Actual pass state with canonical rendering measurements.

```ts
interface GlobeEffectsPassStats extends RenderPassStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L134`](../../src/packages/core/src/types/globe-effects.ts#L134)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Initialization/visibility/error state, independent of timestamp availability. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | Whether this pass is temporarily disabled by the performance budget. |
| `reason` | `property` | `readonly reason: string \| null` | Initialization, failure, degradation or unavailable-data explanation; null when none applies. |
| `gpuMemoryBytes` | `property` | `readonly gpuMemoryBytes: number` | Live owned allocation bytes, including retirement, for this effect owner. |

### `GlobeEffectsStats` `interface` `@experimental`

Independent readonly snapshot of actual execution; never fabricate GPU timing.

```ts
interface GlobeEffectsStats
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L141`](../../src/packages/core/src/types/globe-effects.ts#L141)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `assets` | `property` | `readonly assets: readonly GlobeEffectsAssetStats[]` | Actual built-in asset readiness and owned memory, separate from measured graph passes. |
| `renderScale` | `property` | `readonly renderScale: number` | Actual surface edge scale relative to requested DPR, independent of effect sampling quality. |
| `status` | `property` | `readonly status: GlobeEffectsStatus` | Actual graph lifecycle; a requested configuration is not proof of readiness. |
| `requestedQuality` | `property` | `readonly requestedQuality: GlobeEffectsQuality` | Requested sampling quality. |
| `effectiveQuality` | `property` | `readonly effectiveQuality: GlobeEffectsQuality \| null` | Actual selected sampling quality; null while no effect configuration is active. |
| `disabledByBudget` | `property` | `readonly disabledByBudget: boolean` | True when the budget has disabled any requested effect. |
| `cpuFrameTimeMs` | `property` | `readonly cpuFrameTimeMs: number` | CPU encoding time in milliseconds for the last submitted frame, zero before the first frame. |
| `gpuFrameTimeMs` | `property` | `readonly gpuFrameTimeMs: number \| null` | Actual GPU time in milliseconds; null unless the measurement is complete. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Availability of the actual GPU measurement. |
| `gpuTimingError` | `property` | `readonly gpuTimingError: string \| null` | GPU timing failure or unavailability explanation, null when available. |
| `effectsGpuMemoryBytes` | `property` | `readonly effectsGpuMemoryBytes: number` | Live L1-accounted bytes owned by effects, including retiring resources. |
| `effectDrawCalls` | `property` | `readonly effectDrawCalls: number` | Actual draw commands issued by effects in the last submitted frame. |
| `frameIndex` | `property` | `readonly frameIndex: number` | Last submitted frame index; -1 before the first successful submission. |
| `reason` | `property` | `readonly reason: string \| null` | Graph/pass state explanation, null when none applies. |
| `passes` | `property` | `readonly passes: readonly GlobeEffectsPassStats[]` | Independent snapshots, including initializing or disabled requested passes. |

### `InternalBus` `interface`

内部事件总线接口。
仅描述行为；具体实现见 {@link createInternalBus}。

```ts
interface InternalBus
```

源码定位: [`src/packages/core/src/infra/internal-bus.ts#L112`](../../src/packages/core/src/infra/internal-bus.ts#L112)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `emit` | `method` | `emit<K extends keyof InternalEventMap>(event: K, data: InternalEventMap[K]): void` | 同步派发事件：按注册顺序调用所有处理器。 单个处理器抛错不会中断其余处理器（错误会记录到控制台）。 |
| `on` | `method` | `on<K extends keyof InternalEventMap>(event: K, handler: InternalHandler<K>): () => void` | 注册持久处理器，返回取消订阅函数。 |
| `once` | `method` | `once<K extends keyof InternalEventMap>(event: K, handler: InternalHandler<K>): () => void` | 注册只触发一次的处理函数，返回取消订阅函数。 |
| `off` | `method` | `off<K extends keyof InternalEventMap>(event: K, handler: InternalHandler<K>): void` | 移除指定处理器（需同一函数引用）。 |
| `removeAllListeners` | `method` | `removeAllListeners(event?: keyof InternalEventMap): void` | 移除监听器；若省略 event 则清空全部事件。 |
| `listenerCount` | `property` | `readonly listenerCount: number` | 当前注册的处理函数总数（所有事件累加）。 |

### `LayerStyleSpec` `interface`

图层样式规格。
定义单个渲染图层的类型、数据过滤条件、缩放范围和视觉样式。
一个图层引用一个数据源，并可通过 source-layer 指定矢量瓦片中的子图层。

layout 属性在图层创建时求值（不随要素变化），
paint 属性在每帧渲染时求值（支持数据驱动和缩放插值）。

```ts
interface LayerStyleSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L318`](../../src/packages/core/src/types/style-spec.ts#L318)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 图层唯一标识符。 在 StyleSpec.layers 数组中必须唯一。 用于 queryRenderedFeatures 过滤、PickResult.layerId 关联、 运行时样式修改（如 setPaintProperty）等。 必填。 |
| `type` | `property` | `readonly type: \| 'fill' \| 'line' \| 'symbol' \| 'circle' \| 'heatmap' \| 'fill-extrusion' \| 'raster' \| 'hillshade' \| 'background' \| 'sky' \| string` | 图层渲染类型。 决定了可用的 layout/paint 属性集合和渲染管线。 内置类型： - `'fill'`: 多边形填充 - `'line'`: 折线描边 - `'symbol'`: 图标+文字标注 - `'circle'`: 圆点 - `'heatmap'`: 热力图 - `'fill-extrusion'`: 3D 建筑拉伸 - `'raster'`: 栅格影像 - `'hillshade'`: 山影 - `'background'`: 背景色 - `'sky'`: 天空/大气（GIS-Forge 扩展） 允许 string 以支持 ExtensionRegistry 注册的自定义图层类型。 |
| `source` | `property` | `readonly source?: string` | 引用的数据源 ID。 对应 StyleSpec.sources 中的键名。 background 和 sky 类型图层不需要数据源，此字段可省略。 可选。 |
| `'source-layer'` | `property` | `readonly 'source-layer'?: string` | 矢量瓦片中的子图层名称。 仅对 source type 为 `'vector'` 的数据源有效。 对应 MVT 中的 layer name（如 'water', 'building', 'transportation'）。 可选。 |
| `filter` | `property` | `readonly filter?: FilterExpression` | 数据过滤表达式。 仅渲染满足过滤条件的要素。 使用样式表达式语法（如 `['==', ['get', 'class'], 'residential']`）。 可选，默认不过滤（渲染所有要素）。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 图层可见的最小缩放级别（含）。 低于此级别时图层不渲染。 范围 [0, 24]，可以为小数。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 图层可见的最大缩放级别（含）。 超过此级别时图层不渲染。 范围 [0, 24]，可以为小数，必须 ≥ minzoom。 可选，默认 24。 |
| `layout` | `property` | `readonly layout?: Record<string, unknown>` | 布局属性（Layout Properties）。 控制要素的几何布局方式（如文字锚点、线端样式、图标旋转模式）。 在图层创建/样式更新时求值，不参与逐帧重新计算。 具体可用属性取决于图层 type。 值可以是常量或样式表达式。 可选，使用各属性的默认值。 |
| `paint` | `property` | `readonly paint?: Record<string, unknown>` | 绘制属性（Paint Properties）。 控制要素的视觉外观（如颜色、透明度、宽度、模糊等）。 在每帧渲染时求值，支持数据驱动（`['get', 'prop']`）和 缩放级别插值（`['interpolate', ...]`）。 具体可用属性取决于图层 type。 值可以是常量或样式表达式。 可选，使用各属性的默认值。 |
| `metadata` | `property` | `readonly metadata?: Record<string, unknown>` | 图层元数据（自由格式键值对）。 用于存储工具链或应用层的自定义信息（如编辑器分组、标签等）。 引擎不解析此字段，原样保留。 可选。 |

**示例**:

```ts
const buildingLayer: LayerStyleSpec = {
  id: 'buildings-3d',
  type: 'fill-extrusion',
  source: 'openmaptiles',
  'source-layer': 'building',
  filter: ['>', ['get', 'height'], 0],
  minzoom: 14,
  paint: {
    'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-color': '#aaa',
    'fill-extrusion-opacity': 0.8,
  },
};
```

### `LightSpec` `interface`

全局光照参数。
控制 fill-extrusion（3D 建筑）和 hillshade（山影）图层的光照效果。
定义一个方向光源的锚定模式、颜色、强度和位置。

```ts
interface LightSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L444`](../../src/packages/core/src/types/style-spec.ts#L444)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `anchor` | `property` | `readonly anchor?: 'map' \| 'viewport'` | 光源锚定模式。 - `'map'`: 光源相对于地图固定，旋转地图时光照方向随之变化 - `'viewport'`: 光源相对于视口固定，旋转地图时光照方向不变 可选，默认 `'viewport'`。 |
| `color` | `property` | `readonly color?: string` | 光源颜色。 CSS 颜色字符串（如 `'#ffffff'`、`'rgb(255,255,255)'`、`'white'`）。 可选，默认 `'#ffffff'`（纯白光）。 |
| `intensity` | `property` | `readonly intensity?: number` | 光源强度。 范围 [0.0, 1.0]。 0.0 = 无光照（纯环境光），1.0 = 最大强度。 可选，默认 0.5。 |
| `position` | `property` | `readonly position?: [number, number, number]` | 光源位置 [radialCoordinate, azimuthalAngle, polarAngle]。 - radialCoordinate: 径向距离，范围 [1.0, +∞)，默认 1.15 - azimuthalAngle: 方位角，单位度（°），范围 [0, 360)，0 = 正北，顺时针，默认 210 - polarAngle: 极角/仰角，单位度（°），范围 [0, 90]，0 = 正上方，90 = 地平线，默认 30 可选，默认 [1.15, 210, 30]。 |

**示例**:

```ts
const light: LightSpec = {
  anchor: 'viewport',
  color: '#ffffff',
  intensity: 0.5,
  position: [1.15, 210, 30],
};
```

### `LineStringGeometry` `interface`

GeoJSON 线串几何（RFC 7946 §3.1.4）。
表示由两个或更多位置连成的折线。
至少包含 2 个坐标点。

```ts
interface LineStringGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L108`](../../src/packages/core/src/types/geometry.ts#L108)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'LineString'` | 几何类型鉴别字面量，固定为 `'LineString'` |
| `coordinates` | `property` | `readonly coordinates: Position[]` | 折线顶点坐标数组，按绘制顺序排列。 至少包含 2 个 Position，每个为 [lon, lat] 或 [lon, lat, alt]。 |

**示例**:

```ts
const line: LineStringGeometry = {
  type: 'LineString',
  coordinates: [[100, 0], [101, 1], [102, 0]]
};
```

### `MapPointerEvent` `interface`

地图指针事件。
当用户与地图进行指针交互（鼠标/触摸）时触发。
包含屏幕坐标、地理坐标、命中要素和原始 DOM 事件等信息。

由 InteractionManager 在 DOM 事件处理后封装，
经过坐标反投影和异步拾取查询后分发给事件监听器。

```ts
interface MapPointerEvent
```

源码定位: [`src/packages/core/src/types/events.ts#L89`](../../src/packages/core/src/types/events.ts#L89)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: MapEventType` | 触发此事件的事件类型。 与 map.on() 注册时的事件名称一致。 |
| `screenX` | `property` | `readonly screenX: number` | 指针在 Canvas 元素内的 X 坐标。 单位：CSS 像素（逻辑像素），原点为 Canvas 左上角，向右为正。 范围 [0, canvas.clientWidth]。 |
| `screenY` | `property` | `readonly screenY: number` | 指针在 Canvas 元素内的 Y 坐标。 单位：CSS 像素（逻辑像素），原点为 Canvas 左上角，向下为正。 范围 [0, canvas.clientHeight]。 |
| `lngLat` | `property` | `readonly lngLat: [number, number]` | 指针位置对应的地理坐标 [longitude, latitude]。 单位：度（°）。 通过 inverseVPMatrix 从屏幕坐标反投影计算得出。 在 3D 模式下为射线与地球表面（或地形）的交点坐标。 |
| `altitude` | `property` | `readonly altitude?: number` | 指针位置对应的海拔高度（米）。 在有地形（terrain）或 3D 建筑的场景下提供准确高度值。 无地形信息时为 undefined。 可选。 |
| `features` | `property` | `readonly features: PickResult[]` | 在指针位置命中的要素拾取结果数组。 按深度从近到远排序（Reversed-Z 下深度值从大到小）。 空数组表示未命中任何要素。 注意：拾取查询是异步的（GPU Readback），此数组在事件分发时已填充完毕。 |
| `originalEvent` | `property` | `readonly originalEvent: PointerEvent` | 原始 DOM PointerEvent 对象。 提供底层浏览器事件的完整信息（如 pressure、twist、pointerId 等）。 用于需要访问原始事件详情的高级交互场景。 |
| `button` | `property` | `readonly button: number` | 触发事件的鼠标按钮编号。 遵循 DOM MouseEvent.button 规范： - 0: 主按钮（通常左键） - 1: 中键（滚轮按下） - 2: 次按钮（通常右键） - 3: 第四按钮（浏览器后退） - 4: 第五按钮（浏览器前进） 触摸事件时固定为 0。 |
| `ctrlKey` | `property` | `readonly ctrlKey: boolean` | Ctrl 键是否按下。 true = 用户在触发事件时按住了 Ctrl 键。 macOS 上 Ctrl+Click 等同于右键，由 InteractionManager 处理。 |
| `shiftKey` | `property` | `readonly shiftKey: boolean` | Shift 键是否按下。 true = 用户在触发事件时按住了 Shift 键。 常用于框选（box select）交互模式。 |
| `altKey` | `property` | `readonly altKey: boolean` | Alt 键是否按下。 true = 用户在触发事件时按住了 Alt 键。 常用于旋转（rotate）交互修饰符。 |
| `preventDefault` | `method` | `preventDefault(): void` | 阻止事件的默认行为。 调用后引擎内部的默认交互处理（如拖拽平移、滚轮缩放）将被跳过。 用于自定义交互逻辑覆盖默认行为。 |
| `stopPropagation` | `method` | `stopPropagation(): void` | 停止事件向后续监听器传播。 调用后同一事件类型的其他监听器将不再收到此事件。 按注册顺序，后注册的监听器优先处理。 |

**示例**:

```ts
map.on('click', (e: MapPointerEvent) => {
  console.log(`Clicked at ${e.lngLat}`);
  if (e.features.length > 0) {
    console.log('Hit feature:', e.features[0].featureId);
  }
});
```

### `MultiLineStringGeometry` `interface`

GeoJSON 多线串几何（RFC 7946 §3.1.5）。
表示一组独立的折线。

```ts
interface MultiLineStringGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L132`](../../src/packages/core/src/types/geometry.ts#L132)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'MultiLineString'` | 几何类型鉴别字面量，固定为 `'MultiLineString'` |
| `coordinates` | `property` | `readonly coordinates: Position[][]` | 线串坐标数组的数组。 外层数组的每个元素代表一条独立的折线， 内层数组为该折线的顶点序列。 |

**示例**:

```ts
const multiLine: MultiLineStringGeometry = {
  type: 'MultiLineString',
  coordinates: [
    [[100, 0], [101, 1]],
    [[102, 2], [103, 3]]
  ]
};
```

### `MultiPointGeometry` `interface`

GeoJSON 多点几何（RFC 7946 §3.1.3）。
表示一组不相关联的点。

```ts
interface MultiPointGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L86`](../../src/packages/core/src/types/geometry.ts#L86)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'MultiPoint'` | 几何类型鉴别字面量，固定为 `'MultiPoint'` |
| `coordinates` | `property` | `readonly coordinates: Position[]` | 点坐标数组，每个元素为一个 Position。 数组长度即为点的个数。 |

**示例**:

```ts
const multiPoint: MultiPointGeometry = {
  type: 'MultiPoint',
  coordinates: [[100, 0], [101, 1]]
};
```

### `MultiPolygonGeometry` `interface`

GeoJSON 多多边形几何（RFC 7946 §3.1.7）。
表示一组独立的多边形，每个可含孔洞。
常用于表示群岛（如印度尼西亚）或不连续行政区。

```ts
interface MultiPolygonGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L186`](../../src/packages/core/src/types/geometry.ts#L186)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'MultiPolygon'` | 几何类型鉴别字面量，固定为 `'MultiPolygon'` |
| `coordinates` | `property` | `readonly coordinates: LinearRing[][]` | 多多边形坐标数组。 最外层数组的每个元素代表一个独立的 Polygon， 每个 Polygon 为环数组（外环 + 若干内环）， 每个环为 LinearRing。 |

**示例**:

```ts
const multiPoly: MultiPolygonGeometry = {
  type: 'MultiPolygon',
  coordinates: [
    [[[102,2],[103,2],[103,3],[102,3],[102,2]]],
    [[[100,0],[101,0],[101,1],[100,1],[100,0]]]
  ]
};
```

### `NearestPointResult` `interface`

最近线上点查询的返回结果。
包含最近点的坐标、距离、所在线段索引和线段内的分数位置。

```ts
interface NearestPointResult
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L31`](../../src/packages/core/src/geo/geodesic.ts#L31)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lon` | `property` | `readonly lon: number` | 最近点的经度（弧度） |
| `lat` | `property` | `readonly lat: number` | 最近点的纬度（弧度） |
| `distance` | `property` | `readonly distance: number` | 从查询点到最近点的角距离（弧度）。乘以地球半径可得米 |
| `index` | `property` | `readonly index: number` | 最近点所在的线段索引（0-based）。线段 i 连接 lineCoords[i] 和 lineCoords[i+1] |
| `fraction` | `property` | `readonly fraction: number` | 最近点在所在线段上的分数位置，范围 [0, 1]。0 = 线段起点，1 = 线段终点 |

### `ObjectPool` `interface`

泛型对象池实例。
acquire 从空闲栈取出或新建；release 经 reset 后归还。

```ts
interface ObjectPool<T>
```

源码定位: [`src/packages/core/src/infra/object-pool.ts#L17`](../../src/packages/core/src/infra/object-pool.ts#L17)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `acquire` | `method` | `acquire(): T` | 获取一个可用对象：优先从空闲栈弹出，否则调用工厂创建。 |
| `release` | `method` | `release(obj: T): void` | 归还对象到池中：先 reset 再入栈。 禁止重复归还同一引用（将抛出 {@link GeoForgeError}）。 |
| `size` | `property` | `readonly size: number` | 累计创建过的对象总数（工厂调用次数单调计数，不因 release 减少）。 |
| `available` | `property` | `readonly available: number` | 当前空闲栈中的对象数量。 |
| `clear` | `method` | `clear(): void` | 清空空闲栈（不回收仍被外部持有的已借出对象）。 借出对象不应再 release 回已 clear 的池。 |
| `preAllocate` | `method` | `preAllocate(count: number): void` | 预创建若干对象放入空闲栈，用于首帧或加载阶段摊销分配。 |

### `PerformanceBudget` `interface` `@experimental`

Runtime sampling budgets; measurements retain their original CPU/GPU meaning.

```ts
interface PerformanceBudget
```

源码定位: [`src/packages/core/src/types/performance.ts#L4`](../../src/packages/core/src/types/performance.ts#L4)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `targetFPS` | `property` | `readonly targetFPS: number` | Reference presentation rate, default 60 FPS. |
| `maxFrameTimeMs` | `property` | `readonly maxFrameTimeMs: number` | CPU frame duration upper bound, default 1000/60 ms. |
| `maxGPUTimeMs` | `property` | `readonly maxGPUTimeMs: number` | Measured GPU interval upper bound, default 12 ms. |
| `maxJSTimeMs` | `property` | `readonly maxJSTimeMs: number` | Independently measured CPU work upper bound, default 4 ms. |
| `maxTileLoadsPerFrame` | `property` | `readonly maxTileLoadsPerFrame: number` | Newly started tile requests per frame, default 6; checked only when supplied. |
| `maxTrianglesPerFrame` | `property` | `readonly maxTrianglesPerFrame: number` | Triangle upper bound, default 2000000. |
| `maxDrawCallsPerFrame` | `property` | `readonly maxDrawCallsPerFrame: number` | Draw command upper bound, default 200. |

### `PerformanceDowngrade` `interface`

One successful active degradation, independent from mutable user configuration.

```ts
interface PerformanceDowngrade
```

源码定位: [`src/packages/core/src/types/performance.ts#L49`](../../src/packages/core/src/types/performance.ts#L49)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Registered capability, or legacy action id. |
| `type` | `property` | `readonly type: string` | Action kind. |
| `appliedAt` | `property` | `readonly appliedAt: number` | Monotonic runtime timestamp in ms. |
| `reason` | `property` | `readonly reason: 'gpu-bound' \| 'cpu-bound' \| 'memory-bound'` | Observed cause; memory-bound is reserved for measured memory input. |

### `PerformanceSample` `interface`

Independently measured data for one submitted frame.

```ts
interface PerformanceSample
```

源码定位: [`src/packages/core/src/types/performance.ts#L16`](../../src/packages/core/src/types/performance.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `frameDurationMs` | `property` | `frameDurationMs: number` | CPU duration in ms; never GPU plus CPU or presentation FPS. |
| `cpuDurationMs` | `property` | `cpuDurationMs?: number` | Optional more complete CPU measurement in ms; otherwise uses frameDurationMs. |
| `gpuDurationMs` | `property` | `gpuDurationMs?: number` | Actual GPU duration in ms, absent when unavailable. |
| `gpuTimingStatus` | `property` | `gpuTimingStatus?: GPUTimingStatus` | Actual timing availability; pending/busy/incomplete/error cannot justify recovery. |
| `drawCallCount` | `property` | `drawCallCount: number` | Observed draw commands. |
| `triangleCount` | `property` | `triangleCount: number` | Known triangles; a lower bound if geometryCountsComplete is false. |
| `drawCallsComplete` | `property` | `drawCallsComplete?: boolean` | Whether the observed draw count is complete; defaults true for legacy callers. |
| `geometryCountsComplete` | `property` | `geometryCountsComplete?: boolean` | Whether triangle count is complete; defaults true for legacy callers. |
| `tileLoadCount` | `property` | `tileLoadCount?: number` | Newly started tile loads, omitted when not measured. |
| `frameIndex` | `property` | `frameIndex?: number` | Monotonic submitted frame identity; omitted legacy samples are evaluated individually. |

### `PerformanceStep` `interface`

Actual host capability, registered in the documented degradation order.

```ts
interface PerformanceStep
```

源码定位: [`src/packages/core/src/types/performance.ts#L40`](../../src/packages/core/src/types/performance.ts#L40)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Stable unique capability id. |
| `order` | `property` | `readonly order: number` | Lower values run first; resolution stages must have separate ids. |
| `action` | `property` | `readonly action: Exclude<PerformanceAction, { type: 'restore' }>` | Concrete action represented by this capability. |
| `canApply` | `method` | `canApply(): boolean` | Whether this step can currently reduce real work. Must not mutate state. |
| `apply` | `method` | `apply(): void` | Apply synchronously and atomically; throw on failure. |
| `restore` | `method` | `restore(): void` | Restore the preceding effective state without overwriting current user targets. |

### `PickResult` `interface`

拾取结果（Pick Result）。
由 PickingEngine 在异步拾取查询后返回，描述屏幕坐标处命中的要素信息。
queryRenderedFeatures 返回 `Promise<PickResult[]>`（可能命中多个图层的多个要素）。

**关键设计决策**：
- 异步查询（GPU Readback 不可同步）
- 包含深度信息和 3D 世界坐标（3D 模式下可用于精确空间分析）
- featureId 可为 null（命中了图层但未命中具体要素，如背景图层）

修复审计报告不一致 #6：统一了 L2/PickingEngine 和 L5/InteractionTool
之前各自定义的不同 PickResult 字段集合。

```ts
interface PickResult
```

源码定位: [`src/packages/core/src/types/viewport.ts#L255`](../../src/packages/core/src/types/viewport.ts#L255)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `featureId` | `property` | `readonly featureId: string \| number \| null` | 命中要素的 ID。 对应 Feature.id，可以是字符串或数值。 为 null 表示命中了图层区域但未关联到具体要素 （如背景图层、无 ID 的栅格瓦片等）。 |
| `layerId` | `property` | `readonly layerId: string` | 命中要素所在的图层 ID。 对应 LayerStyleSpec.id，标识渲染此要素的图层。 始终有值（拾取至少命中一个图层才会产生 PickResult）。 |
| `sourceId` | `property` | `readonly sourceId: string` | 命中要素所在的数据源 ID。 对应 StyleSpec.sources 中的键名。 用于 queryRenderedFeatures 按数据源过滤结果。 |
| `coordinates` | `property` | `readonly coordinates: [number, number] \| [number, number, number]` | 命中位置的地理坐标。 2D: [longitude, latitude]，单位度 3D: [longitude, latitude, altitude]，altitude 单位米 通过屏幕坐标反投影计算得出。 |
| `screenPosition` | `property` | `readonly screenPosition: [number, number]` | 拾取点的屏幕坐标 [x, y]。 单位：CSS 像素（逻辑像素），原点为 Canvas 左上角。 与输入的查询坐标一致。 |
| `properties` | `property` | `readonly properties?: Record<string, unknown>` | 命中要素的属性集合。 对应 Feature.properties 的浅拷贝。 可选，某些图层类型（如栅格）可能没有关联属性。 |
| `depth` | `property` | `readonly depth: number` | 归一化深度值。 从 GPU depth buffer 读取的原始深度。 GIS-Forge 使用 Reversed-Z：1.0 = 最近平面，0.0 = 最远平面。 范围 [0.0, 1.0]。 可用于深度排序（同一像素多图层命中时按深度排序）。 |
| `worldPosition` | `property` | `readonly worldPosition?: Float32Array` | 从深度反算的 3D 世界坐标。 Float32Array 长度 3，布局 [x, y, z]。 通过 inverseVPMatrix × 屏幕坐标 + 深度 反投影得出。 3D 模式下可用于精确的空间分析（如测距、体积计算）。 可选，2D 模式下或深度不可用时为 undefined。 |
| `normal` | `property` | `readonly normal?: Float32Array` | 命中表面的法线向量。 Float32Array 长度 3，布局 [nx, ny, nz]，单位向量。 从 G-Buffer 或相邻深度差分估算得出。 可用于光照计算、法线方向判断等。 可选，仅在 3D 模式且法线信息可用时提供。 |

**示例**:

```ts
const result: PickResult = {
  featureId: 42,
  layerId: 'buildings',
  sourceId: 'openmaptiles',
  coordinates: [116.39, 39.91],
  screenPosition: [960, 540],
  properties: { name: '国贸大厦', height: 330 },
  depth: 0.85,
  worldPosition: new Float32Array([1234.5, 5678.9, 330.0]),
  normal: new Float32Array([0, 0, 1]),
};
```

### `PointGeometry` `interface`

GeoJSON 点几何（RFC 7946 §3.1.2）。
表示空间中的一个单独位置。
坐标为单个 Position。

```ts
interface PointGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L64`](../../src/packages/core/src/types/geometry.ts#L64)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'Point'` | 几何类型鉴别字面量，固定为 `'Point'` |
| `coordinates` | `property` | `readonly coordinates: Position` | 点的坐标位置。 2D: [longitude, latitude]，单位度 3D: [longitude, latitude, altitude]，altitude 单位米 |

**示例**:

```ts
const point: PointGeometry = {
  type: 'Point',
  coordinates: [116.3912757, 39.906217]
};
```

### `PolygonGeometry` `interface`

GeoJSON 多边形几何（RFC 7946 §3.1.6）。
表示一个多边形面，可包含孔洞。
coordinates[0] 为外环（逆时针），coordinates[1..n] 为内环/孔洞（顺时针）。
每个环至少 4 个坐标点，且首尾坐标必须相同。

```ts
interface PolygonGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L159`](../../src/packages/core/src/types/geometry.ts#L159)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'Polygon'` | 几何类型鉴别字面量，固定为 `'Polygon'` |
| `coordinates` | `property` | `readonly coordinates: LinearRing[]` | 多边形环坐标数组。 coordinates[0]: 外环（逆时针方向，RFC 7946 推荐） coordinates[1..n]: 内环/孔洞（顺时针方向） 每个环为 LinearRing，即首尾坐标相同的闭合路径。 |

**示例**:

```ts
const polygon: PolygonGeometry = {
  type: 'Polygon',
  coordinates: [
    [[100,0], [101,0], [101,1], [100,1], [100,0]],  // 外环
    [[100.2,0.2], [100.8,0.2], [100.8,0.8], [100.2,0.8], [100.2,0.2]]  // 孔洞
  ]
};
```

### `PostEffectSubmission` `interface` `@experimental`

One encoding's ownership, handed to the actual queue submitter.

```ts
interface PostEffectSubmission
```

源码定位: [`src/packages/core/src/types/render-submission.ts#L2`](../../src/packages/core/src/types/render-submission.ts#L2)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `submitted` | `method` | `submitted(): Promise<void>` | Call after queue.submit; resolves when this encoding's resources can be reused. |
| `discard` | `method` | `discard(): void` | Discard commands that will never be submitted; repeat calls within the lease are harmless. |

### `ProjectionDef` `interface`

投影模块定义接口。
GIS-Forge 的每种投影（墨卡托、等距圆柱、球面等）都实现此接口。
接口包含投影的数学参数和 GPU 端使用的 WGSL 代码。

通过 L5 的 ExtensionPoint EP2 (CustomProjection) 注册自定义投影。

```ts
interface ProjectionDef
```

源码定位: [`src/packages/core/src/infra/projection.ts#L73`](../../src/packages/core/src/infra/projection.ts#L73)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | 投影唯一标识符。 用于在 ShaderAssembler 中选择对应的 WGSL 投影模块。 例如 'mercator', 'equirectangular', 'globe'。 |
| `epsg` | `property` | `readonly epsg: number` | 对应的 EPSG 代码。 墨卡托 = 3857, WGS84 = 4326, 等。 自定义投影可使用负数或 0 表示非标准。 |
| `wgslCode` | `property` | `readonly wgslCode: string` | GPU 端投影函数的 WGSL 代码。 包含 `fn projectPosition(lonLat: vec2<f32>) -> vec2<f32>` 等函数。 由 ShaderAssembler 在编译 shader 时注入到顶点着色器中。 不同投影的 WGSL 代码被编译为不同的 Shader Variant。 |
| `bounds` | `property` | `readonly bounds: BBox2D` | 投影的有效地理范围（经纬度包围盒）。 超出此范围的坐标在该投影中可能产生严重畸变或无法表示。 用于 TileScheduler 判断哪些瓦片在当前投影下可见。 |
| `isGlobal` | `property` | `readonly isGlobal: boolean` | 是否为全球投影（能显示整个地球）。 true: 球面投影（Globe3D）、等距圆柱投影等。 false: 区域投影（如 Lambert, UTM）。 |
| `requiresDoublePrecision` | `property` | `readonly requiresDoublePrecision: boolean` | 是否需要双精度支持。 true: 投影范围很大或坐标值很大，需要 SplitDouble/RTC。 球面投影和墨卡托在全球范围下通常需要双精度。 |
| `wrapsX` | `property` | `readonly wrapsX: boolean` | X 轴是否环绕（循环连续）。 true: 经度 -180° 和 180° 连续（如墨卡托、球面）。 false: X 轴有明确的边界。 |
| `antimeridianHandling` | `property` | `readonly antimeridianHandling: 'wrap' \| 'split' \| 'none'` | 反子午线处理策略。 - 'wrap': 自动将跨越反子午线的几何体包裹到正确位置 - 'split': 将跨越反子午线的几何体分裂为两部分 - 'none': 不处理（仅限区域投影） |
| `project` | `method` | `project(lon: number, lat: number): [number, number]` | CPU 端正向投影函数：经纬度（度）→ 投影坐标。 用于在 CPU 端进行坐标预处理（如瓦片范围计算、标注定位）。 |
| `unproject` | `method` | `unproject(x: number, y: number): [number, number]` | CPU 端反向投影函数：投影坐标 → 经纬度（度）。 用于屏幕坐标拾取、鼠标位置转经纬度等操作。 |
| `tileGrid` | `property` | `readonly tileGrid?: TileGridDefinition` | 可选的瓦片网格定义。 如果投影有自己的瓦片网格（如 WMTS 非标准矩阵），在此定义。 不提供时使用默认的 Web 墨卡托瓦片网格。 |

**示例**:

```ts
const mercator: ProjectionDef = {
  id: 'mercator',
  epsg: 3857,
  wgslCode: '...',     // WGSL 投影函数
  bounds: { west: -180, south: -85.06, east: 180, north: 85.06 },
  isGlobal: false,
  requiresDoublePrecision: false,
  wrapsX: true,
  antimeridianHandling: 'wrap',
  project: (lon, lat) => [...],
  unproject: (x, y) => [...],
};
```

### `RenderPassStats` `interface`

Immutable statistics for one logical graph node, which may encode several native passes.

```ts
interface RenderPassStats
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L11`](../../src/packages/core/src/types/render-stats.ts#L11)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `id` | `property` | `readonly id: string` | Logical graph node or legacy timer label. |
| `cpuDurationMs` | `property` | `readonly cpuDurationMs: number` | Synchronous callback encoding duration in milliseconds. |
| `gpuDurationMs` | `property` | `readonly gpuDurationMs: number \| null` | Sum of this node's measured native pass durations; null unless all are available. |
| `drawCallCount` | `property` | `readonly drawCallCount: number` | Direct, indirect and observed bundle draw commands; excludes dispatches. |
| `indirectDrawCallCount` | `property` | `readonly indirectDrawCallCount: number` | Draw commands whose geometry counts reside in GPU buffers. |
| `dispatchCount` | `property` | `readonly dispatchCount: number` | Compute dispatch commands, including indirect dispatches. |
| `renderPassCount` | `property` | `readonly renderPassCount: number` | Native render passes opened by this node. |
| `computePassCount` | `property` | `readonly computePassCount: number` | Native compute passes opened by this node. |
| `untrackedBundleCount` | `property` | `readonly untrackedBundleCount: number` | Executions of opaque bundles created outside the observed device. |
| `gpuTimingStatus` | `property` | `readonly gpuTimingStatus: GPUTimingStatus` | Whether this node has a complete GPU duration. |

### `RTree` `interface`

R-Tree 空间索引接口。
支持 STR 批量加载、逐个插入/删除、矩形查询、碰撞检测。

```ts
interface RTree<T = unknown>
```

源码定位: [`src/packages/core/src/index/rtree.ts#L48`](../../src/packages/core/src/index/rtree.ts#L48)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `load` | `method` | `load(items: RTreeItem<T>[]): void` | 批量加载数据项（比逐个 insert 快 10 倍+）。 使用 STR (Sort-Tile-Recursive) 算法自底向上构建平衡树。 调用此方法会清空现有数据。 |
| `insert` | `method` | `insert(item: RTreeItem<T>): void` | 插入单个数据项。 选择面积增长最小的叶节点插入，必要时分裂节点。 |
| `remove` | `method` | `remove(item: RTreeItem<T>): boolean` | 删除一个数据项。 使用引用相等 (===) 比较来匹配项。 |
| `search` | `method` | `search(bbox: { minX: number; minY: number; maxX: number; maxY: number }): RTreeItem<T>[]` | 矩形范围查询：返回所有与给定包围盒重叠的项。 |
| `collides` | `method` | `collides(bbox: { minX: number; minY: number; maxX: number; maxY: number }): boolean` | 碰撞检测：检查是否存在与给定包围盒重叠的项。 比 search 更快，因为找到第一个就返回。 |
| `all` | `method` | `all(): RTreeItem<T>[]` | 返回所有存储的项。 |
| `size` | `property` | `readonly size: number` | 当前存储的项数 |
| `clear` | `method` | `clear(): void` | 清空整棵树 |

### `RTreeItem` `interface`

R-Tree 中存储的项，包含包围盒和关联数据。
包围盒使用 minX/minY/maxX/maxY 格式（非 west/south/east/north），
更适合通用空间索引场景。

```ts
interface RTreeItem<T = unknown>
```

源码定位: [`src/packages/core/src/index/rtree.ts#L27`](../../src/packages/core/src/index/rtree.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `minX` | `property` | `readonly minX: number` | 包围盒最小 x |
| `minY` | `property` | `readonly minY: number` | 包围盒最小 y |
| `maxX` | `property` | `readonly maxX: number` | 包围盒最大 x |
| `maxY` | `property` | `readonly maxY: number` | 包围盒最大 y |
| `data` | `property` | `readonly data: T` | 关联数据 |

**示例**:

```ts
const item: RTreeItem<string> = { minX: 0, minY: 0, maxX: 1, maxY: 1, data: "building-42" };
```

### `SegmentIntersection` `interface`

线段-线段相交检测结果。
包含交点坐标和两条线段上的参数值 t、u。

```ts
interface SegmentIntersection
```

源码定位: [`src/packages/core/src/algorithm/intersect.ts#L13`](../../src/packages/core/src/algorithm/intersect.ts#L13)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `x` | `property` | `readonly x: number` | 交点 x 坐标 |
| `y` | `property` | `readonly y: number` | 交点 y 坐标 |
| `t` | `property` | `readonly t: number` | 第一条线段上的参数 t ∈ [0, 1]，表示交点位置：P = P1 + t * (P2 - P1) |
| `u` | `property` | `readonly u: number` | 第二条线段上的参数 u ∈ [0, 1]，表示交点位置：P = P3 + u * (P4 - P3) |

### `SourceSpec` `interface`

数据源规格。
描述地图数据的来源类型、访问地址和参数约束。
不同的 type 值对应不同的数据获取和解码策略。

```ts
interface SourceSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L169`](../../src/packages/core/src/types/style-spec.ts#L169)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `type` | `property` | `readonly type: 'vector' \| 'raster' \| 'raster-dem' \| 'geojson' \| 'image' \| 'video' \| '3dtiles' \| string` | 数据源类型。 内置类型： - `'vector'`: 矢量瓦片（MVT/PBF 格式） - `'raster'`: 栅格影像瓦片（PNG/JPEG/WebP） - `'raster-dem'`: 栅格 DEM 高程瓦片 - `'geojson'`: 内嵌或远程 GeoJSON 数据 - `'image'`: 静态地理参考图片 - `'video'`: 静态地理参考视频 - `'3dtiles'`: OGC 3D Tiles（GIS-Forge 扩展） 允许 string 以支持 ExtensionRegistry 注册的自定义数据源类型。 |
| `url` | `property` | `readonly url?: string` | TileJSON 元数据 URL。 指向一个 TileJSON 端点，引擎会自动获取 tiles/bounds/minzoom/maxzoom 等信息。 与 tiles 字段互斥——指定 url 时忽略 tiles。 可选。 |
| `urls` | `property` | `readonly urls?: string[]` | 多个备用 TileJSON URL（负载均衡/容灾）。 引擎会按轮询或随机策略选择 URL。 可选，较少使用。 |
| `tiles` | `property` | `readonly tiles?: string[]` | 瓦片 URL 模板数组。 模板中的占位符：`{z}`/`{x}`/`{y}` 分别对应缩放级别/列号/行号。 多个 URL 模板用于子域名负载均衡（如 a/b/c.tiles.example.com）。 与 url 字段互斥——指定 tiles 时忽略 url。 可选（geojson/image/video 类型不需要）。 |
| `data` | `property` | `readonly data?: object \| string` | 内嵌数据对象。 用于 geojson 类型的内嵌 FeatureCollection 或 Feature。 也可为 GeoJSON 文件的 URL 字符串。 对于其他类型不使用。 可选。 |
| `tileSize` | `property` | `readonly tileSize?: number` | 瓦片像素尺寸。 单位：像素。常用值 256 或 512。 影响 LOD 计算和地面分辨率换算。 可选，默认 512（GIS-Forge 默认值，比传统 256 减少请求数）。 |
| `minzoom` | `property` | `readonly minzoom?: number` | 数据源可用的最小缩放级别。 低于此级别时不请求瓦片。 范围 [0, 22]，必须 ≤ maxzoom。 可选，默认 0。 |
| `maxzoom` | `property` | `readonly maxzoom?: number` | 数据源可用的最大缩放级别。 超过此级别时使用 maxzoom 级别的瓦片进行 overscaling。 范围 [0, 22]，必须 ≥ minzoom。 可选，默认 22。 |
| `bounds` | `property` | `readonly bounds?: [number, number, number, number]` | 数据源的地理范围 [west, south, east, north]。 单位：度（°）。 超出此范围的瓦片不会被请求。 用于减少无效请求（如海洋区域不请求建筑物瓦片）。 可选，默认 [-180, -85.051129, 180, 85.051129]（全球墨卡托范围）。 |
| `attribution` | `property` | `readonly attribution?: string` | 数据源归属信息（版权声明）。 显示在地图底部的归属控件中（如 "© OpenStreetMap contributors"）。 支持 HTML 标签（如 `<a>` 链接）。 可选。 |
| `scheme` | `property` | `readonly scheme?: 'xyz' \| 'tms'` | 瓦片编号方案。 - `'xyz'`: 标准 Slippy Map 方案，y 轴从上（北）到下（南），默认值 - `'tms'`: TMS 方案，y 轴从下（南）到上（北），y' = 2^z - 1 - y 可选，默认 `'xyz'`。 |
| `encoding` | `property` | `readonly encoding?: 'mapbox' \| 'terrarium'` | DEM 高程编码方案。 仅用于 `'raster-dem'` 类型的数据源。 - `'mapbox'`: Mapbox Terrain-RGB 编码（height = -10000 + (R×256×256 + G×256 + B) × 0.1） - `'terrarium'`: Terrarium 编码（height = (R×256 + G + B/256) - 32768） 可选，默认 `'mapbox'`。 |
| `promoteId` | `property` | `readonly promoteId?: string` | 要素 ID 提升字段名。 将要素属性中的指定字段值提升为 Feature.id。 用于 FeatureStateManager 需要按 ID 设置状态但原始数据无顶层 id 的场景。 仅对 vector 和 geojson 类型有效。 可选。 |

**示例**:

```ts
const vectorSource: SourceSpec = {
  type: 'vector',
  tiles: ['https://tiles.example.com/{z}/{x}/{y}.pbf'],
  minzoom: 0,
  maxzoom: 14,
};
```

```ts
const geojsonSource: SourceSpec = {
  type: 'geojson',
  data: { type: 'FeatureCollection', features: [] },
};
```

### `SpatialHash` `interface`

空间哈希网格接口。
将 2D 空间分割为等大的正方形单元格，支持快速矩形范围查询。
适合数据分布比较均匀的场景（如屏幕空间碰撞检测）。
对于非均匀分布的数据，建议使用 R-Tree。

```ts
interface SpatialHash<T>
```

源码定位: [`src/packages/core/src/index/spatial-hash.ts#L16`](../../src/packages/core/src/index/spatial-hash.ts#L16)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `insert` | `method` | `insert(minX: number, minY: number, maxX: number, maxY: number, data: T): void` | 插入一个带包围盒的数据项。 数据项会被注册到所有与其包围盒重叠的单元格中。 |
| `query` | `method` | `query(minX: number, minY: number, maxX: number, maxY: number): T[]` | 矩形范围查询：返回所有包围盒与查询矩形重叠的数据。 注意：结果可能包含重复项（当一个项跨越多个单元格时）， 内部已做去重处理。 |
| `clear` | `method` | `clear(): void` | 清空所有数据 |
| `resize` | `method` | `resize(newCellSize: number): void` | 以新的单元格大小重新初始化网格。 已有的数据会被清空。 |

### `StyleSpec` `interface`

GIS-Forge 样式文档（对标 MapLibre Style Spec v8）。
完整描述地图的视觉表现：数据源、图层渲染规则、字形/精灵图资源、
初始视口状态和全局光照参数。

通过 `Map2D.setStyle(spec)` / `Globe3D.setStyle(spec)` 加载。
StyleEngine 解析此规格生成着色器和渲染管线。

```ts
interface StyleSpec
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L37`](../../src/packages/core/src/types/style-spec.ts#L37)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `version` | `property` | `readonly version: 8` | 样式规范版本号，固定为 `8`。 对标 Mapbox/MapLibre Style Specification v8。 引擎在解析时会校验此值，非 8 将抛出错误。 |
| `name` | `property` | `readonly name?: string` | 样式的可读名称。 仅用于 UI 展示和调试日志，不影响渲染。 可选，默认为 undefined。 |
| `metadata` | `property` | `readonly metadata?: Record<string, unknown>` | 样式元数据（自由格式键值对）。 用于存储工具链、编辑器等外部系统的自定义信息。 引擎不解析此字段，原样保留。 可选，默认为 undefined。 |
| `sources` | `property` | `readonly sources: Record<string, SourceSpec>` | 数据源字典。 键为数据源 ID（在 LayerStyleSpec.source 中引用），值为数据源规格。 至少需要一个数据源（除非只有 background 图层）。 |
| `layers` | `property` | `readonly layers: LayerStyleSpec[]` | 图层数组（按渲染顺序排列）。 数组索引 0 在最底层（最先渲染），最后一个在最顶层（最后渲染）。 每个图层引用一个数据源，并定义该数据源数据的可视化规则。 至少需要一个图层。 |
| `glyphs` | `property` | `readonly glyphs?: string` | 字形（Glyph）资源 URL 模板。 用于加载文本标注所需的 SDF（Signed Distance Field）字形数据。 模板中的占位符： - `{fontstack}`: 字体栈名称（如 'Noto Sans Regular'） - `{range}`: Unicode 范围（如 '0-255'）  可选，不使用文字标注时可省略。 |
| `sprite` | `property` | `readonly sprite?: string` | 精灵图（Sprite）资源 URL 前缀。 用于加载图标/图案所需的精灵图集（SpriteSheet）。 引擎会自动追加 `.json`（元数据）和 `.png`（图片）后缀。 高 DPI 设备会尝试加载 `@2x` 版本。  可选，不使用图标/图案时可省略。 |
| `center` | `property` | `readonly center?: [number, number]` | 初始地图中心点 [longitude, latitude]。 单位：度（°）。 可选，可在 Map 构造函数中覆盖。 |
| `zoom` | `property` | `readonly zoom?: number` | 初始缩放级别。 连续值，范围通常 [0, 22]。 可选，可在 Map 构造函数中覆盖。 默认值取决于预设（Map2D 默认 1，Globe3D 默认 2）。 |
| `bearing` | `property` | `readonly bearing?: number` | 初始旋转角 / 方位角。 单位：度（°），注意此处为度（样式规范约定）， 引擎内部会转换为弧度存入 CameraState.bearing。 0 = 正北，正值顺时针旋转。 可选，默认 0。 |
| `pitch` | `property` | `readonly pitch?: number` | 初始俯仰角。 单位：度（°），注意此处为度（样式规范约定）， 引擎内部会转换为弧度存入 CameraState.pitch。 0 = 正俯视，正值向地平线方向倾斜。 可选，默认 0。 |
| `light` | `property` | `readonly light?: LightSpec` | 全局光照参数。 控制 fill-extrusion、hillshade 等图层的光照效果。 可选，默认为引擎内置光照配置。 |

**示例**:

```ts
const style: StyleSpec = {
  version: 8,
  name: 'GIS-Forge Dark',
  sources: {
    openmaptiles: {
      type: 'vector',
      url: 'https://example.com/tiles.json',
    },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#1a1a2e' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water',
      paint: { 'fill-color': '#0f3460' } },
  ],
};
```

### `TemporalHistoryAccess` `interface`

Borrowed views for a single effect. Never retain them across resize, disable or device replacement.

```ts
interface TemporalHistoryAccess
```

源码定位: [`src/packages/core/src/types/temporal-history.ts#L15`](../../src/packages/core/src/types/temporal-history.ts#L15)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `valid` | `property` | `readonly valid: boolean` | True only when a compatible preceding submission populated this effect's history. |
| `previousFrameIndex` | `property` | `readonly previousFrameIndex: number` | Last submitted history frame, or -1 before the first successful publication. |
| `invalidation` | `property` | `readonly invalidation: TemporalHistoryInvalidation \| null` | Why accumulation is unavailable, null for continuous history. |
| `previous` | `method` | `previous(name: string): GPUTextureView` | Previous bank; bindable even when invalid, but the shader must then reject its contents. |
| `current` | `method` | `current(name: string): GPUTextureView` | Bank the effect must completely populate during this encoding. Never aliases previous. |
| `invalidate` | `method` | `invalidate(reason?: TemporalHistoryInvalidation): void` | Invalidate this effect only; the next successfully submitted output may start new history. |

### `TemporalHistoryController` `interface`

Host-only ownership; extensions receive just access, never submission authority.

```ts
interface TemporalHistoryController
```

源码定位: [`src/packages/core/src/types/temporal-history.ts#L27`](../../src/packages/core/src/types/temporal-history.ts#L27)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `access` | `property` | `readonly access: TemporalHistoryAccess` | Read/write views and validity supplied to the extension context. |
| `resize` | `method` | `resize(width: number, height: number): void` | Allocate a complete pair atomically; zero dimensions release history. |
| `begin` | `method` | `begin(frame: Pick<GlobeEffectsFrameContext, 'frameIndex' \| 'sceneVersion' \| 'surfaceVersion' \| 'historyValid' \| 'historyInvalidation'>): void` | Stage one frame; no bank advances until the graph acknowledges its submit. |
| `seal` | `method` | `seal(): PostEffectSubmission` | Close successful encoding and lend a submission token to this graph execution only. |
| `discard` | `method` | `discard(): void` | Cancel an encoding which threw before its token reached the graph. |
| `release` | `method` | `release(): void` | Stop using history and retire its buffers after their last queued use; reusable afterwards. |
| `dispose` | `method` | `dispose(): void` | Permanently cancel and release this owner's resources; repeatable. |

### `TemporalHistoryTextureSpec` `interface`

One independently owned history channel, with two equally sized banks.

```ts
interface TemporalHistoryTextureSpec
```

源码定位: [`src/packages/core/src/types/temporal-history.ts#L7`](../../src/packages/core/src/types/temporal-history.ts#L7)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `name` | `property` | `readonly name: string` | Nonempty name, unique within this effect. |
| `format` | `property` | `readonly format: TemporalHistoryFormat` | Numeric storage format; color radiance is linear HDR. |
| `scale` | `property` | `readonly scale?: number` | Positive fraction/multiple of the physical viewport; default one, rounded up, minimum one pixel. |

### `TileCoord` `interface`

瓦片坐标（XYZ Tile Coordinate）。
在 Web 墨卡托瓦片方案中唯一标识一个瓦片。
x/y 范围为 [0, 2^z - 1]，z 为缩放级别。
遵循 Slippy Map / TMS 瓦片编号约定。

```ts
interface TileCoord
```

源码定位: [`src/packages/core/src/types/tile.ts#L50`](../../src/packages/core/src/types/tile.ts#L50)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `x` | `property` | `readonly x: number` | 瓦片列号（水平方向）。 范围 [0, 2^z - 1]，从左（西）到右（东）递增。 必须为非负整数。 |
| `y` | `property` | `readonly y: number` | 瓦片行号（垂直方向）。 XYZ 方案：范围 [0, 2^z - 1]，从上（北）到下（南）递增。 TMS 方案：方向相反，从下（南）到上（北）递增。 必须为非负整数。 |
| `z` | `property` | `readonly z: number` | 缩放级别（Zoom Level）。 范围通常 [0, 22]，z=0 为全球单瓦片，每增加 1 级分辨率翻倍。 z 级别下共有 2^z × 2^z 个瓦片。 必须为非负整数。 |

**示例**:

```ts
const coord: TileCoord = { x: 215, y: 99, z: 8 };
```

### `TileData` `interface`

瓦片数据容器。
封装从数据源加载并可能经 Worker 解码/处理后的瓦片数据。
泛型参数 T 表示具体的数据类型（如 MVT 解码结果、栅格像素、DEM 高程等）。

```ts
interface TileData<T = any>
```

源码定位: [`src/packages/core/src/types/tile.ts#L141`](../../src/packages/core/src/types/tile.ts#L141)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `data` | `property` | `readonly data: T` | 解码后的瓦片数据。 具体类型取决于数据源和图层类型： - 矢量瓦片：解码后的 Feature 数组或顶点缓冲区 - 栅格瓦片：ImageBitmap 或 Uint8Array 像素数据 - DEM 瓦片：Float32Array 高程数据 - 3D Tiles：解码后的网格数据 |
| `extent` | `property` | `readonly extent: BBox2D` | 瓦片覆盖的地理范围。 与请求时的 TileParams.extent 一致，冗余存储方便下游使用。 |
| `transferables` | `property` | `readonly transferables?: Transferable[]` | 可转移对象列表（Transferable[]）。 用于 Worker→主线程 postMessage 时零拷贝传输 ArrayBuffer。 传输后原 Worker 端的引用将失效（所有权转移）。 可选，无 transferable 数据时为 undefined。 |
| `byteSize` | `property` | `readonly byteSize?: number` | 瓦片数据的字节大小。 用于 MemoryBudget 跟踪 GPU/CPU 内存占用，辅助 LRU 淘汰决策。 单位：字节。可选，未知大小时为 undefined。 |
| `expiresAt` | `property` | `readonly expiresAt?: number` | 缓存过期时间戳（Unix 毫秒）。 超过此时间后应重新请求瓦片数据。 来源于 HTTP Cache-Control / Expires 头。 可选，undefined 表示不设过期（永久缓存或由 LRU 淘汰）。 |

**示例**:

```ts
const tileData: TileData<Uint8Array> = {
  data: decodedPixels,
  extent: { west: 112.5, south: 33.43, east: 114.08, north: 34.30 },
  transferables: [decodedPixels.buffer],
  byteSize: decodedPixels.byteLength,
  expiresAt: Date.now() + 3600_000,
};
```

### `TileGridDefinition` `interface`

瓦片网格定义。
描述投影对应的瓦片网格参数，用于 TileScheduler 计算需要加载的瓦片。

```ts
interface TileGridDefinition
```

源码定位: [`src/packages/core/src/infra/projection.ts#L25`](../../src/packages/core/src/infra/projection.ts#L25)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `origin` | `property` | `readonly origin: [number, number]` | 瓦片网格原点 [x, y]（投影坐标系下）。 通常为左上角坐标。WMTS 标准中即为 TopLeftCorner。 |
| `tileSize` | `property` | `readonly tileSize: number` | 瓦片大小（像素）。 标准值为 256 或 512。影响请求粒度和 GPU 纹理大小。 |
| `resolutions` | `property` | `readonly resolutions: number[]` | 每个缩放级别的分辨率（投影坐标单位/像素）。 数组索引 = 缩放级别，值 = 该级别下每个像素代表的投影单位数。 Web 墨卡托 z=0 分辨率 ≈ 156543.03 m/px。 |
| `matrixIds` | `property` | `readonly matrixIds: string[]` | WMTS 矩阵标识数组。 与 resolutions 一一对应，用于构造 WMTS 瓦片请求 URL。 |

**示例**:

```ts
const webMercatorGrid: TileGridDefinition = {
  origin: [-20037508.34, 20037508.34],    // 左上角
  tileSize: 512,                          // 像素
  resolutions: [156543.03, 78271.52, ...], // 每级分辨率（米/像素）
  matrixIds: ['0', '1', '2', ...],        // WMTS 矩阵标识
};
```

### `TileParams` `interface`

瓦片请求参数。
由 TileScheduler 组装后传递给 SourceManager / WorkerPool，
包含瓦片坐标、地理范围和取消信号。

```ts
interface TileParams
```

源码定位: [`src/packages/core/src/types/tile.ts#L89`](../../src/packages/core/src/types/tile.ts#L89)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `x` | `property` | `readonly x: number` | 瓦片列号。 同 TileCoord.x，范围 [0, 2^z - 1]。 |
| `y` | `property` | `readonly y: number` | 瓦片行号。 同 TileCoord.y，范围 [0, 2^z - 1]。 |
| `z` | `property` | `readonly z: number` | 缩放级别。 同 TileCoord.z，范围 [0, 22]。 |
| `extent` | `property` | `readonly extent: BBox2D` | 瓦片覆盖的地理范围（经纬度包围盒）。 由 TileScheduler 根据瓦片坐标计算得出。 用于 Worker 端的坐标变换和空间查询。 |
| `signal` | `property` | `readonly signal: AbortSignal` | 请求取消信号。 当瓦片不再需要时（如用户快速缩放/平移），通过 AbortController.abort() 取消正在进行的网络请求和 Worker 计算，避免资源浪费。 |

**示例**:

```ts
const params: TileParams = {
  x: 215, y: 99, z: 8,
  extent: { west: 112.5, south: 33.43, east: 114.08, north: 34.30 },
  signal: abortController.signal,
};
```

### `Viewport` `interface`

视口描述。
描述渲染目标（Canvas）的尺寸信息，包含逻辑尺寸和物理尺寸。
物理尺寸 = 逻辑尺寸 × 像素比，用于高 DPI 屏幕的正确渲染。

由 SurfaceManager 在 Canvas resize 时更新，
通过 FrameScheduler 分发到 TileScheduler、LabelManager 等需要尺寸信息的模块。

```ts
interface Viewport
```

源码定位: [`src/packages/core/src/types/viewport.ts#L30`](../../src/packages/core/src/types/viewport.ts#L30)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `width` | `property` | `readonly width: number` | 逻辑宽度（CSS 像素）。 等于 Canvas 元素的 clientWidth。 用于屏幕空间计算（如鼠标坐标映射、UI 布局）。 范围 [1, +∞)，必须为正整数。 |
| `height` | `property` | `readonly height: number` | 逻辑高度（CSS 像素）。 等于 Canvas 元素的 clientHeight。 用于屏幕空间计算。 范围 [1, +∞)，必须为正整数。 |
| `physicalWidth` | `property` | `readonly physicalWidth: number` | 物理宽度（设备像素）。 等于 width × pixelRatio，即 Canvas 元素的实际绘制像素宽度。 对应 WebGPU texture 的 width。 范围 [1, +∞)，必须为正整数。 |
| `physicalHeight` | `property` | `readonly physicalHeight: number` | 物理高度（设备像素）。 等于 height × pixelRatio，即 Canvas 元素的实际绘制像素高度。 对应 WebGPU texture 的 height。 范围 [1, +∞)，必须为正整数。 |
| `pixelRatio` | `property` | `readonly pixelRatio: number` | 设备像素比（Device Pixel Ratio, DPR）。 通常等于 window.devicePixelRatio。 标准屏幕为 1.0，Retina/HiDPI 屏幕为 2.0 或 3.0。 compat-mobile 包可能主动降低此值以提升移动端性能。 范围 (0, +∞)，通常为 [1.0, 3.0]。 |

**示例**:

```ts
const viewport: Viewport = {
  width: 1920,
  height: 1080,
  physicalWidth: 3840,
  physicalHeight: 2160,
  pixelRatio: 2.0,
};
```

### `VincentyDirectResult` `interface`

Vincenty 正解（Direct Problem）的返回结果。
给定起点、初始方位角和距离，计算终点坐标和终点方位角。

```ts
interface VincentyDirectResult
```

源码定位: [`src/packages/core/src/geo/geodesic.ts#L18`](../../src/packages/core/src/geo/geodesic.ts#L18)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `lon` | `property` | `readonly lon: number` | 终点经度（弧度） |
| `lat` | `property` | `readonly lat: number` | 终点纬度（弧度） |
| `finalBearing` | `property` | `readonly finalBearing: number` | 终点处的方位角（弧度），范围 [0, 2π)。即在终点处沿测地线前进方向的方位角 |

### `FilterExpression` `type`

过滤表达式。
用于 LayerStyleSpec.filter，决定哪些要素参与渲染。
语法与 StyleExpression 相同，但求值结果必须为布尔值。
true = 渲染该要素，false = 跳过该要素。

```ts
type FilterExpression = StyleExpression
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L561`](../../src/packages/core/src/types/style-spec.ts#L561)

**示例**:

```ts
const filter: FilterExpression = ['all',
  ['==', ['get', 'type'], 'highway'],
  ['>=', ['get', 'lanes'], 2],
];
```

### `GeoForgeErrorCodeType` `type`

单个错误码的字符串联合类型。

```ts
type GeoForgeErrorCodeType = (typeof GeoForgeErrorCode)[keyof typeof GeoForgeErrorCode]
```

源码定位: [`src/packages/core/src/infra/errors.ts#L96`](../../src/packages/core/src/infra/errors.ts#L96)

### `Geometry` `type`

GeoJSON 几何联合类型。
涵盖 RFC 7946 定义的全部 7 种几何类型的可辨识联合（Discriminated Union）。
通过 `type` 字段进行类型窄化（type narrowing）。

```ts
type Geometry = | PointGeometry | MultiPointGeometry | LineStringGeometry | MultiLineStringGeometry | PolygonGeometry | MultiPolygonGeometry | GeometryCollectionGeometry
```

源码定位: [`src/packages/core/src/types/geometry.ts#L241`](../../src/packages/core/src/types/geometry.ts#L241)

**示例**:

```ts
function getType(g: Geometry): string {
  switch (g.type) {
    case 'Point': return `Point at ${g.coordinates}`;
    case 'Polygon': return `Polygon with ${g.coordinates.length} rings`;
    default: return g.type;
  }
}
```

### `GeometryType` `type`

GeoJSON 几何类型字符串枚举（RFC 7946 §1.4）。
用于 Geometry 接口的 `type` 字段鉴别联合。
共 7 种几何类型，涵盖点、线、面及其多要素变体和异构集合。

```ts
type GeometryType = | 'Point' | 'MultiPoint' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon' | 'GeometryCollection'
```

源码定位: [`src/packages/core/src/types/geometry.ts#L17`](../../src/packages/core/src/types/geometry.ts#L17)

**示例**:

```ts
const geoType: GeometryType = 'Polygon';
```

### `GlobeAtmosphereLUTDebugName` `type` `@experimental`

Physical atmosphere lookup table names shared by API debug controls and frame-owned borrowed views.

```ts
type GlobeAtmosphereLUTDebugName = 'transmittance' | 'multipleScattering' | 'irradiance' | 'scattering' | 'singleMieScattering' | 'higherOrderScattering'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L9`](../../src/packages/core/src/types/globe-effects.ts#L9)

### `GlobeEffectsQuality` `type` `@experimental`

Requested sampling budget, independent of artistic parameters.

```ts
type GlobeEffectsQuality = 'low' | 'medium' | 'high'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L5`](../../src/packages/core/src/types/globe-effects.ts#L5)

### `GlobeEffectsStatus` `type` `@experimental`

Actual lifecycle of an effect or the complete effects graph.

```ts
type GlobeEffectsStatus = 'initializing' | 'ready' | 'disabled' | 'error'
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L7`](../../src/packages/core/src/types/globe-effects.ts#L7)

### `GlobeEffectsUpdate` `type` `@experimental`

Atomic partial update; undefined skips a field and only lutUrl accepts null.

```ts
type GlobeEffectsUpdate = EffectsUpdate<GlobeEffectsOptions>
```

源码定位: [`src/packages/core/src/types/globe-effects.ts#L121`](../../src/packages/core/src/types/globe-effects.ts#L121)

### `GlobeHistoryInvalidation` `type` `@experimental`

Why the preceding submission cannot be accumulated.

```ts
type GlobeHistoryInvalidation = 'first-frame' | 'camera-cut' | 'time-jump' | 'surface' | 'scene' | 'hidden' | 'failure'
```

源码定位: [`src/packages/core/src/types/globe-effects-frame.ts#L7`](../../src/packages/core/src/types/globe-effects-frame.ts#L7)

### `GPUTimingStatus` `type`

Availability of an actual timestamp measurement; unavailable is never a zero-duration sample.

```ts
type GPUTimingStatus = 'unavailable' | 'pending' | 'ready' | 'busy' | 'incomplete' | 'error'
```

源码定位: [`src/packages/core/src/types/render-stats.ts#L2`](../../src/packages/core/src/types/render-stats.ts#L2)

### `InternalEventMap` `type`

内部总线支持的事件名 → 载荷类型映射。
键名使用 `域:动作` 约定，与架构文档 InternalBus 章节一致。

```ts
type InternalEventMap = { 'tile:loaded': { sourceId: string; coord: TileCoord; data: any; }; 'tile:error': { sourceId: string; coord: TileCoord; error: Error; }; 'tile:evicted': { sourceId: string; coord: TileCoord; }; 'camera:changed': { state: CameraState; }; 'camera:idle': { stat…
```

源码定位: [`src/packages/core/src/infra/internal-bus.ts#L17`](../../src/packages/core/src/infra/internal-bus.ts#L17)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `'tile:loaded'` | `property` | `'tile:loaded': { sourceId: string; coord: TileCoord; data: any; }` | 瓦片加载成功，data 为解码后的业务载荷（类型由数据源决定） |
| `'tile:error'` | `property` | `'tile:error': { sourceId: string; coord: TileCoord; error: Error; }` | 瓦片加载或解码失败 |
| `'tile:evicted'` | `property` | `'tile:evicted': { sourceId: string; coord: TileCoord; }` | 瓦片从缓存淘汰 |
| `'camera:changed'` | `property` | `'camera:changed': { state: CameraState; }` | 相机状态已更新（平移/缩放/旋转等） |
| `'camera:idle'` | `property` | `'camera:idle': { state: CameraState; }` | 相机交互静止（用于延迟加载、标注重排等） |
| `'memory:warning'` | `property` | `'memory:warning': { snapshot: any; }` | 内存压力预警（接近预算阈值） |
| `'memory:eviction'` | `property` | `'memory:eviction': { evictedIds: string[]; }` | 已执行淘汰，释放资源 |
| `'layer:added'` | `property` | `'layer:added': { layer: any; }` | 图层已加入场景 |
| `'layer:removed'` | `property` | `'layer:removed': { layerId: string; }` | 图层已从场景移除 |
| `'layer:data-changed'` | `property` | `'layer:data-changed': { layerId: string; }` | 图层关联数据变更（样式/源数据等） |
| `'device:lost'` | `property` | `'device:lost': { reason: string; }` | WebGPU 设备丢失 |
| `'device:restored'` | `property` | `'device:restored': Record<string, never>` | WebGPU 设备恢复完成 |
| `'frame:begin'` | `property` | `'frame:begin': { frameIndex: number; }` | 帧开始（用于统计与调试） |
| `'frame:end'` | `property` | `'frame:end': { stats: any; }` | 帧结束（携带本帧统计） |

### `InterpolationType` `type`

插值类型定义。
控制 `['interpolate', ...]` 表达式在停靠点之间的插值方式。

- `['linear']`: 线性插值，在相邻停靠点之间均匀过渡
- `['exponential', base]`: 指数插值，base 控制增长速率（base=1 等同线性，base>1 加速增长）
- `['cubic-bezier', x1, y1, x2, y2]`: 三次贝塞尔曲线插值，
  (x1,y1) 和 (x2,y2) 为控制点坐标，范围 [0,1]

```ts
type InterpolationType = | ['linear'] | ['exponential', number] | ['cubic-bezier', number, number, number, number]
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L544`](../../src/packages/core/src/types/style-spec.ts#L544)

**示例**:

```ts
const linear: InterpolationType = ['linear'];
const exponential: InterpolationType = ['exponential', 1.5];
const bezier: InterpolationType = ['cubic-bezier', 0.42, 0, 0.58, 1];
```

### `LinearRing` `type`

GeoJSON 线性环（Linear Ring）坐标数组。
由 4 个或更多位置组成的闭合环，首尾坐标必须相同（RFC 7946 §3.1.6）。
外环为逆时针方向，内环（孔洞）为顺时针方向。

```ts
type LinearRing = Position[]
```

源码定位: [`src/packages/core/src/types/geometry.ts#L49`](../../src/packages/core/src/types/geometry.ts#L49)

**示例**:

```ts
const ring: LinearRing = [[0,0], [10,0], [10,10], [0,10], [0,0]];
```

### `LogLevel` `type`

日志级别。
控制 GIS-Forge 内部日志的输出粒度，由 Logger 模块使用。
级别从低到高（详细到精简）：

- `'debug'`: 调试信息（帧率、瓦片加载详情、管线创建等）
- `'info'`: 一般信息（初始化完成、样式加载成功等）
- `'warn'`: 警告（性能问题、降级处理、已废弃 API 使用等）
- `'error'`: 错误（GPU 丢失、网络失败、着色器编译错误等）
- `'none'`: 完全静默，不输出任何日志

设置某级别后，只输出该级别及更高级别的日志。

```ts
type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'none'
```

源码定位: [`src/packages/core/src/types/events.ts#L339`](../../src/packages/core/src/types/events.ts#L339)

**示例**:

```ts
const level: LogLevel = 'warn'; // 只输出 warn 和 error
```

### `MapEventType` `type`

地图事件类型字符串枚举。
涵盖所有 GIS-Forge 地图实例可触发的事件，分为以下类别：

**指针交互事件**：click, dblclick, contextmenu, mousedown/up/move, mouseenter/leave,
  touchstart/end/move, wheel
**相机运动事件**：movestart/move/moveend, zoomstart/zoom/zoomend,
  rotatestart/rotate/rotateend, pitchstart/pitch/pitchend
**生命周期事件**：load, idle, resize, remove
**数据事件**：data, sourcedata, tiledata, error
**渲染事件**：render, prerender, postrender

```ts
type MapEventType = | 'click' | 'dblclick' | 'contextmenu' | 'mousedown' | 'mouseup' | 'mousemove' | 'mouseenter' | 'mouseleave' | 'touchstart' | 'touchend' | 'touchmove' | 'wheel' | 'movestart' | 'move' | 'moveend' | 'zoomstart' | 'zoom' | 'zoomend' | 'rotatestart' | 'rotate' |…
```

源码定位: [`src/packages/core/src/types/events.ts#L29`](../../src/packages/core/src/types/events.ts#L29)

**示例**:

```ts
map.on('click', (e: MapPointerEvent) => { ... });
map.on('moveend', () => { ... });
```

### `Mat3f` `type`

3×3 浮点矩阵（单精度，列主序）。
底层为 Float32Array，长度为 9。
列主序（Column-Major）存储，与 WGSL `mat3x3<f32>` 一致。

索引映射：
```
| m[0]  m[3]  m[6] |     | c0r0  c1r0  c2r0 |
| m[1]  m[4]  m[7] |  =  | c0r1  c1r1  c2r1 |
| m[2]  m[5]  m[8] |     | c0r2  c1r2  c2r2 |
```

用于法线变换（Model 矩阵的逆转置左上 3×3）、2D 仿射变换等。

```ts
type Mat3f = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L60`](../../src/packages/core/src/types/math-types.ts#L60)

**示例**:

```ts
const identity3: Mat3f = new Float32Array([1,0,0, 0,1,0, 0,0,1]);
```

### `Mat4d` `type`

4×4 浮点矩阵（双精度，列主序）。
底层为 Float64Array，长度为 16。
列主序（Column-Major）存储，与单精度 Mat4f 布局一致。
用于 CPU 端高精度矩阵运算：Split-Double RTC 相机矩阵、
椭球体坐标系变换等需要超出 Float32 精度的场景。
最终传 GPU 前需降精度到 Mat4f 或使用 RTC（Relative To Center）拆分。

```ts
type Mat4d = Float64Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L141`](../../src/packages/core/src/types/math-types.ts#L141)

**示例**:

```ts
const viewMatrixD: Mat4d = new Float64Array(16);
```

### `Mat4f` `type`

4×4 浮点矩阵（单精度，列主序）。
底层为 Float32Array，长度为 16。
列主序（Column-Major）存储，与 WGSL `mat4x4<f32>` 一致，CPU→GPU 零拷贝。

索引映射：
```
| m[0]  m[4]  m[8]   m[12] |     | c0r0 c1r0 c2r0 c3r0 |
| m[1]  m[5]  m[9]   m[13] |  =  | c0r1 c1r1 c2r1 c3r1 |
| m[2]  m[6]  m[10]  m[14] |     | c0r2 c1r2 c2r2 c3r2 |
| m[3]  m[7]  m[11]  m[15] |     | c0r3 c1r3 c2r3 c3r3 |
```

用于 Model-View-Projection 变换、投影矩阵、视图矩阵等核心渲染管线。

```ts
type Mat4f = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L82`](../../src/packages/core/src/types/math-types.ts#L82)

**示例**:

```ts
const identity4: Mat4f = new Float32Array([
  1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1
]);
```

### `PerformanceAction` `type`

Host actions; scaling is absolute relative to the requested surface size.

```ts
type PerformanceAction = | { readonly type: 'reduce-resolution'; readonly scale: number } | { readonly type: 'reduce-tile-quality'; readonly maxZoom: number } | { readonly type: 'disable-postprocess'; readonly passId: string } | { readonly type: 'reduce-label-density'; readonly facto…
```

源码定位: [`src/packages/core/src/types/performance.ts#L29`](../../src/packages/core/src/types/performance.ts#L29)

### `Position` `type`

GeoJSON 位置坐标（RFC 7946 §3.1.1）。
2D 位置为 [longitude, latitude]，3D 位置为 [longitude, latitude, altitude]。
- longitude: 经度，单位度（°），范围 [-180, 180]
- latitude: 纬度，单位度（°），范围 [-90, 90]
- altitude: 海拔高度，单位米（m），可选

注意：GeoJSON 坐标顺序为 [经度, 纬度]（与 [lat, lng] 相反）。

```ts
type Position = [number, number] | [number, number, number]
```

源码定位: [`src/packages/core/src/types/geometry.ts#L39`](../../src/packages/core/src/types/geometry.ts#L39)

**示例**:

```ts
const pos2d: Position = [116.3912757, 39.906217];
const pos3d: Position = [116.3912757, 39.906217, 50.0];
```

### `QualityLevel` `type`

Existing runtime quality names; the manager preserves the requested selection.

```ts
type QualityLevel = 'ultra' | 'high' | 'medium' | 'low' | 'potato'
```

源码定位: [`src/packages/core/src/types/performance.ts#L14`](../../src/packages/core/src/types/performance.ts#L14)

### `Quatf` `type`

四元数（单精度）。
底层为 Float32Array，长度为 4，布局 [x, y, z, w]。
遵循 Hamilton 约定：w 为实部，xyz 为虚部。
用于 3D 旋转表示，相比欧拉角无万向锁问题，相比矩阵更紧凑。
支持球面线性插值（slerp）实现平滑旋转过渡。

```ts
type Quatf = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L94`](../../src/packages/core/src/types/math-types.ts#L94)

**示例**:

```ts
const identityQuat: Quatf = new Float32Array([0, 0, 0, 1]); // 单位四元数
```

### `StyleExpression` `type`

样式表达式（Style Expression）。
GIS-Forge 样式系统的核心，用于在样式规格中定义数据驱动和缩放级别相关的动态值。
支持以下运算符类别：

**属性访问**：`['get', name]`, `['has', name]`
**比较**：`['==', a, b]`, `['!=', a, b]`, `['>', a, b]`, `['<', a, b]`, `['>=', a, b]`, `['<=', a, b]`
**逻辑**：`['all', ...exprs]`, `['any', ...exprs]`, `['!', expr]`
**条件**：`['case', cond1, val1, ..., fallback]`, `['match', input, ...pairs, fallback]`, `['coalesce', ...exprs]`
**插值**：`['interpolate', type, input, stop1, val1, ...]`, `['step', input, default, stop1, val1, ...]`
**缩放**：`['zoom']`

表达式可递归嵌套，叶节点为字面值（number/string/boolean）。

```ts
type StyleExpression = | number | string | boolean | ['get', string] | ['has', string] | ['==', StyleExpression, StyleExpression] | ['!=', StyleExpression, StyleExpression] | ['>', StyleExpression, StyleExpression] | ['<', StyleExpression, StyleExpression] | ['>=', StyleExpression,…
```

源码定位: [`src/packages/core/src/types/style-spec.ts#L508`](../../src/packages/core/src/types/style-spec.ts#L508)

**示例**:

```ts
const colorExpr: StyleExpression = [
  'interpolate', ['linear'], ['zoom'],
  10, '#ffffcc',
  15, '#ff0000',
];
```

```ts
const filterExpr: StyleExpression = [
  'all',
  ['==', ['get', 'class'], 'residential'],
  ['>', ['get', 'height'], 10],
];
```

### `TemporalHistoryFormat` `type`

Supported uncompressed, sampleable history attachments; depth remains finite Reversed-Z.

```ts
type TemporalHistoryFormat = 'rgba16float' | 'rg16float' | 'r16float' | 'r32float' | 'rg32float' | 'rgba32float' | 'r8unorm' | 'depth32float'
```

源码定位: [`src/packages/core/src/types/temporal-history.ts#L5`](../../src/packages/core/src/types/temporal-history.ts#L5)

### `TemporalHistoryInvalidation` `type`

Local effect changes do not invalidate another effect's accumulation.

```ts
type TemporalHistoryInvalidation = GlobeHistoryInvalidation | 'effect' | 'disabled'
```

源码定位: [`src/packages/core/src/types/temporal-history.ts#L13`](../../src/packages/core/src/types/temporal-history.ts#L13)

### `TileState` `type`

瓦片生命周期状态。
TileScheduler 使用此状态管理瓦片的加载流程和缓存策略。

状态流转：
```
empty → loading → loaded → cached
                ↘ error → (重试) → loading
```

- `'empty'`: 初始状态，瓦片尚未开始加载
- `'loading'`: 正在从网络/Worker 加载中
- `'loaded'`: 加载完成，数据已就绪且正在渲染中
- `'error'`: 加载失败（网络错误、解码失败等），等待重试
- `'cached'`: 不在当前视口中但仍在 LRU 缓存中，可被快速恢复

```ts
type TileState = 'empty' | 'loading' | 'loaded' | 'error' | 'cached'
```

源码定位: [`src/packages/core/src/types/tile.ts#L205`](../../src/packages/core/src/types/tile.ts#L205)

**示例**:

```ts
let state: TileState = 'empty';
state = 'loading'; // 开始加载
state = 'loaded';  // 加载成功
```

### `Vec2d` `type`

2D 浮点向量（双精度）。
底层为 Float64Array，长度为 2，布局 [x, y]。
用于需要高精度的 CPU 计算场景：经纬度坐标转换、墨卡托投影、大地测量等。
Float64 提供约 15-17 位有效数字，可满足亚毫米级地理精度需求。

```ts
type Vec2d = Float64Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L107`](../../src/packages/core/src/types/math-types.ts#L107)

**示例**:

```ts
const lngLat: Vec2d = new Float64Array([116.3912757, 39.906217]); // 北京经纬度
```

### `Vec2f` `type`

2D 浮点向量（单精度）。
底层为 Float32Array，长度为 2，布局 [x, y]。
用于 2D 屏幕坐标、纹理坐标、2D 位移等场景。
与 WGSL 中的 `vec2<f32>` 内存布局完全对齐，CPU→GPU 零拷贝。

```ts
type Vec2f = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L18`](../../src/packages/core/src/types/math-types.ts#L18)

**示例**:

```ts
const v: Vec2f = new Float32Array([1.0, 2.0]);
```

### `Vec3d` `type`

3D 浮点向量（双精度）。
底层为 Float64Array，长度为 3，布局 [x, y, z]。
用于 ECEF 笛卡尔坐标、高精度大地测量、椭球体法线计算等。
ECEF 坐标值可达数百万米量级，必须使用 Float64 避免精度丢失。

```ts
type Vec3d = Float64Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L118`](../../src/packages/core/src/types/math-types.ts#L118)

**示例**:

```ts
const ecef: Vec3d = new Float64Array([-2187110.0, 4524060.0, 4069060.0]);
```

### `Vec3f` `type`

3D 浮点向量（单精度）。
底层为 Float32Array，长度为 3，布局 [x, y, z]。
用于 3D 位置、法线、方向向量、RGB 颜色等场景。
注意：WGSL 中 `vec3<f32>` 在 uniform buffer 中对齐到 16 字节（4 个 float），
但在 storage buffer / vertex buffer 中紧凑排列（12 字节）。

```ts
type Vec3f = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L30`](../../src/packages/core/src/types/math-types.ts#L30)

**示例**:

```ts
const normal: Vec3f = new Float32Array([0, 1, 0]);
```

### `Vec4d` `type`

4D 浮点向量（双精度）。
底层为 Float64Array，长度为 4，布局 [x, y, z, w]。
用于双精度齐次坐标变换、高精度裁剪计算等场景。

```ts
type Vec4d = Float64Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L128`](../../src/packages/core/src/types/math-types.ts#L128)

**示例**:

```ts
const homogeneous: Vec4d = new Float64Array([100.0, 200.0, 300.0, 1.0]);
```

### `Vec4f` `type`

4D 浮点向量（单精度）。
底层为 Float32Array，长度为 4，布局 [x, y, z, w]。
用于齐次坐标、RGBA 颜色、裁剪空间坐标等场景。
与 WGSL 中的 `vec4<f32>` 内存布局完全对齐（16 字节）。

```ts
type Vec4f = Float32Array
```

源码定位: [`src/packages/core/src/types/math-types.ts#L41`](../../src/packages/core/src/types/math-types.ts#L41)

**示例**:

```ts
const color: Vec4f = new Float32Array([1, 0, 0, 1]); // 红色 RGBA
```

---

## `@gis-forge/analysis`

- **架构层**: `L0`（分组 `L0`）
- **入口文件**: [`src/packages/analysis/src/index.ts`](../../src/packages/analysis/src/index.ts)
- **职责**: 9 大纯浏览器端空间分析模块（缓冲、布尔、插值、分类、网格、栅格、变换、聚合、拓扑）

### `AggregationOps` `const` `@experimental`

空间聚合运算集合。
将点要素按空间关系聚合到多边形要素中，计算统计值。

```ts
const AggregationOps: { collect, count, sum, avg, median, …+1 }
```

源码定位: [`src/packages/analysis/src/aggregation/index.ts#L134`](../../src/packages/analysis/src/aggregation/index.ts#L134)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `collect` | `method` | `collect(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>, property: string): FeatureCollection<PolygonGeometry>` | 收集落入每个多边形内的点要素。 对每个多边形，找出所有在其内部的点，将指定属性值收集为数组。 |
| `count` | `method` | `count(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>): FeatureCollection<PolygonGeometry>` | 计算每个多边形内的点数。 |
| `sum` | `method` | `sum(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>, property: string): FeatureCollection<PolygonGeometry>` | 计算每个多边形内点的指定属性值之和。 |
| `avg` | `method` | `avg(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>, property: string): FeatureCollection<PolygonGeometry>` | 计算每个多边形内点的指定属性值的平均值。 |
| `median` | `method` | `median(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>, property: string): FeatureCollection<PolygonGeometry>` | 计算每个多边形内点的指定属性值的中位数。 |
| `deviation` | `method` | `deviation(polygons: FeatureCollection<PolygonGeometry>, points: FeatureCollection<PointGeometry>, property: string): FeatureCollection<PolygonGeometry>` | 计算每个多边形内点的指定属性值的标准差。 |

**示例**:

```ts
const result = AggregationOps.count(polygons, points);
```

### `BooleanOps` `const` `@experimental`

布尔空间运算集合。
提供多边形的交集、并集、差集、异或运算，以及自相交检测和修复。

注意事项：
- intersection 使用 Sutherland-Hodgman 算法，对凸多边形效果最佳
- 凹多边形的交集结果可能不完全精确
- union/difference/xor 基于 intersection 组合实现

```ts
const BooleanOps: { intersection, union, difference, xor, kinks, …+3 }
```

源码定位: [`src/packages/analysis/src/boolean/index.ts#L361`](../../src/packages/analysis/src/boolean/index.ts#L361)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `intersection` | `method` | `intersection(a: Feature<PolygonGeometry>, b: Feature<PolygonGeometry>): Feature<PolygonGeometry> \| null` | 计算两个多边形的交集（公共区域）。 使用 Sutherland-Hodgman 裁剪算法。 |
| `union` | `method` | `union(a: Feature<PolygonGeometry>, b: Feature<PolygonGeometry>): FeatureCollection<PolygonGeometry>` | 计算两个多边形的并集。 简化实现：A ∪ B = A + B - (A ∩ B)。 返回近似结果（两个多边形加交集的负面积补偿）， 精确的并集需要完整的多边形裁剪框架（Weiler-Atherton 等）。  当前实现返回包含两个多边形的 FeatureCollection。 如果存在交集则返回 3 个要素（A、B、交集带负面积标记）。 |
| `difference` | `method` | `difference(a: Feature<PolygonGeometry>, b: Feature<PolygonGeometry>): Feature<PolygonGeometry> \| null` | 计算两个多边形的差集（A - B）。 A 中去除与 B 重叠的区域。 简化实现：返回 A 中不在交集内的近似区域。 |
| `xor` | `method` | `xor(a: Feature<PolygonGeometry>, b: Feature<PolygonGeometry>): FeatureCollection<PolygonGeometry>` | 计算两个多边形的异或（对称差集）。 XOR = (A - B) ∪ (B - A)，即只在一个多边形中但不同时在两个中的区域。 |
| `kinks` | `method` | `kinks(polygon: Feature<PolygonGeometry>): Position[]` | 检测多边形的自相交点（kinks）。 遍历所有非相邻边对，检查是否存在线段交叉。 自相交点表明多边形不符合 OGC Simple Feature 规范。 |
| `martinezBoolean` | `method` | `martinezBoolean(subject: Feature<PolygonGeometry>, clipping: Feature<PolygonGeometry>, op: MartinezOp): FeatureCollection<PolygonGeometry>` | Martinez-Rueda-Feito 布尔运算（凹多边形 / 多孔洞正确）。  与 `intersection/union/difference/xor` 不同：那些方法底层是 Sutherland-Hodgman 仅适合凸裁剪多边形；本方法是真正的扫描线 算法，对任意简单多边形都正确。 |
| `isValid` | `method` | `isValid(polygon: Feature<PolygonGeometry>): boolean` | 多边形有效性谓词。  当且仅当满足以下全部条件时返回 true： - 是合法的 Polygon Feature - 每个环至少 4 个顶点（即 ≥3 不重复 + 闭合） - 没有自相交（kinks）  这是一个布尔判断，不修改几何。要修复请用 `makeValid()`。 |
| `makeValid` | `method` | `makeValid(polygon: Feature<PolygonGeometry>): Feature<PolygonGeometry>` |  |

**示例**:

```ts
const result = BooleanOps.intersection(polyA, polyB);
```

### `BufferOps` `const` `@experimental`

缓冲区分析运算集合。
对点/线/面几何创建指定距离（米）的缓冲区多边形。
所有距离参数单位为米，使用 Haversine 测地线计算。

```ts
const BufferOps: { pointBuffer, lineBuffer, polygonBuffer, offsetCurve }
```

源码定位: [`src/packages/analysis/src/buffer/index.ts#L181`](../../src/packages/analysis/src/buffer/index.ts#L181)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `pointBuffer` | `method` | `pointBuffer(point: Feature<PointGeometry>, distanceM: number, steps: number = DEFAULT_STEPS): Feature<PolygonGeometry> \| null` | 为点创建圆形缓冲区。 通过 Haversine destination 在每个方位角上计算圆弧顶点， 生成近似圆形的多边形。 |
| `lineBuffer` | `method` | `lineBuffer(line: Feature<LineStringGeometry>, distanceM: number, steps: number = 16): Feature<PolygonGeometry> \| null` | 为线创建缓冲区。 沿线两侧各偏移 distanceM 生成平行线，首尾用半圆弧封闭。 |
| `polygonBuffer` | `method` | `polygonBuffer(polygon: Feature<PolygonGeometry>, distanceM: number, steps: number = 16): Feature<PolygonGeometry> \| null` | 为多边形创建外扩缓冲区。 对外环的每个顶点沿法向量外扩 distanceM。 |
| `offsetCurve` | `method` | `offsetCurve(line: Feature<LineStringGeometry>, distanceM: number, side: 'left' \| 'right' = 'left'): Feature<LineStringGeometry> \| null` | 计算线的单侧偏移曲线（Offset Curve）。 沿线的指定侧偏移 distanceM，返回偏移后的线。 |

**示例**:

```ts
const circleBuffer = BufferOps.pointBuffer(pointFeature, 1000, 64);
```

### `ClassificationOps` `const` `@experimental`

数据分类运算集合。
提供 Jenks 自然断裂、等距分类、分位数分类、标准差分类四种方法。
每个方法返回断裂点数组（包含最小值和最大值，长度 = numClasses + 1）。

```ts
const ClassificationOps: { jenks, equalInterval, quantile, standardDeviation }
```

源码定位: [`src/packages/analysis/src/classification/index.ts#L57`](../../src/packages/analysis/src/classification/index.ts#L57)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `jenks` | `method` | `jenks(data: readonly number[], numClasses: number): number[]` | Jenks 自然断裂分类（Fisher-Jenks 动态规划优化）。 通过最小化组内方差来确定最优的类别断裂点。 时间复杂度 O(n² × k)，适用于中等规模数据集。  算法核心： 1. 对数据排序 2. 构建组内方差矩阵（DP 递推） 3. 回溯最优断裂点 |
| `equalInterval` | `method` | `equalInterval(data: readonly number[], numClasses: number): number[]` | 等距分类——将数据范围等分为指定数量的区间。 最简单的分类方法，每个类的取值跨度相同。 |
| `quantile` | `method` | `quantile(data: readonly number[], numClasses: number): number[]` | 分位数分类——每个类包含相同数量的数据点。 适用于偏态分布数据，确保每个类别的视觉权重均匀。 |
| `standardDeviation` | `method` | `standardDeviation(data: readonly number[], multiplier: number = 1): number[]` | 标准差分类——以均值为中心，按标准差的倍数划分区间。 适用于正态分布数据，清晰展示偏离均值的程度。 |

**示例**:

```ts
const breaks = ClassificationOps.jenks([1,2,3,10,11,12,50,51,52], 3);
// → [1, 3, 12, 52] — 三类：[1-3], (3-12], (12-52]
```

### `GridOps` `const` `@experimental`

规则网格生成运算集合。
生成正方形、六角形、三角形网格和 Voronoi 多边形。

```ts
const GridOps: { squareGrid, hexGrid, triangleGrid, voronoi }
```

源码定位: [`src/packages/analysis/src/grid/index.ts#L83`](../../src/packages/analysis/src/grid/index.ts#L83)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `squareGrid` | `method` | `squareGrid(bbox: BBox2D, cellSize: number): FeatureCollection<PolygonGeometry>` | 生成正方形网格。 覆盖 bbox 范围，每个正方形边长为 cellSize（度）。 |
| `hexGrid` | `method` | `hexGrid(bbox: BBox2D, cellSize: number): FeatureCollection<PolygonGeometry>` | 生成六角形网格（偏移排列/Offset Hex Grid）。 使用扁平顶（flat-top）六角形排列，奇数行向右偏移半个单元。 |
| `triangleGrid` | `method` | `triangleGrid(bbox: BBox2D, cellSize: number): FeatureCollection<PolygonGeometry>` | 生成三角形网格。 将正方形网格的每个单元对角线切分为两个三角形。 |
| `voronoi` | `method` | `voronoi(points: readonly Position[], bbox: BBox2D): FeatureCollection<PolygonGeometry>` | 生成 Voronoi 多边形（基于 Delaunay 三角剖分的对偶图）。 每个 Voronoi 单元包含离其生成点最近的所有空间点。  算法： 1. 对输入点执行 Delaunay 三角剖分 2. 计算每个三角形的外接圆圆心 3. 连接共享边的三角形外接圆圆心形成 Voronoi 边 4. 用 bbox 裁剪无限 Voronoi 边 |

**示例**:

```ts
const hexGrid = GridOps.hexGrid({ west: 0, south: 0, east: 1, north: 1 }, 0.1);
```

### `InterpolationOps` `const` `@experimental`

空间插值运算集合。
提供 TIN、IDW、等值线、双线性/双三次插值等常用空间插值方法。

```ts
const InterpolationOps: { tin, idw, isolines, bilinear, bicubic, …+3 }
```

源码定位: [`src/packages/analysis/src/interpolation/index.ts#L494`](../../src/packages/analysis/src/interpolation/index.ts#L494)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `tin` | `method` | `tin(points: readonly WeightedPoint[]): FeatureCollection<PolygonGeometry>` | 构建 Delaunay 三角网（TIN）。 使用 Bowyer-Watson 增量算法进行 Delaunay 三角剖分。 返回三角形多边形的 FeatureCollection。 |
| `idw` | `method` | `idw(points: readonly WeightedPoint[], bbox: BBox2D, cols: number, rows: number, power: number = DEFAULT_IDW_POWER): GridData` | 反距离加权插值（IDW）。 在指定范围内生成规则网格，每个网格点的值由周围已知点按距离加权计算。 |
| `isolines` | `method` | `isolines(grid: GridData, thresholds: readonly number[]): FeatureCollection<LineStringGeometry>` | 等值线提取（Marching Squares 算法）。 从规则网格数据中提取指定阈值的等值线，生成 LineString FeatureCollection。 使用完整的 16-case 查找表和线性插值计算边交叉点。 |
| `bilinear` | `method` | `bilinear(q00: number, q10: number, q01: number, q11: number, u: number, v: number): number` | 双线性插值。 在四个角值定义的单元内，对给定 (u, v) 参数坐标进行双线性插值。 |
| `bicubic` | `method` | `bicubic(grid4x4: readonly (readonly number[])[], u: number, v: number): number` | 双三次插值（Catmull-Rom 样条）。 在 4×4 邻域格点定义的区域内，对给定参数坐标进行双三次插值。 结果比双线性更平滑，但可能产生过冲（值超出输入范围）。 |
| `kriging` | `method` | `kriging(points: readonly WeightedPoint[], qx: number, qy: number, params?: VariogramParams): KrigingResult` | 普通克里金插值（Ordinary Kriging）。  与 IDW 不同的是它通过拟合变差函数（variogram）显式建模空间相关性， 并给出估计方差。适合地统计学应用：土壤、气象、地质采样。  若未提供 params，则用 fitVariogram 启发式自动估计。 |
| `naturalNeighbor` | `method` | `naturalNeighbor(points: readonly WeightedPoint[], qx: number, qy: number, nSamples: number = 1024): number` | 自然邻域插值（蒙特卡洛 Sibson 近似）。 |
| `marchingCubes` | `method` | `marchingCubes(field: ScalarField3D, iso: number): IsoSurface` | Marching Cubes 3D 等值面提取。 |

**示例**:

```ts
const grid = InterpolationOps.idw(points, bbox, 100, 100, 2);
```

### `RasterOps` `const` `@experimental`

栅格分析运算集合。
提供 DEM 地形分析算法：坡度、坡向、山影、视域、等高线、重分类。

```ts
const RasterOps: { slope, aspect, hillshade, viewshed, contour, …+22 }
```

源码定位: [`src/packages/analysis/src/raster/index.ts#L224`](../../src/packages/analysis/src/raster/index.ts#L224)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `slope` | `method` | `slope(dem: DEMData, zFactor: number = DEFAULT_Z_FACTOR): DEMData` | 计算 DEM 坡度（Horn 算法，3×3 卷积）。 使用 Horn 梯度公式，对每个像素的 3×3 邻域计算 dz/dx 和 dz/dy， 然后 slope = atan(sqrt(dz/dx² + dz/dy²))。 |
| `aspect` | `method` | `aspect(dem: DEMData): DEMData` | 计算 DEM 坡向（Aspect）。 坡向表示地表面最陡方向的方位角，范围 [0, 360)，0=正北，顺时针。 平坦区域（坡度接近 0）标记为 -1。 |
| `hillshade` | `method` | `hillshade(dem: DEMData, options: HillshadeOptions = {}): DEMData` | 计算山影（Hillshade/Shaded Relief）。 使用 Lambert 余弦定律模拟光照： hillshade = cos(zenith) × cos(slope) + sin(zenith) × sin(slope) × cos(azimuth - aspect) 结果归一化到 [0, 255]。 |
| `viewshed` | `method` | `viewshed(dem: DEMData, options: ViewshedOptions): DEMData` | 视域分析（Viewshed）。 从观察点出发沿 360° 射线行进，基于视线仰角判断每个网格单元是否可见。 返回可见性栅格（1=可见，0=不可见）。 |
| `contour` | `method` | `contour(dem: DEMData, intervals: number): FeatureCollection<LineStringGeometry>` | 等高线提取——委托给 interpolation 模块的 isolines。 此处提供快捷入口，将 DEM 数据格式化后调用 Marching Squares。 |
| `reclassify` | `method` | `reclassify(dem: DEMData, rules: readonly (readonly [number, number, number])[]): DEMData` | 栅格重分类——根据分类规则将连续值映射到离散类别。 每个规则定义一个 [min, max) 范围和对应的输出值。 |
| `fillSinks` | `method` | `fillSinks(dem: DEMData): DEMData` | 填洼（Priority-Flood）。消除 DEM 中的局部最低点，返回填洼后的 DEMData。 所有后续水文分析（流向/流量/流域）的先决条件。 |
| `flowDirection` | `method` | `flowDirection(dem: DEMData): FlowDirectionResult` | D8 流向。每格指向 8 邻居中最陡下坡方向，使用 ESRI 编码 (1=E, 2=SE, 4=S, 8=SW, 16=W, 32=NW, 64=N, 128=NE, 0=NONE)。 建议先调用 fillSinks。 |
| `flowAccumulation` | `method` | `flowAccumulation(flow: FlowDirectionResult): FlowAccumulationResult` | 流量累积（基于 D8 流向的拓扑 BFS，O(N)）。 每个 cell 的值 = 汇入此 cell 的上游 cell 数量 + 1（自身贡献）。 阈值化后可得到河网。 |
| `watershed` | `method` | `watershed(flow: FlowDirectionResult, outletRow: number, outletCol: number): Uint8Array` | 流域范围提取。从出水口反向 BFS 追溯所有上游 cell，返回 Uint8Array mask。 |
| `localAdd` | `method` | `localAdd(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元加（栅格+栅格 或 栅格+标量）。NaN 传播。 |
| `localSub` | `method` | `localSub(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元减。 |
| `localMul` | `method` | `localMul(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元乘。 |
| `localDiv` | `method` | `localDiv(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元除（除 0 → NaN）。 |
| `localPow` | `method` | `localPow(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元幂。 |
| `localMin` | `method` | `localMin(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元最小。 |
| `localMax` | `method` | `localMax(a: DEMData \| number, b: DEMData \| number): DEMData` | 逐像元最大。 |
| `localSum` | `method` | `localSum(rasters: readonly DEMData[]): DEMData` | N 个栅格逐像元求和。 |
| `localMean` | `method` | `localMean(rasters: readonly DEMData[]): DEMData` | N 个栅格逐像元求算术平均。 |
| `localAbs` | `method` | `localAbs(a: DEMData): DEMData` | 逐像元绝对值。 |
| `localSqrt` | `method` | `localSqrt(a: DEMData): DEMData` | 逐像元平方根。 |
| `localLog` | `method` | `localLog(a: DEMData): DEMData` | 逐像元自然对数。 |
| `localExp` | `method` | `localExp(a: DEMData): DEMData` | 逐像元 e^x。 |
| `localClamp` | `method` | `localClamp(a: DEMData, lo: number, hi: number): DEMData` | 逐像元钳位到 [lo, hi]。 |
| `localCondition` | `method` | `localCondition(cond: DEMData, trueVal: DEMData \| number, falseVal: DEMData \| number): DEMData` | 条件选择：cond > 0 则 trueVal，否则 falseVal。 |
| `localCombine` | `method` | `localCombine(rasters: readonly DEMData[], fn: (values: number[]) => number): DEMData` | 自定义 per-cell 多栅格运算。 |
| `mapAlgebraEvaluate` | `method` | `mapAlgebraEvaluate(expression: string, rasterMap: Readonly<Record<string, DEMData>>): DEMData` | 表达式求值：对栅格应用算术表达式，支持 + - * / ^ ( ) 与内置函数 abs/sqrt/log/exp/sin/cos/tan/min/max/pow。 |

**示例**:

```ts
const slopeGrid = RasterOps.slope(dem);
```

### `TopologyOps` `const` `@experimental`

拓扑空间关系判断运算集合。
基于 DE-9IM 模型的简化实现，判断两个几何对象之间的空间关系。

```ts
const TopologyOps: { booleanContains, booleanWithin, booleanOverlap, booleanCrosses, booleanDisjoint, …+2 }
```

源码定位: [`src/packages/analysis/src/topology/index.ts#L315`](../../src/packages/analysis/src/topology/index.ts#L315)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `booleanContains` | `method` | `booleanContains(a: Feature, b: Feature): boolean` | 判断几何 A 是否完全包含几何 B。 Contains = B 的所有点都在 A 的内部或边界上， 且 B 至少有一个点在 A 的内部（不全在边界上）。 |
| `booleanWithin` | `method` | `booleanWithin(a: Feature, b: Feature): boolean` | 判断几何 A 是否完全在几何 B 内部。 Within 是 Contains 的反向关系：A within B ⟺ B contains A。 |
| `booleanOverlap` | `method` | `booleanOverlap(a: Feature, b: Feature): boolean` | 判断两个几何是否有重叠（同维度部分交集）。 Overlap = 两个同维度的几何有交集，且交集的维度与输入相同， 但两者互不包含。 |
| `booleanCrosses` | `method` | `booleanCrosses(a: Feature, b: Feature): boolean` | 判断两个几何是否交叉。 Crosses = 不同维度的几何有内部交集，或同维度的线在内部点相交。 |
| `booleanDisjoint` | `method` | `booleanDisjoint(a: Feature, b: Feature): boolean` | 判断两个几何是否完全不相交。 Disjoint = 无任何公共点。 |
| `booleanIntersects` | `method` | `booleanIntersects(a: Feature, b: Feature): boolean` | 判断两个几何是否有任何公共点（含边界接触）。 Intersects = NOT Disjoint。 |
| `booleanTouches` | `method` | `booleanTouches(a: Feature, b: Feature): boolean` | 判断两个几何是否仅在边界上接触（内部不相交）。 Touches = 有公共点但公共点全在边界上，内部无交集。 |

**示例**:

```ts
if (TopologyOps.booleanContains(polygonA, pointB)) {
  console.log('点在多边形内');
}
```

### `TransformOps` `const` `@experimental`

几何变换运算集合。
对 Feature 的几何坐标执行旋转、缩放、平移、翻转、绕行方向修正、坐标清理。

```ts
const TransformOps: { rotate, scale, translate, flip, rewindPolygon, …+1 }
```

源码定位: [`src/packages/analysis/src/transform/index.ts#L220`](../../src/packages/analysis/src/transform/index.ts#L220)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `rotate` | `method` | `rotate(feature: Feature, angleDeg: number, pivot?: Position): Feature` | 旋转几何。 绕指定中心点（默认质心）逆时针旋转指定角度。 |
| `scale` | `method` | `scale(feature: Feature, factor: number, origin?: Position): Feature` | 缩放几何。 以指定中心点（默认质心）为原点，对所有坐标进行缩放。 |
| `translate` | `method` | `translate(feature: Feature, dx: number, dy: number): Feature` | 平移几何。 将所有坐标在 x/y 方向上偏移指定距离（度）。 |
| `flip` | `method` | `flip(feature: Feature, flipX: boolean, flipY: boolean, origin?: Position): Feature` | 翻转几何。 沿 x 轴和/或 y 轴翻转（以指定中心为对称轴）。 |
| `rewindPolygon` | `method` | `rewindPolygon(feature: Feature<PolygonGeometry>): Feature<PolygonGeometry>` | 修正多边形绕行方向（Winding Order）。 确保外环为逆时针（CCW），内环为顺时针（CW），符合 RFC 7946 规范。 |
| `cleanCoords` | `method` | `cleanCoords(feature: Feature): Feature` | 清理坐标——移除重复顶点和退化线段。 遍历所有坐标，移除与前一个坐标完全相同（在 epsilon 内）的点。 保留首尾闭合点（环的闭合特性不受影响）。 |

**示例**:

```ts
const rotated = TransformOps.rotate(feature, 45);
```

### `DEMData` `interface` `@experimental`

DEM 栅格数据结构。

```ts
interface DEMData
```

源码定位: [`src/packages/analysis/src/raster/index.ts#L128`](../../src/packages/analysis/src/raster/index.ts#L128)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `values` | `property` | `readonly values: readonly (readonly number[])[]` | 高程值二维数组，dem[row][col]，单位米。NO_DATA 区域用 NaN 标记。 |
| `rows` | `property` | `readonly rows: number` | 行数 |
| `cols` | `property` | `readonly cols: number` | 列数 |
| `bbox` | `property` | `readonly bbox: BBox2D` | 覆盖范围 |
| `cellSizeM` | `property` | `readonly cellSizeM?: number` | 网格单元水平尺寸（米），用于坡度计算。默认从 bbox 和 cols 推算。 |

### `GridData` `interface` `@experimental`

规则网格数据结构（用于等值线/栅格分析）。

```ts
interface GridData
```

源码定位: [`src/packages/analysis/src/interpolation/index.ts#L119`](../../src/packages/analysis/src/interpolation/index.ts#L119)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `values` | `property` | `readonly values: readonly (readonly number[])[]` | 网格值二维数组，grid[row][col]。NaN 表示无数据。 |
| `rows` | `property` | `readonly rows: number` | 网格行数 |
| `cols` | `property` | `readonly cols: number` | 网格列数 |
| `bbox` | `property` | `readonly bbox: BBox2D` | 网格覆盖范围 |

### `HillshadeOptions` `interface` `@experimental`

山影渲染参数。

```ts
interface HillshadeOptions
```

源码定位: [`src/packages/analysis/src/raster/index.ts#L146`](../../src/packages/analysis/src/raster/index.ts#L146)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `azimuth` | `property` | `readonly azimuth?: number` | 太阳方位角（度），0=正北，顺时针。默认 315（西北方）。 |
| `altitude` | `property` | `readonly altitude?: number` | 太阳高度角（度），0=地平线，90=天顶。默认 45。 |
| `zFactor` | `property` | `readonly zFactor?: number` | Z 因子——高程与水平坐标的单位转换比。默认 1.0。 |

### `ViewshedOptions` `interface` `@experimental`

视域分析参数。

```ts
interface ViewshedOptions
```

源码定位: [`src/packages/analysis/src/raster/index.ts#L160`](../../src/packages/analysis/src/raster/index.ts#L160)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `observerRow` | `property` | `readonly observerRow: number` | 观察点在 DEM 中的行索引 |
| `observerCol` | `property` | `readonly observerCol: number` | 观察点在 DEM 中的列索引 |
| `observerHeight` | `property` | `readonly observerHeight?: number` | 观察者高度（米，叠加在地面高程之上） |
| `maxRadius` | `property` | `readonly maxRadius?: number` | 最大分析半径（网格单元数） |

### `WeightedPoint` `interface` `@experimental`

带权重值的采样点（用于 IDW/TIN）。

```ts
interface WeightedPoint
```

源码定位: [`src/packages/analysis/src/interpolation/index.ts#L105`](../../src/packages/analysis/src/interpolation/index.ts#L105)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `x` | `property` | `readonly x: number` | 经度（度） |
| `y` | `property` | `readonly y: number` | 纬度（度） |
| `value` | `property` | `readonly value: number` | 该点的观测值（如温度、海拔、降水量等） |

---

## `@gis-forge/compat-mobile`

- **架构层**: `L0`（分组 `L0`）
- **入口文件**: [`src/packages/compat-mobile/src/index.ts`](../../src/packages/compat-mobile/src/index.ts)
- **职责**: 移动端 WebGPU 能力探测、触控适配与自动画质降级策略

### `MobileOptimizer` `class` `@experimental`

移动端兼容性优化器。
检测设备硬件特征，评估性能级别，生成最优引擎配置。

使用流程：
1. 创建实例（可配置 autoDetect/forceLevel）
2. 调用 detect(capabilities) 传入 GPU 能力信息
3. 调用 optimize(baseConfig, profile) 或 getRecommendedConfig(profile) 获取优化配置
4. 将配置应用到引擎各子系统（FrameScheduler/MemoryBudget/PerformanceManager）

```ts
class MobileOptimizer
```

源码定位: [`src/packages/compat-mobile/src/MobileOptimizer.ts#L544`](../../src/packages/compat-mobile/src/MobileOptimizer.ts#L544)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: MobileOptimizerOptions = {})` | 创建 MobileOptimizer 实例。 |
| `profile` | `getter` | `get profile(): DeviceProfile \| null` | 获取当前设备配置文件。 在调用 detect() 之前返回 null。 |
| `detect` | `method` | `detect(capabilities: GPUCapabilities): DeviceProfile` | 检测设备性能特征，生成 DeviceProfile。  检测流程： 1. UA 嗅探 + touchPoints 检查 → isMobile 2. 屏幕尺寸检查 → isTablet（仅 isMobile 时） 3. GPU 能力 + 显存 + Compute 支持 → level（high/medium/low） 4. 如果 forceLevel 被设置则跳过自动评级 |
| `optimize` | `method` | `optimize(baseConfig: Partial<EngineOptimizedConfig>, profile: DeviceProfile): EngineOptimizedConfig` | 基于 DeviceProfile 对基础配置进行优化调整。 将 baseConfig 中的各项参数根据设备性能级别进行覆盖/钳制。 返回新对象，不修改输入。 |
| `getRecommendedConfig` | `method` | `getRecommendedConfig(profile: DeviceProfile): EngineOptimizedConfig` | 根据 DeviceProfile 直接生成推荐引擎配置（不基于 baseConfig）。 三级配置方案——每个级别对应一套完整的参数预设。 |

**示例**:

```ts
const optimizer = new MobileOptimizer({ autoDetect: true });
const profile = optimizer.detect(gpuCapabilities);
const config = optimizer.getRecommendedConfig(profile);
engine.applyConfig(config);
```

### `createMobileOptimizer` `function`

工厂函数：创建移动端优化器（与 `new MobileOptimizer(options)` 等价）。

```ts
function createMobileOptimizer(options?: MobileOptimizerOptions): MobileOptimizer
```

源码定位: [`src/packages/compat-mobile/src/index.ts#L18`](../../src/packages/compat-mobile/src/index.ts#L18)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `MobileOptimizerOptions` | 可选 | 可选配置 |

**返回值**: `MobileOptimizer` — MobileOptimizer 实例

### `DeviceProfile` `interface` `@stable`

设备性能配置文件。
由 detect() 方法生成，描述当前设备的硬件特征和性能级别。
用于后续 optimize() 和 getRecommendedConfig() 调用。

```ts
interface DeviceProfile
```

源码定位: [`src/packages/compat-mobile/src/MobileOptimizer.ts#L271`](../../src/packages/compat-mobile/src/MobileOptimizer.ts#L271)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `level` | `property` | `readonly level: 'high' \| 'medium' \| 'low'` | 设备性能级别，由 detect() 基于硬件特征综合评估 |
| `gpu` | `property` | `readonly gpu: string` | GPU 适配器描述字符串（来自 WebGPU 适配器信息） |
| `isMobile` | `property` | `readonly isMobile: boolean` | 是否为移动设备（手机/平板），基于 UA 嗅探 + 触摸能力判断 |
| `isTablet` | `property` | `readonly isTablet: boolean` | 是否为平板设备（区别于手机），基于屏幕尺寸范围判断 |
| `estimatedMemoryMB` | `property` | `readonly estimatedMemoryMB: number` | 估算 GPU 可用显存（MB），0 表示无法获取 |
| `maxTextureSize` | `property` | `readonly maxTextureSize: number` | GPU 支持的最大纹理单维度像素数 |
| `supportsCompute` | `property` | `readonly supportsCompute: boolean` | 是否支持计算着色器 |
| `supportsFloat32Filter` | `property` | `readonly supportsFloat32Filter: boolean` | 是否支持 float32 纹理过滤 |
| `devicePixelRatio` | `property` | `readonly devicePixelRatio: number` | 设备像素比（来自 window.devicePixelRatio） |
| `screenSize` | `property` | `readonly screenSize: { readonly width: number; readonly height: number }` | 屏幕 CSS 像素尺寸 |
| `supportsTimestampQuery` | `property` | `readonly supportsTimestampQuery: boolean` | 是否支持 GPU 时间戳查询 |

**示例**:

```ts
const profile: DeviceProfile = {
  level: 'medium',
  gpu: 'Adreno 730',
  isMobile: true,
  isTablet: false,
  estimatedMemoryMB: 2048,
  maxTextureSize: 4096,
  supportsCompute: true,
  supportsFloat32Filter: false,
  devicePixelRatio: 3,
  screenSize: { width: 393, height: 852 },
  supportsTimestampQuery: false,
};
```

### `EngineOptimizedConfig` `interface` `@experimental`

引擎优化配置——optimize() 基于 DeviceProfile 生成的推荐参数集。
上层引擎（L3/L6）读取此配置来调整调度参数。

```ts
interface EngineOptimizedConfig
```

源码定位: [`src/packages/compat-mobile/src/MobileOptimizer.ts#L320`](../../src/packages/compat-mobile/src/MobileOptimizer.ts#L320)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `targetFPS` | `property` | `readonly targetFPS: number` | 目标帧率（FPS），低端设备降到 30 减轻负载 |
| `resolutionScale` | `property` | `readonly resolutionScale: number` | 渲染分辨率缩放比 [0.25, 1.0] |
| `msaaSampleCount` | `property` | `readonly msaaSampleCount: number` | MSAA 采样数（1 = 关闭，4 = 4x MSAA） |
| `maxTileCache` | `property` | `readonly maxTileCache: number` | 最大瓦片缓存数量 |
| `maxWorkers` | `property` | `readonly maxWorkers: number` | 最大 Worker 线程数 |
| `maxDrawCalls` | `property` | `readonly maxDrawCalls: number` | 最大绘制调用数（超出则由 PerformanceManager 降级） |
| `maxTriangles` | `property` | `readonly maxTriangles: number` | 最大三角形数量（超出则由 PerformanceManager 降级） |
| `sseThreshold` | `property` | `readonly sseThreshold: number` | SSE（Screen Space Error）阈值——越大越激进地降低 LOD |
| `enablePostProcess` | `property` | `readonly enablePostProcess: boolean` | 是否启用后处理（低端设备应关闭） |
| `enableAtmosphere` | `property` | `readonly enableAtmosphere: boolean` | 是否启用大气效果（低端设备应关闭） |
| `enableShadows` | `property` | `readonly enableShadows: boolean` | 是否启用阴影（低端设备应关闭） |
| `enableLabelCollision` | `property` | `readonly enableLabelCollision: boolean` | 是否启用标注碰撞检测（低端设备应关闭） |
| `touchOptimization` | `property` | `readonly touchOptimization: boolean` | 是否启用触摸优化（增大惯性衰减、放大触摸目标区） |
| `powerPreference` | `property` | `readonly powerPreference: 'high-performance' \| 'low-power'` | GPU 电源偏好设置 |

**示例**:

```ts
const config = optimizer.getRecommendedConfig(profile);
frameScheduler.setTargetFPS(config.targetFPS);
```

### `GPUCapabilities` `interface` `@experimental`

GPU 设备能力描述，由 L1 DeviceManager 检测后传入。
MobileOptimizer 用这些信息评估设备性能级别。

```ts
interface GPUCapabilities
```

源码定位: [`src/packages/compat-mobile/src/MobileOptimizer.ts#L157`](../../src/packages/compat-mobile/src/MobileOptimizer.ts#L157)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `adapterDescription` | `property` | `readonly adapterDescription: string` | GPU 适配器名称/描述（例如 "Apple GPU", "Adreno 730"） |
| `vendor` | `property` | `readonly vendor: string` | GPU 供应商名称（例如 "apple", "qualcomm", "arm"） |
| `maxTextureSize` | `property` | `readonly maxTextureSize: number` | 支持的最大纹理尺寸（单维度像素数） |
| `supportsCompute` | `property` | `readonly supportsCompute: boolean` | 是否支持计算着色器（Compute Shader） |
| `supportsFloat32Filter` | `property` | `readonly supportsFloat32Filter: boolean` | 是否支持 float32 纹理过滤（textureFilterFloat 特性） |
| `supportsTimestampQuery` | `property` | `readonly supportsTimestampQuery: boolean` | 是否支持时间戳查询（用于 GPU 性能分析） |
| `estimatedMemoryMB` | `property` | `readonly estimatedMemoryMB: number` | 估算的 GPU 可用显存（MB），不可用时为 0 |

### `MobileOptimizerOptions` `interface` `@stable`

MobileOptimizer 配置选项。
控制自动检测行为和移动端优化参数的上下限。

```ts
interface MobileOptimizerOptions
```

源码定位: [`src/packages/compat-mobile/src/MobileOptimizer.ts#L199`](../../src/packages/compat-mobile/src/MobileOptimizer.ts#L199)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `autoDetect` | `property` | `readonly autoDetect?: boolean` | 是否在构造时自动检测设备配置。 设为 false 可延迟到手动调用 detect()。 |
| `forceLevel` | `property` | `readonly forceLevel?: 'high' \| 'medium' \| 'low'` | 强制指定设备性能级别，跳过自动检测。 用于调试或已知设备的快速配置。 若不提供则由 detect() 自动判定。 |
| `maxResolutionScale` | `property` | `readonly maxResolutionScale?: number` | 最大渲染分辨率缩放比，范围 [0.25, 1.0]。 1.0 = 原生分辨率，0.5 = 半分辨率。 移动端降低渲染分辨率可显著降低 GPU 负载。 |
| `maxTileCache` | `property` | `readonly maxTileCache?: number` | 最大瓦片缓存数量，范围 [16, 1024]。 移动端内存有限，应限制缓存瓦片数量。 |
| `maxWorkers` | `property` | `readonly maxWorkers?: number` | 最大 Worker 线程数量，范围 [1, 16]。 移动端 CPU 核心少，过多 Worker 反而拖慢主线程。 |
| `touchOptimization` | `property` | `readonly touchOptimization?: boolean` | 是否启用触摸交互优化。 启用后增大手势惯性衰减、放大触摸目标区域等。 |

**示例**:

```ts
const options: MobileOptimizerOptions = {
  autoDetect: true,
  maxResolutionScale: 0.75,
  maxTileCache: 128,
  maxWorkers: 2,
  touchOptimization: true,
};
```

---

## `@gis-forge/compat-hidpi`

- **架构层**: `L0`（分组 `L0`）
- **入口文件**: [`src/packages/compat-hidpi/src/index.ts`](../../src/packages/compat-hidpi/src/index.ts)
- **职责**: 高 DPI / Retina 屏幕像素比检测与画布缩放适配

### `HiDPIAdapter` `class` `@experimental`

高 DPI 屏幕适配器。
提供两大功能：
1. 静态 DPR 限制——将过高的 devicePixelRatio 钳制到 maxPixelRatio
2. 动态分辨率缩放——实时监测帧率/GPU 时间，自动调节渲染分辨率

动态分辨率的核心设计为**非对称调节**：
- 降级速度快（degradeRate=0.05），保证帧率优先恢复
- 恢复速度慢（restoreRate=0.02），避免画面频繁跳变
- 迟滞带（hysteresis=1.2×threshold），防止在阈值附近振荡

```ts
class HiDPIAdapter
```

源码定位: [`src/packages/compat-hidpi/src/HiDPIAdapter.ts#L223`](../../src/packages/compat-hidpi/src/HiDPIAdapter.ts#L223)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `constructor` | `constructor` | `constructor(options: HiDPIAdapterOptions = {})` | 创建 HiDPIAdapter 实例。 |
| `currentScale` | `getter` | `get currentScale(): number` | 当前动态分辨率缩放值。 范围 [minResolutionScale, 1.0]，1.0 表示满分辨率。 |
| `isDynamicActive` | `getter` | `get isDynamicActive(): boolean` | 动态分辨率是否处于活动状态。 |
| `getRecommendedDPR` | `method` | `getRecommendedDPR(): number` | 获取推荐的设备像素比（DPR）。 将实际 devicePixelRatio 钳制到 [1, maxPixelRatio] 范围内。 非浏览器环境返回 1.0 作为安全默认值。 |
| `startDynamicResolution` | `method` | `startDynamicResolution(): void` | 启动动态分辨率缩放。 启动后需每帧调用 evaluate() 以更新缩放值。 重复调用为幂等操作（不会重置当前缩放值）。 |
| `stopDynamicResolution` | `method` | `stopDynamicResolution(): void` | 停止动态分辨率缩放。 停止后 evaluate() 将返回固定的 1.0 缩放值。 重复调用为幂等操作。 |
| `evaluate` | `method` | `evaluate(fps: number, gpuTimeMs?: number): DynamicResolutionResult` | 每帧评估动态分辨率缩放值。  核心算法： 1. 若 FPS < fpsThreshold 或 gpuTimeMs > 12ms → 降级（快速，degradeRate） 2. 若 FPS > fpsThreshold × 1.2（迟滞带）且 gpuTimeMs < 12ms → 恢复（缓慢，restoreRate） 3. 否则保持不变（在迟滞带内不操作）  非对称速率设计保证： - 性能不足时快速响应（2-3 帧内即可显著降低分辨率） - 性能充裕时缓慢恢复（约 25-50 帧才完全恢复，避免画面跳变） |

**示例**:

```ts
const adapter = new HiDPIAdapter({ maxPixelRatio: 2, dynamicResolution: true });
const dpr = adapter.getRecommendedDPR();
adapter.startDynamicResolution();
// 每帧调用
const { scale, changed } = adapter.evaluate(currentFPS, gpuTimeMs);
if (changed) renderer.setResolutionScale(scale);
```

### `createHiDPIAdapter` `function`

工厂函数：创建 HiDPI 适配器（与 `new HiDPIAdapter(options)` 等价）。

```ts
function createHiDPIAdapter(options?: HiDPIAdapterOptions): HiDPIAdapter
```

源码定位: [`src/packages/compat-hidpi/src/index.ts#L18`](../../src/packages/compat-hidpi/src/index.ts#L18)

**参数**:

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `options` | `HiDPIAdapterOptions` | 可选 | 可选配置 |

**返回值**: `HiDPIAdapter` — HiDPIAdapter 实例

### `DynamicResolutionResult` `interface` `@experimental`

动态分辨率评估结果。
每帧调用 evaluate() 返回，告知调用方是否需要更新渲染分辨率。

```ts
interface DynamicResolutionResult
```

源码定位: [`src/packages/compat-hidpi/src/HiDPIAdapter.ts#L167`](../../src/packages/compat-hidpi/src/HiDPIAdapter.ts#L167)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `scale` | `property` | `readonly scale: number` | 当前推荐的渲染分辨率缩放比 [minResolutionScale, 1.0] |
| `changed` | `property` | `readonly changed: boolean` | 相比上一帧是否发生了变化（避免无意义的 resize 操作） |

**示例**:

```ts
const result = adapter.evaluate(fps, gpuTimeMs);
if (result.changed) {
  renderer.setResolutionScale(result.scale);
}
```

### `HiDPIAdapterOptions` `interface` `@stable`

HiDPIAdapter 配置选项。
控制静态 DPR 限制和动态分辨率缩放行为。

```ts
interface HiDPIAdapterOptions
```

源码定位: [`src/packages/compat-hidpi/src/HiDPIAdapter.ts#L103`](../../src/packages/compat-hidpi/src/HiDPIAdapter.ts#L103)

**公开成员**:

| 成员 | 类型 | 签名 | 说明 |
| --- | --- | --- | --- |
| `maxPixelRatio` | `property` | `readonly maxPixelRatio?: number` | 最大像素比限制，范围 [0.5, 5.0]。 实际使用的 DPR = min(devicePixelRatio, maxPixelRatio)。 设为 2 可将 3x 屏幕的渲染负载降低约 56%。 |
| `dynamicResolution` | `property` | `readonly dynamicResolution?: boolean` | 是否启用动态分辨率缩放。 启用后根据实时帧率自动调节渲染分辨率。 |
| `minResolutionScale` | `property` | `readonly minResolutionScale?: number` | 动态分辨率最低缩放值，范围 [0.25, 1.0]。 缩放不会低于此值以保证最低画质。 |
| `fpsThreshold` | `property` | `readonly fpsThreshold?: number` | 触发降级的 FPS 阈值，范围 [10, 144]。 当实时帧率低于此值时开始降低渲染分辨率。 恢复阈值为 fpsThreshold × 1.2（迟滞防抖动）。 |
| `restoreRate` | `property` | `readonly restoreRate?: number` | 分辨率恢复速率（每帧增量），范围 [0.001, 0.5]。 值越小恢复越慢，画面越稳定。 非对称设计：restoreRate << degradeRate，快降慢升。 |
| `degradeRate` | `property` | `readonly degradeRate?: number` | 分辨率降级速率（每帧降量），范围 [0.001, 0.5]。 值越大降级越快，帧率恢复越迅速。 非对称设计：degradeRate >> restoreRate，快降慢升。 |

**示例**:

```ts
const options: HiDPIAdapterOptions = {
  maxPixelRatio: 2,
  dynamicResolution: true,
  minResolutionScale: 0.5,
  fpsThreshold: 30,
  restoreRate: 0.02,
  degradeRate: 0.05,
};
```
