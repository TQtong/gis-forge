// Store the current half-resolution cloud composite in the pass-owned temporal history.
// The primary cloud target and all three history channels intentionally share the same
// edge scale, so copying preserves the temporal resolve's radiance and depth moments.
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
  let base=clamp(pixel,vec2<i32>(0),sourceSize-vec2<i32>(1));
  let color=textureLoad(cloudHistorySource,base,0);
  let transmission=textureLoad(cloudHistoryTransmissionSource,base,0).x;
  let distance=textureLoad(cloudHistoryDistanceSource,base,0).x;
  return CloudOutput(color,transmission,distance);
}
