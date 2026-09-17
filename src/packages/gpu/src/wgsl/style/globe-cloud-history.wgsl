// Downsample the current cloud-composited HDR output into the pass-owned temporal history.
// The target is half resolution, so every history texel stores the average of the matching
// 2x2 full-resolution neighborhood. This keeps bandwidth bounded while retaining enough
// low-frequency cloud radiance for the next frame's conservative resolve.
@group(2) @binding(0) var cloudHistorySource:texture_2d<f32>;

fn computeColor(input:FragmentInput)->vec4<f32>{
  let sourceSize=vec2<i32>(textureDimensions(cloudHistorySource));
  let pixel=vec2<i32>(input.position.xy);
  let base=clamp(pixel*2,vec2<i32>(0),sourceSize-vec2<i32>(1));
  let p00=textureLoad(cloudHistorySource,base,0);
  let p10=textureLoad(cloudHistorySource,min(base+vec2<i32>(1,0),sourceSize-vec2<i32>(1)),0);
  let p01=textureLoad(cloudHistorySource,min(base+vec2<i32>(0,1),sourceSize-vec2<i32>(1)),0);
  let p11=textureLoad(cloudHistorySource,min(base+vec2<i32>(1,1),sourceSize-vec2<i32>(1)),0);
  return (p00+p10+p01+p11)*0.25;
}
