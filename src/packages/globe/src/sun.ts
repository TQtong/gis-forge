import { createGlobeCelestialState } from '../../core/src/geo/index.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** Compatibility result at longitude/latitude zero, in local east/north/up axes. */
export interface SunPosition {
    /** Clockwise azimuth from north, radians in [0, 2π). */
    readonly azimuth: number;
    /** Geometric elevation above the horizon, radians in [-π/2, π/2]. */
    readonly altitude: number;
    /** Earth-centred direction expressed in the reference ENU basis. */
    readonly direction: [number, number, number];
}

/**
 * Read a native Date's internal value, ignoring overridden methods.
 * @param date - Native Date, including a Date from another realm.
 * @returns UTC Unix milliseconds; invalid dates are rejected by the L0 solver.
 * @example readCelestialDate(new Date(0)); // 0
 * @stability internal
 */
export function readCelestialDate(date: Date): number {
    try { return Date.prototype.getTime.call(date); }
    catch (cause) { throw new GeoForgeError(GeoForgeErrorCode.INVALID_SIMULATION_TIME, 'Expected a native Date for celestial time', {}, cause instanceof Error ? cause : undefined); }
}

/**
 * Compute the geocentric Sun direction using the shared L0 orbit and Earth rotation.
 * @param date - UTC native Date; invalid input raises CONFIG_INVALID_SIMULATION_TIME.
 * @returns Allocated ECEF unit tuple, preserving the established public signature.
 * @example computeSunDirectionECEF(new Date('2026-06-21T04:00:00Z'));
 * @stability stable
 */
export function computeSunDirectionECEF(date: Date): [number, number, number] {
    const direction = createGlobeCelestialState(readCelestialDate(date)).sunDirectionECEF;
    return [direction[0], direction[1], direction[2]];
}

/**
 * Return the shared geometric Sun solution in the reference equatorial ENU frame.
 * @param date - UTC native Date, sharing the exact model used by Globe3D lighting.
 * @returns Azimuth, altitude and direction at longitude zero and latitude zero.
 * @example computeSunPosition(new Date('2026-06-21T12:00:00Z'));
 * @stability stable
 */
export function computeSunPosition(date: Date): SunPosition {
    const ecef = computeSunDirectionECEF(date);
    // At lon=lat=0, east=ECEF Y, north=ECEF Z and up=ECEF X.
    const direction: [number, number, number] = [ecef[1], ecef[2], ecef[0]];
    const azimuth = (Math.atan2(direction[0], direction[1]) + 2 * Math.PI) % (2 * Math.PI);
    return { azimuth, altitude: Math.asin(Math.max(-1, Math.min(1, direction[2]))), direction };
}
