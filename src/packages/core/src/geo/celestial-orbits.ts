/** Own TypeScript evaluation of published ERFA/NASA coefficient data.
 * ERFA attribution and redistribution terms: public/3d-effects/licenses/ERFA.txt. */
import { E0X, E0Y, E0Z, E1X, E1Y, E1Z, E2X, E2Y, E2Z, MOON_LR, MOON_B,
    BODY3_NUT_PREC_ANGLES, BODY301_NUT_PREC_RA, BODY301_NUT_PREC_DEC, BODY301_NUT_PREC_PM } from './celestial-coefficients.ts';
import { CELESTIAL_DEG, eclipticDateToECI, validateCelestialOutput } from './celestial-time.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../infra/errors.ts';

/** IAU 2012 astronomical unit, exact metres. */
export const ASTRONOMICAL_UNIT_METRES = 149597870700;
/** IAU 2015 nominal solar radius, metres. */
export const SOLAR_RADIUS_METRES = 695700000;
/** NASA PCK00011 mean lunar radius, metres. */
export const LUNAR_RADIUS_METRES = 1737400;

/**
 * Sum one Cartesian EPV00 harmonic series without selecting or dropping terms.
 * @param terms - Packed amplitude/phase/frequency triples.
 * @param years - Julian years since J2000 in TT (TDB approximation).
 * @returns Coordinate contribution in AU, before the power-of-time multiplier.
 * @example harmonicSum(E0X, 0);
 */
function harmonicSum(terms: readonly number[], years: number): number {
    let sum = 0;
    for (let i = 0; i < terms.length; i += 3) sum += terms[i] * Math.cos(terms[i + 1] + terms[i + 2] * years);
    return sum;
}

/**
 * Geometric Earth-centred Sun position from all EPV00 heliocentric terms.
 * @param out - Float64 position output, length three, metres in GCRS/J2000 axes.
 * @param ttDays - TT days since J2000, used as TDB (periodic difference ≤ about 2 ms).
 * @returns out. Geometric position; no observer aberration or refraction.
 * @example sunPositionECI(new Float64Array(3), 0);
 * @stability experimental
 */
export function sunPositionECI(out: Float64Array, ttDays: number): Float64Array {
    validateCelestialOutput(out, 3, ttDays);
    const y = ttDays / 365.25;
    const x = harmonicSum(E0X, y) + y * (harmonicSum(E1X, y) + y * harmonicSum(E2X, y));
    const b = harmonicSum(E0Y, y) + y * (harmonicSum(E1Y, y) + y * harmonicSum(E2Y, y));
    const z = harmonicSum(E0Z, y) + y * (harmonicSum(E1Z, y) + y * harmonicSum(E2Z, y));
    // EPV00 empirical orientation to DE405/ICRS; reverse the heliocentric Earth
    // vector to obtain the geocentric Sun at the same dynamical instant.
    out[0] = -(x + 0.000000211284 * b - 0.000000091603 * z) * ASTRONOMICAL_UNIT_METRES;
    out[1] = -(-0.000000230286 * x + 0.917482137087 * b - 0.397776982902 * z) * ASTRONOMICAL_UNIT_METRES;
    out[2] = -(0.397776982902 * b + 0.917482137087 * z) * ASTRONOMICAL_UNIT_METRES;
    return out;
}

/**
 * Transform a vector by a column-major 3×3 matrix, allowing input/output aliasing.
 * @param out - Persistent Float64 output vector.
 * @param matrix - Column-major rotation matrix.
 * @param vector - Input three-vector in the source frame.
 * @returns out in the destination frame.
 * @example rotateCelestialVector(out, eciToECEF, sunECI);
 * @stability internal
 */
export function rotateCelestialVector(out: Float64Array, matrix: Float64Array, vector: ArrayLike<number>): Float64Array {
    const x = vector[0], y = vector[1], z = vector[2];
    out[0] = matrix[0] * x + matrix[3] * y + matrix[6] * z;
    out[1] = matrix[1] * x + matrix[4] * y + matrix[7] * z;
    out[2] = matrix[2] * x + matrix[5] * y + matrix[8] * z;
    return out;
}

/**
 * Full Meeus/Moon98 position series: 60 longitude/distance plus 60 latitude terms.
 * @param out - Float64 position output, length three, GCRS/J2000 metres.
 * @param ttDays - TT days since J2000; the same TT used by the Sun and precession.
 * @param matrixScratch - Caller-owned Float64 length-nine scratch; not shared globally.
 * @returns out. Geometric geocentric position, without atmospheric refraction.
 * @example moonPositionECI(new Float64Array(3), 0, new Float64Array(9));
 * @stability experimental
 */
export function moonPositionECI(out: Float64Array, ttDays: number, matrixScratch: Float64Array): Float64Array {
    validateCelestialOutput(out, 3, ttDays); validateCelestialOutput(matrixScratch, 9, ttDays);
    if (out.buffer === matrixScratch.buffer && Math.max(out.byteOffset, matrixScratch.byteOffset)
        < Math.min(out.byteOffset + 24, matrixScratch.byteOffset + 72)) {
        throw new GeoForgeError(GeoForgeErrorCode.INVALID_CELESTIAL_INPUT, 'Moon position and matrix scratch must not overlap', {});
    }
    const t = ttDays / 36525;
    // Fundamental arguments in degrees are reduced before the trigonometric
    // series; all 120 terms retain the model's eccentricity weighting.
    const l = ((218.31665436 + t * (481267.88123421 + t * (-0.0015786 + t * (1 / 538841 - t / 65194000)))) % 360) * CELESTIAL_DEG;
    const d = ((297.8501921 + t * (445267.1114034 + t * (-0.0018819 + t * (1 / 545868 + t / 113065000)))) % 360) * CELESTIAL_DEG;
    const m = ((357.5291092 + t * (35999.0502909 + t * (-0.0001536 + t / 24490000))) % 360) * CELESTIAL_DEG;
    const mp = ((134.9633964 + t * (477198.8675055 + t * (0.0087414 + t * (1 / 69699 - t / 14712000)))) % 360) * CELESTIAL_DEG;
    const f = ((93.2720950 + t * (483202.0175233 + t * (-0.0036539 + t * (1 / 3526000 + t / 863310000)))) % 360) * CELESTIAL_DEG;
    const a1 = (119.75 + 131.849 * t) * CELESTIAL_DEG, a2 = (53.09 + 479264.290 * t) * CELESTIAL_DEG, a3 = (313.45 + 481266.484 * t) * CELESTIAL_DEG;
    const e = 1 - 0.002516 * t - 0.0000074 * t * t;
    let longitude = 0.003958 * Math.sin(a1) + 0.001962 * Math.sin(l - f) + 0.000318 * Math.sin(a2);
    let distance = 385000560;
    let latitude = -0.002235 * Math.sin(l) + 0.000382 * Math.sin(a3) + 0.000175 * Math.sin(a1 - f)
        + 0.000175 * Math.sin(a1 + f) + 0.000127 * Math.sin(l - mp) - 0.000115 * Math.sin(l + mp);
    // Iterate backwards like the published numerical series to sum small terms
    // before dominant terms; no per-frame arrays or astronomical library calls.
    for (let i = MOON_LR.length - 6; i >= 0; i -= 6) {
        const power = Math.abs(MOON_LR[i + 1]), weight = power === 1 ? e : power === 2 ? e * e : 1;
        const angle = MOON_LR[i] * d + MOON_LR[i + 1] * m + MOON_LR[i + 2] * mp + MOON_LR[i + 3] * f;
        longitude += MOON_LR[i + 4] * weight * Math.sin(angle);
        distance += MOON_LR[i + 5] * weight * Math.cos(angle);
    }
    for (let i = MOON_B.length - 5; i >= 0; i -= 5) {
        const power = Math.abs(MOON_B[i + 1]), weight = power === 1 ? e : power === 2 ? e * e : 1;
        const angle = MOON_B[i] * d + MOON_B[i + 1] * m + MOON_B[i + 2] * mp + MOON_B[i + 3] * f;
        latitude += MOON_B[i + 4] * weight * Math.sin(angle);
    }
    longitude = l + longitude * CELESTIAL_DEG; latitude *= CELESTIAL_DEG;
    const horizontal = distance * Math.cos(latitude);
    out[0] = horizontal * Math.cos(longitude); out[1] = horizontal * Math.sin(longitude); out[2] = distance * Math.sin(latitude);
    eclipticDateToECI(matrixScratch, ttDays);
    return rotateCelestialVector(out, matrixScratch, out);
}

/**
 * Lunar body-fixed → GCRS rotation from the complete 13-term IAU lunar model.
 * @param out - Column-major Float64 3×3 output; columns are prime meridian/east/north.
 * @param ttDays - TT days from J2000 (TDB approximation for PCK orientation).
 * @returns out. Texture longitude zero follows the physical prime meridian.
 * @example moonFixedToECI(new Float64Array(9), 0);
 * @stability experimental
 */
export function moonFixedToECI(out: Float64Array, ttDays: number): Float64Array {
    validateCelestialOutput(out, 9, ttDays);
    const t = ttDays / 36525;
    let ra = 269.9949 + 0.0031 * t, dec = 66.5392 + 0.0130 * t;
    let spin = 38.3213 + 13.17635815 * ttDays - 1.4e-12 * ttDays * ttDays;
    for (let i = 0; i < 13; i++) {
        const angle = (BODY3_NUT_PREC_ANGLES[i * 2] + BODY3_NUT_PREC_ANGLES[i * 2 + 1] * t) * CELESTIAL_DEG;
        const sine = Math.sin(angle);
        ra += BODY301_NUT_PREC_RA[i] * sine; dec += BODY301_NUT_PREC_DEC[i] * Math.cos(angle); spin += BODY301_NUT_PREC_PM[i] * sine;
    }
    ra *= CELESTIAL_DEG; dec *= CELESTIAL_DEG; spin = (spin % 360) * CELESTIAL_DEG;
    const ca = Math.cos(ra), sa = Math.sin(ra), cd = Math.cos(dec), sd = Math.sin(dec), cw = Math.cos(spin), sw = Math.sin(spin);
    // Ascending node = [-sin(RA), cos(RA), 0], rotated about the physical
    // north pole by W. This keeps texture orientation stable through the poles.
    out[0] = -sa * cw - sd * ca * sw; out[1] = ca * cw - sd * sa * sw; out[2] = cd * sw;
    out[3] = sa * sw - sd * ca * cw; out[4] = -ca * sw - sd * sa * cw; out[5] = cd * cw;
    out[6] = ca * cd; out[7] = sa * cd; out[8] = sd;
    return out;
}
