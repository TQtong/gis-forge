// ============================================================
// compositor/csm.wgsl — Cascaded Shadow Maps (CSM) 采样 / 应用
// ============================================================
//
// 级联阴影贴图：把相机视锥沿深度方向分成 N 个级联（典型 3-4 级），
// 每级拟合一张独立的 directional light 正交投影阴影贴图。近处用高分辨率，
// 远处用低分辨率，解决单张 shadow map 无法同时满足近处锯齿和远处覆盖的矛盾。
//
// 本着色器：屏幕空间后处理，对每个像素：
//   1. 从 depth 重建视空间/世界空间位置
//   2. 根据线性深度选择级联
//   3. 变换到光空间 → shadow map uv + depth
//   4. PCF 3×3 软阴影采样
//   5. 输出可见度 [0, 1]
//
// 绑定：
//   group(0) binding(0): depth_tex        — 场景深度
//   group(0) binding(1): shadow_maps      — texture_depth_2d_array（4 级）
//   group(0) binding(2): shadow_sampler   — sampler_comparison
//   group(0) binding(3): depth_sampler    — sampler
//   group(0) binding(4): uniforms         — CSMUniforms
//
// 级联分割距离、光空间 VP 矩阵由 TS 侧 computeCSMCascades() 计算。
// ============================================================



struct CSMUniforms {
  // 相机矩阵
  invViewProj: mat4x4<f32>,
  // 每级的光空间视投影矩阵
  lightVP: array<mat4x4<f32>, 4>,
  // 每级结束的视空间深度（线性，米）；最后一级 = far
  cascadeSplits: vec4<f32>,
  // 所有标量打包到一个 vec4 避免 "array<mat4x4,N> + vec4 + 标量" 的对齐歧义：
  //   x = depthBias (典型 0.0005)
  //   y = normalBias (典型 0.01)
  //   z = pcfRadius (texels)
  //   w = active cascade count (1 through 4)
  params: vec4<f32>,
  // 相机投影参数 xy = (near, far)，用于从 NDC 深度反算视空间 z：
  //   Reversed-Z viewZ = near / (near/far + depth*(1-near/far))
  // z = orthographic flag, w = reserved
  projParams: vec4<f32>,
}

@group(0) @binding(0) var depth_tex: texture_depth_2d;
@group(0) @binding(1) var shadow_maps: texture_depth_2d_array;
@group(0) @binding(2) var shadow_sampler: sampler_comparison;
@group(0) @binding(3) var depth_sampler: sampler;
@group(0) @binding(4) var<uniform> u: CSMUniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

/// 从非线性深度 + uv 重建世界空间坐标。
fn reconstructWorldPos(uv: vec2<f32>, depth: f32) -> vec3<f32> {
  let ndc = vec3<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth);
  let clip = vec4<f32>(ndc, 1.0);
  let world = u.invViewProj * clip;
  return world.xyz / world.w;
}

/// Reconstruct positive camera distance from the mandatory finite reversed depth.
fn linearDepthFromNdc(depth: f32) -> f32 {
  let near = u.projParams.x;
  let far = u.projParams.y;
  if (u.projParams.z > 0.5) { return far - depth * (far - near); }
  let ratio = near / far;
  return near / (ratio + depth * (1.0 - ratio));
}

/// Bound the active count by both uniform storage and the actual array attachment.
fn cascadeCount() -> u32 {
  return min(min(u32(u.params.w), 4u), textureNumLayers(shadow_maps));
}

/// Select by physical view distance, with the last active cascade as the fallback.
fn selectCascade(viewZ: f32, count: u32) -> u32 {
  for (var i = 0u; i + 1u < count; i++) {
    if (viewZ <= u.cascadeSplits[i]) { return i; }
  }
  return count - 1u;
}

/// 3×3 PCF 软阴影采样。
fn pcfShadow(layer: u32, lightUV: vec2<f32>, refDepth: f32) -> f32 {
  let texelSize = 1.0 / vec2<f32>(textureDimensions(shadow_maps, 0).xy);
  let pcfRadius = u.params.z;
  var sum: f32 = 0.0;
  // 9 samples in a grid
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let offset = vec2<f32>(f32(dx), f32(dy)) * texelSize * pcfRadius;
      let uv = lightUV + offset;
      // Missing coverage outside the light frustum is illuminated, not a repeated edge occluder.
      if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
        sum += 1.0;
      } else {
        sum += textureSampleCompareLevel(shadow_maps, shadow_sampler, uv, layer, refDepth);
      }
    }
  }
  return sum / 9.0;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) f32 {
  let depth = textureLoad(depth_tex, vec2i(in.position.xy), 0);
  let worldPos = reconstructWorldPos(in.uv, depth);
  // Derivatives must be computed before divergent background/cascade branches.
  let normalVector = cross(dpdx(worldPos), dpdy(worldPos));
  let normalLength = length(normalVector);
  let surfaceNormal = normalVector / max(normalLength, 1e-20);
  if (depth == 0.0) { return 1.0; }

  let count = cascadeCount();
  if (count == 0u) { return 1.0; }
  let viewZ = linearDepthFromNdc(depth);
  if (viewZ > u.cascadeSplits[count - 1u]) { return 1.0; }
  let cascade = selectCascade(viewZ, count);
  let lightVP = u.lightVP[cascade];
  // Its Z row increases towards the source. Apply intentional receiver-side normal and depth bias.
  let lightDirection = normalize(vec3f(lightVP[0].z, lightVP[1].z, lightVP[2].z));
  let normal = select(-surfaceNormal, surfaceNormal, dot(surfaceNormal, lightDirection) >= 0.0);
  let receiver = worldPos + normal * u.params.y;
  let lightClip = lightVP * vec4f(receiver, 1.0);
  if (lightClip.w == 0.0) { return 1.0; }
  let lightNdc = lightClip.xyz / lightClip.w;
  let lightUV = vec2f(lightNdc.x * 0.5 + 0.5, 0.5 - lightNdc.y * 0.5);
  if (any(lightUV < vec2f(0.0)) || any(lightUV > vec2f(1.0)) || lightNdc.z < 0.0 || lightNdc.z > 1.0) {
    return 1.0;
  }
  // greater-equal keeps an empty zero map and an equal-depth receiver illuminated.
  return pcfShadow(cascade, lightUV, lightNdc.z + u.params.x);
}
