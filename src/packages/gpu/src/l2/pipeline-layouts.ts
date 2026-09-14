/** Serializable render input layouts shared by cache identity, native creation and warmup. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';

/** Explicit vertex input; arrays can be snapshotted and persisted without consuming an iterator. */
export interface PipelineVertexLayout {
  /** Distance between vertices/instances in bytes; a nonnegative multiple of four. */
  readonly arrayStride: number;
  /** Advance per vertex (default) or per instance. */
  readonly stepMode?: GPUVertexStepMode;
  /** Attributes in this buffer; locations must be unique across the entire pipeline. */
  readonly attributes: readonly GPUVertexAttribute[];
}

/** Explicit bind group layout; its array index is the WGSL group index. */
export interface PipelineBindingLayout {
  /** Binding declarations; binding indices must be unique within the group. */
  readonly entries: readonly GPUBindGroupLayoutEntry[];
}

/** Optional render ABI overrides. Omission retains the legacy standard template inputs. */
export interface PipelineInputLayouts {
  /** Undefined selects the legacy 48-byte vertex format; [] means no vertex buffers. */
  readonly vertexBuffers?: readonly PipelineVertexLayout[];
  /** Undefined uses assembler inference; [] explicitly declares no bind groups. */
  readonly bindGroupLayouts?: readonly PipelineBindingLayout[];
}

/**
 * Report a malformed serializable layout before it can poison cache identity.
 * @param message Explanation of the invalid field.
 * @returns Never returns.
 * @example invalid('Vertex stride must be aligned.');
 */
function invalid(message: string): never {
  throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, message);
}

/**
 * Copy plain layout dictionaries in stable property order; reject nonfinite or cyclic data.
 * @param value Dictionary/array/scalar to copy.
 * @param ancestors Ancestors of the current branch, for cycle detection.
 * @returns A detached serializable copy.
 * @example const copy = copyLayoutData({ binding: 0, visibility: 3 }, new Set());
 */
function copyLayoutData(value: unknown, ancestors: Set<object>): unknown {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid('Pipeline layout numbers must be finite.');
    return value;
  }
  if (typeof value !== 'object') invalid('Pipeline layouts must contain only plain serializable values.');
  if (ancestors.has(value)) invalid('Pipeline layouts cannot contain cycles.');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    invalid('Pipeline layouts must use plain dictionaries and arrays.');
  }
  ancestors.add(value);
  let result: unknown;
  if (Array.isArray(value)) {
    result = value.map(item => copyLayoutData(item, ancestors));
  } else {
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) output[key] = copyLayoutData(item, ancestors);
    }
    result = output;
  }
  ancestors.delete(value);
  return result;
}

/**
 * Snapshot and validate explicit input layouts without touching the GPU.
 * @param input Optional vertex and bind group layout overrides.
 * @returns Detached layouts suitable for both JSON keys and native pipeline descriptors.
 * @stability internal
 * @example const snapshot = snapshotPipelineInputLayouts(descriptor);
 */
export function snapshotPipelineInputLayouts(input: PipelineInputLayouts): PipelineInputLayouts {
  const vertexBuffers = copyLayoutData(input.vertexBuffers, new Set()) as PipelineVertexLayout[] | undefined;
  const bindGroupLayouts = copyLayoutData(input.bindGroupLayouts, new Set()) as PipelineBindingLayout[] | undefined;
  if (vertexBuffers !== undefined) {
    if (!Array.isArray(vertexBuffers)) invalid('Pipeline vertexBuffers must be an array.');
    const locations = new Set<number>();
    for (const buffer of vertexBuffers) {
      if (!buffer || !Number.isSafeInteger(buffer.arrayStride) || buffer.arrayStride < 0 || buffer.arrayStride % 4 !== 0) {
        invalid('Pipeline vertex stride must be a nonnegative multiple of four.');
      }
      if (buffer.stepMode !== undefined && buffer.stepMode !== 'vertex' && buffer.stepMode !== 'instance') invalid('Invalid vertex stepMode.');
      if (!Array.isArray(buffer.attributes)) invalid('Pipeline vertex attributes must be an array.');
      for (const attribute of buffer.attributes) {
        if (!attribute || !Number.isSafeInteger(attribute.shaderLocation) || attribute.shaderLocation < 0 || locations.has(attribute.shaderLocation)) {
          invalid('Pipeline vertex locations must be unique nonnegative integers.');
        }
        if (!Number.isSafeInteger(attribute.offset) || attribute.offset < 0 || typeof attribute.format !== 'string' || !attribute.format) {
          invalid('Pipeline vertex attributes require valid offsets and formats.');
        }
        locations.add(attribute.shaderLocation);
      }
    }
  }
  if (bindGroupLayouts !== undefined) {
    if (!Array.isArray(bindGroupLayouts)) invalid('Pipeline bindGroupLayouts must be an array.');
    for (const layout of bindGroupLayouts) {
      if (!layout || !Array.isArray(layout.entries)) invalid('Pipeline binding entries must be an array.');
      const bindings = new Set<number>();
      for (const entry of layout.entries) {
        if (!entry || !Number.isSafeInteger(entry.binding) || entry.binding < 0 || bindings.has(entry.binding)) {
          invalid('Pipeline binding indices must be unique nonnegative integers.');
        }
        if (!Number.isInteger(entry.visibility) || entry.visibility < 0 || entry.visibility > 7) invalid('Invalid pipeline binding visibility.');
        const resources = [entry.buffer, entry.sampler, entry.texture, entry.storageTexture, entry.externalTexture].filter(value => value !== undefined);
        if (resources.length !== 1 || !resources[0] || typeof resources[0] !== 'object' || Array.isArray(resources[0])) {
          invalid('Each pipeline binding must declare exactly one resource layout.');
        }
        bindings.add(entry.binding);
      }
    }
  }
  return { vertexBuffers, bindGroupLayouts };
}
