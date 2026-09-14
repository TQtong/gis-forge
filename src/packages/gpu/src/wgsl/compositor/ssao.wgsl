// Existing 16-sample SSAO, with finite Reversed-Z and point-sampled view-space data.
struct SsaoUniforms {
  proj: mat4x4f,
  invProj: mat4x4f,
  samples: array<vec4f,16>,
  screen: vec4f,
  params: vec4f, // radius, bias, intensity, signed-normal flag
};
@group(0) @binding(0) var depth_tex: texture_depth_2d;
@group(0) @binding(1) var normal_tex: texture_2d<f32>;
@group(0) @binding(2) var noise_tex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> u: SsaoUniforms;
fn ssao_view(uv: vec2f, depth: f32) -> vec4f {
  return u.invProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
}
@fragment fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let pixel = vec2i(input.position.xy);
  let depth = textureLoad(depth_tex, pixel, 0);
  if (!geoforge_has_geometry_depth(depth) || u.params.x == 0.0 || u.params.z == 0.0) { return vec4f(1.0); }
  let uv = input.position.xy / u.screen.xy;
  let homogeneous = ssao_view(uv, depth);
  if (!(homogeneous.w > 0.0)) { return vec4f(1.0); }
  let position = homogeneous.xyz / homogeneous.w;
  let packedNormal = textureLoad(normal_tex, pixel, 0).xyz;
  let decoded = select(packedNormal * 2.0 - 1.0, packedNormal, u.params.w == 1.0);
  let largestNormal = max(abs(decoded.x), max(abs(decoded.y), abs(decoded.z)));
  if (!(largestNormal > 0.0)) { return vec4f(1.0); }
  let normal = normalize(decoded / largestNormal);
  let random = textureLoad(noise_tex, pixel % vec2i(textureDimensions(noise_tex)), 0).xyz;
  let largestRandom = max(abs(random.x), max(abs(random.y), abs(random.z)));
  var randomDirection = vec3f(0.0);
  if (largestRandom > 0.0) { randomDirection = random / largestRandom; }
  var tangent = randomDirection - normal * dot(randomDirection, normal);
  // A parallel/zero noise vector has no tangent. Choose a stable perpendicular axis instead.
  if (dot(tangent, tangent) < 0.00000001) {
    let axis = select(vec3f(0,0,1), vec3f(0,1,0), abs(normal.z) > 0.99);
    tangent = cross(axis, normal);
  }
  tangent = normalize(tangent);
  let basis = mat3x3f(tangent, cross(normal, tangent), normal);
  var occlusion = 0.0;
  for (var i = 0u; i < 16u; i++) {
    let samplePosition = position + basis * u.samples[i].xyz * u.params.x;
    let projected = u.proj * vec4f(samplePosition, 1.0);
    // Behind-camera, near/far-clipped and off-screen samples carry no visible occluder evidence.
    if (!(projected.w > 0.0) || projected.z < 0.0 || projected.z > projected.w) { continue; }
    let sampleUv = vec2f(projected.x / projected.w * 0.5 + 0.5, 0.5 - projected.y / projected.w * 0.5);
    if (any(sampleUv < vec2f(0.0)) || any(sampleUv >= vec2f(1.0))) { continue; }
    let samplePixel = vec2i(sampleUv * u.screen.xy);
    let sampleDepth = textureLoad(depth_tex, samplePixel, 0);
    if (!geoforge_has_geometry_depth(sampleDepth)) { continue; }
    // Reconstruct at the selected texel center, rather than at a different location inside that texel.
    let sampled = ssao_view((vec2f(samplePixel) + vec2f(0.5)) / u.screen.xy, sampleDepth);
    if (!(sampled.w > 0.0)) { continue; }
    let sampledZ = sampled.z / sampled.w;
    let delta = abs(position.z - sampledZ);
    var rangeWeight = 1.0;
    if (delta > u.params.x) { rangeWeight = smoothstep(0.0, 1.0, u.params.x / delta); }
    if (sampledZ - samplePosition.z > u.params.y) { occlusion += rangeWeight; }
  }
  // Min before multiplication prevents extreme valid intensity from overflowing a nonnegative response.
  let response = min(occlusion / 16.0, 1.0 / max(u.params.z, 1.0)) * u.params.z;
  let visibility = 1.0 - clamp(response, 0.0, 1.0);
  return vec4f(visibility, visibility, visibility, 1.0);
}
