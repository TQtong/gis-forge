// Downsample the current cloud-composited HDR output into the pass-owned temporal history.
// The target is half resolution, so every history texel stores the average of the matching
// 2x2 full-resolution neighborhood. This keeps bandwidth bounded while retaining enough
// low-frequency cloud radiance for the next frame's conservative resolve.
@group(2) @binding(0) var cloudHistorySource:texture_2d<f32>;
@group(2) @binding(1) var cloudHistoryTransmissionSource:texture_2d<f32>;
@group(2) @binding(2) var cloudHistoryDistanceSource:texture_2d<f32>;

struct CloudOutput {
  @location(0) color:vec4<f32>,
  @location(1) transmission:f32,
  @location(2) distance:f32,
};

fn computeColor(input:FragmentInput)->CloudOutput{
  let sourceSize=vec2<i32>(textureDimensions(cloudHistorySource));
  let pixel=vec2<i32>(input.position.xy);
  let base=clamp(pixel*2,vec2<i32>(0),sourceSize-vec2<i32>(1));
  let p00=textureLoad(cloudHistorySource,base,0);
  let p10=textureLoad(cloudHistorySource,min(base+vec2<i32>(1,0),sourceSize-vec2<i32>(1)),0);
  let p01=textureLoad(cloudHistorySource,min(base+vec2<i32>(0,1),sourceSize-vec2<i32>(1)),0);
  let p11=textureLoad(cloudHistorySource,min(base+vec2<i32>(1,1),sourceSize-vec2<i32>(1)),0);
  let t00=textureLoad(cloudHistoryTransmissionSource,base,0).x;
  let t10=textureLoad(cloudHistoryTransmissionSource,min(base+vec2<i32>(1,0),sourceSize-vec2<i32>(1)),0).x;
  let t01=textureLoad(cloudHistoryTransmissionSource,min(base+vec2<i32>(0,1),sourceSize-vec2<i32>(1)),0).x;
  let t11=textureLoad(cloudHistoryTransmissionSource,min(base+vec2<i32>(1,1),sourceSize-vec2<i32>(1)),0).x;
  let d00=textureLoad(cloudHistoryDistanceSource,base,0).x;
  let d10=textureLoad(cloudHistoryDistanceSource,min(base+vec2<i32>(1,0),sourceSize-vec2<i32>(1)),0).x;
  let d01=textureLoad(cloudHistoryDistanceSource,min(base+vec2<i32>(0,1),sourceSize-vec2<i32>(1)),0).x;
  let d11=textureLoad(cloudHistoryDistanceSource,min(base+vec2<i32>(1,1),sourceSize-vec2<i32>(1)),0).x;
  return CloudOutput((p00+p10+p01+p11)*0.25,(t00+t10+t01+t11)*0.25,min(min(d00,d10),min(d01,d11)));
}
