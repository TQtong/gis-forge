// 顶点着色器：以 4 顶点 triangle-strip 完整覆盖 [-1, 1]² 视口，确保每级 Mipmap 精确 2×2 下采样不裁切
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  var output: VertexOutput;
  // vertexIndex = 0..3 依次映射到 (-1,-1), (+1,-1), (-1,+1), (+1,+1)，对应 WebGPU 纹理 UV (0,1), (1,1), (0,0), (1,0)
  let u = f32(vertexIndex & 1u);
  let v = f32((vertexIndex >> 1u) & 1u);
  output.position = vec4f(u * 2.0 - 1.0, v * 2.0 - 1.0, 0.0, 1.0);
  output.uv = vec2f(u, 1.0 - v);
  return output;
}

@group(0) @binding(0) var srcTexture: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSample(srcTexture, srcSampler, uv);
}
