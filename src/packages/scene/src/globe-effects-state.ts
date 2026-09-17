/** L4 owns effects targets and atomic configuration updates; GPU readiness has a separate owner. */
import type { GlobeEffectsOptions, GlobeEffectsUpdate, CloudLayerOptions } from '../../core/src/types/globe-effects.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** Finite numeric range; integer fields additionally require safe integers. */
interface NumberRule {
  /** Discriminant. */ readonly kind: 'number';
  /** Inclusive minimum unless exclusiveMin is true. */ readonly min: number;
  /** Inclusive maximum; infinity means there is no additional finite upper limit. */ readonly max: number;
  /** Whether the lower bound is excluded. */ readonly exclusiveMin?: boolean;
  /** Safe integer requirement. */ readonly integer?: boolean;
  /** Normalize finite angles clockwise into [0,2π). */ readonly angle?: boolean;
}
/** Strict boolean or complete array rules. */
type SimpleRule = { /** Boolean discriminant. */ readonly kind: 'boolean' } | { /** Array discriminant. */ readonly kind: 'layers' };
/** String, enum and the single nullable URL field. */
interface TextRule {
  /** Discriminant. */ readonly kind: 'text';
  /** Allowed enum values, otherwise any nonempty string is accepted. */ readonly values?: readonly string[];
  /** Only the color-grading LUT URL enables null. */ readonly nullable?: boolean;
}
/** Exact object shape; unknown fields cannot enter stored state. */
interface ObjectRule {
  /** Discriminant. */ readonly kind: 'object';
  /** Complete field definitions. */ readonly fields: Readonly<Record<string, Rule>>;
}
/** Runtime validation node. */
type Rule = NumberRule | SimpleRule | TextRule | ObjectRule;
/** Ensure every configuration field, including nested fields, has a validation rule. */
type SchemaFor<T> = T extends readonly unknown[] ? { readonly kind: 'layers' } : T extends object
  ? { readonly kind: 'object'; readonly fields: { readonly [K in keyof T]: SchemaFor<T[K]> } }
  : T extends number ? NumberRule : T extends boolean ? { readonly kind: 'boolean' } : TextRule;

/** Complete array entries use this schema without a previous value, so no field can be omitted. */
const LAYER_SCHEMA = { kind: 'object', fields: {
  id: { kind: 'text' }, channel: { kind: 'text', values: ['r', 'g', 'b', 'a'] },
  altitude: { kind: 'number', min: 0, max: Infinity }, height: { kind: 'number', min: 0, max: Infinity, exclusiveMin: true },
  densityScale: { kind: 'number', min: 0, max: Infinity }, coverageScale: { kind: 'number', min: 0, max: 1 },
  shapeAmount: { kind: 'number', min: 0, max: 1 }, shapeDetailAmount: { kind: 'number', min: 0, max: 1 },
  weatherExponent: { kind: 'number', min: 0, max: Infinity, exclusiveMin: true },
  shapeAlteringBias: { kind: 'number', min: 0, max: Infinity, exclusiveMin: true },
  coverageFilterWidth: { kind: 'number', min: 0, max: 1, exclusiveMin: true },
  densityProfile: { kind: 'object', fields: {
    expTerm: { kind: 'number', min: -Infinity, max: Infinity },
    exponent: { kind: 'number', min: -Infinity, max: Infinity },
    linearTerm: { kind: 'number', min: -Infinity, max: Infinity },
    constantTerm: { kind: 'number', min: -Infinity, max: Infinity },
  } },
} } satisfies SchemaFor<CloudLayerOptions>;
/** Constraints follow doc/3d-effects/06; defaults are separately centralized below. */
const SCHEMA = { kind: 'object', fields: {
  enabled: { kind: 'boolean' }, quality: { kind: 'text', values: ['low', 'medium', 'high'] },
  atmosphere: { kind: 'object', fields: { enabled: { kind: 'boolean' }, densityScale: { kind: 'number', min: 0, max: 5 }, aerialPerspective: { kind: 'boolean' } } },
  sky: { kind: 'object', fields: { enabled: { kind: 'boolean' }, sun: { kind: 'boolean' }, moon: { kind: 'boolean' }, stars: { kind: 'boolean' } } },
  clouds: { kind: 'object', fields: {
    enabled: { kind: 'boolean' }, coverage: { kind: 'number', min: 0, max: 1 },
    windDirection: { kind: 'number', min: -Infinity, max: Infinity, angle: true }, windSpeed: { kind: 'number', min: 0, max: 200 },
    layers: { kind: 'layers' }, lightShafts: { kind: 'boolean' },
  } },
  fog: { kind: 'object', fields: { enabled: { kind: 'boolean' }, density: { kind: 'number', min: 0, max: 0.01 } } },
  shadows: { kind: 'object', fields: { enabled: { kind: 'boolean' }, objects: { kind: 'boolean' }, clouds: { kind: 'boolean' }, contact: { kind: 'boolean' } } },
  postprocessing: { kind: 'object', fields: {
    taa: { kind: 'boolean' },
    bloom: { kind: 'object', fields: { enabled: { kind: 'boolean' }, strength: { kind: 'number', min: 0, max: 5 }, threshold: { kind: 'number', min: 0, max: 20 }, radius: { kind: 'number', min: 0, max: 2 } } },
    lensFlare: { kind: 'object', fields: { enabled: { kind: 'boolean' }, ghosts: { kind: 'boolean' }, halo: { kind: 'boolean' }, glare: { kind: 'boolean' }, strength: { kind: 'number', min: 0, max: 5 } } },
    exposureEV: { kind: 'number', min: -10, max: 10 }, toneMapping: { kind: 'text', values: ['aces', 'none'] },
    colorGrading: { kind: 'object', fields: { enabled: { kind: 'boolean' }, lutUrl: { kind: 'text', nullable: true }, strength: { kind: 'number', min: 0, max: 1 } } },
    dithering: { kind: 'boolean' }, filter: { kind: 'object', fields: {
      mode: { kind: 'text', values: ['none', 'threshold', 'gaussian', 'kawase', 'mipmap', 'surface'] },
      radius: { kind: 'number', min: 0, max: 32 }, threshold: { kind: 'number', min: 0, max: 20 },
    } },
  } },
  debug: { kind: 'object', fields: {
    view: { kind: 'text', values: ['none', 'color', 'depth', 'normal', 'velocity', 'shadow', 'atmosphere-lut'] },
    depthMode: { kind: 'text', values: ['raw', 'linear'] }, shadowSource: { kind: 'text', values: ['objects', 'clouds', 'contact'] },
    cascadeIndex: { kind: 'number', min: 0, max: Number.MAX_SAFE_INTEGER, integer: true },
    lutTexture: { kind: 'text', values: ['transmittance', 'multipleScattering', 'irradiance', 'scattering', 'singleMieScattering', 'higherOrderScattering'] },
    lutSlice: { kind: 'number', min: 0, max: 1 },
  } },
} } satisfies SchemaFor<GlobeEffectsOptions>;
/** Complete revolution, radians; used only when a finite wind direction is supplied. */
const TAU = Math.PI * 2;
/** The weather texture exposes at most four density layers. */
const MAX_LAYERS = 4;

/** Reject a candidate with its precise field path. @param path Invalid field. @param expected Required value. @returns Never. @example invalid('effects.quality', 'low, medium or high'); */
function invalid(path: string, expected: string): never {
  throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG, `Invalid ${path}: expected ${expected}.`, { path, expected });
}

/** Accept ordinary data records, including null-prototype records. @param value Candidate record. @param path Field path. @returns Checked record. @example record(update, 'effects'); */
function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(path, 'a plain configuration object');
  // Configuration is data. Reject accessors rather than invoking arbitrary callbacks while merging.
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== 'string' || !('value' in descriptor)) invalid(`${path}.${String(key)}`, 'a declared data property');
  }
  return value as Record<string, unknown>;
}

/**
 * Build and freeze an independent candidate; caller publishes it only after complete validation.
 * @param previous Existing normalized value, absent for required complete cloud entries.
 * @param update Candidate value; undefined skips existing fields.
 * @param rule Exact validation schema.
 * @param path Current diagnostic path.
 * @returns Normalized immutable candidate subtree.
 * @example merge(current, update, SCHEMA, 'effects');
 */
function merge(previous: unknown, update: unknown, rule: Rule, path: string): unknown {
  if (update === undefined) {
    if (previous === undefined) invalid(path, 'a complete value');
    return previous;
  }
  if (rule.kind === 'boolean') {
    if (typeof update !== 'boolean') invalid(path, 'a boolean');
    return update;
  }
  if (rule.kind === 'number') {
    if (typeof update !== 'number' || !Number.isFinite(update) || update < rule.min || update > rule.max ||
      (rule.exclusiveMin && update === rule.min) || (rule.integer && !Number.isSafeInteger(update))) invalid(path,
      `${rule.integer ? 'a safe integer' : 'a finite number'} ${rule.exclusiveMin ? '>' : '>='} ${rule.min} and <= ${rule.max}`);
    if (!rule.angle) return update === 0 ? 0 : update;
    const remainder = update % TAU;
    const normalized = remainder < 0 ? remainder + TAU : remainder;
    // Adding a tiny negative remainder can round to TAU; keep the documented half-open interval.
    return normalized === TAU || normalized === 0 ? 0 : normalized;
  }
  if (rule.kind === 'text') {
    if (update === null && rule.nullable) return null;
    if (typeof update !== 'string' || !update.trim() || (rule.values && !rule.values.includes(update))) invalid(path,
      rule.values ? rule.values.join(' | ') : rule.nullable ? 'a nonempty string or null' : 'a nonempty string');
    return update;
  }
  if (rule.kind === 'layers') {
    if (!Array.isArray(update) || update.length > MAX_LAYERS) invalid(path, 'an array of zero to four complete layers');
    for (const key of Reflect.ownKeys(update)) if (key !== 'length' &&
      (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= update.length)) invalid(path, 'a dense array without extra properties');
    const ids = new Set<string>(), result: CloudLayerOptions[] = [];
    for (let i = 0; i < update.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(update, String(i));
      if (!descriptor || !('value' in descriptor)) invalid(`${path}[${i}]`, 'a complete layer data object');
      const layer = merge(undefined, descriptor.value, LAYER_SCHEMA, `${path}[${i}]`) as CloudLayerOptions;
      if (ids.has(layer.id)) invalid(`${path}[${i}].id`, 'a unique layer id');
      ids.add(layer.id); result.push(layer);
    }
    return Object.freeze(result);
  }
  const fields = rule.fields, patch = record(update, path);
  for (const key of Object.getOwnPropertyNames(patch)) if (!Object.hasOwn(fields, key)) invalid(`${path}.${key}`, 'a declared effects field');
  const base = previous as Record<string, unknown> | undefined;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(fields)) result[key] = merge(base?.[key], Object.hasOwn(patch, key) ? patch[key] : undefined, fields[key]!, `${path}.${key}`);
  return Object.freeze(result);
}

/** Compare normalized trees to avoid invalidating history for unchanged values. @param a Previous tree. @param b Candidate tree. @returns Value equality. @example equal(current, candidate); */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.keys(a), right = Object.keys(b);
  return left.length === right.length && left.every(key => Object.hasOwn(b, key) &&
    equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * Create the full documented baseline without sharing mutable data between owners.
 * @returns Deeply frozen complete target options from doc/3d-effects/07.
 * @stability experimental
 * @example const defaults = createDefaultGlobeEffectsOptions();
 */
export function createDefaultGlobeEffectsOptions(): GlobeEffectsOptions {
  const defaults: GlobeEffectsOptions = {
    enabled: true, quality: 'medium', atmosphere: { enabled: true, densityScale: 1, aerialPerspective: true },
    sky: { enabled: true, sun: true, moon: true, stars: true },
    clouds: { enabled: true, coverage: 0.4, windDirection: Math.PI / 2, windSpeed: 10, lightShafts: false, layers: [
      { id: 'low', channel: 'r', altitude: 750, height: 650, densityScale: 0.2, coverageScale: 1,
        shapeAmount: 1, shapeDetailAmount: 1, weatherExponent: 1, shapeAlteringBias: 0.35,
        coverageFilterWidth: 0.6, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
      { id: 'middle', channel: 'g', altitude: 1000, height: 1200, densityScale: 0.2, coverageScale: 1,
        shapeAmount: 1, shapeDetailAmount: 1, weatherExponent: 1, shapeAlteringBias: 0.35,
        coverageFilterWidth: 0.6, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
      { id: 'high', channel: 'b', altitude: 7500, height: 500, densityScale: 0.003, coverageScale: 1,
        shapeAmount: 0.4, shapeDetailAmount: 0, weatherExponent: 1, shapeAlteringBias: 0.35,
        coverageFilterWidth: 0.5, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
    ] },
    fog: { enabled: false, density: 0.00002 }, shadows: { enabled: true, objects: true, clouds: true, contact: true },
    postprocessing: { taa: true, bloom: { enabled: true, strength: 0.15, threshold: 1, radius: 0.5 },
      lensFlare: { enabled: true, ghosts: true, halo: true, glare: true, strength: 0.15 }, exposureEV: 0, toneMapping: 'aces',
      colorGrading: { enabled: false, lutUrl: null, strength: 1 }, dithering: true, filter: { mode: 'none', radius: 4, threshold: 1 } },
    debug: { view: 'none', depthMode: 'linear', shadowSource: 'objects', cascadeIndex: 0, lutTexture: 'transmittance', lutSlice: 0.5 },
  };
  return merge(undefined, defaults, SCHEMA, 'effects') as GlobeEffectsOptions;
}

/**
 * Single L4 source of requested effects configuration. A change is not a GPU readiness claim.
 * @stability experimental
 * @example const state = new GlobeEffectsState({ sky: { enabled: false } });
 */
export class GlobeEffectsState {
  /** Deeply frozen complete target. Never replaced until a full candidate succeeds. */
  private value: GlobeEffectsOptions;
  /** Monotonic configuration revision; unchanged updates do not advance it. */
  private revision = 0;

  /** Start from defaults and atomically apply an initial update. @param initial Partial initial options. @example new GlobeEffectsState({ quality: 'high' }); */
  constructor(initial: GlobeEffectsUpdate = {}) {
    this.value = createDefaultGlobeEffectsOptions();
    this.update(initial);
  }
  /** Borrow an immutable target without allocating in the frame loop. @stability internal */
  get current(): GlobeEffectsOptions { return this.value; }
  /** Configuration revision for scene-history invalidation. @stability experimental */
  get version(): number { return this.revision; }

  /**
   * Apply an existing scalar environment API without interpreting undefined as a skipped update.
   * @param group Implemented background switch.
   * @param enabled Strict boolean; constructor optional fields use update's undefined semantics instead.
   * @returns Whether the target changed.
   * @stability internal
   * @example state.setEnvironmentEnabled('sky', false);
   */
  setEnvironmentEnabled(group: 'atmosphere' | 'sky', enabled: boolean): boolean {
    if (group !== 'atmosphere' && group !== 'sky') invalid('effects', 'an atmosphere or sky switch');
    if (typeof enabled !== 'boolean') invalid(`effects.${group}.enabled`, 'a boolean');
    return this.update({ [group]: { enabled } });
  }

  /**
   * Validate and merge a complete candidate before publishing anything.
   * @param update Object-recursive update; arrays replace and undefined skips existing values.
   * @returns True only when normalized target values changed.
   * @stability experimental
   * @example state.update({ clouds: { coverage: 0.6 } });
   */
  update(update: GlobeEffectsUpdate): boolean {
    try {
      record(update, 'effects');
      const next = merge(this.value, update, SCHEMA, 'effects') as GlobeEffectsOptions;
      if (equal(this.value, next)) return false;
      this.value = next; this.revision++; return true;
    } catch (cause) {
      if (cause instanceof GeoForgeError) throw cause;
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG, 'Unable to read effects configuration.',
        { path: 'effects' }, cause instanceof Error ? cause : undefined);
    }
  }
  /** Return an independent, deeply frozen snapshot. @returns Complete target copy. @stability experimental @example const options = state.snapshot(); */
  snapshot(): GlobeEffectsOptions { return merge(undefined, this.value, SCHEMA, 'effects') as GlobeEffectsOptions; }
}
