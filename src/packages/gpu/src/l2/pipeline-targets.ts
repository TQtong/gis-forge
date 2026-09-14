/** Color attachment snapshots shared by cache identity, native creation and persisted warmup. */
import { GeoForgeError, GeoForgeErrorCode } from '../../../core/src/infra/errors.ts';

/** WebGPU color-write bits: red, green, blue and alpha. No GPU globals are needed during parsing. */
const ALL_COLOR_CHANNELS = 15;

/**
 * Require a plain WebGPU dictionary so snapshots cannot retain caller-owned native objects.
 * @param value Input dictionary.
 * @param name Field used in the error message.
 * @returns Dictionary with unknown values, to validate before use.
 * @example const target = dictionary(input, 'color target');
 */
function dictionary(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, `Pipeline ${name} must be a plain dictionary.`);
  }
  return value as Record<string, unknown>;
}

/**
 * Copy recognized blend fields in stable order, preserving native defaults when omitted.
 * @param value Color or alpha blend component.
 * @returns Detached component; concrete enum support is checked by native compilation.
 * @example const alpha = component({ srcFactor: 'one', dstFactor: 'zero' });
 */
function component(value: unknown): GPUBlendComponent {
  const input = dictionary(value, 'blend component');
  for (const key of ['operation', 'srcFactor', 'dstFactor']) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !(input[key] as string).trim())) {
      throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED, `Invalid pipeline blend ${key}.`);
    }
  }
  return { operation: input['operation'] as GPUBlendOperation | undefined,
    srcFactor: input['srcFactor'] as GPUBlendFactor | undefined, dstFactor: input['dstFactor'] as GPUBlendFactor | undefined };
}

/**
 * Capture ordered attachment slots without sharing mutable blend dictionaries.
 * @param targets Undefined for the legacy single target; [] for depth-only; null slots preserve locations.
 * @returns Detached targets in native location order, or undefined for legacy behavior.
 * @stability internal
 * @example const targets = snapshotPipelineColorTargets([{ format: 'rgba16float' }]);
 */
export function snapshotPipelineColorTargets(
  targets: readonly (GPUColorTargetState | null)[] | undefined,
): readonly (GPUColorTargetState | null)[] | undefined {
  if (targets === undefined) return undefined;
  if (!Array.isArray(targets)) throw new GeoForgeError(GeoForgeErrorCode.SHADER_COMPILE_FAILED,
    'Pipeline colorTargets must be an array.');
  const result: (GPUColorTargetState | null)[] = [];
  for (const value of targets) {
    // Use explicit null rather than accepting sparse/undefined slots that serialize ambiguously.
    if (value === null) { result.push(null); continue; }
    const target = dictionary(value, 'color target');
    if (typeof target['format'] !== 'string' || !target['format'].trim()) throw new GeoForgeError(
      GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Pipeline color target format must be non-empty.');
    const writeMask = target['writeMask'];
    if (writeMask !== undefined && (typeof writeMask !== 'number' || !Number.isInteger(writeMask)
      || writeMask < 0 || writeMask > ALL_COLOR_CHANNELS)) throw new GeoForgeError(
      GeoForgeErrorCode.SHADER_COMPILE_FAILED, 'Pipeline color writeMask must contain only RGBA bits.');
    let blend: GPUBlendState | undefined;
    if (target['blend'] !== undefined) {
      const input = dictionary(target['blend'], 'blend');
      blend = { color: component(input['color']), alpha: component(input['alpha']) };
    }
    // Unknown dictionary fields are ignored, as at the WebGPU boundary; only effective fields enter the key.
    result.push({ format: target['format'] as GPUTextureFormat, blend, writeMask: writeMask as number | undefined });
  }
  return result;
}
