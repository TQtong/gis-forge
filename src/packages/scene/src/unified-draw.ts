import type { RenderResourceServices } from '../../runtime/src/index.ts';
import type { UnifiedView } from '../../view-morph/src/index.ts';
import type { TerrainSurfaceSource } from './terrain-surface.ts';
import type { SurfacePatch } from './unified-terrain.ts';
import { WGS84_A, WGS84_E2 } from '../../core/src/geo/ellipsoid.ts';
import { EARTH_CIRCUMFERENCE } from '../../core/src/geo/mercator.ts';
import type { Viewport } from '../../core/src/types/index.ts';
import { UNIFIED_VERTEX_FLOATS } from '../../core/src/algorithm/unified-geometry.ts';
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';
import {
  POLAR_BLEND_END_FRAC,
  POLAR_HARMONICS_FLOATS,
  POLAR_INSET_END_FRAC,
  POLAR_UV_INSET_TEXELS,
} from './polar-cap-harmonics.ts';

/** Per-frame uniform size: 56 floats (mat4 + 10 vec4s) + 40 floats (North/South polar harmonics). */
const FLOATS = 56 + POLAR_HARMONICS_FLOATS;
const KEY = 'unified-geodetic-v1';
const DRAPED_KEY = 'unified-cartography-v1';
/** Cosine at the Web Mercator cutoff (~0.08626673833), defining the polar tangent disk radius. */
const COS_MAX_LAT = 0.08626673833;
/** Guard against zero-radius division when deriving normalized polar tangent disk coordinates. */
const INV_COS_MAX_LAT = 1 / COS_MAX_LAT;
/** WGS84 1 - e² factor converting ECEF position to exact outward geodetic surface normal. */
const WGS84_ONE_MINUS_E2 = 1 - WGS84_E2;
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
/**
 * Slope-safe reversed-Z billboard depth bias multiplier for terrain-clamped circles.
 * At radius 8 px / height 800 px (`screen.y * r = 0.02`), `3.5 * 0.02 = 0.07` (~6.5% eye distance)
 * clears steep 1.8× exaggerated mountain cliffs across the full circle disk while keeping
 * distant intervening ridges capable of occluding the marker.
 */
const TERRAIN_CIRCLE_BIAS_SCALE = 3.5;
/** Maximum hardware anisotropic filtering ratio for oblique 2.5D/3D imagery (WebGPU standard cap: 16). */
const MAX_IMAGERY_ANISOTROPY = 16;

/** Per-device cached WebGPU samplers shared across UnifiedDraw tile instances. */
interface DeviceSamplerCache {
  /** Trilinear + 16x anisotropic clamped sampler shared by all raster imagery tiles. */
  imagery?: GPUSampler;
  /** Bilinear sampler shared by 1x1 white solid vector/cartography batches. */
  solid?: GPUSampler;
}

/** WeakMap keyed by GPUDevice so cached samplers release automatically after device loss or recreation. */
const DEVICE_SAMPLERS = new WeakMap<GPUDevice, DeviceSamplerCache>();

/**
 * Acquire or lazily create a device-scoped WebGPU sampler for UnifiedDraw batches.
 * Sharing samplers per GPUDevice eliminates per-tile `createSampler()` churn during 2D/3D streaming
 * while preserving exact isolation across distinct or rebuilt GPUDevice instances.
 * @param device Active WebGPU device owning the sampler.
 * @param isImagery True for raster imagery tiles (trilinear + 16x anisotropic clamp-to-edge); false for solid vector batches.
 * @returns Shared GPUSampler bound to `device`.
 * @example acquireSharedSampler(device, true)
 */
function acquireSharedSampler(device: GPUDevice, isImagery: boolean): GPUSampler {
  let entry = DEVICE_SAMPLERS.get(device);
  if (!entry) {
    entry = {};
    DEVICE_SAMPLERS.set(device, entry);
  }
  if (isImagery) {
    if (!entry.imagery) {
      // Raster imagery enables trilinear mipmapping + 16x hardware anisotropic filtering with
      // clamp-to-edge borders (aligned with CesiumJS) to prevent oblique horizon aliasing & smearing.
      entry.imagery = device.createSampler({
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: MAX_IMAGERY_ANISOTROPY,
      });
    }
    return entry.imagery;
  }
  if (!entry.solid) {
    entry.solid = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  }
  return entry.solid;
}
const VERTEX = `
struct VertexInput {
  @builtin(instance_index) world: u32,
  @location(0) merc: vec4f,
  @location(1) hi: vec3f,
  @location(2) lo: vec3f,
  @location(3) elevation: f32,
  @location(4) color: vec4f,
  @location(5) token: f32,
  @location(6) extra: vec4f,
}
struct VertexOutput {
  @builtin(position) clipPosition: vec4f,
  @location(0) color: vec4f,
  @location(1) extra: vec4f,
  @location(2) @interpolate(flat) token: u32,
  @location(3) light: vec2f,
  @location(4) polarDisk: vec3f,
}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(i:VertexInput)->VertexOutput { return processVertex(i); }
`;
const FRAME = `
struct Frame {
  vp: mat4x4f,
  merc: vec4f,
  hiScale: vec4f,
  loCurve: vec4f,
  east: vec4f,
  north: vec4f,
  up: vec4f,
  screen: vec4f,
  style: vec4f,
  sun: vec4f,
  textureUV: vec4f,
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
@group(0) @binding(0) var<uniform> frame:Frame;
`;
const PROJECTION =
  FRAME +
  `
@group(1) @binding(0) var<storage,read> selectedBits:array<u32>;
fn projectPosition(worldPos:vec3f)->vec4f { return frame.vp * vec4f(worldPos, 1); }
`;
/**
 * Share the vertex transform while carrying local metres for draped lines and fills.
 * @param draped True for the cartographic surface variant.
 * @returns Geometry module for ShaderAssembler.
 * @example geometryModule(false)
 */
function geometryModule(draped: boolean): string {
  return `
fn processVertex(i:VertexInput)->VertexOutput {
  // A flat tile wraps as a unit. While bending, its shared edges must agree
  // even when the neighbouring tile belongs to the other Mercator world copy.
  let worldWidth=${EARTH_CIRCUMFERENCE};
  // Exact outward WGS84 geodetic normal in ECEF, shared by polar taper, sun shading, and limb scattering.
  let geoNormal=normalize(vec3f(i.hi.xy,i.hi.z/${WGS84_ONE_MINUS_E2}));
  var xy=(i.merc.xy-frame.merc.xy)+(i.merc.zw-frame.merc.zw);
  if (frame.loCurve.w>0.0 && frame.loCurve.w<1.0) {
    xy.x-=round(xy.x/worldWidth)*worldWidth;
    // Match the angular interval used by CPU projection and inverse picking.
    let rear=smoothstep(0.0,frame.up.w,0.5-abs(xy.x)/worldWidth);
    // Recover geodetic cos(latitude) from the WGS84 surface normal.
    // cos(atan(sinh(pi))) is the cosine at the Web Mercator cutoff.
    let cap=smoothstep(0.0,0.08626673833,length(geoNormal.xy));
    xy.x*=rear*cap;
  } else if (frame.loCurve.w==0.0 && frame.up.w>0.0) {
    // 栅格实例对应规范瓦片的整周偏移。要素以最近副本为基准，保留同一个拾取 ID。
    var shift=frame.textureUV.w+f32(i.world);
    if (i.extra.z!=2.0) { shift-=round(xy.x/worldWidth); }
    // 分别平移高低位再减中心，避免日期线两侧在大缩放级别先相减丢掉米级尾数。
    let widthLow=${EARTH_CIRCUMFERENCE - Math.fround(EARTH_CIRCUMFERENCE)};
    xy.x=(i.merc.x+(shift*worldWidth-frame.merc.x))+(i.merc.z+(shift*widthLow-frame.merc.z));
  } else {
    let anchor=select(xy.x,i.extra.w-frame.merc.x,i.extra.z==2.0);
    xy.x-=round(anchor/worldWidth)*worldWidth;
  }
  let delta=(i.hi-frame.hiScale.xyz)+(i.lo-frame.loCurve.xyz);
  let height=i.elevation*frame.east.w;
  let flat=vec3f(xy*frame.hiScale.w,height);
  let globe=vec3f(dot(delta,frame.east.xyz),dot(delta,frame.north.xyz),dot(delta,frame.up.xyz));
  var local=mix(flat,globe,frame.loCurve.w);
  // The relief mesh stores absolute elevations. Centre its ENU height on the
  // viewed ground so a close camera cannot descend beneath a high plateau.
  local.z-=frame.sun.w;
  // Preserve pre-shadow surface coordinates so atmosphere rim evaluates on the true ellipsoid surface.
  let surfaceLocal=local;
  // The shadow is projected onto the local tangent plane. It never writes picking IDs.
  if (frame.style.w>0.0) {
    local.x-=height*dot(frame.sun.xyz,frame.east.xyz)*0.85;
    local.y-=height*dot(frame.sun.xyz,frame.north.xyz)*0.85;
    local.z-=height;
  }
  var clip=projectPosition(local);
  // Billboards keep the anchor depth. Lines and fills apply this bias once,
  // after solving the ellipsoid intersection in the fragment stage.
  if (i.extra.z==1.0 && frame.screen.w>0.0 && clip.w>0.0) {
    clip.z=min(clip.w,clip.z*(1.0+frame.screen.w*(0.4+max(0.0,i.elevation))));
  }
  let marker=i.extra.z==3.0;
  if (marker!=(frame.screen.z>0.0)) {
    clip=vec4f(0,0,-1,1);
  }
  if (marker || i.extra.z==1.0) {
    clip.x+=i.extra.x*i.extra.w*frame.screen.x*clip.w;
    clip.y+=i.extra.y*i.extra.w*frame.screen.y*clip.w;
    // A screen-facing symbol intersects the near slope of tilted ground.
    // Terrain-clamped circles carry a negative slope-bias scale in frame.north.w
    // (disjoint from the positive WGS84 prime vertical radius used by draped lines/fills).
    if ((marker || frame.screen.w > 0.0 || (i.extra.z == 1.0 && frame.north.w < 0.0)) && clip.w > 0.0) {
      let slopeScale = select(1.0, -frame.north.w, i.extra.z == 1.0 && frame.north.w < 0.0);
      let bias = slopeScale * frame.screen.y * i.extra.w * frame.east.w;
      clip.z = min(clip.w, clip.z * (1.0 + bias));
    }
  }
  var output:VertexOutput;
  output.clipPosition=clip;
  let token=u32(i.token);
  output.token=select(0u,token+u32(frame.style.x),token>0u);
  output.extra=${draped ? 'vec4f(local,i.elevation)' : 'i.extra'};
  if (i.extra.z==2.0) {
    output.extra.x=i.extra.x*frame.textureUV.x+frame.textureUV.y;
    output.extra.y=i.extra.y*frame.textureUV.x+frame.textureUV.z;
    // The longitude wrap anchor is consumed above. Reuse this channel to
    // interpolate cos(geodetic latitude) for a geographic polar underlay.
    output.extra.w=select(0.0,length(geoNormal.xy),frame.screen.z<0.0);
  }
  let selected=(selectedBits[token>>5u] & (1u<<(token&31u)))!=0u;
  let chosen=mix(vec3f(0.97,0.31,0.06),vec3f(1.0,0.8,0.25),i.color.r);
  output.color=vec4f(select(i.color.rgb,chosen,selected),i.color.a*frame.style.y);
  if (frame.style.w>0.0) { output.color=vec4f(0.05,0.12,0.18,0.19*frame.east.w); }
  // Reconstruct the exact vertex-to-eye view ray in local ENU from frame.vp:
  // row 2 carries -forward * depthSlope (always positive slope), row 3 carries forward * (perspective / range).
  // Thus toEye = backDir - surfaceLocal * invRange points from each vertex toward the real pinhole (or -forward in ortho).
  let invRange=length(vec3f(frame.vp[0].w,frame.vp[1].w,frame.vp[2].w));
  let backDir=normalize(vec3f(frame.vp[0].z,frame.vp[1].z,frame.vp[2].z));
  let toEye=backDir-surfaceLocal*invRange;
  let toEyeLen=length(toEye);
  let viewDirEnu=select(backDir,toEye/toEyeLen,toEyeLen>${ATMO_VIEW_EPSILON});
  let normalEnu=vec3f(dot(geoNormal,frame.east.xyz),dot(geoNormal,frame.north.xyz),dot(geoNormal,frame.up.xyz));
  let facing=clamp(dot(normalEnu,viewDirEnu),0.0,1.0);
  let eyeDist=select(f32(${ATMO_ORTHO_FALLBACK_DIST_M}),toEyeLen/invRange,invRange>${ATMO_INV_RANGE_EPSILON});
  let atmoFade=smoothstep(f32(${ATMO_FADE_NEAR_M}),f32(${ATMO_FADE_FAR_M}),eyeDist);
  output.light=vec2f(mix(1.0,0.58+0.55*max(0.0,dot(geoNormal,frame.sun.xyz)),frame.loCurve.w),
    pow(1.0-facing,${ATMO_RIM_EXPONENT})*${ATMO_RIM_STRENGTH}*atmoFade*frame.loCurve.w*frame.style.z);
  // Normalized polar tangent disk coordinates (X, Y) in [-1, 1] inside ±85.0511° → ±90° and hemisphere sign Z.
  // Passing continuous Cartesian disk coordinates instead of angles keeps fragment interpolation C∞-smooth across ±180°.
  output.polarDisk=vec3f(geoNormal.xy*f32(${INV_COS_MAX_LAT}),sign(geoNormal.z));
  return output;
}
`;
}

/** Only the draped variant writes fragment depth. Meshes and imagery retain early Z.
 * @param draped Whether this template targets cartographic lines and fills.
 * @returns ShaderAssembler fragment template with matching colour and pick outputs.
 * @example fragmentTemplate(true)
 */
function fragmentTemplate(draped: boolean): string {
  return `
struct FragmentInput {
  @location(0) color: vec4f,
  @location(1) extra: vec4f,
  @location(2) @interpolate(flat) token: u32,
  @location(3) light: vec2f,
  @location(4) polarDisk: vec3f,
}
struct Pixel {
  @location(0) color: vec4f,
  @location(1) identity: vec4f,
  ${draped ? '@builtin(frag_depth) depth: f32,' : ''}
}
{{STYLE_MODULE}}
@fragment fn fs_main(i:FragmentInput)->Pixel {
  let color=computeColor(i);
  if (color.a<=0.002) {discard;}
  let id=i.token;
  let identity=vec4f(f32(id&255u),f32((id>>8u)&255u),f32((id>>16u)&255u),255)/255.0;
  return Pixel(vec4f(color.rgb*color.a,color.a),identity${draped ? ',cartographicDepth(i.extra)' : ''});
}
`;
}
const DRAPED_STYLE =
  FRAME +
  `
fn computeColor(i:FragmentInput)->vec4f { return i.color; }

// In the origin's ENU frame, WGS84 is p.Q.p + 2*N*p.z = 0.
// Q is the ECEF ellipsoid metric rotated into ENU. Using relative metres
// avoids subtracting two Earth-sized squares at street scale.
fn metric(u:vec3f,v:vec3f)->f32 {
  let pole=vec3f(frame.east.z,frame.north.z,frame.up.z);
  return dot(u,v)+${WGS84_E2 / (1 - WGS84_E2)}*dot(u,pole)*dot(v,pole);
}
fn cartographicDepth(surface:vec4f)->f32 {
  let p=surface.xyz;
  let vp=frame.vp;
  let forward=-normalize(vec3f(vp[0].z,vp[1].z,vp[2].z));
  // The homogeneous W row gives the reciprocal focal distance, zero for ortho.
  let d=forward+p*length(vec3f(vp[0].w,vp[1].w,vp[2].w));
  let n=frame.north.w;
  let bend=frame.loCurve.w;
  let h=surface.w*frame.east.w;
  // Intersect the pixel ray p+t*d with the reference surface at style height.
  // Scaling the quadratic term gives the plane at zero and WGS84 at one.
  // The linear height term is for low-relief map annotations, not terrain.
  let a=bend*metric(d,d);
  let b=bend*metric(p,d)+n*d.z;
  let c=bend*metric(p,p)+2.0*n*(p.z-h);
  let disc=b*b-a*c;
  // Reject the far side instead of draping hidden features onto the near side.
  if (b>=0.0 || disc<0.0) { discard; }
  let t=c/(sqrt(disc)-b);
  let clip=vp*vec4f(p+t*d,1);
  if (clip.w<=0.0 || clip.z<0.0 || clip.z>clip.w) { discard; }
  let bias=frame.screen.w*(0.4+max(0.0,surface.w));
  return min(1.0,clip.z/clip.w*(1.0+bias));
}
`;
const STYLE =
  FRAME +
  `
@group(3) @binding(0) var imagery: texture_2d<f32>;
@group(3) @binding(1) var linearSampler: sampler;
fn computeColor(i:FragmentInput)->vec4f {
  let uv=i.extra.xy;
  // Compute explicit screen-space UV gradients in uniform control flow (WGSL §12.5.1) so
  // textureSampleGrad enables full hardware trilinear mipmapping + 16x anisotropic filtering
  // inside non-uniform branches without horizon smearing at steep 2.5D/3D pitch angles.
  let uvDx=dpdx(uv);
  let uvDy=dpdy(uv);
  let footprint=abs(uvDx)+abs(uvDy);
  // Perspective interpolation can shift a constant floating-point tag by one ULP.
  if (i.extra.z>2.5) {
    let d=length(uv);
    let disc=1.0-smoothstep(0.62,0.7,d);
    let ring=1.0-smoothstep(0.92,1.0,d);
    let rgb=mix(vec3f(1),vec3f(1.0,0.39,0.06),1.0-smoothstep(0.4,0.5,d));
    return vec4f(rgb,0.26*ring+0.74*disc);
  }
  if (i.extra.z>1.5) {
    // A narrow overlap at the Web Mercator limit absorbs chord differences
    // between the two tiling schemes. Both caps keep their real scene depth.
    if (i.extra.w>0.08665) {discard;}
    var sampleUv=uv;
    let isNorth=i.polarDisk.z>=0.0;
    let c0=select(frame.polarSouth0,frame.polarNorth0,isNorth);
    let radial=length(i.polarDisk.xy);
    var blend=0.0;
    if (c0.w>0.5 && frame.loCurve.w>0.0 && radial<1.0) {
      let poleFrac=1.0-radial;
      let texDims=vec2f(textureDimensions(imagery,0));
      let insetV=f32(${POLAR_UV_INSET_TEXELS})/max(texDims.y,1.0);
      let insetStep=smoothstep(0.0,f32(${POLAR_INSET_END_FRAC}),poleFrac)*insetV;
      sampleUv.y=clamp(select(uv.y-insetStep,uv.y+insetStep,isNorth),0.0,1.0);
      blend=smoothstep(0.0,f32(${POLAR_BLEND_END_FRAC}),poleFrac);
    }
    let photo=textureSampleGrad(imagery,linearSampler,sampleUv,uvDx,uvDy);
    var baseRgb=photo.rgb;
    if (blend>0.0) {
      let a1=select(frame.polarSouth1,frame.polarNorth1,isNorth).rgb;
      let b1=select(frame.polarSouth2,frame.polarNorth2,isNorth).rgb;
      let a2=select(frame.polarSouth3,frame.polarNorth3,isNorth).rgb;
      let b2=select(frame.polarSouth4,frame.polarNorth4,isNorth).rgb;
      let px=i.polarDisk.x;
      let py=i.polarDisk.y;
      let harmonic=clamp(c0.rgb+a1*px+b1*py+a2*(px*px-py*py)+b2*(2.0*px*py),vec3f(0.0),vec3f(1.0));
      baseRgb=mix(photo.rgb,harmonic,blend);
    }
    return vec4f(mix(baseRgb*i.color.rgb*i.light.x,vec3f(0.52,0.82,1.0),i.light.y),photo.a*i.color.a);
  }
  if (i.extra.z>0.5) {
    let d=length(uv);
    let aa=max(0.01,footprint.x*0.55);
    let color=mix(i.color.rgb,vec3f(1),smoothstep(0.68-aa,0.68+aa,d));
    return vec4f(color,i.color.a*(1.0-smoothstep(1.0-aa,1.0,d)));
  }
  // Window mullions use wall distances in metres. Fade the grid before it aliases.
  if (uv.y>0.0) {
    let k=fract(uv/vec2f(3.1,3.65));
    let glass=smoothstep(0.06,0.16,k.x)*smoothstep(0.12,0.25,k.y)*(1.0-smoothstep(0.77,0.89,k.y));
    let weight=1.0-smoothstep(0.35,2.2,max(footprint.x,footprint.y));
    return vec4f(mix(i.color.rgb,i.color.rgb*vec3f(0.49,0.65,0.79),glass*weight),i.color.a);
  }
  return i.color;
}
`;

/** Per-frame scene settings shared by raster and all vector batches. */
export interface UnifiedStyle {
  /** Continuous projection amount. */ perspective: number;
  /** Continuous curvature amount. */ curvature: number;
  /** Local atmosphere rim. */ atmosphere: boolean;
  /** Tangent-plane building shadows. */ shadows: boolean;
  /** Geocentric light direction. */ sun: Float32Array;
  /** Live DEM service supplied by the map, if enabled. */ terrain?: TerrainSurfaceSource;
  /** Exaggerated ground height at the optical centre, in metres. */ targetElevation?: number;
  /** CSS width. */ width: number;
  /** CSS height. */ height: number;
  /** 帧附件的实际尺寸，未指定时按 DPR 1 计算裁剪区。 */ viewport?: Viewport;
  /** Unified metric projection. */ view: UnifiedView;
}

type Pool = RenderResourceServices['bufferPool'];
type BufferLease = ReturnType<Pool['acquire']>;
type TextureLease = ReturnType<RenderResourceServices['textureManager']['create']>;

/**
 * Register modular shaders and asynchronously prewarm normal and cast-shadow variants.
 * @param services Shared device scope.
 * @param variant Surface, colour-only shadow or a draped line/fill.
 * @returns Cached pipeline.
 * @example await unifiedPipeline(services,'surface')
 * @stability internal
 */
export function unifiedPipeline(
  services: RenderResourceServices,
  variant: 'surface' | 'shadow' | 'cartography',
): Promise<GPURenderPipeline> {
  const assembler = services.shaderAssembler;
  const shadow = variant === 'shadow',
    draped = variant === 'cartography';
  const key = draped ? DRAPED_KEY : KEY;
  if (!assembler.getModule('style', key)) {
    assembler.registerRenderTemplate({ id: key, vertexCode: VERTEX, fragmentCode: fragmentTemplate(draped) });
    assembler.registerModule({ type: 'projection', id: key, wgslCode: PROJECTION });
    assembler.registerModule({ type: 'geometry', id: key, wgslCode: geometryModule(draped) });
    assembler.registerModule({ type: 'style', id: key, wgslCode: draped ? DRAPED_STYLE : STYLE });
  }
  const attributes: GPUVertexAttribute[] = [
    { shaderLocation: 0, offset: 0, format: 'float32x4' },
    { shaderLocation: 1, offset: 16, format: 'float32x3' },
    { shaderLocation: 2, offset: 28, format: 'float32x3' },
    { shaderLocation: 3, offset: 40, format: 'float32' },
    { shaderLocation: 4, offset: 44, format: 'float32x4' },
    { shaderLocation: 5, offset: 60, format: 'float32' },
    { shaderLocation: 6, offset: 64, format: 'float32x4' },
  ];
  const over: GPUBlendComponent = { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  return services.pipelineCache.getOrCreateAsync({
    shaderVariant: { template: key, projection: key, geometry: key, style: key, features: [] },
    topology: 'triangle-list',
    cullMode: 'none',
    depthCompare: shadow ? 'always' : 'greater-equal',
    depthWriteEnabled: !shadow,
    depthFormat: 'depth32float',
    colorFormat: 'rgba8unorm',
    sampleCount: 1,
    colorTargets: [
      { format: 'rgba8unorm', blend: { color: over, alpha: over } },
      { format: 'rgba8unorm', writeMask: shadow ? 0 : GPUColorWrite.ALL },
    ],
    vertexBuffers: [{ arrayStride: UNIFIED_VERTEX_FLOATS * 4, attributes }],
    bindGroupLayouts: [
      {
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform', minBindingSize: FLOATS * 4 },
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
      { entries: [] },
      {
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        ],
      },
    ],
  });
}

/** Cached, projection-independent GPU data. The owner may swap the entire batch atomically. */
export class UnifiedDraw {
  /** 相对本初子午线的瓦片西界和东界，以一周为单位。矢量批次不使用瓦片边界。 */
  private readonly west: number;
  private readonly east: number;
  private readonly device: GPUDevice;
  private readonly vertices: BufferLease;
  private readonly count: number;
  private readonly texture: TextureLease;
  private readonly selection: BufferLease;
  private readonly bits: Uint32Array;
  private readonly markerStarts = new Map<number, number>();
  private readonly visibleMarkers: number[] = [];
  private readonly services: RenderResourceServices;
  private readonly data = new Float32Array(FLOATS);
  private readonly passes: { pipeline: GPURenderPipeline; uniform: BufferLease; groups: GPUBindGroup[] }[] = [];
  private disposed = false;

  /**
   * Upload a Worker result once, retaining bindings across all view changes.
   * @param device Shared device.
   * @param services Layer resource scope.
   * @param mesh Interleaved triangle data.
   * @param pipelines Normal pass followed by optional shadow pass.
   * @param bitmap Optional decoded raster tile.
   * @param features Local ID capacity, excluding background token zero.
   * @param column 规范 XYZ 列号，矢量批次不使用。
   * @param columns 瓦片矩阵横向列数，矢量批次为零。
   * @example new UnifiedDraw(device,services,mesh,[pipeline])
   * @stability internal
   */
  constructor(
    device: GPUDevice,
    services: RenderResourceServices,
    mesh: Float32Array,
    pipelines: GPURenderPipeline[],
    bitmap?: ImageBitmap,
    features = 0,
    column = 0,
    columns = 0,
  ) {
    this.device = device;
    this.west = columns ? column / columns - 0.5 : 0;
    this.east = columns ? (column + 1) / columns - 0.5 : 0;
    if (!mesh.length || mesh.length % (3 * UNIFIED_VERTEX_FLOATS) || !pipelines.length)
      throw new GeoForgeError(GeoForgeErrorCode.INVALID_LAYER_SPEC, 'Expected a non-empty triangle batch.');
    this.services = services;
    this.count = mesh.length / UNIFIED_VERTEX_FLOATS;
    this.bits = new Uint32Array(1 + (features >>> 5));
    // Each marker consists of exactly two triangles. Index once while the worker output is resident.
    if (features && pipelines.length > 1) {
      for (let v = 0; v < this.count; v += 3) {
        const base = v * UNIFIED_VERTEX_FLOATS;
        if (mesh[base + 18] === 3) {
          this.markerStarts.set(mesh[base + 15], v);
          v += 3;
        }
      }
    }
    this.vertices = services.uploader.uploadFromTransferable(
      mesh.buffer as ArrayBuffer,
      GPUBufferUsage.VERTEX,
      'world-mesh',
    );
    try {
      const sampler = acquireSharedSampler(device, Boolean(bitmap));
      this.selection = services.bufferPool.acquire(
        this.bits.byteLength,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        'world-selection',
      );
      services.uploader.writeUniform(this.selection, this.bits);
      if (bitmap) {
        const maxDim = Math.max(1, bitmap.width, bitmap.height);
        const mipLevelCount = Math.floor(Math.log2(maxDim)) + 1;
        this.texture = services.uploader.uploadTexture(bitmap, {
          mipLevelCount,
          usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.RENDER_ATTACHMENT |
            GPUTextureUsage.COPY_SRC,
        });
        if (mipLevelCount > 1 && typeof services.uploader.generateMipmaps === 'function') {
          services.uploader.generateMipmaps(this.texture);
        }
      } else {
        this.texture = services.uploader.uploadTextureFromBuffer(new Uint8Array([255, 255, 255, 255]), 1, 1);
      }
      for (const pipeline of pipelines) {
        const uniform = services.bufferPool.acquire(
          FLOATS * 4,
          GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          'world-frame',
        );
        const groups: GPUBindGroup[] = [];
        this.passes.push({ pipeline, uniform, groups });
        const bindings: GPUBindGroupEntry[][] = [
          [{ binding: 0, resource: { buffer: uniform.buffer, size: FLOATS * 4 } }],
          [{ binding: 0, resource: { buffer: this.selection.buffer, size: this.bits.byteLength } }],
          [],
          [
            { binding: 0, resource: this.texture.view },
            { binding: 1, resource: sampler },
          ],
        ];
        for (let index = 0; index < bindings.length; index++) {
          groups.push(
            device.createBindGroup({ layout: pipeline.getBindGroupLayout(index), entries: bindings[index] }),
          );
        }
      }
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  /**
   * Change a compact selection mask independently of the mesh. Tokens start at one.
   * @param tokens Selected local feature tokens, including repeated source IDs.
   * @example batch.select([1,3])
   * @stability internal
   */
  select(tokens: readonly number[]): void {
    if (this.disposed) return;
    this.bits.fill(0);
    this.visibleMarkers.length = 0;
    for (const token of tokens) {
      this.bits[token >>> 5] |= 1 << (token & 31);
      const first = this.markerStarts.get(token);
      if (first !== undefined) this.visibleMarkers.push(first);
    }
    this.services.uploader.writeUniform(this.selection, this.bits);
  }

  /**
   * Compute relative origin in two floats and draw from the same GPU allocation.
   * @param pass Geometry pass.
   * @param style Current camera and illumination.
   * @param token Base offset for the IDs submitted this frame.
   * @param opacity Layer alpha.
   * @param shadow Project the mesh onto its receiving plane.
   * @param marker Draw only the selected feature markers.
   * @param cartography Separate flat thematic overlays at regional scales.
   * @param relief Optional high-resolution geometry borrowing this draw's imagery texture.
   * @param polarOnly Restrict a geographic fallback to the two polar caps.
   * @param polarHarmonics Optional 40-float degree-2 North/South polar cap harmonic coefficients for Web Mercator imagery.
   * @returns Whether the batch submitted any draw commands.
   * @example batch.encode(pass,style,token,1,false)
   * @stability internal
   */
  encode(
    pass: GPURenderPassEncoder,
    style: UnifiedStyle,
    token: number,
    opacity: number,
    shadow: boolean,
    marker = false,
    cartography = false,
    relief?: SurfacePatch,
    polarOnly = false,
    polarHarmonics?: Float32Array,
    terrainClamped = false,
  ): boolean {
    const item = this.passes[shadow ? 1 : 0];
    if (!item || this.disposed || opacity <= 0 || (marker && !this.visibleMarkers.length)) return false;
    const a = this.data,
      view = style.view,
      org = view.origin;
    let first = 0, instances = 1;
    const half = view.planarWorldSpan / 2;
    if (half && this.east > this.west) {
      // 求使 [west+k, east+k) 与视口相交的全部整数 k。每份纹理只提交一次，
      // 首个偏移放入帧参数的空槽，后续副本由实例索引递增。
      const center = org[0] / EARTH_CIRCUMFERENCE;
      first = Math.floor(center - half - this.east) + 1;
      instances = Math.ceil(center + half - this.west) - first;
      if (instances <= 0) return false;
    } else if (half) {
      // 要素批次可跨任意列，左右各补齐与视口相交的相邻世界。
      first = -Math.floor(half + 0.5);
      instances = 1 - 2 * first;
    }
    a.set(view.vp);
    a[16] = org[0];
    a[17] = org[1];
    a[18] = org[0] - a[16];
    a[19] = org[1] - a[17];
    for (let i = 0; i < 3; i++) {
      a[20 + i] = org[i + 2];
      a[24 + i] = org[i + 2] - a[20 + i];
    }
    a[23] = view.scale;
    a[27] = style.curvature;
    a.set(view.east, 28);
    a[31] = style.perspective;
    a.set(view.north, 32);
    // Prime vertical radius at the ENU origin for draped lines/fills (positive ~6.38e6 m),
    // or negative slope-bias multiplier for terrain-clamped circle billboards (never draped).
    a[35] = terrainClamped
      ? -TERRAIN_CIRCLE_BIAS_SCALE
      : cartography
        ? WGS84_A / Math.sqrt(1 - WGS84_E2 * view.up[2] * view.up[2])
        : 0;
    a.set(view.up, 36);
    // 弯曲帧使用背面接合区宽度，平面帧用同一槽指示是否横向平铺。
    a[39] = style.curvature ? view.rearWidth : view.planarWorldSpan;
    a[40] = 2 / style.width;
    a[41] = 2 / style.height;
    a[42] = polarOnly ? -1 : Number(marker);
    // Fade out the relative depth offset by 24 m/px before street-level
    // objects appear. At 104 m/px, 0.04 m style steps stay ~27 ULPs apart.
    const overview = Math.min(1, Math.max(0, (view.resolution - 24) / 80));
    a[43] = cartography ? overview * 0.00008 : 0;
    a[44] = token;
    a[45] = opacity;
    a[46] = Number(style.atmosphere);
    a[47] = Number(shadow);
    a.set(style.sun, 48);
    // Relief meshes, terrain-clamped circles, and any flat bridge/complement patch drawn in a
    // terrain-active frame share the same ENU target-elevation origin shift baked into view.vp;
    // when terrain is disabled, flat progressive imagery stays on the height = 0 ellipsoid.
    const alignTerrainDatum = Boolean(style.terrain) || Boolean(relief && relief.heights.length > 0) || terrainClamped;
    a[51] = alignTerrainDatum ? (style.targetElevation ?? 0) * style.perspective : 0;
    // The same ancestor texture can be sampled by several siblings in one
    // command buffer. Queue writes to a shared uniform would keep only the last UV.
    a[52] = relief?.uv[0] ?? 1;
    a[53] = relief?.uv[1] ?? 0;
    a[54] = relief?.uv[2] ?? 0;
    a[55] = first;
    if (polarHarmonics && polarHarmonics.length >= POLAR_HARMONICS_FLOATS) {
      for (let i = 0; i < POLAR_HARMONICS_FLOATS; i++) a[56 + i] = polarHarmonics[i];
    } else {
      a.fill(0, 56, FLOATS);
    }
    if (relief && !relief.frame) {
      const uniform = this.services.bufferPool.acquire(FLOATS * 4,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'world-terrain-frame');
      try {
        const group = this.device.createBindGroup({
          layout: item.pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniform.buffer, size: FLOATS * 4 } }],
        });
        relief.frame = { uniform, group };
      } catch (cause) {
        this.services.bufferPool.release(uniform);
        throw new GeoForgeError(GeoForgeErrorCode.RESOURCE_CREATE_FAILED, 'Terrain frame binding failed.',
          { tile: relief.tile }, cause instanceof Error ? cause : undefined);
      }
    }
    this.services.uploader.writeUniform(relief?.frame?.uniform ?? item.uniform, a);
    pass.setPipeline(item.pipeline);
    pass.setBindGroup(0, relief?.frame?.group ?? item.groups[0]);
    for (let i = 1; i < item.groups.length; i++) pass.setBindGroup(i, item.groups[i]);
    pass.setVertexBuffer(0, (relief?.vertices ?? this.vertices).buffer);
    if (marker) {
      for (const start of this.visibleMarkers) pass.draw(6, instances, start);
    } else pass.draw(relief?.count ?? this.count, instances);
    return true;
  }

  /**
   * Expose the imagery `@group(3)` bind group (texture + linear sampler) for sharing with
   * the GPU vertex-displacement terrain pipeline via explicit group-equivalent layouts.
   * @returns Resident `@group(3)` bind group, or undefined if disposed.
   * @example const group = draw.textureGroup
   * @stability internal
   */
  get textureGroup(): GPUBindGroup | undefined {
    return this.disposed ? undefined : this.passes[0]?.groups[3];
  }

  /**
   * Expose the uploaded L1 imagery texture handle for one-time polar boundary strip readback.
   * @returns Resident L1 texture handle, or undefined if disposed.
   * @example const tex = draw.imageryTexture
   * @stability internal
   */
  get imageryTexture(): TextureLease | undefined {
    return this.disposed ? undefined : this.texture;
  }

  /** Return every lease, including a partially initialized pass. @example draw.destroy() @stability internal */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const item of this.passes) this.services.bufferPool.release(item.uniform);
    if (this.selection) this.services.bufferPool.release(this.selection);
    this.services.bufferPool.release(this.vertices);
    if (this.texture) this.services.textureManager.release(this.texture);
  }
}
