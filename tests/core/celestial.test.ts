import { describe, expect, it } from 'vitest';
import { createGlobeCelestialState, updateGlobeCelestialState, sunPositionECI, moonPositionECI,
    moonFixedToECI, ASTRONOMICAL_UNIT_METRES, terrestrialTimeOffsetSeconds,
    greenwichMeanSidereal06, eciToECEFRotation } from '../../src/packages/core/src/geo/index.ts';
import { computeSunDirectionECEF, computeSunPosition } from '../../src/packages/globe/src/sun.ts';
import { computeSunPositionECEF } from '../../src/packages/globe/src/GlobeRenderer.ts';
import horizons from '../fixtures/celestial-horizons.json';
import lunarOrientation from '../fixtures/celestial-lunar-orientation.json';
import { writeFileSync } from 'node:fs';

const origin = Date.UTC(2026, 5, 21, 4);
/** Compare vectors in their common coordinate frame without loss near zero angular separation. */
function separation(a: ArrayLike<number>, b: ArrayLike<number>): number {
    const al = Math.hypot(a[0], a[1], a[2]), bl = Math.hypot(b[0], b[1], b[2]);
    return 2 * Math.asin(Math.min(1, Math.hypot(a[0] / al - b[0] / bl, a[1] / al - b[1] / bl, a[2] / al - b[2] / bl) / 2));
}
/** Check every column's norm/orthogonality and right-handed determinant. */
function orthonormal(matrix: Float64Array): void {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
        let dot = 0; for (let row = 0; row < 3; row++) dot += matrix[a * 3 + row] * matrix[b * 3 + row];
        expect(dot).toBeCloseTo(a === b ? 1 : 0, 13);
    }
    const m = matrix;
    expect(m[0] * (m[4] * m[8] - m[5] * m[7]) - m[3] * (m[1] * m[8] - m[2] * m[7]) + m[6] * (m[1] * m[5] - m[2] * m[4])).toBeCloseTo(1, 13);
}

describe('shared celestial solution', () => {
    it('matches independently retrieved NASA Horizons geometric Sun and Moon samples', () => {
        const samples = horizons.samples.map(sample => {
            const state = createGlobeCelestialState(sample.timeMs);
            const sunAngleArcsec = separation(state.sunPositionECI, sample.sunECIMetres) * 180 / Math.PI * 3600;
            const moonAngleArcsec = separation(state.moonPositionECI, sample.moonECIMetres) * 180 / Math.PI * 3600;
            const sunDistanceErrorMetres = Math.abs(Math.hypot(...state.sunPositionECI) - Math.hypot(...sample.sunECIMetres));
            const moonDistanceErrorMetres = Math.abs(Math.hypot(...state.moonPositionECI) - Math.hypot(...sample.moonECIMetres));
            return { utc: sample.utc, sunAngleArcsec, moonAngleArcsec, sunDistanceErrorMetres, moonDistanceErrorMetres,
                timeStatus: state.timeStatus, ephemerisStatus: state.ephemerisStatus };
        });
        if (process.env.CELESTIAL_REPORT_PATH) writeFileSync(process.env.CELESTIAL_REPORT_PATH, JSON.stringify({ samples }, null, 2));
        for (const sample of samples) {
            expect(sample.sunAngleArcsec, sample.utc).toBeLessThan(1);
            expect(sample.moonAngleArcsec, sample.utc).toBeLessThan(30);
            expect(sample.sunDistanceErrorMetres, sample.utc).toBeLessThan(20000);
            expect(sample.moonDistanceErrorMetres, sample.utc).toBeLessThan(50000);
        }
    });
    it('matches the independent ERFA EPV00 geocentric Sun vector', () => {
        const out = new Float64Array(3), days = (2400000.5 - 2451545) + 53411.52501161;
        expect(sunPositionECI(out, days)).toBe(out);
        const expected = [0.7757238809297706813, -0.5598052241363340596, -0.2426998466481686993];
        expected.forEach((value, i) => expect(Math.abs(out[i] / ASTRONOMICAL_UNIT_METRES - value)).toBeLessThan(1e-14));
    });
    it('matches all three ERFA Moon98 reference components with the full lunar series', () => {
        const out = new Float64Array(3), scratch = new Float64Array(9);
        expect(moonPositionECI(out, (2400000.5 - 2451545) + 43999.9, scratch)).toBe(out);
        const expected = [-0.2601295959971044180e-2, 0.6139750944302742189e-3, 0.2640794528229828909e-3];
        expected.forEach((value, i) => expect(Math.abs(out[i] / ASTRONOMICAL_UNIT_METRES - value)).toBeLessThan(1e-11));
    });
    it('matches GMST06 and bias/precession against independent ERFA test vectors', () => {
        const gmstDays = (2400000.5 - 2451545) + 53736;
        expect(Math.abs(greenwichMeanSidereal06(gmstDays, gmstDays) - 1.754174971870091203)).toBeLessThan(1e-12);
        const days = (2400000.5 - 2451545) + 50123.9999, matrix = eciToECEFRotation(new Float64Array(9), days, days);
        const angle = greenwichMeanSidereal06(days, days), c = Math.cos(angle), s = Math.sin(angle);
        const expected = [0.9999995505176007047, -0.8695404723772031414e-3, -0.3779734957034089490e-3,
            0.8695404617348208406e-3, 0.9999996219496027161, -0.1924880847894457113e-6,
            0.3779735201865589104e-3, -0.1361752497080270143e-6, 0.9999999285679971958];
        for (let i = 0; i < 9; i += 3) {
            expect(c * matrix[i] - s * matrix[i + 1]).toBeCloseTo(expected[i], 13);
            expect(s * matrix[i] + c * matrix[i + 1]).toBeCloseTo(expected[i + 1], 13);
            expect(matrix[i + 2]).toBeCloseTo(expected[i + 2], 13);
        }
        orthonormal(matrix);
    });
    it('uses historical UTC drift, measured leap offsets and explicit future predictions', () => {
        expect(terrestrialTimeOffsetSeconds(Date.UTC(1961, 0, 1))).toBeCloseTo(33.606818, 9);
        expect(terrestrialTimeOffsetSeconds(Date.UTC(1970, 0, 1))).toBeCloseTo(40.184082, 9);
        expect(terrestrialTimeOffsetSeconds(Date.UTC(1972, 0, 1))).toBe(42.184);
        expect(terrestrialTimeOffsetSeconds(Date.UTC(2000, 0, 1))).toBe(64.184);
        expect(terrestrialTimeOffsetSeconds(Date.UTC(2016, 11, 31, 23, 59, 59))).toBe(68.184);
        expect(terrestrialTimeOffsetSeconds(Date.UTC(2017, 0, 1))).toBe(69.184);
        expect(createGlobeCelestialState(Date.UTC(1950, 0, 1)).timeStatus).toBe('historical-ut1');
        expect(createGlobeCelestialState(0).timeStatus).toBe('utc-drift');
        expect(createGlobeCelestialState(origin).timeStatus).toBe('utc-leap-table');
        expect(createGlobeCelestialState(Date.UTC(2040, 0, 1)).timeStatus).toBe('predicted-utc');
    });
    it('keeps frame objects stable, skips paused orbit work and updates observer parallax', () => {
        const state = createGlobeCelestialState(origin), direction = state.moonDirectionECEF.slice();
        const arrays = Object.values(state).filter(value => value instanceof Float64Array);
        expect(updateGlobeCelestialState(state, origin, [6378137, 0, 0])).toBe(state);
        expect(state.ephemerisRevision).toBe(1);
        expect(separation(direction, state.moonDirectionECEF)).toBeGreaterThan(0.001);
        expect(state.observerECEF[0]).toBe(6378137);
        updateGlobeCelestialState(state, origin + 0.25, [6378137, 0, 0]);
        expect(state.simulationTimeMs).toBe(origin + 0.25);
        expect(state.ephemerisRevision).toBe(2);
        Object.values(state).filter(value => value instanceof Float64Array).forEach((value, i) => expect(value).toBe(arrays[i]));
    });
    it('derives lunar phase and changing angular radii from physical geometry', () => {
        const newMoon = createGlobeCelestialState(Date.parse('2026-09-11T03:27:00Z'));
        const quarter = createGlobeCelestialState(Date.parse('2026-09-18T20:44:00Z'));
        const fullMoon = createGlobeCelestialState(Date.parse('2026-09-26T16:49:00Z'));
        expect(newMoon.moonIlluminatedFraction).toBeLessThan(0.005);
        expect(quarter.moonIlluminatedFraction).toBeGreaterThan(0.45);
        expect(quarter.moonIlluminatedFraction).toBeLessThan(0.55);
        expect(fullMoon.moonIlluminatedFraction).toBeGreaterThan(0.995);
        expect(newMoon.moonAngularRadius).not.toBe(fullMoon.moonAngularRadius);
        const perihelion = createGlobeCelestialState(Date.UTC(2026, 0, 3));
        const aphelion = createGlobeCelestialState(Date.UTC(2026, 6, 6));
        expect(perihelion.sunDistanceMetres).toBeLessThan(aphelion.sunDistanceMetres);
        expect(perihelion.sunAngularRadius).toBeGreaterThan(aphelion.sunAngularRadius);
    });
    it('keeps star and lunar frames right-handed through poles, J2000, and date boundaries', () => {
        for (const date of [0, origin, Date.UTC(1900, 0, 1), Date.UTC(2100, 0, 1), 946728000000]) {
            const state = createGlobeCelestialState(date, [0, 0, 6356752.314245179]);
            orthonormal(state.eciToECEF); orthonormal(state.moonFixedToECEF);
            expect(Math.hypot(...state.sunDirectionECEF)).toBeCloseTo(1, 14);
            expect(Math.hypot(...state.moonDirectionECEF)).toBeCloseTo(1, 14);
        }
        orthonormal(moonFixedToECI(new Float64Array(9), 0));
        const a = createGlobeCelestialState(Date.parse('2026-09-15T23:59:59Z'));
        const b = createGlobeCelestialState(Date.parse('2026-09-16T00:00:00Z'));
        expect(separation(a.sunDirectionECEF, b.sunDirectionECEF)).toBeLessThan(0.0001);
        expect(separation(a.moonDirectionECEF, b.moonDirectionECEF)).toBeLessThan(0.0001);
    });
    it('matches independently evaluated lunar poles and prime-meridian spin', () => {
        for (const sample of lunarOrientation.samples) {
            const matrix = moonFixedToECI(new Float64Array(9), sample.ttDays);
            sample.north.forEach((value, index) => expect(matrix[index + 6]).toBeCloseTo(value, 12));
            const ra = sample.raHours * Math.PI / 12;
            // Project the returned prime meridian onto the reference ascending
            // node and its north-pole cross product to recover the physical W.
            const nodeX = -Math.sin(ra), nodeY = Math.cos(ra);
            const cosine = matrix[0] * nodeX + matrix[1] * nodeY;
            const sine = matrix[0] * (-matrix[8] * nodeY) + matrix[1] * (matrix[8] * nodeX)
                + matrix[2] * (matrix[6] * nodeY - matrix[7] * nodeX);
            const spin = sample.spinDegrees * Math.PI / 180;
            expect(cosine).toBeCloseTo(Math.cos(spin), 10);
            expect(sine).toBeCloseTo(Math.sin(spin), 10);
            orthonormal(matrix);
        }
    });
    it('rejects invalid updates before mutating valid state and reports extrapolated Date boundaries', () => {
        const state = createGlobeCelestialState(origin), before = structuredClone(state);
        for (const value of [NaN, Infinity, -Infinity, 8.64e15 + 1]) expect(() => updateGlobeCelestialState(state, value)).toThrow();
        for (const observer of [[NaN, 0, 0], [0, Infinity, 0], [], [1e21, 0, 0]]) expect(() => updateGlobeCelestialState(state, origin + 1, observer)).toThrow();
        expect(state).toEqual(before);
        for (const time of [-8.64e15, 8.64e15]) {
            const extreme = createGlobeCelestialState(time);
            expect(extreme.ephemerisStatus).toBe('extrapolated');
            expect(Number.isFinite(extreme.sunAngularRadius)).toBe(true);
            expect(Number.isFinite(extreme.moonAngularRadius)).toBe(true);
            expect(Number.isFinite(extreme.moonIlluminatedFraction)).toBe(true);
        }
    });
    it('unifies all existing solar entry points with the production lighting direction', () => {
        const date = new Date(origin), state = createGlobeCelestialState(origin);
        expect(computeSunDirectionECEF(date)).toEqual([...state.sunDirectionECEF]);
        const position = new Float32Array(3); expect(computeSunPositionECEF(date, position)).toBe(position);
        expect(position).toEqual(new Float32Array(state.sunPositionECEF));
        expect(computeSunPosition(date).direction).toEqual([state.sunDirectionECEF[1], state.sunDirectionECEF[2], state.sunDirectionECEF[0]]);
        for (const invalid of [new Date(NaN), {} as Date, null as unknown as Date]) expect(() => computeSunDirectionECEF(invalid)).toThrow();
        date.getTime = () => 0; expect(computeSunDirectionECEF(date)).toEqual([...state.sunDirectionECEF]);
        expect(() => computeSunPositionECEF(date, new Float32Array(2))).toThrow();
    });
    it('rejects invalid math storage, epoch and aliasing without overwriting outputs', () => {
        const out = new Float64Array(9).fill(123), before = out.slice();
        for (const days of [NaN, Infinity, -Infinity, 2e8 + 1]) {
            expect(() => sunPositionECI(out, days)).toThrow();
            expect(() => moonPositionECI(out, days, new Float64Array(9))).toThrow();
            expect(() => moonFixedToECI(out, days)).toThrow();
            expect(() => eciToECEFRotation(out, days, 0)).toThrow();
            expect(() => eciToECEFRotation(out, 0, days)).toThrow();
        }
        expect(() => sunPositionECI(new Float64Array(2), 0)).toThrow();
        expect(() => moonPositionECI(out, 0, out)).toThrow();
        expect(() => moonFixedToECI(new Float64Array(8), 0)).toThrow();
        expect(out).toEqual(before);
        const state = createGlobeCelestialState(origin), snapshot = structuredClone(state);
        expect(() => updateGlobeCelestialState(state, origin, state.moonPositionECEF)).toThrow();
        expect(() => updateGlobeCelestialState(state, origin, [undefined!, 0, 0])).toThrow();
        expect(() => updateGlobeCelestialState(state, origin, null!)).toThrow();
        expect(state).toEqual(snapshot);
    });
});
