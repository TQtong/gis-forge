// Resolve the low-resolution cloud composite back onto the full-resolution HDR scene.
// The primary pass stores a premultiplied-looking composite, so reconstruct radiance
// before applying the full-resolution scene color; this avoids dark halos at cloud edges.
@group(2) @binding(0) var cloudPrimaryColor:texture_2d<f32>;
@group(2) @binding(1) var cloudPrimaryTransmission:texture_2d<f32>;
@group(2) @binding(2) var cloudSceneColor:texture_2d<f32>;

struct CloudResolveSample {
  radiance:vec3<f32>,
  transmission:f32,
};

struct CloudResolveOutput {
  @location(0) color:vec4<f32>,
};

fn cloudResolveClampPixel(pixel:vec2<i32>,size:vec2<i32>)->vec2<i32>{
  return clamp(pixel,vec2<i32>(0),max(size-vec2<i32>(1),vec2<i32>(0)));
}

fn cloudResolveSampleAt(pixel:vec2<i32>,primarySize:vec2<i32>,sceneSize:vec2<i32>)->CloudResolveSample{
  let primaryPixel=cloudResolveClampPixel(pixel,primarySize);
  let uv=(vec2<f32>(primaryPixel)+vec2<f32>(0.5))/vec2<f32>(primarySize);
  let scenePixel=cloudResolveClampPixel(vec2<i32>(uv*vec2<f32>(sceneSize)),sceneSize);
  let primary=textureLoad(cloudPrimaryColor,primaryPixel,0);
  let transmission=clamp(textureLoad(cloudPrimaryTransmission,primaryPixel,0).x,0.0,1.0);
  let base=textureLoad(cloudSceneColor,scenePixel,0);
  // The primary pass wrote base * transmission + in-scattered radiance. Rebuild
  // the latter so the destination pixel can use its own, sharper base color.
  // Keep the signed residual: the primary pass may have darkened the scene with
  // the cloud Beer map before adding in-scattered radiance. Clamping here would
  // erase that ground-shadow contribution during the full-resolution resolve.
  return CloudResolveSample(primary.rgb-base.rgb*transmission,transmission);
}

fn computeColor(input:FragmentInput)->CloudResolveOutput{
  let sceneSize=vec2<i32>(textureDimensions(cloudSceneColor));
  let primarySize=vec2<i32>(textureDimensions(cloudPrimaryColor));
  let fullPixel=cloudResolveClampPixel(vec2<i32>(input.position.xy),sceneSize);
  let base=textureLoad(cloudSceneColor,fullPixel,0);
  let uv=(vec2<f32>(fullPixel)+vec2<f32>(0.5))/vec2<f32>(sceneSize);
  let primaryCoordinate=uv*vec2<f32>(primarySize)-vec2<f32>(0.5);
  let floorCoordinate=floor(primaryCoordinate);
  let fraction=fract(primaryCoordinate);
  let p00=vec2<i32>(floorCoordinate);
  let p10=p00+vec2<i32>(1,0);
  let p01=p00+vec2<i32>(0,1);
  let p11=p00+vec2<i32>(1,1);
  let s00=cloudResolveSampleAt(p00,primarySize,sceneSize);
  let s10=cloudResolveSampleAt(p10,primarySize,sceneSize);
  let s01=cloudResolveSampleAt(p01,primarySize,sceneSize);
  let s11=cloudResolveSampleAt(p11,primarySize,sceneSize);
  let w00=(1.0-fraction.x)*(1.0-fraction.y);
  let w10=fraction.x*(1.0-fraction.y);
  let w01=(1.0-fraction.x)*fraction.y;
  let w11=fraction.x*fraction.y;
  let radiance=s00.radiance*w00+s10.radiance*w10+s01.radiance*w01+s11.radiance*w11;
  let transmission=clamp(s00.transmission*w00+s10.transmission*w10+s01.transmission*w01+s11.transmission*w11,0.0,1.0);
  return CloudResolveOutput(vec4<f32>(max(base.rgb*transmission+radiance,vec3<f32>(0.0)),base.a));
}
