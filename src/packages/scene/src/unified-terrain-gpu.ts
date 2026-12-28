import { WGS84_A, WGS84_B, WGS84_E2, geodeticToECEF } from '../../core/src/geo/ellipsoid.ts';
import { POLAR_CAP_RINGS } from '../../core/src/algorithm/dual-grid.ts';
import { Geographic } from '../../core/src/geo/geographic-tiling-scheme.ts';
import { EARTH_CIRCUMFERENCE, MAX_LATITUDE, lngLatToMercator } from '../../core/src/geo/mercator.ts';
import { WebMercator } from '../../core/src/geo/web-mercator-tiling-scheme.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import type { TileCoord } from '../../core/src/types/index.ts';
import type { RenderResourceServices } from '../../runtime/src/index.ts';
import type { UnifiedStyle } from './unified-draw.ts';
import {
  POLAR_BLEND_END_FRAC,
  POLAR_HARMONICS_FLOATS,
  POLAR_INSET_END_FRAC,
  POLAR_UV_INSET_TEXELS,
} from './polar-cap-harmonics.ts';

/** Per-frame shared TerrainFrame uniform size in float32 elements (416 bytes: 256 B frame + 160 B polar harmonics). */
export const TERRAIN_FRAME_FLOATS = 64 + POLAR_HARMONICS_FLOATS;
/** Per-patch PatchParams uniform size in float32 elements (128 bytes, 16-byte aligned). */
export const TERRAIN_PATCH_FLOATS = 32;
/** ShaderAssembler module and template key for the GPU vertex-displacement terrain pipeline. */
export const TERRAIN_PIPELINE_KEY = 'unified-terrain-displacement-v1';

/** Degrees to radians factor. */
const RAD = Math.PI / 180;
/** Exact half-circumference of Web Mercator world in metres. */
const HALF_WORLD = EARTH_CIRCUMFERENCE * 0.5;
/** Split-Double low residual of EARTH_CIRCUMFERENCE for multi-world planar wrapping. */
const WORLD_WIDTH_LOW = EARTH_CIRCUMFERENCE - Math.fround(EARTH_CIRCUMFERENCE);
/** Web Mercator latitude limit in radians (atan(sinh(pi))). */
const MAX_LAT_RAD = MAX_LATITUDE * RAD;
/** Sine of the Web Mercator latitude limit, used to clamp geographic Mercator Y cleanly. */
const SIN_MAX_LAT = Math.sin(MAX_LAT_RAD);
/** Cosine at the Web Mercator cutoff (~0.08626673833), matching UnifiedDraw polar cap fade. */
const COS_MAX_LAT = Math.cos(MAX_LAT_RAD);
/** Reciprocal cosine at the Web Mercator cutoff converting geodetic XY into normalized polar disk coordinates. */
const INV_COS_MAX_LAT = 1 / COS_MAX_LAT;
/** Maximum vertex index safely representable in a uint16 WebGPU index buffer. */
const MAX_UINT16_VERTICES = 65535;
/** Maximum allowed grid subdivisions per tile edge, aligned with dual-grid limits. */
const MAX_TERRAIN_SEGMENTS = 512;
/** Multiplier encoding perimeter skirt and polar cap IDs (1..4=skirts, 5=N cap, 6=S cap) in gridPos.x. */
const SKIRT_CODE_STRIDE = 1024;
/** Feature code in gridPos.x identifying North polar cap ring vertices (+MAX_LATITUDE → +90°). */
const NORTH_POLAR_CAP_CODE = 5;
/** Feature code in gridPos.x identifying South polar cap ring vertices (-MAX_LATITUDE → -90°). */
const SOUTH_POLAR_CAP_CODE = 6;
/** Split-Double high part of WGS84 semi-minor axis B for watertight cross-tile polar convergence. */
const WGS84_B_HI = Math.fround(WGS84_B);
/** Split-Double low residual of WGS84 semi-minor axis B. */
const WGS84_B_LO = WGS84_B - WGS84_B_HI;
/** Outward geometric bevel fraction of tile width on skirt bottom vertices (50:1 slope, seals P0.0° 1-ULP pinholes). */
const SKIRT_OUTWARD_FLARE = 0.0005;
/** Downward skirt drop as a fraction of tile Mercator width, sealing steep cliff and LOD seams. */
const SKIRT_DROP_FRACTION = 0.025;
/** Minimum downward skirt drop in metres at street zoom levels. */
const SKIRT_MIN_DROP_M = 15.0;
/** Maximum downward skirt drop in metres at global zoom levels (0.39% of Earth radius). */
const SKIRT_MAX_DROP_M = 25000.0;
/** Opacity threshold at or above which watertight skirts are active (collapsed when translucent to avoid double-blend). */
const SKIRT_OPAQUE_THRESHOLD = 0.999;
/** Threshold below which atanh(x) uses its 5th-order Taylor polynomial for full f32 precision. */
const ATANH_TAYLOR_THRESHOLD = 0.05;
/** Pole snap threshold in radians (~89.99999°) so polar vertices have exact X=Y=0 in ECEF. */
const POLE_SNAP_RAD = Math.PI * 0.5 - 1e-6;
/** Threshold for skipping hillshade near singularities (poles). */
const HILLSHADE_COS_EPSILON = 1e-5;
/** Camera-to-vertex distance (metres) below which orbital limb scattering fades to zero for crisp mountain/street views. */
const ATMO_FADE_NEAR_M = 40_000.0;
/** Camera-to-vertex distance (metres) above which full orbital atmosphere limb scattering applies. */
const ATMO_FADE_FAR_M = 500_000.0;
/** Fresnel grazing falloff exponent keeping the interior globe crisp while glowing along the silhouette limb. */
const ATMO_RIM_EXPONENT = 3.5;
/** Peak limb scatter blend weight so grazing horizons glow cleanly without clipping to a flat cyan polygon. */
const ATMO_RIM_STRENGTH = 0.85;
/** Minimum length guard when normalizing vertex-to-eye vectors in local ENU. */
const ATMO_VIEW_EPSILON = 1e-6;
/** Minimum reciprocal focal distance guard distinguishing perspective from orthographic frames. */
const ATMO_INV_RANGE_EPSILON = 1e-12;
/** Fallback ray distance in metres for orthographic frames where invRange is zero. */
const ATMO_ORTHO_FALLBACK_DIST_M = 1e9;

type BufferLease = ReturnType<RenderResourceServices['bufferPool']['acquire']>;

/** Shared static indexed grid buffers cached per segment subdivision count. */
export interface TerrainGridLease {
  /** Number of grid cells along each tile edge (e.g. 32). */
  readonly segments: number;
  /** Shared static surface + 4 skirts + North/South polar cap vec2f(col, row) vertex buffer. */
  readonly vertices: BufferLease;
  /** Shared static index buffer (surface, 4 skirts, North polar cap, South polar cap). */
  readonly indices: BufferLease;
  /** Index element format for `pass.setIndexBuffer`. */
  readonly indexFormat: GPUIndexFormat;
  /** Surface + 4 perimeter skirt triangle index count (`(segments * segments + 4 * segments) * 6`). */
  readonly indexCount: number;
  /** Starting index offset of the North polar cap inside `indices`. */
  readonly northCapFirstIndex: number;
  /** Triangle index count of the North polar cap (`POLAR_CAP_RINGS * segments * 6`). */
  readonly northCapIndexCount: number;
  /** Starting index offset of the South polar cap inside `indices`. */
  readonly southCapFirstIndex: number;
  /** Triangle index count of the South polar cap (`POLAR_CAP_RINGS * segments * 6`). */
  readonly southCapIndexCount: number;
}

/** Per-patch GPU resources for the WebGPU vertex-displacement terrain pipeline. */
export interface TerrainGpuPatchResources {
  /** Padded (segments + 3)² raw unexaggerated elevation storage buffer (4.9 KB at segments=32). */
  readonly heightsBuffer: BufferLease;
  /** Bind group @group(1) exposing `patchHeights` storage array. */
  readonly heightsGroup: GPUBindGroup;
  /** Static 128-byte PatchParams uniform buffer (tile center trig + Split-Double + UV rect). */
  readonly paramsBuffer: BufferLease;
  /** Bind group @group(2) exposing `patch` uniform. */
  readonly paramsGroup: GPUBindGroup;
  /** CPU backing array for PatchParams to avoid re-uploading when UV rect is unchanged. */
  readonly paramsData: Float32Array;
  /** Canonical tile west boundary in world fractions [-0.5, 0.5] for planar multi-world instancing. */
  readonly westFrac: number;
  /** Canonical tile east boundary in world fractions [-0.5, 0.5] for planar multi-world instancing. */
  readonly eastFrac: number;
  /** Last uploaded UV scale/offset triple so steady frames perform zero per-patch uniform writes. */
  uvUploadedScale: number;
  uvUploadedOffsetX: number;
  uvUploadedOffsetY: number;
}

/** Minimal drawable patch view consumed by `UnifiedTerrainRenderer.encode`. */
export interface TerrainGpuDrawablePatch {
  /** Tile address. */
  readonly tile: TileCoord;
  /** Grid subdivisions along each edge. */
  readonly segments: number;
  /** Bound imagery tile key in raster LRU cache. */
  readonly texture: string;
  /** Affine sub-rectangle `[scale, offsetX, offsetY]` into the bound imagery texture. */
  readonly uv: Float32Array;
  /** GPU storage/uniform handles created when running in GPU vertex-displacement mode. */
  readonly gpu?: TerrainGpuPatchResources;
}

/** Modular vertex template for ShaderAssembler: consumes static `(col, row)` grid vertices only. */
const TERRAIN_VERTEX_TEMPLATE = `
struct VertexInput {
  @builtin(instance_index) world: u32,
  @location(0) gridPos: vec2f,
}
struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) uv: vec2f,
  @location(1) shade: f32,
  @location(2) light: vec2f,
  @location(3) polarDisk: vec4f,
}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(i: VertexInput) -> VertexOutput { return processVertex(i); }
`;

/** Modular fragment template with dual color + picking identity targets (early-Z preserved). */
const TERRAIN_FRAGMENT_TEMPLATE = `
struct FragmentInput {
  @location(0) uv: vec2f,
  @location(1) shade: f32,
  @location(2) light: vec2f,
  @location(3) polarDisk: vec4f,
}
struct Pixel {
  @location(0) color: vec4f,
  @location(1) identity: vec4f,
}
{{STYLE_MODULE}}
@fragment fn fs_main(i: FragmentInput) -> Pixel {
  let color = computeColor(i);
  if (color.a <= 0.002) { discard; }
  // Terrain ground carries reserved pick token 0 so foreground vector/3D features own picks.
  return Pixel(vec4f(color.rgb * color.a, color.a), vec4f(0.0, 0.0, 0.0, 1.0));
}
`;

/** Projection module declaring shared @group(0) TerrainFrame uniform and `projectPosition`. */
const TERRAIN_PROJECTION_MODULE = `
struct TerrainFrame {
  vp: mat4x4f,
  merc: vec4f,
  hiScale: vec4f,
  loCurve: vec4f,
  east: vec4f,
  north: vec4f,
  up: vec4f,
  style: vec4f,
  sun: vec4f,
  reliefLight: vec4f,
  terrainParams: vec4f,
  worldMeta: vec4f,
  padMeta: vec4f,
  polarNorth0: vec4f,
  polarNorth1: vec4f,
  polarNorth2: vec4f,
  polarNorth3: vec4f,
  polarNorth4: vec4f,
  polarSouth0: vec4f,
  polarSouth1: vec4f,
  polarSouth2: vec4f,
  polarSouth3: vec4f,
  polarSouth4: vec4f,
}
@group(0) @binding(0) var<uniform> frame: TerrainFrame;
fn projectPosition(worldPos: vec3f) -> vec4f { return frame.vp * vec4f(worldPos, 1.0); }
`;

/**
 * Geometry module performing zero-cancellation Split-Double + RTC ECEF & Mercator
 * vertex displacement directly from @group(1) raw elevation storage + @group(2) PatchParams,
 * plus real-time GPU hillshade and live exaggeration.
 */
const TERRAIN_GEOMETRY_MODULE = `
struct PatchParams {
  mercCenter: vec4f,
  mercSpan: vec4f,
  ecefHi: vec4f,
  ecefLo: vec4f,
  trig: vec4f,
  spanRad: vec4f,
  gridMeta: vec4f,
  textureUV: vec4f,
}
@group(1) @binding(0) var<storage, read> patchHeights: array<f32>;
@group(2) @binding(0) var<uniform> tilePatch: PatchParams;

fn processVertex(i: VertexInput) -> VertexOutput {
  // Decode optional skirt (1=N, 2=S, 3=W, 4=E) or Web Mercator polar cap ring ID (5=N cap, 6=S cap).
  let skirtCode = floor(i.gridPos.x / ${SKIRT_CODE_STRIDE}.0);
  let col = i.gridPos.x - skirtCode * ${SKIRT_CODE_STRIDE}.0;
  let rawRow = i.gridPos.y;
  let isNorthCap = skirtCode == ${NORTH_POLAR_CAP_CODE}.0;
  let isSouthCap = skirtCode == ${SOUTH_POLAR_CAP_CODE}.0;
  let isPolarCap = isNorthCap || isSouthCap;
  let segU = u32(tilePatch.gridMeta.w);
  let row = select(rawRow, select(0.0, f32(segU), isSouthCap), isPolarCap);
  let invSeg = tilePatch.mercSpan.w;
  let uTex = col * invSeg;
  let vTex = row * invSeg;
  let skirtActive = skirtCode > 0.5 && skirtCode < 4.5 && frame.style.x >= ${SKIRT_OPAQUE_THRESHOLD} && frame.east.w > 0.0;
  let flare = select(0.0, ${SKIRT_OUTWARD_FLARE}, skirtActive);
  let u = uTex + select(0.0, -flare, skirtCode == 3.0) + select(0.0, flare, skirtCode == 4.0);
  let v = vTex + select(0.0, -flare, skirtCode == 1.0) + select(0.0, flare, skirtCode == 2.0);
  let stride = segU + 3u;
  let sampleIdx = (u32(row) + 1u) * stride + (u32(col) + 1u);

  // Multiply raw unexaggerated DEM height by live per-frame exaggeration (0 ms slider updates).
  // Skirt vertices drop beneath the edge with a 50:1 outward bevel; polar cap rings blend smoothly
  // from boundary row elevations to the shared pole apex elevation stored in tilePatch.spanRad.y.
  let exag = frame.terrainParams.x;
  let skirtDrop = select(
    0.0,
    clamp(tilePatch.mercSpan.x * ${SKIRT_DROP_FRACTION}, ${SKIRT_MIN_DROP_M}, ${SKIRT_MAX_DROP_M}),
    skirtActive
  );
  let poleFrac = select(0.0, rawRow / ${POLAR_CAP_RINGS}.0, isPolarCap);
  let baseH = select(
    patchHeights[sampleIdx],
    mix(patchHeights[sampleIdx], tilePatch.spanRad.y, poleFrac),
    isPolarCap
  );
  let hExag = baseH * exag - skirtDrop;

  // Compute exact angular offsets relative to tile center without subtracting large angles.
  let isGeo = tilePatch.mercSpan.z > 0.5;
  let sinLonC = tilePatch.trig.x;
  let cosLonC = tilePatch.trig.y;
  let sinLatC = tilePatch.trig.z;
  let cosLatC = tilePatch.trig.w;
  let dLon = (u - 0.5) * tilePatch.spanRad.x;
  var dLat = 0.0;
  if (isPolarCap) {
    let capSign = select(1.0, -1.0, isSouthCap);
    let capLat = capSign * mix(${MAX_LAT_RAD}, ${Math.PI * 0.5}, poleFrac);
    dLat = capLat - tilePatch.spanRad.z;
  } else if (isGeo) {
    dLat = (0.5 - v) * tilePatch.spanRad.y;
  } else {
    // Closed-form Mercator delta-latitude identity: exact at Z0..Z24 with zero cancellation.
    let dY = (0.5 - v) * (tilePatch.mercSpan.y / ${WGS84_A});
    let sh = sinh(dY);
    let shHalf = sinh(dY * 0.5);
    let chm1 = 2.0 * shHalf * shHalf;
    let num = sinLatC * cosLatC * chm1 + cosLatC * sh;
    let den = 1.0 + sinLatC * sinLatC * chm1 + sinLatC * sh;
    dLat = atan2(num, den);
  }

  let sL = sin(dLon);
  let sLh = sin(dLon * 0.5);
  let cL1 = -2.0 * sLh * sLh;
  let sB = sin(dLat);
  let sBh = sin(dLat * 0.5);
  let cB1 = -2.0 * sBh * sBh;

  var dSinLat = sinLatC * cB1 + cosLatC * sB;
  var dCosLat = cosLatC * cB1 - sinLatC * sB;
  let dSinLon = sinLonC * cL1 + cosLonC * sL;
  let dCosLon = cosLonC * cL1 - sinLonC * sL;

  var sinLat = clamp(sinLatC + dSinLat, -1.0, 1.0);
  var cosLat = max(0.0, cosLatC + dCosLat);
  let sinLon = sinLonC + dSinLon;
  let cosLon = cosLonC + dCosLon;

  // Snap exact poles (both Geographic and extended Web Mercator caps) so every meridian converges
  // bit-for-bit to (0, 0, ±(WGS84_B + hExag)) across all zoom levels and neighbouring columns.
  let latApprox = tilePatch.spanRad.z + dLat;
  let isExactPole = (isGeo && abs(latApprox) >= ${POLE_SNAP_RAD}) ||
    (isPolarCap && rawRow >= ${POLAR_CAP_RINGS}.0 - 0.5);
  if (isExactPole) {
    let sgn = select(select(-1.0, 1.0, latApprox >= 0.0), select(1.0, -1.0, isSouthCap), isPolarCap);
    dSinLat = sgn - sinLatC;
    dCosLat = -cosLatC;
    sinLat = sgn;
    cosLat = 0.0;
  }

  // Mercator relative coordinates in Split-Double (exact sub-millimetre at Z24).
  let worldWidth = ${EARTH_CIRCUMFERENCE};
  let dxMerc = (u - 0.5) * tilePatch.mercSpan.x;
  var dyMerc = (0.5 - v) * tilePatch.mercSpan.y;
  if (isGeo) {
    // Clamped geographic Mercator Y delta with zero cancellation near ±85.051° poles.
    let sinMax = ${SIN_MAX_LAT};
    let cosMax = ${COS_MAX_LAT};
    let insideV = abs(latApprox) < ${MAX_LAT_RAD};
    let insideC = abs(tilePatch.spanRad.z) < ${MAX_LAT_RAD};
    let sV = select(select(-sinMax, sinMax, latApprox >= 0.0), sinLat, insideV);
    let cV = select(cosMax, cosLat, insideV);
    let sC = select(select(-sinMax, sinMax, tilePatch.spanRad.z >= 0.0), sinLatC, insideC);
    let cC = select(cosMax, cosLatC, insideC);
    let dS = select(sV - sC, dSinLat, insideV && insideC);
    // Exact identity: 1 - sV*sC = 0.5 * (cV^2 + cC^2 + dS^2), all terms non-negative.
    let denom = 0.5 * (cV * cV + cC * cC + dS * dS);
    let arg = clamp(dS / max(1e-6, denom), -0.999999, 0.999999);
    let a2 = arg * arg;
    let yV = select(-1.0, 1.0, sV >= 0.0) * log((1.0 + abs(sV)) / max(1e-6, cV));
    let yC = select(-1.0, 1.0, sC >= 0.0) * log((1.0 + abs(sC)) / max(1e-6, cC));
    let dNorm = select(
      yV - yC,
      arg * (1.0 + a2 * (0.33333334 + a2 * 0.2)),
      abs(arg) < ${ATANH_TAYLOR_THRESHOLD}
    );
    dyMerc = ${WGS84_A} * dNorm;
  }

  let mercBase = (tilePatch.mercCenter.xy - frame.merc.xy) + (tilePatch.mercCenter.zw - frame.merc.zw);
  var xy = mercBase + vec2f(dxMerc, dyMerc);
  if (frame.loCurve.w > 0.0 && frame.loCurve.w < 1.0) {
    xy.x -= round(xy.x / worldWidth) * worldWidth;
    let rear = smoothstep(0.0, frame.up.w, 0.5 - abs(xy.x) / worldWidth);
    let cap = smoothstep(0.0, ${COS_MAX_LAT}, cosLat);
    xy.x *= rear * cap;
  } else if (frame.loCurve.w == 0.0 && frame.up.w > 0.0) {
    // Planar multi-world instancing without per-patch frame uniform writes.
    let firstWorld = floor(frame.worldMeta.x - frame.worldMeta.y - tilePatch.gridMeta.z) + 1.0;
    let shift = firstWorld + f32(i.world);
    let widthLow = ${WORLD_WIDTH_LOW};
    xy.x = (tilePatch.mercCenter.x + (shift * worldWidth - frame.merc.x))
         + (tilePatch.mercCenter.z + (shift * widthLow - frame.merc.z))
         + dxMerc;
  } else {
    let anchor = tilePatch.spanRad.w - frame.merc.x;
    xy.x -= round(anchor / worldWidth) * worldWidth;
  }

  // Zero-cancellation WGS84 ECEF offset from tile center (h=0) plus radial height displacement.
  let e2 = ${WGS84_E2};
  let rN = inverseSqrt(1.0 - e2 * sinLat * sinLat);
  let rNc = tilePatch.ecefLo.w;
  let Nc = tilePatch.ecefHi.w;
  let N = ${WGS84_A} * rN;
  let dN = (${WGS84_A} * rN * rN * rNc * rNc * e2 * dSinLat * (sinLat + sinLatC)) / (rN + rNc);
  let pC = Nc * cosLatC;
  let dP = dN * cosLat + Nc * dCosLat;

  let dEcef = vec3f(
    dP * cosLon + pC * dCosLon + hExag * cosLat * cosLon,
    dP * sinLon + pC * dSinLon + hExag * cosLat * sinLon,
    (1.0 - e2) * (dN * sinLat + Nc * dSinLat) + hExag * sinLat
  );
  // Use tile-independent Split-Double pole coordinates at ±90° so every surrounding tile
  // converges bit-for-bit onto the exact same apex with zero pinhole across LOD boundaries.
  let poleHi = vec3f(0.0, 0.0, sinLat * f32(${WGS84_B_HI}));
  let poleLo = vec3f(0.0, 0.0, sinLat * f32(${WGS84_B_LO}));
  let poleDelta = (poleHi - frame.hiScale.xyz) + (poleLo - frame.loCurve.xyz) + vec3f(0.0, 0.0, sinLat * hExag);
  let delta = select(
    (tilePatch.ecefHi.xyz - frame.hiScale.xyz) + (tilePatch.ecefLo.xyz - frame.loCurve.xyz) + dEcef,
    poleDelta,
    isExactPole
  );
  let flat = vec3f(xy * frame.hiScale.w, hExag * frame.east.w);
  let globe = vec3f(dot(delta, frame.east.xyz), dot(delta, frame.north.xyz), dot(delta, frame.up.xyz));
  var local = mix(flat, globe, frame.loCurve.w);
  local.z -= frame.style.w;

  // Real-time GPU hillshade from 4 padded neighbour heights using live exaggeration & light.
  // Polar cap rings stay uniformly lit (shade = 1) to match flat Arctic Ocean / Antarctic Ice Sheet.
  var shade = 1.0;
  if (!isPolarCap && frame.terrainParams.w > 0.5 && cosLat > ${HILLSHADE_COS_EPSILON}) {
    let dx = tilePatch.gridMeta.x * N * cosLat;
    let dLatSpan = select(2.0 * tilePatch.gridMeta.y * cosLat, 2.0 * tilePatch.gridMeta.y, isGeo);
    let dy = dLatSpan * N * (1.0 - e2) * rN * rN;
    if (dx > 0.0 && dy > 0.0) {
      let hW = patchHeights[sampleIdx - 1u] * exag;
      let hE = patchHeights[sampleIdx + 1u] * exag;
      let hN = patchHeights[sampleIdx - stride] * exag;
      let hS = patchHeights[sampleIdx + stride] * exag;
      let nx = (hW - hE) / (2.0 * dx);
      let ny = (hS - hN) / dy;
      let l = frame.reliefLight;
      let diffuse = max(0.0, nx * l.x + ny * l.y + l.z) / sqrt(nx * nx + ny * ny + 1.0);
      let ambient = frame.terrainParams.y;
      shade = (ambient + (1.0 - ambient) * diffuse / l.w) * frame.terrainParams.z;
    }
  }

  // Exact outward WGS84 geodetic normal in ECEF and true vertex-to-eye view ray in local ENU.
  // Computing facing against frame.up would wash out the Southern Hemisphere when pitched near a pole.
  let normal = normalize(vec3f(cosLat * cosLon, cosLat * sinLon, sinLat));
  let invRange = length(vec3f(frame.vp[0].w, frame.vp[1].w, frame.vp[2].w));
  let backDir = normalize(vec3f(frame.vp[0].z, frame.vp[1].z, frame.vp[2].z));
  let toEye = backDir - local * invRange;
  let toEyeLen = length(toEye);
  let viewDirEnu = select(backDir, toEye / toEyeLen, toEyeLen > ${ATMO_VIEW_EPSILON});
  let normalEnu = vec3f(
    dot(normal, frame.east.xyz),
    dot(normal, frame.north.xyz),
    dot(normal, frame.up.xyz)
  );
  let facing = clamp(dot(normalEnu, viewDirEnu), 0.0, 1.0);
  let eyeDist = select(f32(${ATMO_ORTHO_FALLBACK_DIST_M}), toEyeLen / invRange, invRange > ${ATMO_INV_RANGE_EPSILON});
  let atmoFade = smoothstep(f32(${ATMO_FADE_NEAR_M}), f32(${ATMO_FADE_FAR_M}), eyeDist);
  var output: VertexOutput;
  output.clipPosition = projectPosition(local);
  output.uv = vec2f(
    uTex * tilePatch.textureUV.x + tilePatch.textureUV.y,
    vTex * tilePatch.textureUV.x + tilePatch.textureUV.z
  );
  output.shade = shade;
  output.light = vec2f(
    mix(1.0, 0.58 + 0.55 * max(0.0, dot(normal, frame.sun.xyz)), frame.loCurve.w),
    pow(1.0 - facing, ${ATMO_RIM_EXPONENT}) * ${ATMO_RIM_STRENGTH} * atmoFade * frame.loCurve.w * frame.style.y
  );
  // Continuous Cartesian coordinates on the polar tangent disk (X, Y) in [-1, 1], hemisphere sign Z,
  // and radial progress W (0 at ±85.0511° → 1 at ±90°) for C∞-smooth harmonic polar fill.
  let diskScale = cosLat * f32(${INV_COS_MAX_LAT});
  output.polarDisk = vec4f(
    diskScale * cosLon,
    diskScale * sinLon,
    select(1.0, -1.0, sinLat < 0.0),
    poleFrac
  );
  return output;
}
`;

/** Style module binding @group(3) imagery texture+sampler (layout-compatible with UnifiedDraw). */
const TERRAIN_STYLE_MODULE = `
struct TerrainFrameStyle {
  vp: mat4x4f,
  merc: vec4f,
  hiScale: vec4f,
  loCurve: vec4f,
  east: vec4f,
  north: vec4f,
  up: vec4f,
  style: vec4f,
  sun: vec4f,
  reliefLight: vec4f,
  terrainParams: vec4f,
  worldMeta: vec4f,
  padMeta: vec4f,
  polarNorth0: vec4f,
  polarNorth1: vec4f,
  polarNorth2: vec4f,
  polarNorth3: vec4f,
  polarNorth4: vec4f,
  polarSouth0: vec4f,
  polarSouth1: vec4f,
  polarSouth2: vec4f,
  polarSouth3: vec4f,
  polarSouth4: vec4f,
}
@group(0) @binding(0) var<uniform> frameStyle: TerrainFrameStyle;
@group(3) @binding(0) var imagery: texture_2d<f32>;
@group(3) @binding(1) var linearSampler: sampler;

fn computeColor(i: FragmentInput) -> vec4f {
  // Compute UV screen-space gradients in uniform control flow so textureSampleGrad drives
  // hardware trilinear mipmapping and 16x anisotropic filtering across steep oblique mountain slopes.
  let uvDx = dpdx(i.uv);
  let uvDy = dpdy(i.uv);
  var sampleUv = i.uv;
  let isNorth = i.polarDisk.z >= 0.0;
  let c0 = select(frameStyle.polarSouth0, frameStyle.polarNorth0, isNorth);
  var blend = 0.0;
  if (i.polarDisk.w > 0.0 && c0.w > 0.5 && frameStyle.loCurve.w > 0.0) {
    let poleFrac = i.polarDisk.w;
    let texDims = vec2f(textureDimensions(imagery, 0));
    let insetV = f32(${POLAR_UV_INSET_TEXELS}) / max(texDims.y, 1.0);
    let insetStep = smoothstep(0.0, f32(${POLAR_INSET_END_FRAC}), poleFrac) * insetV;
    sampleUv.y = clamp(select(i.uv.y - insetStep, i.uv.y + insetStep, isNorth), 0.0, 1.0);
    blend = smoothstep(0.0, f32(${POLAR_BLEND_END_FRAC}), poleFrac);
  }
  let photo = textureSampleGrad(imagery, linearSampler, sampleUv, uvDx, uvDy);
  var baseRgb = photo.rgb;
  if (blend > 0.0) {
    let a1 = select(frameStyle.polarSouth1, frameStyle.polarNorth1, isNorth).rgb;
    let b1 = select(frameStyle.polarSouth2, frameStyle.polarNorth2, isNorth).rgb;
    let a2 = select(frameStyle.polarSouth3, frameStyle.polarNorth3, isNorth).rgb;
    let b2 = select(frameStyle.polarSouth4, frameStyle.polarNorth4, isNorth).rgb;
    let px = i.polarDisk.x;
    let py = i.polarDisk.y;
    let harmonic = clamp(
      c0.rgb + a1 * px + b1 * py + a2 * (px * px - py * py) + b2 * (2.0 * px * py),
      vec3f(0.0),
      vec3f(1.0)
    );
    baseRgb = mix(photo.rgb, harmonic, blend);
  }
  let shaded = baseRgb * i.shade * i.light.x;
  let rgb = mix(shaded, vec3f(0.52, 0.82, 1.0), i.light.y);
  return vec4f(rgb, photo.a * frameStyle.style.x);
}
`;

/**
 * Build CPU-side static indexed grid arrays: `(segments + 1)²` surface vertices,
 * `4 × (segments + 1)` watertight perimeter skirt vertices, and `2 × POLAR_CAP_RINGS × (segments + 1)`
 * Web Mercator North/South polar cap ring vertices stitched directly onto surface `row = 0`
 * and `row = segments` for bit-for-bit watertight polar closure.
 * @param segments Grid cells along each tile edge, integer in [1, 512].
 * @returns Vertex Float32Array, index TypedArray, WebGPU index format, and index sub-ranges.
 * @example const grid = buildTerrainGridBuffers(32)
 * @stability internal
 */
export function buildTerrainGridBuffers(segments: number): {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly indexFormat: GPUIndexFormat;
  readonly indexCount: number;
  readonly surfaceIndexCount: number;
  readonly northCapFirstIndex: number;
  readonly northCapIndexCount: number;
  readonly southCapFirstIndex: number;
  readonly southCapIndexCount: number;
} {
  if (!Number.isInteger(segments) || segments < 1 || segments > MAX_TERRAIN_SEGMENTS) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'Terrain grid segments must be an integer in [1, 512].',
      { segments },
    );
  }
  const nodes = segments + 1;
  const surfaceVertices = nodes * nodes;
  const totalVertices = surfaceVertices + (4 + 2 * POLAR_CAP_RINGS) * nodes;
  const vertices = new Float32Array(totalVertices * 2);
  let vCursor = 0;
  // Interior and boundary surface vertices (skirtCode = 0).
  for (let row = 0; row < nodes; row++) {
    for (let col = 0; col < nodes; col++) {
      vertices[vCursor++] = col;
      vertices[vCursor++] = row;
    }
  }
  // 4 perimeter skirt vertex rings packed via SKIRT_CODE_STRIDE * edgeId in gridPos.x:
  // 1 = North (row=0), 2 = South (row=segments), 3 = West (col=0), 4 = East (col=segments).
  const northSkirtBase = surfaceVertices;
  for (let col = 0; col < nodes; col++) {
    vertices[vCursor++] = col + 1 * SKIRT_CODE_STRIDE;
    vertices[vCursor++] = 0;
  }
  const southSkirtBase = northSkirtBase + nodes;
  for (let col = 0; col < nodes; col++) {
    vertices[vCursor++] = col + 2 * SKIRT_CODE_STRIDE;
    vertices[vCursor++] = segments;
  }
  const westSkirtBase = southSkirtBase + nodes;
  for (let row = 0; row < nodes; row++) {
    vertices[vCursor++] = 0 + 3 * SKIRT_CODE_STRIDE;
    vertices[vCursor++] = row;
  }
  const eastSkirtBase = westSkirtBase + nodes;
  for (let row = 0; row < nodes; row++) {
    vertices[vCursor++] = segments + 4 * SKIRT_CODE_STRIDE;
    vertices[vCursor++] = row;
  }
  // Web Mercator polar cap ring vertices: ring 1..POLAR_CAP_RINGS (ring 0 is shared with surface boundary).
  const northCapBase = eastSkirtBase + nodes;
  for (let ring = 1; ring <= POLAR_CAP_RINGS; ring++) {
    for (let col = 0; col < nodes; col++) {
      vertices[vCursor++] = col + NORTH_POLAR_CAP_CODE * SKIRT_CODE_STRIDE;
      vertices[vCursor++] = ring;
    }
  }
  const southCapBase = northCapBase + POLAR_CAP_RINGS * nodes;
  for (let ring = 1; ring <= POLAR_CAP_RINGS; ring++) {
    for (let col = 0; col < nodes; col++) {
      vertices[vCursor++] = col + SOUTH_POLAR_CAP_CODE * SKIRT_CODE_STRIDE;
      vertices[vCursor++] = ring;
    }
  }

  const surfaceIndexCount = segments * segments * 6;
  const indexCount = surfaceIndexCount + 4 * segments * 6;
  const northCapFirstIndex = indexCount;
  const northCapIndexCount = POLAR_CAP_RINGS * segments * 6;
  const southCapFirstIndex = northCapFirstIndex + northCapIndexCount;
  const southCapIndexCount = POLAR_CAP_RINGS * segments * 6;
  const totalIndexCount = southCapFirstIndex + southCapIndexCount;
  const use16 = totalVertices <= MAX_UINT16_VERTICES;
  const indices: Uint16Array | Uint32Array = use16
    ? new Uint16Array(totalIndexCount)
    : new Uint32Array(totalIndexCount);
  let iCursor = 0;
  // Counterclockwise from above: NW-SW-SE and NW-SE-NE, matching buildDualGrid & samplePatchElevation.
  for (let row = 0; row < segments; row++) {
    const rowBase = row * nodes;
    const nextBase = rowBase + nodes;
    for (let col = 0; col < segments; col++) {
      const nw = rowBase + col;
      const ne = nw + 1;
      const sw = nextBase + col;
      const se = sw + 1;
      indices[iCursor++] = nw;
      indices[iCursor++] = sw;
      indices[iCursor++] = se;
      indices[iCursor++] = nw;
      indices[iCursor++] = se;
      indices[iCursor++] = ne;
    }
  }
  // Stitch each boundary edge to its downward skirt ring (cullMode is 'none').
  const emitSkirtStrip = (
    surfaceIndex: (i: number) => number,
    skirtBase: number,
  ): void => {
    for (let i = 0; i < segments; i++) {
      const s0 = surfaceIndex(i);
      const s1 = surfaceIndex(i + 1);
      const k0 = skirtBase + i;
      const k1 = skirtBase + i + 1;
      indices[iCursor++] = s0;
      indices[iCursor++] = k0;
      indices[iCursor++] = k1;
      indices[iCursor++] = s0;
      indices[iCursor++] = k1;
      indices[iCursor++] = s1;
    }
  };
  emitSkirtStrip((col) => col, northSkirtBase);
  emitSkirtStrip((col) => segments * nodes + col, southSkirtBase);
  emitSkirtStrip((row) => row * nodes, westSkirtBase);
  emitSkirtStrip((row) => row * nodes + segments, eastSkirtBase);

  // North polar cap bands: band 0 stitches ring 1 directly onto surface row 0 (indices 0..segments).
  for (let band = 0; band < POLAR_CAP_RINGS; band++) {
    const southRowBase = band === 0 ? 0 : northCapBase + (band - 1) * nodes;
    const northRowBase = northCapBase + band * nodes;
    for (let col = 0; col < segments; col++) {
      const nw = northRowBase + col;
      const ne = nw + 1;
      const sw = southRowBase + col;
      const se = sw + 1;
      indices[iCursor++] = nw;
      indices[iCursor++] = sw;
      indices[iCursor++] = se;
      indices[iCursor++] = nw;
      indices[iCursor++] = se;
      indices[iCursor++] = ne;
    }
  }
  // South polar cap bands: band 0 stitches ring 1 directly onto surface row = segments.
  for (let band = 0; band < POLAR_CAP_RINGS; band++) {
    const northRowBase = band === 0 ? segments * nodes : southCapBase + (band - 1) * nodes;
    const southRowBase = southCapBase + band * nodes;
    for (let col = 0; col < segments; col++) {
      const nw = northRowBase + col;
      const ne = nw + 1;
      const sw = southRowBase + col;
      const se = sw + 1;
      indices[iCursor++] = nw;
      indices[iCursor++] = sw;
      indices[iCursor++] = se;
      indices[iCursor++] = nw;
      indices[iCursor++] = se;
      indices[iCursor++] = ne;
    }
  }

  return {
    vertices,
    indices,
    indexFormat: use16 ? 'uint16' : 'uint32',
    indexCount,
    surfaceIndexCount,
    northCapFirstIndex,
    northCapIndexCount,
    southCapFirstIndex,
    southCapIndexCount,
  };
}

/**
 * Compute exact Float64 tile-center parameters and Split-Double anchor into a 32-float
 * `PatchParams` uniform buffer (`128 bytes`, 16-byte aligned).
 * @param out Destination Float32Array of length >= 32.
 * @param tile XYZ tile coordinate.
 * @param geographic True for 2:1 geographic matrix, false for Web Mercator.
 * @param segments Grid cells along each edge.
 * @param uv Optional imagery affine sub-rectangle `[scale, offsetX, offsetY]`.
 * @param poleElevation Optional raw unexaggerated elevation at ±90° in metres for Web Mercator polar caps.
 * @returns The mutated `out` buffer.
 * @example packTerrainPatchParams(buf, { z: 12, x: 3300, y: 1628 }, false, 32, [1, 0, 0])
 * @stability internal
 */
export function packTerrainPatchParams(
  out: Float32Array,
  tile: TileCoord,
  geographic: boolean,
  segments: number,
  uv: readonly [number, number, number] = [1, 0, 0],
  poleElevation = 0,
): Float32Array {
  if (out.length < TERRAIN_PATCH_FLOATS) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      'PatchParams buffer must have at least 32 floats.',
      { actual: out.length },
    );
  }
  if (!Number.isFinite(poleElevation)) {
    throw new GeoForgeError(
      GeoForgeErrorCode.TILE_DECODE_FAILED,
      'Non-finite polar cap elevation for GPU terrain patch.',
      { tile, poleElevation },
    );
  }
  const scheme = geographic ? Geographic : WebMercator;
  const numX = scheme.numX(tile.z);
  const numY = scheme.numY(tile.z);
  const polarMask = geographic
    ? 0
    : (tile.y === 0 ? 1 : 0) | (tile.y === numY - 1 ? 2 : 0);
  const lonC = scheme.xLng(tile.x + 0.5, tile.z) * RAD;
  const latC = scheme.yLat(tile.y + 0.5, tile.z) * RAD;
  const lonDeg = scheme.xLng(tile.x + 0.5, tile.z);
  const latDeg = scheme.yLat(tile.y + 0.5, tile.z);

  const mercXY = new Float64Array(2);
  lngLatToMercator(mercXY, lonDeg, latDeg);
  const mercCX = mercXY[0];
  const mercCY = geographic
    ? mercXY[1]
    : (0.5 - (tile.y + 0.5) / numY) * EARTH_CIRCUMFERENCE;

  const tileMercW = EARTH_CIRCUMFERENCE / numX;
  const tileMercH = EARTH_CIRCUMFERENCE / numY;
  const tileSpanLonRad = (2 * Math.PI) / numX;
  const tileSpanLatRad = geographic ? Math.PI / numY : 0;

  const ecefC = new Float64Array(3);
  geodeticToECEF(ecefC, lonC, latC, 0);

  const sinLonC = Math.sin(lonC);
  const cosLonC = Math.cos(lonC);
  const sinLatC = Math.sin(latC);
  const cosLatC = Math.cos(latC);
  const rNc = 1 / Math.sqrt(1 - WGS84_E2 * sinLatC * sinLatC);
  const Nc = WGS84_A * rNc;

  // vec4(0): mercCenter (hi.x, hi.y, lo.x, lo.y)
  const mercCXHi = Math.fround(mercCX);
  const mercCYHi = Math.fround(mercCY);
  out[0] = mercCXHi;
  out[1] = mercCYHi;
  out[2] = mercCX - mercCXHi;
  out[3] = mercCY - mercCYHi;

  // vec4(1): mercSpan (tileMercW, tileMercH, geographic ? 1 : 0, 1 / segments)
  out[4] = tileMercW;
  out[5] = tileMercH;
  out[6] = geographic ? 1 : 0;
  out[7] = 1 / segments;

  // vec4(2): ecefHi (hi.x, hi.y, hi.z, Nc)
  const exHi = Math.fround(ecefC[0]);
  const eyHi = Math.fround(ecefC[1]);
  const ezHi = Math.fround(ecefC[2]);
  out[8] = exHi;
  out[9] = eyHi;
  out[10] = ezHi;
  out[11] = Nc;

  // vec4(3): ecefLo (lo.x, lo.y, lo.z, rNc)
  out[12] = ecefC[0] - exHi;
  out[13] = ecefC[1] - eyHi;
  out[14] = ecefC[2] - ezHi;
  out[15] = rNc;

  // vec4(4): trig (sinLonC, cosLonC, sinLatC, cosLatC)
  out[16] = sinLonC;
  out[17] = cosLonC;
  out[18] = sinLatC;
  out[19] = cosLatC;

  // vec4(5): spanRad (tileSpanLonRad, tileSpanLatRad | poleElevation for Web Mercator, latC_rad, centreMercX)
  out[20] = tileSpanLonRad;
  out[21] = geographic ? tileSpanLatRad : poleElevation;
  out[22] = latC;
  out[23] = mercCXHi;

  // vec4(6): gridMeta (stepLonRad, stepMeridional, eastWorldFrac, segments)
  out[24] = tileSpanLonRad / segments;
  out[25] = geographic
    ? tileSpanLatRad / segments
    : tileMercH / (WGS84_A * segments);
  out[26] = (tile.x + 1) / numX - 0.5;
  out[27] = segments;

  // vec4(7): textureUV (scale, offsetX, offsetY, polarMask: bit 0=North cap, bit 1=South cap)
  out[28] = uv[0];
  out[29] = uv[1];
  out[30] = uv[2];
  out[31] = polarMask;

  return out;
}

/**
 * Pack the shared per-frame `TerrainFrame` uniform once per frame (`416 bytes`, 104 floats).
 * @param out Destination Float32Array of length >= `TERRAIN_FRAME_FLOATS`.
 * @param style Current frame camera, projection, and live terrain parameters.
 * @param opacity Layer opacity in [0, 1].
 * @param polarHarmonics Optional 40-float North/South degree-2 harmonic coefficients for Web Mercator polar caps.
 * @returns The mutated `out` buffer.
 * @example packTerrainFrameUniform(frameBuf, style, 1)
 * @stability internal
 */
export function packTerrainFrameUniform(
  out: Float32Array,
  style: UnifiedStyle,
  opacity: number,
  polarHarmonics?: Float32Array,
): Float32Array {
  if (out.length < TERRAIN_FRAME_FLOATS) {
    throw new GeoForgeError(
      GeoForgeErrorCode.INVALID_LAYER_SPEC,
      `TerrainFrame buffer must have at least ${TERRAIN_FRAME_FLOATS} floats.`,
      { actual: out.length },
    );
  }
  const view = style.view;
  const org = view.origin;

  // mat4x4f vp: floats 0..15
  out.set(view.vp, 0);

  // vec4 merc: floats 16..19
  out[16] = org[0];
  out[17] = org[1];
  out[18] = org[0] - out[16];
  out[19] = org[1] - out[17];

  // vec4 hiScale & loCurve: floats 20..27
  for (let i = 0; i < 3; i++) {
    out[20 + i] = org[i + 2];
    out[24 + i] = org[i + 2] - out[20 + i];
  }
  out[23] = view.scale;
  out[27] = style.curvature;

  // vec4 east (perspective in w), north, up (rearWidth/planarWorldSpan in w): floats 28..39
  out.set(view.east, 28);
  out[31] = style.perspective;
  out.set(view.north, 32);
  out[35] = 0;
  out.set(view.up, 36);
  out[39] = style.curvature ? view.rearWidth : view.planarWorldSpan;

  // vec4 style: floats 40..43
  out[40] = opacity;
  out[41] = Number(style.atmosphere);
  out[42] = 0;
  out[43] = (style.targetElevation ?? 0) * style.perspective;

  // vec4 sun: floats 44..47
  out.set(style.sun, 44);
  out[47] = 0;

  // vec4 reliefLight & terrainParams: floats 48..55 (live GPU exaggeration & hillshade)
  const terrain = style.terrain;
  const exag = terrain ? terrain.exaggeration : 1;
  const ambient = terrain ? Math.max(0, Math.min(1, terrain.hillshade)) : 0.3;
  const light = terrain?.lightDirection;
  const lx = light ? light[0] : 0;
  const ly = light ? light[1] : 0;
  const lz = light ? light[2] : 1;
  const lightLen = Math.hypot(lx, ly, lz);
  const hasLight = light !== undefined && Number.isFinite(lightLen) && lightLen > 0 ? 1 : 0;
  const safeLen = hasLight > 0 ? lightLen : 1;
  const baseline = ambient + ((1 - ambient) * Math.max(0, lz)) / safeLen;
  out[48] = lx;
  out[49] = ly;
  out[50] = lz;
  out[51] = safeLen;
  out[52] = exag;
  out[53] = ambient;
  out[54] = baseline > 0 ? 1 / baseline : 1;
  out[55] = hasLight;

  // vec4 worldMeta: floats 56..59
  out[56] = org[0] / EARTH_CIRCUMFERENCE;
  out[57] = view.planarWorldSpan * 0.5;
  out[58] = 0;
  out[59] = 0;

  // vec4 reserved: floats 60..63
  out[60] = 0;
  out[61] = 0;
  out[62] = 0;
  out[63] = 0;

  // vec4 polarNorth0..4 & polarSouth0..4: floats 64..103
  if (polarHarmonics && polarHarmonics.length >= POLAR_HARMONICS_FLOATS) {
    for (let i = 0; i < POLAR_HARMONICS_FLOATS; i++) out[64 + i] = polarHarmonics[i];
  } else {
    out.fill(0, 64, TERRAIN_FRAME_FLOATS);
  }

  return out;
}

/**
 * Pure CPU reference mirror of the WGSL `processVertex` math using `Math.fround`
 * everywhere to simulate exact GPU f32 execution for sub-millimetre parity tests.
 * @param frame Packed 64-float TerrainFrame uniform.
 * @param patch Packed 32-float PatchParams uniform.
 * @param heights Padded `(segments + 3)²` raw elevation storage buffer.
 * @param col Vertex integer column in `[0, segments]`.
 * @param row Vertex integer row in `[0, segments]`.
 * @param worldInstance Planar world copy instance index, default 0.
 * @returns Computed f32 Mercator offset, ECEF offset, ENU local position, hillshade, and UV.
 * @example evaluateTerrainVertexCPU(frame, patch, heights, 16, 16)
 * @stability internal
 */
export function evaluateTerrainVertexCPU(
  frame: Float32Array,
  patch: Float32Array,
  heights: Float32Array,
  col: number,
  row: number,
  worldInstance = 0,
  skirtCode = 0,
): {
  readonly xy: readonly [number, number];
  readonly ecefDelta: readonly [number, number, number];
  readonly local: readonly [number, number, number];
  readonly shade: number;
  readonly uv: readonly [number, number];
  readonly light: readonly [number, number];
} {
  const f = Math.fround;
  const isNorthCap = skirtCode === NORTH_POLAR_CAP_CODE;
  const isSouthCap = skirtCode === SOUTH_POLAR_CAP_CODE;
  const isPolarCap = isNorthCap || isSouthCap;
  const segU = Math.trunc(patch[27]);
  const rawRow = row;
  const surfaceRow = isPolarCap ? (isSouthCap ? segU : 0) : rawRow;
  const invSeg = f(patch[7]);
  const uTex = f(f(col) * invSeg);
  const vTex = f(f(surfaceRow) * invSeg);
  const skirtActive = skirtCode > 0.5 && skirtCode < 4.5 && frame[40] >= SKIRT_OPAQUE_THRESHOLD && frame[31] > 0;
  const flare = skirtActive ? f(SKIRT_OUTWARD_FLARE) : f(0);
  const u = f(uTex + (skirtCode === 3 ? f(-flare) : skirtCode === 4 ? flare : f(0)));
  const v = f(vTex + (skirtCode === 1 ? f(-flare) : skirtCode === 2 ? flare : f(0)));
  const stride = segU + 3;
  const sampleIdx = (surfaceRow + 1) * stride + (col + 1);
  const exag = f(frame[52]);
  const skirtDrop = skirtActive
    ? f(Math.max(SKIRT_MIN_DROP_M, Math.min(SKIRT_MAX_DROP_M, f(f(patch[4]) * f(SKIRT_DROP_FRACTION)))))
    : f(0);
  const poleFrac = isPolarCap ? f(f(rawRow) / f(POLAR_CAP_RINGS)) : f(0);
  const baseH = isPolarCap
    ? f(f(heights[sampleIdx]) + f(f(f(patch[21]) - f(heights[sampleIdx])) * poleFrac))
    : f(heights[sampleIdx]);
  const hExag = f(f(baseH * exag) - skirtDrop);

  const isGeo = patch[6] > 0.5;
  const sinLonC = f(patch[16]);
  const cosLonC = f(patch[17]);
  const sinLatC = f(patch[18]);
  const cosLatC = f(patch[19]);
  const dLon = f(f(u - f(0.5)) * f(patch[20]));
  let dLat = f(0);
  if (isPolarCap) {
    const capSign = f(isSouthCap ? -1 : 1);
    const capLat = f(capSign * f(f(MAX_LAT_RAD) + f(f(f(Math.PI * 0.5) - f(MAX_LAT_RAD)) * poleFrac)));
    dLat = f(capLat - f(patch[22]));
  } else if (isGeo) {
    dLat = f(f(f(0.5) - v) * f(patch[21]));
  } else {
    const dY = f(f(f(0.5) - v) * f(f(patch[5]) / f(WGS84_A)));
    const sh = f(Math.sinh(dY));
    const shHalf = f(Math.sinh(f(dY * f(0.5))));
    const chm1 = f(f(2) * f(shHalf * shHalf));
    const num = f(f(f(sinLatC * cosLatC) * chm1) + f(cosLatC * sh));
    const den = f(f(1) + f(f(sinLatC * sinLatC) * chm1) + f(sinLatC * sh));
    dLat = f(Math.atan2(num, den));
  }

  const sL = f(Math.sin(dLon));
  const sLh = f(Math.sin(f(dLon * f(0.5))));
  const cL1 = f(f(-2) * f(sLh * sLh));
  const sB = f(Math.sin(dLat));
  const sBh = f(Math.sin(f(dLat * f(0.5))));
  const cB1 = f(f(-2) * f(sBh * sBh));

  let dSinLat = f(f(sinLatC * cB1) + f(cosLatC * sB));
  let dCosLat = f(f(cosLatC * cB1) - f(sinLatC * sB));
  const dSinLon = f(f(sinLonC * cL1) + f(cosLonC * sL));
  const dCosLon = f(f(cosLonC * cL1) - f(sinLonC * sL));

  let sinLat = f(Math.max(-1, Math.min(1, f(sinLatC + dSinLat))));
  let cosLat = f(Math.max(0, f(cosLatC + dCosLat)));
  const sinLon = f(sinLonC + dSinLon);
  const cosLon = f(cosLonC + dCosLon);

  const latApprox = f(f(patch[22]) + dLat);
  const isExactPole = (isGeo && Math.abs(latApprox) >= f(POLE_SNAP_RAD)) ||
    (isPolarCap && rawRow >= POLAR_CAP_RINGS - 0.5);
  if (isExactPole) {
    const sgn = f(isPolarCap ? (isSouthCap ? -1 : 1) : (latApprox >= 0 ? 1 : -1));
    dSinLat = f(sgn - sinLatC);
    dCosLat = f(-cosLatC);
    sinLat = sgn;
    cosLat = f(0);
  }

  const worldWidth = f(EARTH_CIRCUMFERENCE);
  const dxMerc = f(f(u - f(0.5)) * f(patch[4]));
  let dyMerc = f(f(f(0.5) - v) * f(patch[5]));
  if (isGeo) {
    const sinMax = f(SIN_MAX_LAT);
    const cosMax = f(COS_MAX_LAT);
    const insideV = Math.abs(latApprox) < f(MAX_LAT_RAD);
    const insideC = Math.abs(f(patch[22])) < f(MAX_LAT_RAD);
    const sV = insideV ? sinLat : f(latApprox >= 0 ? sinMax : -sinMax);
    const cV = insideV ? cosLat : cosMax;
    const sC = insideC ? sinLatC : f(f(patch[22]) >= 0 ? sinMax : -sinMax);
    const cC = insideC ? cosLatC : cosMax;
    const dS = insideV && insideC ? dSinLat : f(sV - sC);
    const denom = f(f(0.5) * f(f(cV * cV) + f(cC * cC) + f(dS * dS)));
    const arg = f(Math.max(-0.999999, Math.min(0.999999, f(dS / f(Math.max(1e-6, denom))))));
    const a2 = f(arg * arg);
    const yV = f(f(sV >= 0 ? 1 : -1) * f(Math.log(f(f(1 + Math.abs(sV)) / f(Math.max(1e-6, cV))))));
    const yC = f(f(sC >= 0 ? 1 : -1) * f(Math.log(f(f(1 + Math.abs(sC)) / f(Math.max(1e-6, cC))))));
    const dNorm = Math.abs(arg) < f(ATANH_TAYLOR_THRESHOLD)
      ? f(arg * f(f(1) + f(a2 * f(f(0.33333334) + f(a2 * f(0.2))))))
      : f(yV - yC);
    dyMerc = f(f(WGS84_A) * dNorm);
  }

  const mercBaseX = f(f(f(patch[0]) - f(frame[16])) + f(f(patch[2]) - f(frame[18])));
  const mercBaseY = f(f(f(patch[1]) - f(frame[17])) + f(f(patch[3]) - f(frame[19])));
  let xyX = f(mercBaseX + dxMerc);
  const xyY = f(mercBaseY + dyMerc);
  const curve = f(frame[27]);
  const upW = f(frame[39]);
  if (curve > 0 && curve < 1) {
    xyX = f(xyX - f(Math.round(f(xyX / worldWidth)) * worldWidth));
    const rearT = Math.max(0, Math.min(1, (0.5 - Math.abs(xyX) / worldWidth) / (upW || 1)));
    const rear = f(rearT * rearT * (3 - 2 * rearT));
    const capT = Math.max(0, Math.min(1, cosLat / COS_MAX_LAT));
    const cap = f(capT * capT * (3 - 2 * capT));
    xyX = f(xyX * f(rear * cap));
  } else if (curve === 0 && upW > 0) {
    const firstWorld = f(Math.floor(f(f(frame[56]) - f(frame[57]) - f(patch[26]))) + 1);
    const shift = f(firstWorld + f(worldInstance));
    const widthLow = f(WORLD_WIDTH_LOW);
    xyX = f(
      f(f(patch[0]) + f(f(shift * worldWidth) - f(frame[16]))) +
      f(f(patch[2]) + f(f(shift * widthLow) - f(frame[18]))) +
      dxMerc,
    );
  } else {
    const anchor = f(f(patch[23]) - f(frame[16]));
    xyX = f(xyX - f(Math.round(f(anchor / worldWidth)) * worldWidth));
  }

  const e2 = f(WGS84_E2);
  const rN = f(1 / Math.sqrt(f(1 - f(f(e2 * sinLat) * sinLat))));
  const rNc = f(patch[15]);
  const Nc = f(patch[11]);
  const N = f(f(WGS84_A) * rN);
  const dN = f(
    f(f(f(f(f(f(f(f(WGS84_A) * rN) * rN) * rNc) * rNc) * e2) * dSinLat) * f(sinLat + sinLatC)) /
    f(rN + rNc),
  );
  const pC = f(Nc * cosLatC);
  const dP = f(f(dN * cosLat) + f(Nc * dCosLat));

  const dEX = f(f(dP * cosLon) + f(pC * dCosLon) + f(f(hExag * cosLat) * cosLon));
  const dEY = f(f(dP * sinLon) + f(pC * dSinLon) + f(f(hExag * cosLat) * sinLon));
  const dEZ = f(f(f(1 - e2) * f(f(dN * sinLat) + f(Nc * dSinLat))) + f(hExag * sinLat));

  const deltaX = isExactPole
    ? f(f(f(0) - f(frame[20])) + f(f(0) - f(frame[24])))
    : f(f(f(patch[8]) - f(frame[20])) + f(f(patch[12]) - f(frame[24])) + dEX);
  const deltaY = isExactPole
    ? f(f(f(0) - f(frame[21])) + f(f(0) - f(frame[25])))
    : f(f(f(patch[9]) - f(frame[21])) + f(f(patch[13]) - f(frame[25])) + dEY);
  const deltaZ = isExactPole
    ? f(f(f(f(sinLat * f(WGS84_B_HI)) - f(frame[22])) + f(f(sinLat * f(WGS84_B_LO)) - f(frame[26]))) + f(sinLat * hExag))
    : f(f(f(patch[10]) - f(frame[22])) + f(f(patch[14]) - f(frame[26])) + dEZ);

  const flatX = f(xyX * f(frame[23]));
  const flatY = f(xyY * f(frame[23]));
  const flatZ = f(hExag * f(frame[31]));
  const globeX = f(f(deltaX * f(frame[28])) + f(deltaY * f(frame[29])) + f(deltaZ * f(frame[30])));
  const globeY = f(f(deltaX * f(frame[32])) + f(deltaY * f(frame[33])) + f(deltaZ * f(frame[34])));
  const globeZ = f(f(deltaX * f(frame[36])) + f(deltaY * f(frame[37])) + f(deltaZ * f(frame[38])));
  const localX = f(flatX + f(f(globeX - flatX) * curve));
  const localY = f(flatY + f(f(globeY - flatY) * curve));
  const localZ = f(f(flatZ + f(f(globeZ - flatZ) * curve)) - f(frame[43]));

  let shade = f(1);
  if (!isPolarCap && frame[55] > 0.5 && cosLat > f(HILLSHADE_COS_EPSILON)) {
    const dx = f(f(patch[24]) * f(N * cosLat));
    const dLatSpan = isGeo ? f(f(2) * f(patch[25])) : f(f(f(2) * f(patch[25])) * cosLat);
    const dy = f(f(f(dLatSpan * N) * f(1 - e2)) * f(rN * rN));
    if (dx > 0 && dy > 0) {
      const hW = f(f(heights[sampleIdx - 1]) * exag);
      const hE = f(f(heights[sampleIdx + 1]) * exag);
      const hN = f(f(heights[sampleIdx - stride]) * exag);
      const hS = f(f(heights[sampleIdx + stride]) * exag);
      const nx = f(f(hW - hE) / f(f(2) * dx));
      const ny = f(f(hS - hN) / dy);
      const diffuse = f(
        Math.max(0, f(f(nx * f(frame[48])) + f(ny * f(frame[49])) + f(frame[50]))) /
        f(Math.sqrt(f(f(nx * nx) + f(ny * ny) + f(1)))),
      );
      const ambient = f(frame[53]);
      shade = f(f(ambient + f(f(1 - ambient) * f(diffuse / f(frame[51])))) * f(frame[54]));
    }
  }

  const normRawX = f(cosLat * cosLon);
  const normRawY = f(cosLat * sinLon);
  const normRawZ = sinLat;
  const normLen = f(Math.sqrt(f(f(normRawX * normRawX) + f(normRawY * normRawY) + f(normRawZ * normRawZ))));
  const normalX = f(normRawX / normLen);
  const normalY = f(normRawY / normLen);
  const normalZ = f(normRawZ / normLen);
  const invRange = f(Math.sqrt(f(f(f(frame[3]) * f(frame[3])) + f(f(frame[7]) * f(frame[7])) + f(f(frame[11]) * f(frame[11])))));
  const backLen = f(Math.sqrt(f(f(f(frame[2]) * f(frame[2])) + f(f(frame[6]) * f(frame[6])) + f(f(frame[10]) * f(frame[10])))));
  const backX = f(f(frame[2]) / backLen);
  const backY = f(f(frame[6]) / backLen);
  const backZ = f(f(frame[10]) / backLen);
  const toEyeX = f(backX - f(localX * invRange));
  const toEyeY = f(backY - f(localY * invRange));
  const toEyeZ = f(backZ - f(localZ * invRange));
  const toEyeLen = f(Math.sqrt(f(f(toEyeX * toEyeX) + f(toEyeY * toEyeY) + f(toEyeZ * toEyeZ))));
  const viewX = toEyeLen > ATMO_VIEW_EPSILON ? f(toEyeX / toEyeLen) : backX;
  const viewY = toEyeLen > ATMO_VIEW_EPSILON ? f(toEyeY / toEyeLen) : backY;
  const viewZ = toEyeLen > ATMO_VIEW_EPSILON ? f(toEyeZ / toEyeLen) : backZ;
  const normalEnuX = f(f(normalX * f(frame[28])) + f(normalY * f(frame[29])) + f(normalZ * f(frame[30])));
  const normalEnuY = f(f(normalX * f(frame[32])) + f(normalY * f(frame[33])) + f(normalZ * f(frame[34])));
  const normalEnuZ = f(f(normalX * f(frame[36])) + f(normalY * f(frame[37])) + f(normalZ * f(frame[38])));
  const facing = f(Math.max(0, Math.min(1, f(f(normalEnuX * viewX) + f(normalEnuY * viewY) + f(normalEnuZ * viewZ)))));
  const eyeDist = invRange > ATMO_INV_RANGE_EPSILON ? f(toEyeLen / invRange) : f(ATMO_ORTHO_FALLBACK_DIST_M);
  const fadeT = f(Math.max(0, Math.min(1, f(f(eyeDist - f(ATMO_FADE_NEAR_M)) / f(f(ATMO_FADE_FAR_M) - f(ATMO_FADE_NEAR_M))))));
  const atmoFade = f(f(fadeT * fadeT) * f(3 - f(2 * fadeT)));
  const sunDot = f(Math.max(0, f(f(normalX * f(frame[44])) + f(normalY * f(frame[45])) + f(normalZ * f(frame[46])))));
  const sunLight = f(f(1) + f(f(f(f(0.58) + f(f(0.55) * sunDot)) - f(1)) * curve));
  const rimLight = f(f(f(f(Math.pow(f(1 - facing), ATMO_RIM_EXPONENT)) * f(ATMO_RIM_STRENGTH)) * atmoFade) * f(curve * f(frame[41])));

  return {
    xy: [xyX, xyY],
    ecefDelta: [deltaX, deltaY, deltaZ],
    local: [localX, localY, localZ],
    shade,
    uv: [f(f(uTex * f(patch[28])) + f(patch[29])), f(f(vTex * f(patch[28])) + f(patch[30]))],
    light: [sunLight, rimLight],
  };
}

/**
 * Register the modular GPU vertex-displacement terrain WGSL modules with ShaderAssembler
 * and asynchronously retrieve/prewarm the cached Reversed-Z render pipeline.
 * @param services Shared L1/L2 device services.
 * @returns Compiled WebGPU render pipeline whose @group(3) matches `UnifiedDraw.textureGroup`.
 * @example const pipeline = await unifiedTerrainPipeline(services)
 * @stability internal
 */
export function unifiedTerrainPipeline(services: RenderResourceServices): Promise<GPURenderPipeline> {
  const assembler = services.shaderAssembler;
  if (!assembler.getModule('style', TERRAIN_PIPELINE_KEY)) {
    assembler.registerRenderTemplate({
      id: TERRAIN_PIPELINE_KEY,
      vertexCode: TERRAIN_VERTEX_TEMPLATE,
      fragmentCode: TERRAIN_FRAGMENT_TEMPLATE,
    });
    assembler.registerModule({
      type: 'projection',
      id: TERRAIN_PIPELINE_KEY,
      wgslCode: TERRAIN_PROJECTION_MODULE,
    });
    assembler.registerModule({
      type: 'geometry',
      id: TERRAIN_PIPELINE_KEY,
      wgslCode: TERRAIN_GEOMETRY_MODULE,
    });
    assembler.registerModule({
      type: 'style',
      id: TERRAIN_PIPELINE_KEY,
      wgslCode: TERRAIN_STYLE_MODULE,
    });
  }

  const over: GPUBlendComponent = {
    operation: 'add',
    srcFactor: 'one',
    dstFactor: 'one-minus-src-alpha',
  };
  return services.pipelineCache.getOrCreateAsync({
    shaderVariant: {
      template: TERRAIN_PIPELINE_KEY,
      projection: TERRAIN_PIPELINE_KEY,
      geometry: TERRAIN_PIPELINE_KEY,
      style: TERRAIN_PIPELINE_KEY,
      features: [],
    },
    topology: 'triangle-list',
    cullMode: 'none',
    depthCompare: 'greater-equal',
    depthWriteEnabled: true,
    depthFormat: 'depth32float',
    colorFormat: 'rgba8unorm',
    sampleCount: 1,
    colorTargets: [
      { format: 'rgba8unorm', blend: { color: over, alpha: over } },
      { format: 'rgba8unorm', writeMask: GPUColorWrite.ALL },
    ],
    vertexBuffers: [
      {
        arrayStride: 8,
        attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
      },
    ],
    bindGroupLayouts: [
      {
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform', minBindingSize: TERRAIN_FRAME_FLOATS * 4 },
          },
        ],
      },
      {
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'read-only-storage', minBindingSize: 4 },
          },
        ],
      },
      {
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX,
            buffer: { type: 'uniform', minBindingSize: TERRAIN_PATCH_FLOATS * 4 },
          },
        ],
      },
      {
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        ],
      },
    ],
  });
}

/**
 * Shared static indexed grid cache owned per terrain renderer. Every tile with the same
 * subdivision count (e.g. `segments = 32`, 20.5 KB total) reuses the exact same vertex and
 * index buffers via L1 BufferPool.
 * @example const grids = new TerrainGridGeometry(services)
 * @stability internal
 */
export class TerrainGridGeometry {
  private readonly services: RenderResourceServices;
  private readonly cache = new Map<number, TerrainGridLease>();
  private disposed = false;

  /**
   * Create a static grid geometry cache backed by L1 services.
   * @param services L1 allocation and upload services.
   * @example new TerrainGridGeometry(services)
   */
  constructor(services: RenderResourceServices) {
    this.services = services;
  }

  /**
   * Acquire or reuse the shared static indexed grid for `segments`.
   * @param segments Grid cells along each tile edge.
   * @returns Resident vertex/index buffer handles and topology metadata.
   * @example const grid = grids.get(32)
   * @stability internal
   */
  get(segments: number): TerrainGridLease {
    if (this.disposed) {
      throw new GeoForgeError(
        GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
        'TerrainGridGeometry has been destroyed.',
        { segments },
      );
    }
    const existing = this.cache.get(segments);
    if (existing) return existing;

    const {
      vertices: vertData,
      indices: idxData,
      indexFormat,
      indexCount,
      northCapFirstIndex,
      northCapIndexCount,
      southCapFirstIndex,
      southCapIndexCount,
    } = buildTerrainGridBuffers(segments);
    const vertices = this.services.uploader.uploadBuffer(
      vertData,
      GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      `terrain-grid-v-${segments}`,
    );
    let indices: BufferLease;
    try {
      indices = this.services.uploader.uploadBuffer(
        idxData,
        GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        `terrain-grid-i-${segments}`,
      );
    } catch (cause) {
      this.services.bufferPool.release(vertices);
      throw cause;
    }
    const lease: TerrainGridLease = {
      segments,
      vertices,
      indices,
      indexFormat,
      indexCount,
      northCapFirstIndex,
      northCapIndexCount,
      southCapFirstIndex,
      southCapIndexCount,
    };
    this.cache.set(segments, lease);
    return lease;
  }

  /**
   * Release all cached static grid vertex/index buffers back to L1 BufferPool.
   * @example grids.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const lease of this.cache.values()) {
      this.services.bufferPool.release(lease.vertices);
      this.services.bufferPool.release(lease.indices);
    }
    this.cache.clear();
  }
}

/**
 * Allocate and upload per-patch GPU storage + uniform resources for one terrain tile.
 * @param device Active WebGPU device.
 * @param services L1 buffer pool and uploader.
 * @param pipeline Compiled GPU terrain displacement pipeline.
 * @param tile XYZ tile coordinate.
 * @param geographic True for 2:1 geographic matrix, false for Web Mercator.
 * @param segments Grid subdivisions along each edge.
 * @param paddedRawHeights `(segments + 3)²` unexaggerated raw heights in metres.
 * @param poleElevation Optional raw unexaggerated elevation at ±90° in metres for Web Mercator polar caps.
 * @returns Resident per-patch GPU handles and bind groups.
 * @example const gpu = createTerrainGpuPatch(device, services, pipeline, tile, false, 32, heights)
 * @stability internal
 */
export function createTerrainGpuPatch(
  device: GPUDevice,
  services: RenderResourceServices,
  pipeline: GPURenderPipeline,
  tile: TileCoord,
  geographic: boolean,
  segments: number,
  paddedRawHeights: Float32Array,
  poleElevation = 0,
): TerrainGpuPatchResources {
  const heightsBuffer = services.bufferPool.acquire(
    paddedRawHeights.byteLength,
    GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    'terrain-heights',
  );
  let paramsBuffer: BufferLease | undefined;
  try {
    services.uploader.writeUniform(heightsBuffer, paddedRawHeights);
    const paramsData = packTerrainPatchParams(
      new Float32Array(TERRAIN_PATCH_FLOATS),
      tile,
      geographic,
      segments,
      [1, 0, 0],
      poleElevation,
    );
    paramsBuffer = services.bufferPool.acquire(
      TERRAIN_PATCH_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      'terrain-patch-params',
    );
    services.uploader.writeUniform(paramsBuffer, paramsData);

    const heightsGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1),
      entries: [{ binding: 0, resource: { buffer: heightsBuffer.buffer, size: paddedRawHeights.byteLength } }],
    });
    const paramsGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(2),
      entries: [{ binding: 0, resource: { buffer: paramsBuffer.buffer, size: TERRAIN_PATCH_FLOATS * 4 } }],
    });

    const numX = (geographic ? Geographic : WebMercator).numX(tile.z);
    return {
      heightsBuffer,
      heightsGroup,
      paramsBuffer,
      paramsGroup,
      paramsData,
      westFrac: tile.x / numX - 0.5,
      eastFrac: (tile.x + 1) / numX - 0.5,
      uvUploadedScale: paramsData[28],
      uvUploadedOffsetX: paramsData[29],
      uvUploadedOffsetY: paramsData[30],
    };
  } catch (cause) {
    services.bufferPool.release(heightsBuffer);
    if (paramsBuffer) services.bufferPool.release(paramsBuffer);
    throw cause instanceof GeoForgeError
      ? cause
      : new GeoForgeError(
          GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
          'Failed to create GPU terrain patch bindings.',
          { tile },
          cause instanceof Error ? cause : undefined,
        );
  }
}

/**
 * Release one GPU terrain patch's storage and uniform buffers back to L1 BufferPool.
 * @param services L1 buffer pool owner.
 * @param gpu Per-patch GPU resource bundle.
 * @example releaseTerrainGpuPatch(services, patch.gpu)
 * @stability internal
 */
export function releaseTerrainGpuPatch(
  services: RenderResourceServices,
  gpu: TerrainGpuPatchResources,
): void {
  services.bufferPool.release(gpu.heightsBuffer);
  services.bufferPool.release(gpu.paramsBuffer);
}

/**
 * Per-layer GPU vertex-displacement terrain renderer. Writes one shared `TerrainFrame`
 * uniform ONCE per frame, binds one shared static indexed grid per segment count, and
 * draws every terrain tile with zero CPU vertex-mesh reconstruction.
 * @example const renderer = new UnifiedTerrainRenderer(device, services, terrainPipeline)
 * @stability internal
 */
export class UnifiedTerrainRenderer {
  private readonly services: RenderResourceServices;
  private readonly pipeline: GPURenderPipeline;
  private readonly grids: TerrainGridGeometry;
  private readonly frameData = new Float32Array(TERRAIN_FRAME_FLOATS);
  private readonly frameUniform: BufferLease;
  private readonly frameGroup: GPUBindGroup;
  private disposed = false;

  /**
   * Allocate the single shared per-frame TerrainFrame uniform and bind group.
   * @param device Active WebGPU device.
   * @param services L1 buffer pool and uploader.
   * @param pipeline Compiled GPU terrain displacement pipeline.
   * @example new UnifiedTerrainRenderer(device, services, pipeline)
   */
  constructor(
    device: GPUDevice,
    services: RenderResourceServices,
    pipeline: GPURenderPipeline,
  ) {
    this.services = services;
    this.pipeline = pipeline;
    this.grids = new TerrainGridGeometry(services);
    this.frameUniform = services.bufferPool.acquire(
      TERRAIN_FRAME_FLOATS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      'terrain-frame-shared',
    );
    try {
      this.frameGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.frameUniform.buffer, size: TERRAIN_FRAME_FLOATS * 4 } }],
      });
    } catch (cause) {
      services.bufferPool.release(this.frameUniform);
      this.grids.destroy();
      throw new GeoForgeError(
        GeoForgeErrorCode.RESOURCE_CREATE_FAILED,
        'Failed to create shared terrain frame bind group.',
        {},
        cause instanceof Error ? cause : undefined,
      );
    }
  }

  /**
   * Encode all GPU vertex-displacement terrain patches in one pipeline batch with a single
   * frame uniform upload and shared static index/vertex buffers.
   * @param pass Active geometry render pass.
   * @param style Current frame projection, camera, and live terrain exaggeration/light.
   * @param opacity Layer opacity in [0, 1].
   * @param patches Published relief patches containing GPU height buffers.
   * @param getTextureGroup Resolver returning `@group(3)` imagery bind group for each patch texture key.
   * @param polarHarmonics Optional 40-float degree-2 North/South polar cap harmonic coefficients.
   * @returns Number of submitted tile draw calls.
   * @example renderer.encode(pass, style, 1, patches, key => cache.get(key)?.draw.textureGroup)
   * @stability internal
   */
  encode(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    opacity: number,
    patches: readonly TerrainGpuDrawablePatch[],
    getTextureGroup: (textureKey: string) => GPUBindGroup | undefined,
    polarHarmonics?: Float32Array,
  ): number {
    if (this.disposed || opacity <= 0 || !patches.length) return 0;

    // Upload TerrainFrame ONCE per frame for all visible terrain patches.
    packTerrainFrameUniform(this.frameData, style, opacity, polarHarmonics);
    this.services.uploader.writeUniform(this.frameUniform, this.frameData);

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.frameGroup);

    const view = style.view;
    const half = view.planarWorldSpan * 0.5;
    const centerFrac = view.origin[0] / EARTH_CIRCUMFERENCE;
    let boundSegments = -1;
    let currentGrid: TerrainGridLease | undefined;
    let drawn = 0;

    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i];
      const gpu = patch.gpu;
      if (!gpu) continue;
      const textureGroup = getTextureGroup(patch.texture);
      if (!textureGroup) continue;

      let instances = 1;
      if (half > 0 && gpu.eastFrac > gpu.westFrac) {
        const first = Math.floor(centerFrac - half - gpu.eastFrac) + 1;
        instances = Math.ceil(centerFrac + half - gpu.westFrac) - first;
        if (instances <= 0) continue;
      }

      // Only write PatchParams when the imagery UV rectangle changed (zero writes on steady frames).
      const uv0 = patch.uv[0];
      const uv1 = patch.uv[1];
      const uv2 = patch.uv[2];
      if (
        gpu.uvUploadedScale !== uv0 ||
        gpu.uvUploadedOffsetX !== uv1 ||
        gpu.uvUploadedOffsetY !== uv2
      ) {
        gpu.paramsData[28] = uv0;
        gpu.paramsData[29] = uv1;
        gpu.paramsData[30] = uv2;
        this.services.uploader.writeUniform(gpu.paramsBuffer, gpu.paramsData);
        gpu.uvUploadedScale = uv0;
        gpu.uvUploadedOffsetX = uv1;
        gpu.uvUploadedOffsetY = uv2;
      }

      if (patch.segments !== boundSegments) {
        currentGrid = this.grids.get(patch.segments);
        pass.setVertexBuffer(0, currentGrid.vertices.buffer);
        pass.setIndexBuffer(currentGrid.indices.buffer, currentGrid.indexFormat);
        boundSegments = patch.segments;
      }

      pass.setBindGroup(1, gpu.heightsGroup);
      pass.setBindGroup(2, gpu.paramsGroup);
      pass.setBindGroup(3, textureGroup);
      pass.drawIndexed(currentGrid!.indexCount, instances);
      // Extend boundary Web Mercator tiles cleanly across ±85.051° → ±90° on curved/morph frames
      // without changing vertex buffers, index buffers, or bind groups (zero cost in 2D/2.5D).
      if (style.curvature > 0) {
        const polarMask = Math.trunc(gpu.paramsData[31]);
        if ((polarMask & 1) !== 0) {
          pass.drawIndexed(
            currentGrid!.northCapIndexCount,
            instances,
            currentGrid!.northCapFirstIndex,
          );
        }
        if ((polarMask & 2) !== 0) {
          pass.drawIndexed(
            currentGrid!.southCapIndexCount,
            instances,
            currentGrid!.southCapFirstIndex,
          );
        }
      }
      drawn++;
    }
    return drawn;
  }

  /**
   * Release the shared frame uniform and all cached static grid buffers.
   * @example renderer.destroy()
   * @stability internal
   */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.services.bufferPool.release(this.frameUniform);
    this.grids.destroy();
  }
}
