// Adapted from three-geospatial MoonNode, Copyright (c) 2024 Shota Matsuda (MIT).
// See public/3d-effects/ATTRIBUTION.md. Lunar texture: NASA Scientific Visualization Studio.
@group(3) @binding(0) var moonSampler: sampler;
@group(3) @binding(1) var moonColor: texture_2d<f32>;

// Improved Oren-Nayar for roughness=1, albedo=1, following the reference Moon.
fn globeLunarDiffuse(light: vec3<f32>, view: vec3<f32>, normal: vec3<f32>) -> f32 {
  let nl = dot(normal, light);
  let nv = dot(normal, view);
  let s = dot(light, view) - nl * nv;
  let t = mix(1.0, max(max(nl, nv), 0.1), smoothstep(0.0, 0.1, s));
  let a = (1.0 - 0.5 / 1.33 + 0.17 / 1.13) / 3.141592653589793;
  let b = (0.45 / 1.09) / 3.141592653589793;
  return max(nl, 0.0) * max(a + b * s / t, 0.0);
}

// Alpha covers the dark hemisphere as well, so conjunctions can occult the Sun.
fn globeLunarRadiance(direction: vec3<f32>) -> vec4<f32> {
  // This condition is uniform for the draw, so derivatives below stay valid.
  if (sky.moonRadianceAndEnabled.a <= 0.0) { return vec4<f32>(0.0); }
  let ray = normalize(direction);
  let delta = ray - sky.moonDirectionAndRadius.xyz;
  let chordSquared = dot(delta, delta);
  let width = max(fwidthFine(chordSquared), 1e-12);
  let coverage = 1.0 - smoothstep(sky.moonLightAndChord.w - width * 0.5,
    sky.moonLightAndChord.w + width * 0.5, chordSquared);
  // Safe values outside the disk keep all derivatives in uniform control flow.
  let radius = max(sky.moonDirectionAndRadius.w, 1e-12);
  let closest = ray * dot(ray, sky.moonDirectionAndRadius.xyz) - sky.moonDirectionAndRadius.xyz;
  let halfChord = sqrt(max(radius * radius - dot(closest, closest), 0.0));
  let normal = normalize((closest - ray * halfChord) / radius + vec3<f32>(0.0, 0.0, 1e-20));
  let fixed = transpose(sky.moonFixedToECEF) * normal;
  // NASA Moon Kit is north-up and centred on longitude zero; U wraps at ±pi.
  let uv = vec2<f32>(atan2(fixed.y, fixed.x) / 6.283185307179586 + 0.5,
    0.5 - asin(clamp(fixed.z, -1.0, 1.0)) / 3.141592653589793);
  // Fine derivatives retain each row/column's footprint. Coarse derivatives
  // change mip selection at the nonlinear limb when the camera rolls 180°.
  let dx = dpdxFine(uv); let dy = dpdyFine(uv);
  var color = vec3<f32>(0.0);
  if (sky.moonRadianceAndEnabled.a > 0.0 && coverage > 0.0) {
    // Explicit gradients permit conditional lookup and avoid seam-wide derivatives.
    let du = vec2<f32>(dx.x - round(dx.x), dy.x - round(dy.x));
    color = textureSampleGrad(moonColor, moonSampler, uv, vec2<f32>(du.x, dx.y), vec2<f32>(du.y, dy.y)).rgb;
    color *= globeLunarDiffuse(sky.moonLightAndChord.xyz, -ray, normal) * sky.moonRadianceAndEnabled.rgb;
  }
  return vec4<f32>(color, coverage * sky.moonRadianceAndEnabled.a);
}
