/** IAU/ERFA formulas and UTC data provenance: doc/3d-effects/validation/celestial-sources.md.
 * ERFA attribution and redistribution terms: public/3d-effects/licenses/ERFA.txt. */
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';
import { UTC_OFFSETS } from './celestial-leap-seconds.ts';

/** Uniform day in milliseconds; JavaScript Date cannot encode 23:59:60. */
export const CELESTIAL_DAY_MS = 86400000;
/** J2000 TT origin expressed as a uniform Unix calendar timestamp. */
export const J2000_UNIX_MS = 946728000000;
/** IERS Leap_Second.dat expiration, captured with the coefficient provenance. */
export const LEAP_TABLE_EXPIRY_MS = 1814140800000;
/** Radians per degree, used only for astronomical angular arguments. */
export const CELESTIAL_DEG = Math.PI / 180;
/** Radians per arcsecond. */
const ARCSEC = CELESTIAL_DEG / 3600;

/**
 * Validate astronomical output storage and finite epoch before writing.
 * @param out - Caller-owned Float64 output.
 * @param length - Required number of elements.
 * @param days - Days since J2000, bounded beyond the entire Date range.
 * @returns Nothing when the output and epoch can be evaluated safely.
 * @example validateCelestialOutput(new Float64Array(3), 3, 0);
 * @stability internal
 */
export function validateCelestialOutput(out: Float64Array, length: number, days: number): void {
    if (!(out instanceof Float64Array) || out.length < length || !Number.isFinite(days) || Math.abs(days) > 2e8) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT,
            'Expected sufficient Float64 output storage and finite epoch within ±200 million days of J2000', { length, days });
    }
}

/**
 * Reject invalid calendar inputs before any caller-owned output changes.
 * @param timeMs - Uniform Unix UTC milliseconds within ECMAScript TimeClip.
 * @returns Nothing when valid.
 * @example validateCelestialTime(0);
 * @stability internal
 */
export function validateCelestialTime(timeMs: number): void {
    if (!Number.isFinite(timeMs) || Math.abs(timeMs) > 8.64e15) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_SIMULATION_TIME,
            'Celestial time must be finite UTC milliseconds within the Date range', { timeMs });
    }
}

/**
 * Estimate pre-UTC TT−UT1 using the Espenak/Meeus historical polynomials.
 * @param year - Decimal proleptic Gregorian year; extrapolated outside the historical domain.
 * @returns Seconds. Modern dates use the measured UTC table instead.
 * @example historicalDeltaT(1900); // -2.79 seconds
 */
function historicalDeltaT(year: number): number {
    // Before UTC existed, interpret the uniform calendar as UT1. These are time
    // estimates, not leap-second values; never apply them to present-day UTC.
    if (year < -500) return -20 + 32 * ((year - 1820) / 100) ** 2;
    if (year < 500) { const u = year / 100; return 10583.6 + u * (-1014.41 + u * (33.78311 + u * (-5.952053 + u * (-0.1798452 + u * (0.022174192 + u * 0.0090316521))))); }
    if (year < 1600) { const u = (year - 1000) / 100; return 1574.2 + u * (-556.01 + u * (71.23472 + u * (0.319781 + u * (-0.8503463 + u * (-0.005050998 + u * 0.0083572073))))); }
    if (year < 1700) { const t = year - 1600; return 120 + t * (-0.9808 + t * (-0.01532 + t / 7129)); }
    if (year < 1800) { const t = year - 1700; return 8.83 + t * (0.1603 + t * (-0.0059285 + t * (0.00013336 - t / 1174000))); }
    if (year < 1860) { const t = year - 1800; return 13.72 + t * (-0.332447 + t * (0.0068612 + t * (0.0041116 + t * (-0.00037436 + t * (0.0000121272 + t * (-0.0000001699 + t * 0.000000000875)))))); }
    if (year < 1900) { const t = year - 1860; return 7.62 + t * (0.5737 + t * (-0.251754 + t * (0.01680668 + t * (-0.0004473624 + t / 233174)))); }
    if (year < 1920) { const t = year - 1900; return -2.79 + t * (1.494119 + t * (-0.0598939 + t * (0.0061966 - t * 0.000197))); }
    if (year < 1941) { const t = year - 1920; return 21.20 + t * (0.84493 + t * (-0.076100 + t * 0.0020936)); }
    const t = year - 1950;
    return 29.07 + t * (0.407 + t * (-1 / 233 + t / 2547));
}

/**
 * Convert UTC to TT without allocating a Date or losing fractional milliseconds.
 * @param utcMs - Unix UTC milliseconds; pre-1960 dates are interpreted as UT1.
 * @returns TT−UTC seconds (TT−UT1 before UTC), with the last known offset held in future dates.
 * @example terrestrialTimeOffsetSeconds(Date.UTC(2026, 0, 1)); // 69.184
 * @stability experimental
 */
export function terrestrialTimeOffsetSeconds(utcMs: number): number {
    validateCelestialTime(utcMs);
    for (let i = UTC_OFFSETS.length - 4; i >= 0; i -= 4) {
        if (utcMs >= UTC_OFFSETS[i]) {
            const mjd = utcMs / CELESTIAL_DAY_MS + 40587;
            return 32.184 + UTC_OFFSETS[i + 1] + (mjd - UTC_OFFSETS[i + 2]) * UTC_OFFSETS[i + 3];
        }
    }
    // A continuous decimal year suffices for the historical uncertainty; it
    // avoids allocating a calendar object on the frame path.
    return historicalDeltaT(2000 + (utcMs - J2000_UNIX_MS) / (CELESTIAL_DAY_MS * 365.2425));
}

/**
 * IAU 2006 mean obliquity of the ecliptic.
 * @param t - TT Julian centuries from J2000.
 * @returns Obliquity in radians.
 * @example meanObliquity06(0); // about 0.40909 radians
 * @stability internal
 */
export function meanObliquity06(t: number): number {
    return (84381.406 + t * (-46.836769 + t * (-0.0001831 + t * (0.00200340 + t * (-0.000000576 - t * 0.0000000434))))) * ARCSEC;
}

/**
 * IAU 2000 Earth rotation plus IAU 2006 precession in right ascension.
 * @param ut1Days - UT1 days since J2000 (production uses UTC as a UT1 estimate).
 * @param ttDays - TT days since J2000, keeping the two time scales separate.
 * @returns Greenwich mean sidereal angle in [0, 2π).
 * @example greenwichMeanSidereal06(0, 64.184 / 86400);
 * @stability experimental
 */
export function greenwichMeanSidereal06(ut1Days: number, ttDays: number): number {
    if (!Number.isFinite(ut1Days) || !Number.isFinite(ttDays) || Math.max(Math.abs(ut1Days), Math.abs(ttDays)) > 2e8) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Invalid UT1 or TT epoch', { ut1Days, ttDays });
    }
    const t = ttDays / 36525;
    // Remove whole rotations before multiplying, retaining submillisecond phase
    // at modern epochs. J2000 starts at noon and has an integer Julian date.
    const era = 2 * Math.PI * (ut1Days % 1 + 0.7790572732640 + 0.00273781191135448 * ut1Days);
    const angle = era + (0.014506 + t * (4612.156534 + t * (1.3915817 + t * (-0.00000044 + t * (-0.000029956 - t * 0.0000000368))))) * ARCSEC;
    return ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

/**
 * Write mean-ecliptic-of-date → GCRS/J2000 using Fukushima-Williams angles.
 * @param out - Persistent column-major Float64 matrix, length nine.
 * @param ttDays - TT days since J2000.
 * @returns out, including frame bias and precession.
 * @example eclipticDateToECI(new Float64Array(9), 0);
 * @stability internal
 */
export function eclipticDateToECI(out: Float64Array, ttDays: number): Float64Array {
    validateCelestialOutput(out, 9, ttDays);
    const t = ttDays / 36525;
    const gamma = (-0.052928 + t * (10.556378 + t * (0.4932044 + t * (-0.00031238 + t * (-0.000002788 + t * 0.0000000260))))) * ARCSEC;
    const phi = (84381.412819 + t * (-46.811016 + t * (0.0511268 + t * (0.00053289 + t * (-0.000000440 - t * 0.0000000176))))) * ARCSEC;
    const psi = (-0.041775 + t * (5038.481484 + t * (1.5584175 + t * (-0.00018522 + t * (-0.000026452 - t * 0.0000000148))))) * ARCSEC;
    const cg = Math.cos(gamma), sg = Math.sin(gamma), cp = Math.cos(phi), sp = Math.sin(phi), cs = Math.cos(psi), ss = Math.sin(psi);
    // Active column-vector composition Rz(gamma) Rx(phi) Rz(-psi).
    out[0] = cg * cs + sg * cp * ss; out[1] = sg * cs - cg * cp * ss; out[2] = -sp * ss;
    out[3] = cg * ss - sg * cp * cs; out[4] = sg * ss + cg * cp * cs; out[5] = sp * cs;
    out[6] = sg * sp; out[7] = -cg * sp; out[8] = cp;
    return out;
}

/**
 * Write GCRS/J2000 → Earth-fixed rotation for stars and both orbit solutions.
 * @param out - Column-major Float64 matrix, length nine.
 * @param ut1Days - Earth rotation time in days since J2000.
 * @param ttDays - Dynamical time in days since J2000.
 * @returns out. Includes IAU 2006 bias/precession; omits nutation and polar motion.
 * @example eciToECEFRotation(new Float64Array(9), 0, 64.184 / 86400);
 * @stability experimental
 */
export function eciToECEFRotation(out: Float64Array, ut1Days: number, ttDays: number): Float64Array {
    // Validate the independent rotation clock before changing the output matrix.
    const angle = greenwichMeanSidereal06(ut1Days, ttDays);
    eclipticDateToECI(out, ttDays);
    const eps = meanObliquity06(ttDays / 36525), ce = Math.cos(eps), se = Math.sin(eps);
    const c = Math.cos(angle), s = Math.sin(angle);
    // Transpose the orthonormal ecliptic transform, then Rx(epsilon), then
    // Rz(-GMST). Cache all elements so the operation is safe in-place.
    const a = out[0], b = out[1], d = out[2], e = out[3], f = out[4], g = out[5], h = out[6], i = out[7], j = out[8];
    out[0] = c * a + s * (ce * e - se * h); out[1] = -s * a + c * (ce * e - se * h); out[2] = se * e + ce * h;
    out[3] = c * b + s * (ce * f - se * i); out[4] = -s * b + c * (ce * f - se * i); out[5] = se * f + ce * i;
    out[6] = c * d + s * (ce * g - se * j); out[7] = -s * d + c * (ce * g - se * j); out[8] = se * g + ce * j;
    return out;
}
