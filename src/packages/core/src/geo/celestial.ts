import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { CELESTIAL_DAY_MS, J2000_UNIX_MS, LEAP_TABLE_EXPIRY_MS,
    terrestrialTimeOffsetSeconds, validateCelestialTime, eciToECEFRotation } from './celestial-time.ts';
import { LUNAR_RADIUS_METRES, SOLAR_RADIUS_METRES, sunPositionECI, moonPositionECI,
    moonFixedToECI, rotateCelestialVector } from './celestial-orbits.ts';

/** Persistent, caller-owned celestial frame data; metre positions use Float64. */
export interface GlobeCelestialState {
    /** UTC milliseconds used by every result; fractional milliseconds are retained. */
    simulationTimeMs: number;
    /** TT−UTC seconds; pre-1960 calendar dates use estimated TT−UT1. */
    terrestrialTimeOffsetSeconds: number;
    /** Days in TT since J2000; avoids precision loss from adding a large Julian date. */
    ttDaysSinceJ2000: number;
    /** Time conversion provenance; future offsets are predictions, not known leap seconds. */
    timeStatus: 'historical-ut1' | 'utc-drift' | 'utc-leap-table' | 'predicted-utc';
    /** Application's nominal 1900–2100 range; it is not a uniform accuracy guarantee. */
    ephemerisStatus: 'nominal-range' | 'extrapolated';
    /** Geometric Sun centre in GCRS/J2000, metres. */
    readonly sunPositionECI: Float64Array;
    /** Geometric Moon centre in GCRS/J2000, metres. */
    readonly moonPositionECI: Float64Array;
    /** Geometric Sun centre in the common ECEF axes, metres. */
    readonly sunPositionECEF: Float64Array;
    /** Geometric Moon centre in the common ECEF axes, metres. */
    readonly moonPositionECEF: Float64Array;
    /** Earth-centred Sun unit direction for global directional lighting. */
    readonly sunDirectionECEF: Float64Array;
    /** Observer-to-Sun unit direction for the solar disc and lens effects. */
    readonly sunObserverDirectionECEF: Float64Array;
    /** Observer-to-Moon unit direction, including parallax. */
    readonly moonDirectionECEF: Float64Array;
    /** Moon-to-Sun unit direction for evaluating the lit lunar hemisphere. */
    readonly moonSunDirectionECEF: Float64Array;
    /** J2000 star/ECI → ECEF, column-major 3×3; includes bias and precession. */
    readonly eciToECEF: Float64Array;
    /** Lunar prime-meridian/east/north basis in ECEF, column-major 3×3. */
    readonly moonFixedToECEF: Float64Array;
    /** Observer ECEF used for parallax and angular radius, metres. */
    readonly observerECEF: Float64Array;
    /** Observer-to-Sun distance, metres. */
    sunDistanceMetres: number;
    /** Observer-to-Moon distance, metres. */
    moonDistanceMetres: number;
    /** Angular radius of the Sun as seen by this observer, radians. */
    sunAngularRadius: number;
    /** Angular radius of the Moon as seen by this observer, radians. */
    moonAngularRadius: number;
    /** Visible lunar illuminated fraction in [0, 1], from Sun/Moon/observer geometry. */
    moonIlluminatedFraction: number;
    /** Orbit evaluation count; paused time reuses the ephemeris while parallax updates. */
    ephemerisRevision: number;
}

/**
 * Normalize a direction in-place and return its distance, preserving zero detection.
 * @param out - Three-vector to normalize.
 * @returns Original vector length; zero length remains zero instead of producing NaN.
 * @example normalizeDirection(new Float64Array([1, 0, 0])); // 1
 */
function normalizeDirection(out: Float64Array): number {
    const length = Math.hypot(out[0], out[1], out[2]);
    if (length > 0) { out[0] /= length; out[1] /= length; out[2] /= length; }
    return length;
}

/**
 * Update the common celestial solution without allocating temporary vectors or Dates.
 * @param out - Persistent state returned by createGlobeCelestialState.
 * @param simulationTimeMs - UTC Unix milliseconds from the simulation clock.
 * @param observerECEF - Observer ECEF metres; omit for an Earth-centred observer.
 * @returns out, valid until its next update. Borrowed arrays must not be retained as history.
 * @example updateGlobeCelestialState(state, clock.timeMs, cameraPosition);
 * @stability experimental
 */
export function updateGlobeCelestialState(out: GlobeCelestialState, simulationTimeMs: number, observerECEF?: ArrayLike<number>): GlobeCelestialState {
    validateCelestialTime(simulationTimeMs);
    const ox = observerECEF === undefined ? 0 : observerECEF?.[0], oy = observerECEF === undefined ? 0 : observerECEF?.[1], oz = observerECEF === undefined ? 0 : observerECEF?.[2];
    if ((observerECEF !== undefined && (!observerECEF || observerECEF.length < 3)) || !Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)
        || Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz)) > 1e20) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT,
            'Celestial observer must contain three finite ECEF metre coordinates within ±1e20', {});
    }
    if (simulationTimeMs === out.simulationTimeMs && ((ox === out.sunPositionECEF[0] && oy === out.sunPositionECEF[1] && oz === out.sunPositionECEF[2])
        || (ox === out.moonPositionECEF[0] && oy === out.moonPositionECEF[1] && oz === out.moonPositionECEF[2]))) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Observer coincides with a celestial centre', {});
    }
    if (simulationTimeMs !== out.simulationTimeMs) {
        const offset = terrestrialTimeOffsetSeconds(simulationTimeMs);
        const utDays = (simulationTimeMs - J2000_UNIX_MS) / CELESTIAL_DAY_MS;
        const ttDays = utDays + offset / 86400;
        // Every body and star transform uses the same dynamical instant. The
        // lunar orientation matrix temporarily serves as orbit scratch.
        sunPositionECI(out.sunPositionECI, ttDays);
        moonPositionECI(out.moonPositionECI, ttDays, out.moonFixedToECEF);
        eciToECEFRotation(out.eciToECEF, utDays, ttDays);
        rotateCelestialVector(out.sunPositionECEF, out.eciToECEF, out.sunPositionECI);
        rotateCelestialVector(out.moonPositionECEF, out.eciToECEF, out.moonPositionECI);
        moonFixedToECI(out.moonFixedToECEF, ttDays);
        const r = out.eciToECEF, m = out.moonFixedToECEF;
        for (let column = 0; column < 9; column += 3) {
            const x = m[column], y = m[column + 1], z = m[column + 2];
            m[column] = r[0] * x + r[3] * y + r[6] * z;
            m[column + 1] = r[1] * x + r[4] * y + r[7] * z;
            m[column + 2] = r[2] * x + r[5] * y + r[8] * z;
        }
        out.sunDirectionECEF.set(out.sunPositionECEF); normalizeDirection(out.sunDirectionECEF);
        for (let i = 0; i < 3; i++) out.moonSunDirectionECEF[i] = out.sunPositionECEF[i] - out.moonPositionECEF[i];
        normalizeDirection(out.moonSunDirectionECEF);
        out.simulationTimeMs = simulationTimeMs; out.terrestrialTimeOffsetSeconds = offset; out.ttDaysSinceJ2000 = ttDays;
        out.timeStatus = simulationTimeMs < -315619200000 ? 'historical-ut1'
            : simulationTimeMs < 63072000000 ? 'utc-drift' : simulationTimeMs < LEAP_TABLE_EXPIRY_MS ? 'utc-leap-table' : 'predicted-utc';
        out.ephemerisStatus = Math.abs(ttDays / 365.25) <= 100 ? 'nominal-range' : 'extrapolated';
        out.ephemerisRevision++;
    }
    // Parallax changes with the observer even while the simulation clock is
    // paused. Subtraction stays in Float64 before normalization/GPU conversion.
    out.observerECEF[0] = ox; out.observerECEF[1] = oy; out.observerECEF[2] = oz;
    for (let i = 0; i < 3; i++) {
        out.sunObserverDirectionECEF[i] = out.sunPositionECEF[i] - out.observerECEF[i];
        out.moonDirectionECEF[i] = out.moonPositionECEF[i] - out.observerECEF[i];
    }
    out.sunDistanceMetres = normalizeDirection(out.sunObserverDirectionECEF);
    out.moonDistanceMetres = normalizeDirection(out.moonDirectionECEF);
    // Inside a celestial body's radius, its surface fills a hemisphere. At
    // the exact centre direction/phase are undefined and must be reported.
    if (out.sunDistanceMetres === 0 || out.moonDistanceMetres === 0) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Observer coincides with a celestial centre', {});
    }
    out.sunAngularRadius = Math.asin(Math.min(1, SOLAR_RADIUS_METRES / out.sunDistanceMetres));
    out.moonAngularRadius = Math.asin(Math.min(1, LUNAR_RADIUS_METRES / out.moonDistanceMetres));
    const phaseCosine = -(out.moonSunDirectionECEF[0] * out.moonDirectionECEF[0]
        + out.moonSunDirectionECEF[1] * out.moonDirectionECEF[1] + out.moonSunDirectionECEF[2] * out.moonDirectionECEF[2]);
    out.moonIlluminatedFraction = Math.max(0, Math.min(1, (1 + phaseCosine) / 2));
    return out;
}

/**
 * Allocate one reusable celestial state and initialize it to the requested instant.
 * @param simulationTimeMs - Initial UTC Unix milliseconds; no implicit wall clock.
 * @param observerECEF - Initial observer ECEF metres, default Earth centre.
 * @returns Fully evaluated state; reuse with updateGlobeCelestialState each frame.
 * @example const celestial = createGlobeCelestialState(Date.UTC(2026, 5, 21, 4));
 * @stability experimental
 */
export function createGlobeCelestialState(simulationTimeMs: number, observerECEF?: ArrayLike<number>): GlobeCelestialState {
    const out: GlobeCelestialState = {
        simulationTimeMs: NaN, terrestrialTimeOffsetSeconds: 0, ttDaysSinceJ2000: 0,
        timeStatus: 'utc-leap-table', ephemerisStatus: 'nominal-range',
        sunPositionECI: new Float64Array(3), moonPositionECI: new Float64Array(3),
        sunPositionECEF: new Float64Array(3), moonPositionECEF: new Float64Array(3),
        sunDirectionECEF: new Float64Array(3), sunObserverDirectionECEF: new Float64Array(3),
        moonDirectionECEF: new Float64Array(3), moonSunDirectionECEF: new Float64Array(3),
        eciToECEF: new Float64Array(9), moonFixedToECEF: new Float64Array(9), observerECEF: new Float64Array(3),
        sunDistanceMetres: 0, moonDistanceMetres: 0, sunAngularRadius: 0, moonAngularRadius: 0,
        moonIlluminatedFraction: 0, ephemerisRevision: 0,
    };
    return updateGlobeCelestialState(out, simulationTimeMs, observerECEF);
}
