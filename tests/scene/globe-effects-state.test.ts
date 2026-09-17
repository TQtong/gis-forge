import { describe, expect, it } from 'vitest';
import { GlobeEffectsState, createDefaultGlobeEffectsOptions } from '../../src/packages/scene/src/globe-effects-state.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../src/packages/core/src/infra/errors.ts';
import type { GlobeEffectsUpdate, CloudLayerOptions } from '../../src/packages/core/src/types/globe-effects.ts';

/** Cast only at the untyped caller boundary; runtime validation must still reject malformed inputs. */
const update = (state: GlobeEffectsState, value: unknown): boolean => state.update(value as GlobeEffectsUpdate);
/** Independent whole-layer fixture, intentionally different from all default layers. */
const layer = (id = 'test'): CloudLayerOptions => ({ id, channel: 'a', altitude: 2000, height: 50, densityScale: 2, coverageScale: 0.2,
  shapeAmount: 0.8, shapeDetailAmount: 0.3, weatherExponent: 1.5, shapeAlteringBias: 0.4, coverageFilterWidth: 0.7,
  densityProfile: { expTerm: 0.1, exponent: -0.2, linearTerm: 0.6, constantTerm: 0.2 } });
/** Assert failures cannot publish even the valid earlier fields of a candidate. */
function rejected(state: GlobeEffectsState, value: unknown, path?: string): void {
  const before = state.current, version = state.version;
  let failure: unknown;
  try { update(state, value); } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(GeoForgeError);
  expect((failure as GeoForgeError).code).toBe(GeoForgeErrorCode.INVALID_EFFECTS_CONFIG);
  if (path) expect((failure as GeoForgeError).context.path).toBe(path);
  expect(state.current).toBe(before); expect(state.version).toBe(version);
}

describe('Globe effects target state', () => {
  it('matches the locked baseline, with independent frozen defaults and snapshots', () => {
    const state = new GlobeEffectsState(), options = state.snapshot(), another = createDefaultGlobeEffectsOptions();
    expect(options).toEqual({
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
      ] }, fog: { enabled: false, density: 0.00002 }, shadows: { enabled: true, objects: true, clouds: true, contact: true },
      postprocessing: { taa: true, bloom: { enabled: true, strength: 0.15, threshold: 1, radius: 0.5 },
        lensFlare: { enabled: true, ghosts: true, halo: true, glare: true, strength: 0.15 }, exposureEV: 0, toneMapping: 'aces',
        colorGrading: { enabled: false, lutUrl: null, strength: 1 }, dithering: true, filter: { mode: 'none', radius: 4, threshold: 1 } },
      debug: { view: 'none', depthMode: 'linear', shadowSource: 'objects', cascadeIndex: 0, lutTexture: 'transmittance', lutSlice: 0.5 },
    });
    expect(options).not.toBe(state.current); expect(options.clouds.layers[0]).not.toBe(state.current.clouds.layers[0]);
    expect(options.clouds.layers).not.toBe(another.clouds.layers);
    expect(Object.isFrozen(options.clouds.layers[0])).toBe(true);
    expect(Reflect.set(options.postprocessing.bloom, 'strength', 4)).toBe(false);
    expect(Reflect.set(options.clouds.layers, 'length', 0)).toBe(false);
    expect(state.version).toBe(0);
  });

  it('merges objects, skips undefined and only advances on changed normalized values', () => {
    const state = new GlobeEffectsState({ atmosphere: { enabled: false } }), original = state.current;
    expect(update(state, {})).toBe(false); expect(update(state, { atmosphere: undefined, sky: { moon: undefined } })).toBe(false);
    expect(state.current).toBe(original);
    expect(state.update({ clouds: { coverage: 0.6 }, postprocessing: { bloom: { strength: 2 } } })).toBe(true);
    expect(state.current.atmosphere.enabled).toBe(false);
    expect(state.current.clouds.windSpeed).toBe(10); expect(state.current.postprocessing.bloom.radius).toBe(0.5);
    const version = state.version, current = state.current;
    expect(state.update(state.snapshot())).toBe(false); expect(state.version).toBe(version); expect(state.current).toBe(current);
    expect(original.clouds.coverage).toBe(0.4);
  });

  it('retains art parameters and child switches across master and quality changes', () => {
    const state = new GlobeEffectsState({ clouds: { coverage: 0.7 }, shadows: { contact: false } });
    state.update({ enabled: false, quality: 'low' }); state.update({ clouds: { windSpeed: 20 } });
    expect(state.current.enabled).toBe(false); expect(state.current.clouds.coverage).toBe(0.7);
    state.update({ enabled: true, quality: 'high' });
    expect(state.current.clouds.windSpeed).toBe(20); expect(state.current.shadows.contact).toBe(false);
  });

  it('replaces zero to four complete layers and never retains caller-owned entries', () => {
    const state = new GlobeEffectsState();
    const caller = { clouds: { layers: [{ ...layer() }] } }; state.update(caller);
    caller.clouds.layers[0]!.height = 400; caller.clouds.layers.push({ ...layer('added-later') });
    expect(state.current.clouds.layers).toEqual([layer()]);
    state.update({ clouds: { layers: [layer('a'), layer('b'), layer('c'), layer('d')] } });
    expect(state.current.clouds.layers).toHaveLength(4); // Reusing weather channels is allowed.
    state.update({ clouds: { layers: [] } }); expect(state.current.clouds.layers).toEqual([]);
    expect(state.current.clouds.enabled).toBe(true);
    for (const layers of [[{ id: 'partial' }], [layer(), layer()], new Array(1), [undefined],
      [layer('1'), layer('2'), layer('3'), layer('4'), layer('5')], [{ ...layer(), extra: true }]]) rejected(state, { clouds: { layers } });
  });

  it('allows null only for LUT identity and preserves URLs without silent rewriting', () => {
    const state = new GlobeEffectsState({ postprocessing: { colorGrading: { lutUrl: '/3d-effects/my%20look.png' } } });
    expect(state.current.postprocessing.colorGrading.lutUrl).toBe('/3d-effects/my%20look.png');
    state.update({ postprocessing: { colorGrading: { lutUrl: null } } });
    expect(state.current.postprocessing.colorGrading.lutUrl).toBeNull();
    for (const value of [null, { sky: null }, { enabled: null }, { postprocessing: { colorGrading: null } },
      { postprocessing: { colorGrading: { strength: null } } }, { postprocessing: { colorGrading: { lutUrl: '  ' } } }]) rejected(state, value);
  });

  it('normalizes finite wind directions including negative zero and rounding at a full revolution', () => {
    const state = new GlobeEffectsState();
    for (const angle of [-Number.MIN_VALUE, -0, 0, 2 * Math.PI, -2 * Math.PI, -Math.PI / 2, 100 * Math.PI, Number.MAX_VALUE]) {
      state.update({ clouds: { windDirection: angle } }); const value = state.current.clouds.windDirection;
      expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThan(2 * Math.PI); expect(Object.is(value, -0)).toBe(false);
      const revision = state.version; expect(state.update({ clouds: { windDirection: value } })).toBe(false); expect(state.version).toBe(revision);
    }
    state.update({ clouds: { windDirection: -Math.PI / 2 } }); expect(state.current.clouds.windDirection).toBe(Math.PI * 1.5);
    for (const value of [NaN, Infinity, -Infinity]) rejected(state, { clouds: { windDirection: value } });
  });

  it('rejects every bounded numeric field outside its declared range atomically', () => {
    const state = new GlobeEffectsState();
    const fields: [string, number, number][] = [
      ['atmosphere.densityScale', 0, 5], ['clouds.coverage', 0, 1], ['clouds.windSpeed', 0, 200], ['fog.density', 0, 0.01],
      ['postprocessing.bloom.strength', 0, 5], ['postprocessing.bloom.threshold', 0, 20], ['postprocessing.bloom.radius', 0, 2],
      ['postprocessing.lensFlare.strength', 0, 5], ['postprocessing.exposureEV', -10, 10], ['postprocessing.colorGrading.strength', 0, 1],
      ['postprocessing.filter.radius', 0, 32], ['postprocessing.filter.threshold', 0, 20], ['debug.lutSlice', 0, 1],
    ];
    for (const [path, min, max] of fields) for (const value of [min, max, min - 1, max + 1, NaN, Infinity, '1']) {
      let nested: unknown = value; for (const part of path.split('.').reverse()) nested = { [part]: nested };
      if (value === min || value === max) update(state, nested);
      else rejected(state, { enabled: !state.current.enabled, ...(nested as object) }, 'effects.' + path);
    }
    for (const value of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) rejected(state, { debug: { cascadeIndex: value } });
    state.update({ debug: { cascadeIndex: Number.MAX_SAFE_INTEGER } }); // Actual missing cascades are a renderer concern.
    for (const patch of [{ altitude: -1 }, { height: 0 }, { height: Infinity }, { densityScale: NaN }, { densityScale: -1 },
      { coverageScale: 1.1 }, { shapeAmount: 1.1 }, { shapeDetailAmount: -0.1 }, { weatherExponent: 0 },
      { shapeAlteringBias: 0 }, { coverageFilterWidth: 0 }, { densityProfile: { ...layer().densityProfile, expTerm: NaN } }])
      rejected(state, { clouds: { layers: [{ ...layer(), ...patch }] } });
  });

  it('rejects unknown fields, enum values, wrong types and non-data records', () => {
    const state = new GlobeEffectsState();
    for (const value of [undefined, [], new Date(), new Map(), 1, 'effects', { quality: 'ultra' }, { enabled: 'false' },
      { clouds: { layer: [] } }, { reversedZ: true }, { extra: undefined }, { sky: { stars: 1 } },
      { postprocessing: { toneMapping: 'filmic' } }, { postprocessing: { filter: { mode: 'box' } } },
      { debug: { view: 'ao' } }, { debug: { depthMode: 'log' } }, { debug: { shadowSource: 'none' } },
      { debug: { lutTexture: 'unknown' } }, { clouds: { layers: [{ ...layer(), id: ' ' }] } },
      { clouds: { layers: [{ ...layer(), channel: 'x' }] } }, JSON.parse('{"__proto__":{"enabled":false}}'),
      Object.assign(Object.create({ sky: {} }), { enabled: false }), { [Symbol('hidden')]: 1 }]) rejected(state, value);
    let invoked = false;
    rejected(state, { get enabled() { invoked = true; return false; } }); expect(invoked).toBe(false);
    const object = Object.assign(Object.create(null), { enabled: false }); expect(update(state, object)).toBe(true);
  });

  it('validates scalar legacy switches while constructor undefined retains defaults', () => {
    const state = new GlobeEffectsState({ atmosphere: { enabled: undefined } }); expect(state.current.atmosphere.enabled).toBe(true);
    expect(state.setEnvironmentEnabled('sky', false)).toBe(true); expect(state.setEnvironmentEnabled('sky', false)).toBe(false);
    const current = state.current, revision = state.version;
    for (const value of [undefined, null, 0, 'false', {}, []]) expect(() => state.setEnvironmentEnabled('sky', value as boolean)).toThrow(GeoForgeError);
    expect(state.current).toBe(current); expect(state.version).toBe(revision);
  });
});
