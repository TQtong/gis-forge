import type { RenderResourceServices } from '../../scene/src/index.ts';

/** 实例占 4 个 vec4，依次为高低位坐标、几何参数、填充、描边。 */
export const INSTANCE_FLOATS = 16;
/** 每个实例的基础四边形由两个三角形组成。 */
export const QUAD_VERTICES = 6;
/** VP、中心高低位、视口及单位比例、图层透明度和世界宽度。 */
export const FRAME_FLOATS = 28;

const TEMPLATE = 'geojson-circle';
const PROJECTION = 'geojson-circle-mercator';
const GEOMETRY = 'geojson-circle-quad';
const STYLE = 'geojson-circle-sdf';

const VERTEX = `
struct VertexInput {
  @builtin(vertex_index) index: u32,
  @location(0) center: vec4<f32>,
  @location(1) shape: vec4<f32>,
  @location(2) fill: vec4<f32>,
  @location(3) stroke: vec4<f32>,
}
struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) distanceRadius: vec4<f32>,
  @location(1) fill: vec4<f32>,
  @location(2) stroke: vec4<f32>,
}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;

const FRAGMENT = `
struct FragmentInput {
  @location(0) distanceRadius: vec4<f32>,
  @location(1) fill: vec4<f32>,
  @location(2) stroke: vec4<f32>,
}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }
`;

/** 坐标以零级世界像素拆分，先减相机后乘连续缩放，避免高层级消减误差。 */
const PROJECT = `
struct CircleFrame {
  vpMatrix: mat4x4<f32>,
  center: vec4<f32>,
  viewport: vec4<f32>,
  params: vec4<f32>,
}
@group(0) @binding(0) var<uniform> frame: CircleFrame;

fn projectPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return frame.vpMatrix * vec4<f32>(worldPos, 1.0);
}
`;

/** 日期线两侧先分别减半世界，防止在 x≈±256 之差上丢掉低位。 */
const QUAD = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let corners = array<vec2<f32>, 6>(
    vec2<f32>(-1,-1), vec2<f32>(1,-1), vec2<f32>(-1,1),
    vec2<f32>(-1,1), vec2<f32>(1,-1), vec2<f32>(1,1));
  let world = frame.params.y;
  let halfWorld = world * 0.5;
  var delta = input.center.xy - frame.center.xy;
  let residual = input.center.zw - frame.center.zw;
  let shift = floor((delta.x + residual.x) / world + 0.5) * halfWorld;
  delta.x = (input.center.x - shift) - (frame.center.x + shift);
  delta += residual;

  // 六顶点一组，依次绘制最近副本及左右第 1、2、... 个副本。
  let copyId = input.index / 6u;
  delta.x += f32((copyId + 1u) / 2u) * select(world, -world, copyId % 2u == 1u);
  let position = vec3<f32>(delta * frame.viewport.z, input.shape.z * frame.viewport.w);
  let clip = projectPosition(position);

  // 用齐次 w 抵消透视除法。点大小以 CSS 像素计，不随 DPR 或倾斜拉伸。
  let offset = corners[input.index % 6u] * (input.shape.x + input.shape.y + 1.0);
  var output: VertexOutput;
  output.clipPosition = clip + vec4<f32>(offset * vec2<f32>(2,-2) * clip.w / frame.viewport.xy, 0, 0);
  output.distanceRadius = vec4<f32>(offset, input.shape.xy);
  output.fill = vec4<f32>(input.fill.rgb, input.fill.a * frame.params.x);
  output.stroke = vec4<f32>(input.stroke.rgb, input.stroke.a * frame.params.x);
  return output;
}
`;

/** 外缘和内缘共享覆盖函数，填充与描边在交界处只混合一次。 */
const SDF = `
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let d = length(input.distanceRadius.xy);
  let radius = input.distanceRadius.z;
  let outerRadius = radius + input.distanceRadius.w;
  let edge = max(0.5 * fwidth(d), 0.0001);
  let fill = select(0.0, 1.0 - smoothstep(radius - edge, radius + edge, d), radius > 0.0);
  let outer = 1.0 - smoothstep(outerRadius - edge, outerRadius + edge, d);
  let a = fill * input.fill.a;
  let b = max(0.0, outer - fill) * input.stroke.a;
  return vec4<f32>(a * input.fill.rgb + b * input.stroke.rgb, a + b);
}
`;

/**
 * 在设备所属拼装器注册一次独立圆点模块，交给共享异步管线缓存。
 * @param services 当前资源作用域
 * @param format 颜色附件格式
 * @param depthFormat 地图深度附件格式
 * @returns 编译或缓存命中的圆点管线
 * @example await circlePipeline(services, 'bgra8unorm', 'depth32float')
 * @stability internal
 */
export function circlePipeline(services: RenderResourceServices, format: GPUTextureFormat, depthFormat: GPUTextureFormat): Promise<GPURenderPipeline> {
  const asm = services.shaderAssembler;
  if (!asm.getModule('style', STYLE)) {
    asm.registerRenderTemplate({ id: TEMPLATE, vertexCode: VERTEX, fragmentCode: FRAGMENT });
    asm.registerModule({ type: 'projection', id: PROJECTION, wgslCode: PROJECT });
    asm.registerModule({ type: 'geometry', id: GEOMETRY, wgslCode: QUAD });
    asm.registerModule({ type: 'style', id: STYLE, wgslCode: SDF });
  }

  // 屏幕空间标记遵循图层顺序。有限反向深度的齐次裁剪保留，覆盖不写深度，
  // 防止斜坡上圆点近半侧被底图深度切掉。
  return services.pipelineCache.getOrCreateAsync({
    shaderVariant: { template: TEMPLATE, projection: PROJECTION, geometry: GEOMETRY, style: STYLE, features: [] },
    topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
    sampleCount: 1, colorFormat: format, depthFormat,
    blendState: {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    },
    vertexBuffers: [{
      stepMode: 'instance', arrayStride: INSTANCE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
      attributes: [0, 1, 2, 3].map(shaderLocation => ({ shaderLocation, offset: shaderLocation * 16, format: 'float32x4' })),
    }],
    bindGroupLayouts: [{ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX,
      buffer: { type: 'uniform', minBindingSize: FRAME_FLOATS * Float32Array.BYTES_PER_ELEMENT } }] }],
  });
}
