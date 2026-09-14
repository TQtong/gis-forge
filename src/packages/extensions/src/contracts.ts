/** Public L5 registry and lifecycle contracts; implementation lives in index.ts. */
import type { CustomLayerFactory } from './custom-layer.ts';
import type { DataSourceFactory } from './custom-source.ts';
import type { InteractionToolFactory } from './custom-interaction.ts';
import type { InteractionManager } from './interaction-manager.ts';
import type { PostProcessPassFactory } from './custom-postprocess.ts';
import type { ProjectionModule } from './custom-projection.ts';
import type { ShaderHookDefinition, ShaderHookPoint } from './shader-hook.ts';

/**
 * 可注册扩展类别（与 EP1~EP6 一一对应）。
 */
export type ExtensionType =
  | 'layer'
  | 'projection'
  | 'source'
  | 'shaderHook'
  | 'postProcess'
  | 'interaction';

/**
 * 注册时可选的元数据（版本、作者、兼容性声明）。
 */
export interface ExtensionMeta {
  /** 扩展自身 semver 字符串。 */
  readonly version?: string;
  /** 兼容引擎版本范围（如 `>=1.0.0 <2.0.0`），解析失败时 `checkCompatibility` 标记不兼容。 */
  readonly engineVersionRange?: string;
  /** 一句话描述。 */
  readonly description?: string;
  /** 维护者或组织名。 */
  readonly author?: string;
}

/**
 * 注册表内一条扩展的索引信息。
 */
export interface ExtensionInfo {
  /** 扩展类别。 */
  readonly type: ExtensionType;
  /** 扩展 id（用户可见）。 */
  readonly id: string;
  /** 扩展包版本。 */
  readonly version?: string;
  /** 声明的引擎兼容范围。 */
  readonly engineVersionRange?: string;
  /** 注册时间戳（`Date.now()`，毫秒）。 */
  readonly registeredAt: number;
}

/**
 * 扩展实例生命周期状态机。
 */
export type ExtensionState = 'registered' | 'initializing' | 'active' | 'error' | 'destroyed';

/**
 * 运行期跟踪的扩展实例摘要（不含具体 GPU 对象，避免泄漏引擎内部类型）。
 */
export interface ExtensionInstance {
  /** 实例 id（通常与注册 id 相同）。 */
  readonly id: string;
  /** 实例类别。 */
  readonly type: ExtensionType;
  /** 当前状态。 */
  readonly state: ExtensionState;
  /** 最近一次错误（`error` 状态时有效）。 */
  readonly error?: Error;
  /** 可选：初始化耗时（毫秒）。 */
  readonly initDurationMs?: number;
}

/**
 * L5 初始化返回的聚合上下文（供 L6 预设或集成测试持有）。
 */
export interface L5Context {
  /** 全局扩展注册表。 */
  readonly registry: ExtensionRegistry;
  /** 生命周期与错误隔离。 */
  readonly lifecycle: ExtensionLifecycle;
  /** 交互工具管理器（已与 Registry 绑定 `getInteraction`）。 */
  readonly interactionManager: InteractionManager;
}

/**
 * 统一扩展注册表接口。
 */
export interface ExtensionRegistry {
  registerLayer(id: string, factory: CustomLayerFactory, meta?: ExtensionMeta): void;
  registerProjection(id: string, module: ProjectionModule, meta?: ExtensionMeta): void;
  registerSource(id: string, factory: DataSourceFactory, meta?: ExtensionMeta): void;
  registerShaderHook(id: string, hook: ShaderHookDefinition, meta?: ExtensionMeta): void;
  registerPostProcess(id: string, factory: PostProcessPassFactory, meta?: ExtensionMeta): void;
  registerInteraction(id: string, factory: InteractionToolFactory, meta?: ExtensionMeta): void;

  getLayer(id: string): CustomLayerFactory | undefined;
  getProjection(id: string): ProjectionModule | undefined;
  getSource(id: string): DataSourceFactory | undefined;
  getPostProcess(id: string): PostProcessPassFactory | undefined;
  getInteraction(id: string): InteractionToolFactory | undefined;
  getShaderHook(id: string): ShaderHookDefinition | undefined;
  getShaderHooks(hookPoint?: ShaderHookPoint): ShaderHookDefinition[];

  listAll(): ExtensionInfo[];
  listByType(type: ExtensionType): ExtensionInfo[];

  unregister(type: ExtensionType, id: string): boolean;
  unregisterAll(type?: ExtensionType): void;

  has(type: ExtensionType, id: string): boolean;

  on(event: 'registered' | 'unregistered', callback: (info: ExtensionInfo) => void): () => void;
}

/**
 * 扩展生命周期管理器：实例化、销毁与 `safeExecute` 隔离。
 */
export interface ExtensionLifecycle {
  instantiate(type: ExtensionType, id: string, options?: Record<string, unknown>): Promise<ExtensionInstance>;
  destroy(type: ExtensionType, id: string): void;
  destroyAll(type?: ExtensionType): void;

  getInstance(type: ExtensionType, id: string): ExtensionInstance | undefined;
  getActiveInstances(type?: ExtensionType): ExtensionInstance[];

  safeExecute<T>(extensionId: string, fn: () => T, fallback?: T): T;
  safeExecuteAsync<T>(extensionId: string, fn: () => Promise<T>, fallback?: T): Promise<T>;

  /** Whether this execution key has exhausted its consecutive-error budget. @stability experimental */
  isDisabled(extensionId: string): boolean;

  readonly maxConsecutiveErrors: number;
  setMaxConsecutiveErrors(count: number): void;

  reenable(type: ExtensionType, id: string): Promise<boolean>;

  checkCompatibility(meta: ExtensionMeta): { compatible: boolean; reason?: string };

  onStateChange(callback: (instance: ExtensionInstance, oldState: ExtensionState) => void): () => void;
  onError(callback: (extensionId: string, error: Error) => void): () => void;
}
