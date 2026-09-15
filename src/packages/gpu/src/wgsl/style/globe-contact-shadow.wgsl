@group(2) @binding(0) var contactColor: texture_2d<f32>;
@group(3) @binding(0) var contactDepth: texture_depth_2d;

fn computeColor(input: FragmentInput) -> vec4<f32> {
  let pixel = vec2<i32>(input.position.xy);
  let dims = vec2<i32>(textureDimensions(contactDepth));
  let color = textureLoad(contactColor, pixel, 0);
  let currentDepth = textureLoad(contactDepth, pixel, 0);
  if (currentDepth <= 0.0 || contactFrame.params.z < 0.5) { return color; }
  let direction = normalize(contactFrame.params.xy);
  let stepPixels = max(contactFrame.viewport.z, 1.0);
  let bias = max(contactFrame.viewport.w, 0.0001);
  var shadow = 1.0;
  for (var i: i32 = 1; i <= 8; i = i + 1) {
    let offset = vec2<i32>(round(direction * stepPixels * f32(i)));
    let samplePixel = clamp(pixel + offset, vec2<i32>(0), dims - vec2<i32>(1));
    let sampleDepth = textureLoad(contactDepth, samplePixel, 0);
    if (sampleDepth > currentDepth + bias) {
      shadow = min(shadow, 1.0 - contactFrame.params.w * (1.0 - f32(i) / 8.0));
    }
  }
  return vec4<f32>(color.rgb * shadow, color.a);
}
