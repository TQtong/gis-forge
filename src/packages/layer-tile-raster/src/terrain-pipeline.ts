import { SCENE_DEPTH_FORMAT } from '../../core/src/math/depth.ts';
import type { RenderResourceServices } from '../../runtime/src/index.ts';
import { BLEND_CELLS, GRID_SIZE } from './terrain-edge-profiles.ts';
import { NO_ANCESTOR, terrainImageLayout } from './terrain-imagery.ts';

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
  light: vec4<f32>, // xyz direction, w bit 0 edge adjustment, remaining bits imagery mask
  boundary: array<vec4<f32>, ${GRID_SIZE + 1}>,
  delta: array<vec4<f32>, ${GRID_SIZE + 1}>,
  seam: vec4<f32>, // base elevation (m), ancestor origin xy, step (0 native, negative for children)
  strides: vec4<f32>, // north, south, west, east in fine grid cells
  childProgress: vec4<f32>, // NW, NE, SW, SE
}
@group(3) @binding(0) var<uniform> tile: Tile;
`;
const VERTEX = `
struct VertexInput { @location(0) uvHeight: vec4<f32>, }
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
@group(3) @binding(2) var<storage, read> parentGrid: array<vec4<f32>>;
@group(3) @binding(3) var<storage, read> gridNE: array<vec4<f32>>;
@group(3) @binding(4) var<storage, read> gridSW: array<vec4<f32>>;
@group(3) @binding(5) var<storage, read> gridSE: array<vec4<f32>>;

// 细分和合并互斥，西北格复用祖先的只读槽。边界按地表的 2:1 嵌套格点取样。
fn childVertex(quadrant: u32, x: u32, y: u32) -> f32 {
  let i = y * (N + 1u) + x;
  var heights: vec2<f32>;
  switch quadrant {
    case 1u: { heights = gridNE[i].zw; }
    case 2u: { heights = gridSW[i].zw; }
    case 3u: { heights = gridSE[i].zw; }
    default: { heights = parentGrid[i].zw; }
  }
  return mix(heights.x, heights.y, tile.childProgress[quadrant]);
}

// 与 CPU 共用原细网格的中线过渡宽度。四子独立更新时不能让网格内长出断面。
fn childHeight(ij: vec2<u32>) -> f32 {
  let point = ij * 2u;
  let cell = select(vec2<u32>(0u), vec2<u32>(1u), point >= vec2<u32>(N));
  let p = point - cell * N;
  let q = cell.x + 2u * cell.y;
  var h = childVertex(q, p.x, p.y);
  let d = abs(vec2<f32>(point) - vec2<f32>(f32(N)));
  let t = max(vec2<f32>(0.0), vec2<f32>(1.0) - d / ${BLEND_CELLS}.0);
  let w = t * t * (vec2<f32>(3.0) - 2.0 * t);
  let e = vec2<u32>(N) - cell * N;
  if (w.x > 0.0) { h += w.x * 0.5 * (childVertex(q ^ 1u, N - e.x, p.y) - childVertex(q, e.x, p.y)); }
  if (w.y > 0.0) { h += w.y * 0.5 * (childVertex(q ^ 2u, p.x, N - e.y) - childVertex(q, p.x, e.y)); }
  if (w.x > 0.0 && w.y > 0.0) {
    h += w.x * w.y * 0.25 * (childVertex(q, e.x, e.y) + childVertex(q ^ 3u, N - e.x, N - e.y)
      - childVertex(q ^ 1u, N - e.x, e.y) - childVertex(q ^ 2u, e.x, N - e.y));
  }
  return h;
}

// 祖先数据仍在顶点缓冲里。按地表的三角形对角线插值，避免双线性采样改变折面。
fn parentHeight(ij: vec2<u32>) -> f32 {
  let point = tile.seam.yz + vec2<f32>(ij) * tile.seam.w;
  let cell = min(vec2<u32>(point), vec2<u32>(N - 1u));
  let t = point - vec2<f32>(cell);
  let a = cell.y * (N + 1u) + cell.x;
  // 取同一顶点缓冲中的起始、目标两列。切至子块不能提前结束父块高度动画。
  let b = parentGrid[a + 1u].zw;
  let c = parentGrid[a + N + 1u].zw;
  var heights: vec2<f32>;
  if (t.x + t.y <= 1.0) {
    heights = parentGrid[a].zw * (1.0 - t.x - t.y) + b * t.x + c * t.y;
  } else {
    heights = b * (1.0 - t.y) + c * (1.0 - t.x) + parentGrid[a + N + 2u].zw * (t.x + t.y - 1.0);
  }
  return mix(heights.x, heights.y, tile.params.y);
}

// 同一粗格内的细边顶点归并到最近的共用端点。平分点向角点收拢，与 CPU 一致。
fn snapEdge(i: u32, stride: u32) -> u32 {
  let bias = select(stride / 2u, (stride - 1u) / 2u, i < N / 2u);
  return ((i + bias) / stride) * stride;
}

fn stitch(ij: vec2<u32>) -> vec2<u32> {
  if ((u32(tile.light.w) & 1u) == 0u) { return ij; }
  if (ij.y == 0u || ij.y == N) {
    let stride = u32(select(tile.strides.x, tile.strides.y, ij.y == N));
    return vec2<u32>(snapEdge(ij.x, stride), ij.y);
  }
  if (ij.x == 0u || ij.x == N) {
    let stride = u32(select(tile.strides.z, tile.strides.w, ij.x == N));
    return vec2<u32>(ij.x, snapEdge(ij.y, stride));
  }
  return ij;
}

// 与 CPU 地表查询共用同向边界、米制改变量和角点扣除项。
fn terrainHeight(input: VertexInput, ij: vec2<u32>) -> f32 {
  let raw = mix(input.uvHeight.z, input.uvHeight.w, tile.params.y);
  if ((u32(tile.light.w) & 1u) == 0u) { return raw; }
  let x = ij.x;
  let y = ij.y;
  if (y == 0u || y == N) { return tile.boundary[x][select(0u, 1u, y == N)]; }
  if (x == 0u || x == N) { return tile.boundary[y][select(2u, 3u, x == N)]; }

  // 仅在靠近边缘的过渡带采样修正项，中心保留原 DEM 分辨率。
  var h = raw + tile.seam.x;
  if (tile.seam.w > 0.0) { h = parentHeight(ij); }
  if (tile.seam.w < 0.0) { h = childHeight(ij); }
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
  // 位置、高度和影像坐标同步移动，不保留任何向下延展的纹理面。
  let ij = stitch(vec2<u32>(input.uvHeight.xy * f32(N)));
  let uv = vec2<f32>(ij) / f32(N);
  let xy = tile.originSize.xy + uv * tile.originSize.z;
  let height = terrainHeight(input, ij) * tile.originSize.w;
  var out: VertexOutput;
  out.world = vec3<f32>(xy, height);
  out.position = projectPosition(out.world);
  out.uv = uv;
  return out;
}
`;

const HILLSHADE = `
struct Style { brightness: f32, contrast: f32, saturation: f32, hue: f32, }
@group(1) @binding(0) var<uniform> style: Style;
@group(2) @binding(0) var imagerySampler: sampler;
@group(2) @binding(1) var imagery: texture_2d<f32>;
@group(2) @binding(2) var northEast: texture_2d<f32>;
@group(2) @binding(3) var southWest: texture_2d<f32>;
@group(2) @binding(4) var southEast: texture_2d<f32>;
@group(3) @binding(1) var<uniform> sun: vec4<f32>;

// 在象限分歧前取完整地表的梯度，防止接缝处跨图 UV 跳变误选低分辨率 mip。
fn sampleImagery(point: vec2<f32>) -> vec4<f32> {
  let mask = u32(tile.light.w) >> 1u;
  let dx = dpdx(point);
  let dy = dpdy(point);
  if (mask == 0u) {
    return textureSampleGrad(imagery, imagerySampler, point * tile.uv.xy + tile.uv.zw, dx * tile.uv.xy, dy * tile.uv.xy);
  }
  let cell = select(vec2<u32>(0u), vec2<u32>(1u), point >= vec2<f32>(0.5));
  let quadrant = cell.x + 2u * cell.y;
  let child = (mask & (1u << quadrant)) != 0u;
  if (!child && (mask & ${NO_ANCESTOR}u) != 0u) { discard; }
  let scale = select(tile.uv.xy, vec2<f32>(2.0), child);
  let uv = point * scale + select(tile.uv.zw, -vec2<f32>(cell), child);
  switch quadrant {
    case 1u: { return textureSampleGrad(northEast, imagerySampler, uv, dx * scale, dy * scale); }
    case 2u: { return textureSampleGrad(southWest, imagerySampler, uv, dx * scale, dy * scale); }
    case 3u: { return textureSampleGrad(southEast, imagerySampler, uv, dx * scale, dy * scale); }
    default: { return textureSampleGrad(imagery, imagerySampler, uv, dx * scale, dy * scale); }
  }
}

fn computeColor(input: FragmentInput) -> vec4<f32> {
  let area = cross(dpdx(input.world), dpdy(input.world));
  let base = sampleImagery(input.uv);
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
    { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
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
      { entries: terrainImageLayout() },
      { entries: terrainBindings() },
    ],
  };
  return typeof device.createRenderPipelineAsync === 'function'
    ? pipelineCache.getOrCreateAsync(descriptor) : pipelineCache.getOrCreate(descriptor);
}
