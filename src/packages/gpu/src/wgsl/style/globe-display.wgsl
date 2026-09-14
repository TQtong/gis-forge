@group(3) @binding(0) var hdrTexture: texture_2d<f32>;
fn computeColor(input: FragmentInput) -> vec4<f32> {
  let hdr = textureLoad(hdrTexture, vec2<i32>(input.position.xy), 0);
  return vec4<f32>(globeLinearToSRGB(hdr.rgb), 1.0);
}
