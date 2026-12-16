import { SCENE_DEPTH_FORMAT } from '../../core/src/math/depth.ts';
import type { RenderResourceServices } from '../../runtime/src/index.ts';
import { BLEND_CELLS, GRID_SIZE } from './terrain-edge-profiles.ts';

/** 统一地表按原有影像图层约定借用先前三组绑定。 */
type ShaderServices = Pick<RenderResourceServices, 'shaderAssembler' | 'pipelineCache'>;
type Descriptor = Parameters<ShaderServices['pipelineCache']['getOrCreateAsync']>[0];
/** 每个瓦片的动态参数及同层共享的光照颜色，均为只读 Uniform。 */
export const TILE_UNIFORM_FLOATS = 16;
const TEMPLATE = 'raster-terrain';
const PROJECTION = 'raster-terrain-mercator';
const GEOMETRY = 'raster-terrain-grid';
const STYLE = 'raster-terrain-hillshade';
const TILE = `
struct Tile {
  originSize: vec4<f32>,
  uv: vec4<f32>,
  params: vec4<f32>, // opacity, elevation progress, hillshade, global light enabled
  light: vec4<f32>,
  boundary: array<vec4<f32>, ${GRID_SIZE + 1}>,
  delta: array<vec4<f32>, ${GRID_SIZE + 1}>,
  seam: vec4<f32>, // base elevation (m), fine edge mask, padding
}
@group(3) @binding(0) var<uniform> tile: Tile;
`;
const VERTEX = `
struct VertexInput { @location(0) uvHeight: vec4<f32>, @builtin(vertex_index) index: u32, }
struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) world: vec3<f32>,
}
${TILE}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;
const FRAGMENT = `
struct FragmentInput {
  @location(0) uv: vec2<f32>,
  @location(1) world: vec3<f32>,
}
${TILE}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }
`;

const PROJECT = `
struct Camera { vp: mat4x4<f32>, }
@group(0) @binding(0) var<uniform> camera: Camera;
fn projectPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return camera.vp * vec4<f32>(worldPos, 1.0);
}
`;
const GRID = `
const N = ${GRID_SIZE}u;
const SIDE = N + 1u;

// 与 CPU 地表查询共用同向边界、米制改变量和角点扣除项。
fn terrainHeight(input: VertexInput) -> f32 {
  let raw = mix(input.uvHeight.z, input.uvHeight.w, tile.params.y);
  if (tile.light.w == 0.0) { return raw; }
  let ij = vec2<u32>(input.uvHeight.xy * f32(N));
  let x = ij.x;
  let y = ij.y;
  if (input.index >= SIDE * SIDE) {
    // 只在粗细接点的细侧保留不超过一个格距 1/32、最多 25 厘米的防漏光边。
    let edge = (input.index - SIDE * SIDE) / SIDE;
    let h = tile.boundary[select(y, x, edge < 2u)][edge];
    let activeEdge = (u32(tile.seam.y) & (1u << edge)) != 0u;
    let cellMetres = tile.originSize.z / (tile.originSize.w * f32(N));
    let limit = min(0.25, cellMetres / 32.0);
    return select(h, clamp(raw + tile.seam.x, h - limit, h), activeEdge);
  }
  if (y == 0u || y == N) { return tile.boundary[x][select(0u, 1u, y == N)]; }
  if (x == 0u || x == N) { return tile.boundary[y][select(2u, 3u, x == N)]; }

  // 仅在靠近边缘的过渡带采样修正项，中心保留原 DEM 分辨率。
  let h = raw + tile.seam.x;
  let dist = min(ij, vec2<u32>(N) - ij);
  if (min(dist.x, dist.y) >= ${BLEND_CELLS}u) { return h; }
  let t = max(vec2<f32>(0.0), vec2<f32>(1.0) - vec2<f32>(dist) / ${BLEND_CELLS}.0);
  let w = t * t * (vec2<f32>(3.0) - 2.0 * t);
  let ns = select(0u, 1u, y > N / 2u);
  let ew = select(2u, 3u, x > N / 2u);
  let corner = tile.delta[select(0u, N, x > N / 2u)][ns];
  return h + w.x * tile.delta[y][ew] + w.y * tile.delta[x][ns] - w.x * w.y * corner;
}

fn processVertex(input: VertexInput) -> VertexOutput {
  let uvHeight = input.uvHeight;
  let xy = tile.originSize.xy + uvHeight.xy * tile.originSize.z;
  let height = terrainHeight(input) * tile.originSize.w;
  var out: VertexOutput;
  out.world = vec3<f32>(xy, height);
  out.position = projectPosition(out.world);
  out.uv = uvHeight.xy * tile.uv.xy + tile.uv.zw;
  return out;
}
`;

const HILLSHADE = `
struct Style { brightness: f32, contrast: f32, saturation: f32, hue: f32, }
@group(1) @binding(0) var<uniform> style: Style;
@group(2) @binding(0) var imagerySampler: sampler;
@group(2) @binding(1) var imagery: texture_2d<f32>;
@group(3) @binding(1) var<uniform> sun: vec4<f32>;

fn computeColor(input: FragmentInput) -> vec4<f32> {
  let base = textureSample(imagery, imagerySampler, input.uv);
  let area = cross(dpdx(input.world), dpdy(input.world));
  var normal = area * inverseSqrt(max(dot(area, area), 1.0e-30));
  if (normal.z < 0.0) { normal = -normal; }
  let light = normalize(tile.light.xyz);
  let incidence = dot(normal, light);

  // 保留未显式配置时已有的相对山影，对水平地面不偏色。
  var shade = vec3<f32>(1.0 + (incidence - light.z) * tile.params.z);
  if (tile.params.w > 0.0) {
    // 纯环境光保留原始影像，方向光只照亮朝向光源的面。
    shade = mix(vec3<f32>(1.0), sun.rgb * max(incidence, 0.0), sun.a);
  }
  var rgb = base.rgb * shade + vec3<f32>(style.brightness);
  rgb = (rgb - vec3<f32>(0.5)) * (1.0 + style.contrast) + vec3<f32>(0.5);
  let gray = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3<f32>(gray), rgb, 1.0 + style.saturation);
  let axis = vec3<f32>(0.57735026919);
  rgb = rgb * cos(style.hue) + cross(axis, rgb) * sin(style.hue) + axis * dot(axis, rgb) * (1.0 - cos(style.hue));
  return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), base.a * tile.params.x);
}
`;

/**
 * 建立与管线描述兼容的动态瓦片绑定，颜色和强度从公共尾段读取。
 * @returns 供设备和管线缓存分别创建的同构显式布局
 * @example const entries = terrainBindings()
 * @stability internal
 */
export function terrainBindings(): GPUBindGroupLayoutEntry[] {
  return [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
  ];
}

/**
 * 经过地图或图层自己的拼装器与缓存，构建统一地表管线。
 * @param services 当前设备代次的拼装器及缓存
 * @param device 设备，用于核实异步编译能力
 * @param format 颜色表面格式
 * @returns 原生异步管线或无异步接口时已缓存的同步结果
 * @example await terrainPipeline(services, device, 'bgra8unorm')
 * @stability internal
 */
export function terrainPipeline(services: ShaderServices, device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline | Promise<GPURenderPipeline> {
  const { shaderAssembler: asm, pipelineCache } = services;
  if (!asm.getModule('style', STYLE)) {
    asm.registerRenderTemplate({ id: TEMPLATE, vertexCode: VERTEX, fragmentCode: FRAGMENT });
    asm.registerModule({ type: 'projection', id: PROJECTION, wgslCode: PROJECT });
    asm.registerModule({ type: 'geometry', id: GEOMETRY, wgslCode: GRID });
    asm.registerModule({ type: 'style', id: STYLE, wgslCode: HILLSHADE });
  }
  const descriptor: Descriptor = {
    shaderVariant: { template: TEMPLATE, projection: PROJECTION, geometry: GEOMETRY, style: STYLE, features: [] },
    sampleCount: 1, topology: 'triangle-list', cullMode: 'none', colorFormat: format,
    depthFormat: SCENE_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater-equal',
    blendState: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    },
    vertexBuffers: [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }],
    // 显式布局与影像层提供的 camera/style/texture 绑定一致，不能依赖自动布局对象的身份。
    bindGroupLayouts: [
      { entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }] },
      { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] },
      { entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} }] },
      { entries: terrainBindings() },
    ],
  };
  return typeof device.createRenderPipelineAsync === 'function'
    ? pipelineCache.getOrCreateAsync(descriptor) : pipelineCache.getOrCreate(descriptor);
}
