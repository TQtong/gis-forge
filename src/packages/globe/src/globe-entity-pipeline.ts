import type { RenderResourceServices } from '../../runtime/src/index.ts';

/** 高低位 ECEF 各带一个尺寸分量，另加两组 RGBA，共 4 个 vec4。 */
export const POINT_FLOATS = 16;
/** 帧常量含 RTE 矩阵、两组相机高低位和 CSS 像素到 NDC 的换算。 */
export const POINT_FRAME_FLOATS = 24;
/** 两个三角形覆盖一个包含描边的圆。 */
export const POINT_VERTICES = 6;

const TEMPLATE = 'globe-entity-point';
const PROJECTION = 'globe-entity-rte';
const GEOMETRY = 'globe-entity-quad';
const STYLE = 'globe-entity-sdf';

const VERTEX = `
struct VertexInput {
  @builtin(vertex_index) index: u32,
  @location(0) highRadius: vec4<f32>,
  @location(1) lowWidth: vec4<f32>,
  @location(2) fill: vec4<f32>,
  @location(3) stroke: vec4<f32>,
}
struct VertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) offsetRadiusWidth: vec4<f32>,
  @location(1) fill: vec4<f32>,
  @location(2) stroke: vec4<f32>,
}
{{PROJECTION_MODULE}}
{{GEOMETRY_MODULE}}
@vertex fn vs_main(input: VertexInput) -> VertexOutput { return processVertex(input); }
`;

const FRAGMENT = `
struct FragmentInput {
  @location(0) offsetRadiusWidth: vec4<f32>,
  @location(1) fill: vec4<f32>,
  @location(2) stroke: vec4<f32>,
}
{{STYLE_MODULE}}
@fragment fn fs_main(input: FragmentInput) -> @location(0) vec4<f32> { return computeColor(input); }
`;

/** 用无平移视图矩阵变换相对眼点的坐标，保留有限远平面 Reversed-Z。 */
const PROJECT = `
struct PointFrame {
  vpMatrix: mat4x4<f32>,
  eyeHigh: vec4<f32>,
  eyeLow: vec4<f32>,
}
@group(0) @binding(0) var<uniform> frame: PointFrame;

fn projectPosition(worldPos: vec3<f32>) -> vec4<f32> {
  return frame.vpMatrix * vec4<f32>(worldPos, 1.0);
}
`;

/** 拆分 ECEF 后先作差再合并，避免近景亚米偏移被大坐标舍入。 */
const QUAD = `
fn processVertex(input: VertexInput) -> VertexOutput {
  let corners = array<vec2<f32>, 6>(
    vec2<f32>(-1,-1), vec2<f32>(1,-1), vec2<f32>(-1,1),
    vec2<f32>(-1,1), vec2<f32>(1,-1), vec2<f32>(1,1));
  let relative = (input.highRadius.xyz - frame.eyeHigh.xyz) + (input.lowWidth.xyz - frame.eyeLow.xyz);
  let clip = projectPosition(relative);

  // 多留一个 CSS 像素供边缘滤波。齐次 w 抵消透视除法，半径与视角无关。
  let offset = corners[input.index] * (input.highRadius.w + input.lowWidth.w + 1.0);
  let ndc = offset * vec2<f32>(frame.eyeHigh.w, frame.eyeLow.w);
  var output: VertexOutput;
  output.clipPosition = clip + vec4<f32>(ndc * clip.w, 0, 0);
  output.offsetRadiusWidth = vec4<f32>(offset, input.highRadius.w, input.lowWidth.w);
  output.fill = input.fill;
  output.stroke = input.stroke;
  return output;
}
`;

/** 由物理像素导数估计边界覆盖率，填充和外描边按预乘透明度合成。 */
const SDF = `
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let distanceFromCenter = length(input.offsetRadiusWidth.xy);
  let inner = input.offsetRadiusWidth.z;
  let outer = inner + input.offsetRadiusWidth.w;
  let aa = max(0.5 * fwidth(distanceFromCenter), 0.0001);
  let fill = 1.0 - smoothstep(inner - aa, inner + aa, distanceFromCenter);
  let total = 1.0 - smoothstep(outer - aa, outer + aa, distanceFromCenter);
  let a = fill * input.fill.a;
  let b = max(0.0, total - fill) * input.stroke.a;
  return vec4<f32>(input.fill.rgb * a + input.stroke.rgb * b, a + b);
}
`;

/**
 * 在本设备的模块表注册地球定位点，预热复用最终显示附件的透明管线。
 * @param services 当前设备代的共享着色器服务。
 * @param format 画布交换链颜色格式。
 * @returns 异步创建或缓存命中的实例管线。
 * @example await globePointPipeline(services, 'bgra8unorm')
 * @stability internal
 */
export function globePointPipeline(services: RenderResourceServices, format: GPUTextureFormat): Promise<GPURenderPipeline> {
  const assembler = services.shaderAssembler;
  if (!assembler.getModule('style', STYLE)) {
    assembler.registerRenderTemplate({ id: TEMPLATE, vertexCode: VERTEX, fragmentCode: FRAGMENT });
    assembler.registerModule({ type: 'projection', id: PROJECTION, wgslCode: PROJECT });
    assembler.registerModule({ type: 'geometry', id: GEOMETRY, wgslCode: QUAD });
    assembler.registerModule({ type: 'style', id: STYLE, wgslCode: SDF });
  }

  return services.pipelineCache.getOrCreateAsync(createGlobePointPipelineDescriptor(format));
}

/**
 * 生成独立的显示附件描述，供预热和缓存命中校验复用。
 * @param format 交换链颜色格式。
 * @returns 不带深度附件的实例化点管线描述。
 * @example createGlobePointPipelineDescriptor('bgra8unorm')
 * @stability internal
 */
export function createGlobePointPipelineDescriptor(format: GPUTextureFormat): Parameters<RenderResourceServices['pipelineCache']['has']>[0] {
  // Display Pass 没有场景深度附件。遮挡在眼点到椭球目标的有限线段上解析判定。
  return {
    shaderVariant: { template: TEMPLATE, projection: PROJECTION, geometry: GEOMETRY, style: STYLE, features: [] },
    topology: 'triangle-list', cullMode: 'none', depthCompare: 'always', depthWriteEnabled: false,
    colorFormat: format, depthFormat: null, sampleCount: 1,
    blendState: {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    },
    vertexBuffers: [{
      stepMode: 'instance', arrayStride: POINT_FLOATS * Float32Array.BYTES_PER_ELEMENT,
      attributes: [0, 1, 2, 3].map(shaderLocation => ({ shaderLocation, offset: 16 * shaderLocation, format: 'float32x4' })),
    }],
    bindGroupLayouts: [{ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX,
      buffer: { type: 'uniform', minBindingSize: POINT_FRAME_FLOATS * Float32Array.BYTES_PER_ELEMENT } }] }],
  };
}
