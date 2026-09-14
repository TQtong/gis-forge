fn computeColor(input: FragmentInput) -> vec4<f32> {
  // Separable tent weights conserve each unresolved star's flux under subpixel motion.
  let kernel = max(vec2<f32>(0.0), 1.0 - abs(input.position.xy - input.center));
  let ndc = input.position.xy / stars.viewportAndFlux.xy * vec2<f32>(2.0,-2.0) + vec2<f32>(-1.0,1.0);
  let near = sky.inverseVP * vec4<f32>(ndc,1.0,1.0);
  let ray = normalize(near.xyz / near.w);
  let moonDelta = ray - sky.moonDirectionAndRadius.xyz;
  let sunDelta = ray - sky.sunDirectionAndChord.xyz;
  let moonChord = dot(moonDelta,moonDelta); let sunChord = dot(sunDelta,sunDelta);
  let moonWidth = max(fwidthFine(moonChord),1e-12);
  let sunWidth = max(fwidthFine(sunChord),1e-12);
  // The dark lunar hemisphere occults background stars too. No texture read is needed.
  let moon = (1.0-smoothstep(sky.moonLightAndChord.w-moonWidth*0.5,sky.moonLightAndChord.w+moonWidth*0.5,moonChord)) * sky.moonRadianceAndEnabled.a;
  let sun = (1.0-smoothstep(sky.sunDirectionAndChord.w-sunWidth*0.5,sky.sunDirectionAndChord.w+sunWidth*0.5,sunChord)) * sky.sunRadianceAndEnabled.a;
  return vec4<f32>(input.radiance * kernel.x * kernel.y * (1.0-moon) * (1.0-sun), 0.0);
}
