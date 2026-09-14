/** Uniform ABI and display-normalized irradiance shared by the celestial sources. */
/** Legacy sky 96 bytes, solar source 32 bytes and lunar source 96 bytes. */
export const GLOBE_SKY_UNIFORM_BYTES = 224;
/** Reference photometric normalization, in the same linear domain as the atmosphere. */
export const CELESTIAL_PHOTOMETRIC_NORMALIZATION = 0.2126 * 98242.786222 + 0.7152 * 69954.398112 + 0.0722 * 66475.012354;
const NORMALIZATION = CELESTIAL_PHOTOMETRIC_NORMALIZATION;
/** three-geospatial atmosphere RGB irradiance and spectral conversion, normalized once. */
export const CELESTIAL_IRRADIANCE = [1.474 * 98242.786222 / NORMALIZATION,
  1.8504 * 69954.398112 / NORMALIZATION, 1.91198 * 66475.012354 / NORMALIZATION] as const;
/** Largest finite component of the production rgba16float target. */
export const MAX_CELESTIAL_HDR = 65504;
