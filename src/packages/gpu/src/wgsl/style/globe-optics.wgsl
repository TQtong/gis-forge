// Linear HDR postprocessing. All sampling occurs before the single display
// pass, so exposure, bloom and lens energy remain in scene-linear units.
@group(2) @binding(0) var opticsColor:texture_2d<f32>;
@group(3) @binding(0) var opticsLutSampler:sampler;
@group(3) @binding(1) var opticsLut:texture_3d<f32>;
@group(2) @binding(1) var opticsDepth:texture_depth_2d;
@group(2) @binding(2) var opticsNormal:texture_2d<f32>;
@group(2) @binding(3) var opticsVelocity:texture_2d<f32>;
@group(3) @binding(2) var opticsTransmittanceLut:texture_2d<f32>;
@group(3) @binding(3) var opticsMultipleScatteringLut:texture_2d<f32>;
@group(3) @binding(4) var opticsIrradianceLut:texture_2d<f32>;
@group(3) @binding(5) var opticsScatteringLut:texture_3d<f32>;
@group(3) @binding(6) var opticsSingleMieLut:texture_3d<f32>;
@group(3) @binding(7) var opticsHigherOrderLut:texture_3d<f32>;

fn opticsLuma(color:vec3<f32>)->f32{return dot(color,vec3<f32>(0.2126,0.7152,0.0722));}
fn opticsAces(color:vec3<f32>)->vec3<f32>{
  let a=2.51;let b=0.03;let c=2.43;let d=0.59;let e=0.14;
  return clamp((color*(a*color+b))/(color*(c*color+d)+e),vec3<f32>(0.0),vec3<f32>(1.0));
}
fn opticsHash(pixel:vec2<i32>)->f32{return fract(sin(dot(vec2<f32>(pixel),vec2<f32>(12.9898,78.233)))*43758.5453);}
fn opticsSample(pixel:vec2<i32>,offset:vec2<i32>)->vec3<f32>{return textureLoad(opticsColor,pixel+offset,0).rgb;}

fn opticsBloom(pixel:vec2<i32>,radius:f32,threshold:f32)->vec3<f32>{
  let r=max(radius,0.5);var sum=vec3<f32>(0.0);var weight=0.0;
  let offsets=array<vec2<i32>,9>(vec2<i32>(-2,0),vec2<i32>(-1,0),vec2<i32>(1,0),vec2<i32>(2,0),
    vec2<i32>(0,-2),vec2<i32>(0,-1),vec2<i32>(0,1),vec2<i32>(0,2),vec2<i32>(0,0));
  for(var i:u32=0u;i<9u;i++){
    let value=opticsSample(pixel,vec2<i32>(round(vec2<f32>(offsets[i])*r)));
    let bright=max(opticsLuma(value)-threshold,0.0);sum+=value*bright;weight+=bright;
  }
  return select(vec3<f32>(0.0),sum/max(weight,0.0001),weight>0.0001);
}

fn opticsFilter(pixel:vec2<i32>,mode:f32,radius:f32,threshold:f32)->vec3<f32>{
  if(mode<0.5){return textureLoad(opticsColor,pixel,0).rgb;}
  let center=textureLoad(opticsColor,pixel,0).rgb;
  if(mode<1.5){return max(center-vec3<f32>(threshold),vec3<f32>(0.0));}
  let r=max(radius,1.0);var value=center;var count=1.0;
  if(mode<3.5){
    value+=opticsSample(pixel,vec2<i32>(round(vec2<f32>(-r,-r))));value+=opticsSample(pixel,vec2<i32>(round(vec2<f32>(r,r))));
    value+=opticsSample(pixel,vec2<i32>(round(vec2<f32>(-r,r))));value+=opticsSample(pixel,vec2<i32>(round(vec2<f32>(r,-r))));count+=4.0;
  }else{
    let dims=vec2<i32>(textureDimensions(opticsColor));let halfSize=max(dims/2,vec2<i32>(1));
    value+=textureLoad(opticsColor,clamp(pixel/2,vec2<i32>(0),halfSize-vec2<i32>(1)),0).rgb;count+=1.0;
  }
  let filtered=value/count;return select(filtered,filtered*0.92+center*0.08,mode>4.5);
}
fn opticsApplyLut(color:vec3<f32>,strength:f32)->vec3<f32>{
  let base=max(color,vec3<f32>(0.0));
  let mapped=textureSampleLevel(opticsLut,opticsLutSampler,clamp(base,vec3<f32>(0.0),vec3<f32>(1.0)),0.0).rgb;
  return mix(base,mapped,clamp(strength,0.0,1.0));
}
fn opticsAtmosphereLutDebug(pixel:vec2<i32>)->vec4<f32>{
  let uv=(vec2<f32>(pixel)+vec2<f32>(0.5))/max(opticsFrame.viewport.xy,vec2<f32>(1.0));
  let index=opticsFrame.viewport.z;
  let slice=clamp(opticsFrame.viewport.w,0.0,1.0);
  if(index<0.5){return vec4<f32>(textureSampleLevel(opticsTransmittanceLut,opticsLutSampler,uv,0.0).rgb,1.0);}
  if(index<1.5){return vec4<f32>(textureSampleLevel(opticsMultipleScatteringLut,opticsLutSampler,uv,0.0).rgb,1.0);}
  if(index<2.5){return vec4<f32>(textureSampleLevel(opticsIrradianceLut,opticsLutSampler,uv,0.0).rgb,1.0);}
  let uvw=vec3<f32>(uv,slice);
  if(index<3.5){return vec4<f32>(textureSampleLevel(opticsScatteringLut,opticsLutSampler,uvw,0.0).rgb,1.0);}
  if(index<4.5){return vec4<f32>(textureSampleLevel(opticsSingleMieLut,opticsLutSampler,uvw,0.0).rgb,1.0);}
  return vec4<f32>(textureSampleLevel(opticsHigherOrderLut,opticsLutSampler,uvw,0.0).rgb,1.0);
}
fn opticsDebug(pixel:vec2<i32>,view:f32)->vec4<f32>{
  if(view<0.5){return textureLoad(opticsColor,pixel,0);}
  if(view<1.5){let depth=textureLoad(opticsDepth,pixel,0);return vec4<f32>(vec3<f32>(depth),1.0);}
  if(view<2.5){let depth=textureLoad(opticsDepth,pixel,0);return vec4<f32>(vec3<f32>(sqrt(max(depth,0.0))),1.0);}
  if(view<3.5){let normal=normalize(textureLoad(opticsNormal,pixel,0).xyz);return vec4<f32>(normal*0.5+0.5,1.0);}
  if(view<4.5){let velocity=textureLoad(opticsVelocity,pixel,0);return vec4<f32>(vec3<f32>(length(velocity)*32.0),1.0);}
  if(view<5.5){let depth=textureLoad(opticsDepth,pixel,0);return vec4<f32>(vec3<f32>(select(1.0,0.0,depth>0.0)),1.0);}
  return opticsAtmosphereLutDebug(pixel);
}

fn computeColor(input:FragmentInput)->vec4<f32>{
  let pixel=vec2<i32>(input.position.xy);let uv=(vec2<f32>(pixel)+vec2<f32>(0.5))/max(opticsFrame.viewport.xy,vec2<f32>(1.0));
  if(opticsFrame.filterParams.w>0.5){return opticsDebug(pixel,opticsFrame.filterParams.w);}
  var color=opticsFilter(pixel,opticsFrame.filterParams.x,opticsFrame.filterParams.y,opticsFrame.filterParams.z);
  let bloom=opticsBloom(pixel,opticsFrame.controls.w*4.0,opticsFrame.controls.z);
  color+=bloom*opticsFrame.controls.y;
  let sunDistance=distance(uv,opticsFrame.sun.xy);let sunVisible=opticsFrame.sun.z;
  if(opticsFrame.lens.x>0.0&&sunVisible>0.5){
    let halo=exp(-abs(sunDistance-0.18)*42.0)*opticsFrame.lens.z;
    let glare=exp(-sunDistance*18.0)*opticsFrame.lens.w;
    let ghostUv=clamp(vec2<f32>(0.5)+(vec2<f32>(0.5)-uv)*0.55,vec2<f32>(0.0),vec2<f32>(1.0));
    let ghostPixel=vec2<i32>(ghostUv*opticsFrame.viewport.xy);
    color+=vec3<f32>(1.0,0.72,0.42)*(halo+glare)*opticsFrame.lens.x;
    color+=opticsSample(pixel,ghostPixel-pixel)*opticsFrame.lens.x*opticsFrame.lens.y*0.08;
  }
  color*=exp2(opticsFrame.controls.x);
  if(opticsFrame.grading.x>0.5){color=opticsApplyLut(color,opticsFrame.grading.y);}
  if(opticsFrame.grading.z>0.5){color=opticsAces(max(color,vec3<f32>(0.0)));}
  if(opticsFrame.grading.w>0.5){color+=((opticsHash(pixel)-0.5)/255.0);}
  return vec4<f32>(max(color,vec3<f32>(0.0)),1.0);
}
