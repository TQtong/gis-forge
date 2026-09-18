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

fn opticsUvPixel(uv:vec2<f32>)->vec2<i32>{
  let dimensions=vec2<i32>(textureDimensions(opticsColor));
  return clamp(vec2<i32>(uv*vec2<f32>(dimensions)),vec2<i32>(0),dimensions-vec2<i32>(1));
}

fn opticsSampleUv(uv:vec2<f32>)->vec3<f32>{
  return textureLoad(opticsColor,opticsUvPixel(clamp(uv,vec2<f32>(0.0),vec2<f32>(1.0))),0).rgb;
}

fn opticsBright(color:vec3<f32>,threshold:f32)->vec3<f32>{
  // Soft-knee extraction keeps the HDR shoulder continuous and prevents
  // threshold flicker from turning into temporal lens-flare pops.
  let luminance=opticsLuma(max(color,vec3<f32>(0.0)));
  let knee=max(threshold*0.25,0.05);
  let weight=smoothstep(threshold-knee,threshold+knee,luminance);
  // Clamp only the extracted feature, never the scene color. A solar disc is
  // intentionally very bright in HDR; allowing its full radiance into a small
  // single-pass blur creates a non-physical cross-shaped flare.
  let feature=min(max(color-vec3<f32>(threshold),vec3<f32>(0.0)),vec3<f32>(threshold*4.0+1.0));
  return feature*weight;
}

fn opticsBrightAtUv(uv:vec2<f32>,threshold:f32)->vec3<f32>{
  return opticsBright(opticsSampleUv(uv),threshold);
}

fn opticsBloom(pixel:vec2<i32>,radius:f32,threshold:f32)->vec3<f32>{
  let r=max(radius,0.5);var sum=vec3<f32>(0.0);
  // Four footprints approximate the reference threshold → blur → mipmap
  // chain while keeping this EP5 pass self-contained and tree-shakable.
  let scales=array<f32,4>(1.0,2.0,4.0,8.0);
  let scaleWeights=array<f32,4>(0.46,0.30,0.17,0.07);
  // A separable-looking cardinal cross leaks into the final image as a star
  // shape when the source is a tiny solar disc. Use a normalized 3x3 Gaussian
  // footprint so the same single pass stays rotationally smooth.
  let taps=array<vec2<f32>,9>(vec2<f32>(-1.0,-1.0),vec2<f32>(0.0,-1.0),vec2<f32>(1.0,-1.0),
    vec2<f32>(-1.0,0.0),vec2<f32>(0.0,0.0),vec2<f32>(1.0,0.0),
    vec2<f32>(-1.0,1.0),vec2<f32>(0.0,1.0),vec2<f32>(1.0,1.0));
  let tapWeights=array<f32,9>(1.0,2.0,1.0,2.0,4.0,2.0,1.0,2.0,1.0);
  for(var level:u32=0u;level<4u;level++){
    let footprint=r*scales[level];var levelSum=vec3<f32>(0.0);
    for(var i:u32=0u;i<9u;i++){
      let value=opticsBright(opticsSample(pixel,vec2<i32>(round(taps[i]*footprint))),threshold);
      levelSum+=value*tapWeights[i];
    }
    sum+=levelSum*(scaleWeights[level]/16.0);
  }
  return sum;
}

fn opticsLensGhosts(uv:vec2<f32>,sunUv:vec2<f32>,threshold:f32)->vec3<f32>{
  let center=vec2<f32>(0.5);let axis=sunUv-center;
  // A ghost is a blurred, reflected source image. Sampling the raw source at
  // every output pixel turns a single solar texel into a column of white dots;
  // use a finite footprint around each reflected center instead.
  let source=opticsBrightAtUv(sunUv,threshold)+opticsBrightAtUv(sunUv+vec2<f32>(0.002,0.0),threshold)*0.5+
    opticsBrightAtUv(sunUv+vec2<f32>(-0.002,0.0),threshold)*0.5;
  var result=vec3<f32>(0.0);
  let offsets=array<f32,9>(-5.0,-1.5,-0.4,-0.2,-0.1,0.7,1.0,2.5,10.0);
  let colors=array<vec3<f32>,9>(
    vec3<f32>(0.8,0.8,1.0),vec3<f32>(1.0,0.8,0.4),vec3<f32>(0.9,1.0,0.8),
    vec3<f32>(1.0,0.8,0.4),vec3<f32>(0.9,0.7,0.7),vec3<f32>(0.5,1.0,0.4),
    vec3<f32>(0.5,0.5,0.5),vec3<f32>(1.0,1.0,0.6),vec3<f32>(0.5,0.8,1.0));
  for(var i:u32=0u;i<9u;i++){
    let ghostCenter=clamp(center-axis*offsets[i],vec2<f32>(0.0),vec2<f32>(1.0));
    let delta=(uv-ghostCenter)*vec2<f32>(max(opticsFrame.sun.w,0.1),1.0);
    let radius=0.012+abs(offsets[i])*0.002;
    let footprint=exp(-dot(delta,delta)/(2.0*radius*radius));
    let edge=1.0-smoothstep(0.35,0.85,length(ghostCenter-center)/0.70710678);
    result+=source*colors[i]*footprint*edge;
  }
  return result;
}

fn opticsLensHalo(uv:vec2<f32>,sunUv:vec2<f32>,threshold:f32)->vec3<f32>{
  let aspect=max(opticsFrame.sun.w,0.1);
  let delta=(uv-sunUv)*vec2<f32>(aspect,1.0);
  let distanceToSun=length(delta);
  let ring=1.0-smoothstep(0.20,0.34,abs(distanceToSun-0.30));
  let chromatic=vec3<f32>(
    opticsBrightAtUv(sunUv+delta*0.30+vec2<f32>(-0.002,0.0),threshold).r,
    opticsBrightAtUv(sunUv+delta*0.30,threshold).g,
    opticsBrightAtUv(sunUv+delta*0.30+vec2<f32>(0.002,0.0),threshold).b);
  return chromatic*ring;
}

fn opticsLensGlare(uv:vec2<f32>,sunUv:vec2<f32>,threshold:f32)->vec3<f32>{
  let axis=normalize(vec2<f32>(0.5)-sunUv);
  var result=vec3<f32>(0.0);
  for(var i:i32=-3;i<=3;i++){
    let sampleUv=sunUv+axis*f32(i)*0.035+(uv-sunUv);
    let weight=1.0-abs(f32(i))/4.0;
    result+=opticsBrightAtUv(sampleUv,threshold)*weight;
  }
  return result/7.0;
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
  // The solar disc is several orders of magnitude above ordinary scene HDR.
  // Keep the bloom response in the reference display range instead of letting
  // one pixel wash the entire horizon after ACES mapping.
  color+=bloom*opticsFrame.controls.y*0.08;
  let sunDistance=distance(uv,opticsFrame.sun.xy);let sunVisible=opticsFrame.sun.z;
  if(opticsFrame.lens.x>0.0&&sunVisible>0.5){
    let lensThreshold=opticsFrame.controls.z*1.5;
    let ghosts=select(vec3<f32>(0.0),opticsLensGhosts(uv,opticsFrame.sun.xy,lensThreshold),opticsFrame.lens.y>0.5);
    let halo=select(vec3<f32>(0.0),opticsLensHalo(uv,opticsFrame.sun.xy,lensThreshold),opticsFrame.lens.z>0.5);
    let glare=select(vec3<f32>(0.0),opticsLensGlare(uv,opticsFrame.sun.xy,lensThreshold),opticsFrame.lens.w>0.5);
    let sourceFade=exp(-sunDistance*8.0);
    // The reference defaults use approximately 1e-3 feature gains. The UI
    // exposes a friendlier [0,5] range, so convert it here before compositing
    // to keep a visible but non-dominating solar flare.
    color+=(ghosts*0.008+halo*0.035+glare*0.018)*opticsFrame.lens.x*0.002*sourceFade;
  }
  color*=exp2(opticsFrame.controls.x);
  if(opticsFrame.grading.x>0.5){color=opticsApplyLut(color,opticsFrame.grading.y);}
  if(opticsFrame.grading.z>0.5){color=opticsAces(max(color,vec3<f32>(0.0)));}
  if(opticsFrame.grading.w>0.5){color+=((opticsHash(pixel)-0.5)/255.0);}
  return vec4<f32>(max(color,vec3<f32>(0.0)),1.0);
}
