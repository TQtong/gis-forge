/**
 * @file API 文档数据结构与共享类型契约。
 * 供 `scripts/generate-api-docs.ts`（构建期 TypeScript AST 提取器）与
 * Studio 前端交互式 API 文档浏览器（`ApiDocsPage`、`CommandPalette`）共用。
 */

/** 引擎七层架构标识（L0 基础层至 L6 预设层）。 */
export type ApiLayerId = 'L6' | 'L5' | 'L4' | 'L3' | 'L2' | 'L1' | 'L0';

/** 侧边栏包分组标识（将 GPU 包 L1/L2 合并展示并在符号级细标 L1/L2）。 */
export type ApiGroupId = 'L6' | 'L5' | 'L4' | 'L3' | 'L1-L2' | 'L0';

/** 顶层导出符号类型。 */
export type ApiSymbolKind =
  | 'class'
  | 'function'
  | 'interface'
  | 'type'
  | 'enum'
  | 'const'
  | 'namespace';

/** 类 / 接口 / 枚举 / 命名空间 / 对象常量内部成员类型。 */
export type ApiMemberKind =
  | 'constructor'
  | 'method'
  | 'property'
  | 'getter'
  | 'setter'
  | 'enum-member'
  | 'function'
  | 'const'
  | 'type';

/** 公共 API 稳定性等级（对应 JSDoc `@stability` 标注）。 */
export type ApiStability = 'stable' | 'experimental' | 'internal' | 'unspecified';

/** 函数或方法参数文档项。 */
export interface ApiParamDoc {
  /** 参数名。 */
  readonly name: string;
  /** 参数 TypeScript 类型字符串。 */
  readonly type: string;
  /** 是否为可选参数。 */
  readonly optional?: boolean;
  /** 是否为剩余参数（`...args`）。 */
  readonly rest?: boolean;
  /** 参数默认值源码文本（若声明中包含初始化表达式）。 */
  readonly defaultValue?: string;
  /** 来自 JSDoc `@param` 的参数说明。 */
  readonly description?: string;
  /** 参数说明的英文译文（仅当原说明包含中文时输出）。 */
  readonly descriptionEn?: string;
}

/** 函数或方法返回值文档项。 */
export interface ApiReturnDoc {
  /** 返回值 TypeScript 类型字符串。 */
  readonly type: string;
  /** 来自 JSDoc `@returns` 的说明。 */
  readonly description?: string;
  /** 返回值说明的英文译文（仅当原说明包含中文时输出）。 */
  readonly descriptionEn?: string;
}

/** 符号成员文档项（构造函数、方法、属性、getter/setter、枚举成员、命名空间导出等）。 */
export interface ApiMemberDoc {
  /** 成员名（构造函数固定为 `constructor`）。 */
  readonly name: string;
  /** 成员分类。 */
  readonly kind: ApiMemberKind;
  /** 格式化后的 TypeScript 声明签名。 */
  readonly signature: string;
  /** 属性/getter/枚举值的类型字符串。 */
  readonly type?: string;
  /** 来自 JSDoc 的主描述文本。 */
  readonly summary?: string;
  /** 主描述文本的英文译文（仅当原描述包含中文时输出）。 */
  readonly summaryEn?: string;
  /** 参数列表（构造函数、方法、命名空间函数适用）。 */
  readonly params?: readonly ApiParamDoc[];
  /** 返回值说明（方法、命名空间函数适用）。 */
  readonly returns?: ApiReturnDoc;
  /** `@example` 代码示例列表。 */
  readonly examples?: readonly string[];
  /** `@example` 代码示例的英文注释版列表（仅当原示例包含中文注释时输出）。 */
  readonly examplesEn?: readonly string[];
  /** 稳定性标签。 */
  readonly stability?: ApiStability;
  /** `@deprecated` 废弃提示。 */
  readonly deprecated?: string;
  /** `@deprecated` 废弃提示的英文译文（仅当原提示包含中文时输出）。 */
  readonly deprecatedEn?: string;
  /** 是否为可选成员。 */
  readonly optional?: boolean;
  /** 是否为静态成员。 */
  readonly isStatic?: boolean;
  /** 是否为只读成员。 */
  readonly isReadonly?: boolean;
  /** 是否为异步方法/函数。 */
  readonly isAsync?: boolean;
  /** 常量或枚举成员的字面量初始化值。 */
  readonly value?: string;
  /** 成员在声明源文件中的 1-indexed 行号。 */
  readonly sourceLine?: number;
}

/** 单个包级公共导出符号完整文档。 */
export interface ApiSymbolDoc {
  /** 导出符号名称（同时作为包内路由锚点）。 */
  readonly name: string;
  /** 符号分类。 */
  readonly kind: ApiSymbolKind;
  /** 所属包目录 ID（例如 `preset-full`）。 */
  readonly pkg: string;
  /** 所属架构层（L0–L6）。 */
  readonly layer: ApiLayerId;
  /** 格式化后的 TypeScript 声明签名。 */
  readonly signature: string;
  /** 主描述（来自 JSDoc，已清理注释星号与多余缩进）。 */
  readonly summary: string;
  /** 主描述的英文译文（仅当原描述包含中文时输出）。 */
  readonly summaryEn?: string;
  /** 稳定性标注。 */
  readonly stability: ApiStability;
  /** 废弃提示（若有 `@deprecated` 标签）。 */
  readonly deprecated?: string;
  /** 废弃提示的英文译文（仅当原提示包含中文时输出）。 */
  readonly deprecatedEn?: string;
  /** 泛型参数文本（如 `<T extends Geometry>`）。 */
  readonly typeParams?: string;
  /** 继承基类或父接口列表。 */
  readonly extendsList?: readonly string[];
  /** 实现接口列表。 */
  readonly implementsList?: readonly string[];
  /** 参数列表（顶层函数适用）。 */
  readonly params?: readonly ApiParamDoc[];
  /** 返回值文档（顶层函数适用）。 */
  readonly returns?: ApiReturnDoc;
  /** `@example` 代码示例列表。 */
  readonly examples?: readonly string[];
  /** `@example` 代码示例的英文注释版列表（仅当原示例包含中文注释时输出）。 */
  readonly examplesEn?: readonly string[];
  /** 成员列表（类、接口、枚举、命名空间、对象常量与对象类型别名适用）。 */
  readonly members?: readonly ApiMemberDoc[];
  /** 声明源文件相对仓库根目录的 POSIX 路径。 */
  readonly sourcePath: string;
  /** 声明起始行号（1-indexed）。 */
  readonly sourceLine: number;
  /** 若由其他包再导出，标注原始所属包名（如 `@gis-forge/preset-2d`）。 */
  readonly reexportedFrom?: string;
  /** 是否为纯类型导出（`export type` / `interface` / `type`）。 */
  readonly isTypeOnly?: boolean;
}

/** 单个子包的 API 文档集合。 */
export interface ApiPackageDoc {
  /** 包目录 ID（例如 `preset-full`、`core`、`analysis`）。 */
  readonly id: string;
  /** 标准包名（例如 `@gis-forge/preset-full`）。 */
  readonly name: string;
  /** 侧边栏分层分组 ID。 */
  readonly group: ApiGroupId;
  /** 包的主架构层。 */
  readonly layer: ApiLayerId;
  /** 包的一句话中文职责摘要。 */
  readonly summaryZh: string;
  /** 包的一句话英文职责摘要。 */
  readonly summaryEn: string;
  /** 公共入口文件相对路径（如 `src/packages/preset-full/src/index.ts`）。 */
  readonly entryPath: string;
  /** 入口文件级 `@packageDocumentation` / 头部注释说明（若存在）。 */
  readonly docComment?: string;
  /** 入口文件级注释说明的英文译文（仅当原说明包含中文时输出）。 */
  readonly docCommentEn?: string;
  /** 该包全部公共导出符号列表。 */
  readonly symbols: readonly ApiSymbolDoc[];
}

/** 全仓库 API 文档目录根节点。 */
export interface ApiCatalog {
  /** 数据契约版本号。 */
  readonly schemaVersion: 1;
  /** 已文档化的包总数。 */
  readonly packageCount: number;
  /** 全部公共导出符号总数。 */
  readonly symbolCount: number;
  /** 全部公共成员（方法、属性、枚举值、命名空间函数等）总数。 */
  readonly memberCount: number;
  /** 按推荐浏览顺序排列的包集合（L6 预设 → L5 扩展 → L4 场景图层 → L3 调度相机 → L1-L2 GPU → L0 核心分析）。 */
  readonly packages: readonly ApiPackageDoc[];
}

/** 供全局命令面板 `⌘K` 按需检索的轻量 API 索引条目。 */
export interface ApiSearchIndexEntry {
  /** 所属包目录 ID。 */
  readonly pkg: string;
  /** 所属包标准名称（如 `@gis-forge/preset-full`）。 */
  readonly pkgName: string;
  /** 导出符号名称。 */
  readonly name: string;
  /** 符号分类。 */
  readonly kind: ApiSymbolKind;
  /** 架构层。 */
  readonly layer: ApiLayerId;
  /** 简短摘要（截断至适合面板预览）。 */
  readonly summary: string;
  /** 英文简短摘要（仅当与 `summary` 不同时输出，供英文模式 `⌘K` 与检索使用）。 */
  readonly summaryEn?: string;
  /** 核心公开成员名列表，便于通过方法名直接反查所属类。 */
  readonly memberNames?: readonly string[];
}
