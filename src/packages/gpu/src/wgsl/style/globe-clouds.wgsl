// Full-screen volumetric cloud pass backed by the reference weather,
// coarse shape, detail and turbulence textures.
@group(2) @binding(0) var cloudColor:texture_2d<f32>;
@group(2) @binding(1) var cloudDepth:texture_depth_2d;
@group(2) @binding(2) var cloudShadow0:texture_2d<f32>;
@group(2) @binding(3) var cloudShadow1:texture_2d<f32>;
@group(2) @binding(4) var cloudShadow2:texture_2d<f32>;
@group(3) @binding(0) var cloudSampler:sampler;
@group(3) @binding(1) var cloudWeather:texture_2d<f32>;
@group(3) @binding(2) var cloudShape:texture_3d<f32>;
@group(3) @binding(3) var cloudShapeDetail:texture_3d<f32>;
@group(3) @binding(4) var cloudTurbulence:texture_2d<f32>;
@group(3) @binding(5) var cloudOrbitalWeather:texture_2d<f32>;
@group(3) @binding(6) var cloudPreviousHistory:texture_2d<f32>;
@group(3) @binding(7) var cloudPreviousTransmission:texture_2d<f32>;
@group(3) @binding(8) var cloudPreviousDistance:texture_2d<f32>;

const CLOUD_EARTH_RADIUS_KM:f32=6360.0;
const CLOUD_MAX_STEPS:u32=192u;
const CLOUD_MAX_LIGHT_STEPS:u32=16u;
const CLOUD_MAX_SHADOW_STEPS:u32=64u;
const CLOUD_EMPTY_DISTANCE:f32=1.0e20;
const CLOUD_HISTORY_EMPTY_DISTANCE:f32=60000.0;
const CLOUD_MAX_RAY_DISTANCE_KM:f32=200.0;
const CLOUD_MAX_STEP_KM:f32=1.0;
const CLOUD_PERSPECTIVE_STEP_SCALE:f32=1.01;
const CLOUD_MIN_PRIMARY_STEP_KM:f32=0.05;
// Reference cloud densities are integrated over metre-scale steps. This shader stores
// ECEF positions in kilometres, so extinction must be scaled back to metres per km.
const CLOUD_EXTINCTION_PER_KM:f32=1000.0;
const CLOUD_MIN_STEP_KM:f32=0.02;
const CLOUD_ORBITAL_LOD_ALTITUDE_KM:f32=3000.0;
const CLOUD_PI:f32=3.141592653589793;
const CLOUD_EMPTY_DENSITY:f32=0.00001;
const CLOUD_SCATTERING_ALBEDO:f32=0.92;
const CLOUD_MULTI_SCATTERING_OCTAVES:u32=8u;
const CLOUD_PHASE_G_FORWARD:f32=0.7;
const CLOUD_PHASE_G_BACK:f32=-0.2;
const CLOUD_PHASE_MIX:f32=0.5;
const CLOUD_POWDER_SCALE:f32=0.8;
const CLOUD_POWDER_EXPONENT:f32=150.0;
// The physical atmosphere pass supplies the final sky color, but the cloud
// pass owns its participating-medium source term. Keep a small night reserve
// for moon/sky illumination while removing the white daylight source below
// the solar horizon.
const CLOUD_NIGHT_SKY_SCALE:f32=0.03;
const CLOUD_SOLAR_VISIBILITY_END:f32=0.18;
// The scene's solar irradiance is already normalized by the shared HDR sky pass;
// this small factor restores the reference cloud highlight range without clipping
// the fine density gradients into a solid white silhouette.
const CLOUD_DAYLIGHT_RADIANCE_SCALE:f32=2.5;

struct CloudSegmentResult {
  radiance:vec3<f32>,
  transmittance:f32,
  distanceKm:f32,
};

struct CloudMediaSample {
  density:f32,
  scattering:f32,
  extinction:f32,
  heightFraction:f32,
};

struct CloudOutput {
  @location(0) color:vec4<f32>,
  @location(1) transmission:f32,
  @location(2) distance:f32,
};

struct CloudShadowOutput {
  @location(0) value0:f32,
  @location(1) value1:f32,
  @location(2) value2:f32,
};

fn cloudRemapClamped(value:f32,low:f32,high:f32)->f32{
  let delta=high-low;
  if(abs(delta)<0.00001){return select(0.0,1.0,value>=high);}
  return clamp((value-low)/delta,0.0,1.0);
}

fn cloudHash13(value:vec3<f32>)->f32{
  return fract(sin(dot(value,vec3<f32>(12.9898,78.233,37.719)))*43758.5453);
}

fn cloudNDC(pixel:vec2<i32>,width:f32,height:f32)->vec2<f32>{
  let base=vec2<f32>((f32(pixel.x)+0.5)/width*2.0-1.0,1.0-(f32(pixel.y)+0.5)/height*2.0);
  // Geometry was rasterized with a pixel-space projection offset; undo it for the
  // unjittered inverse VP retained by the shared effects frame contract.
  return base+vec2<f32>(2.0*cloudFrame.viewport.z/max(cloudFrame.viewport.x,1.0),
    -2.0*cloudFrame.viewport.w/max(cloudFrame.viewport.y,1.0));
}

fn cloudPrimaryScale()->f32{
  return clamp(cloudFrame.frame.z,0.25,1.0);
}

fn cloudPrimarySize()->vec2<f32>{
  return max(cloudFrame.viewport.xy*cloudPrimaryScale(),vec2<f32>(1.0));
}

fn cloudFullPixel(pixel:vec2<i32>,width:f32,height:f32)->vec2<i32>{
  let uv=(vec2<f32>(pixel)+vec2<f32>(0.5))/vec2<f32>(width,height);
  let fullSize=vec2<i32>(max(cloudFrame.viewport.xy,vec2<f32>(1.0)));
  return clamp(vec2<i32>(uv*vec2<f32>(fullSize)),vec2<i32>(0),fullSize-vec2<i32>(1));
}

fn cloudSphereInterval(origin:vec3<f32>,direction:vec3<f32>,radius:f32)->vec2<f32>{
  let b=dot(origin,direction);let c=dot(origin,origin)-radius*radius;let discriminant=b*b-c;
  if(discriminant<=0.0){return vec2<f32>(CLOUD_EMPTY_DISTANCE,-CLOUD_EMPTY_DISTANCE);}
  let root=sqrt(discriminant);return vec2<f32>(-b-root,-b+root);
}

fn cloudRadiusRange()->vec2<f32>{
  var minimum=CLOUD_EMPTY_DISTANCE;var maximum=CLOUD_EARTH_RADIUS_KM;
  for(var i:u32=0u;i<4u;i++){
    if(i>=u32(cloudFrame.options.x)){break;}
    let layer=cloudFrame.layers[i];
    minimum=min(minimum,CLOUD_EARTH_RADIUS_KM+layer.x);
    maximum=max(maximum,CLOUD_EARTH_RADIUS_KM+layer.x+layer.y);
  }
  return vec2<f32>(minimum,maximum);
}

// The reference package uses a relaxed cube-sphere projection so weather texels cover the
// globe without a latitude singularity. Keep the same face selection and analytic inverse.
fn cloudWeatherUV(positionKm:vec3<f32>)->vec2<f32>{
  let n=normalize(positionKm);let f=abs(n);let c=n/max(max(f.x,f.y),f.z);var m=vec2<f32>(0.0);
  if(f.y>f.x&&f.y>f.z){m=select(n.xz,vec2<f32>(-n.x,n.z),c.y>0.0);}
  else if(f.x>f.y&&f.x>f.z){m=select(vec2<f32>(-n.y,n.z),n.yz,c.x>0.0);}
  else {m=select(vec2<f32>(n.x,-n.y),n.xy,c.z>0.0);}
  let m2=m*m;let q=dot(m2,vec2<f32>(-2.0,2.0))-3.0;let q2=q*q;
  let ux=sqrt(max(0.0,1.5+m2.x-m2.y-0.5*sqrt(max(0.0,-24.0*m2.x+q2))))*select(-1.0,1.0,m.x>0.0);
  let uy=sqrt(max(0.0,6.0/max(3.0-ux*ux,0.0001)))*m.y;
  return vec2<f32>(ux,uy)*0.5+0.5;
}

fn cloudOrbitalWeatherUV(positionKm:vec3<f32>)->vec2<f32>{
  let n=normalize(positionKm);
  let lon=atan2(n.y,n.x)*0.15915494309189535+0.5;
  // Equirectangular cloud assets are north-up images: WebGPU's v=0 samples the top
  // (north pole), while geodetic latitude grows upward from the equator.
  let lat=0.5-asin(clamp(n.z,-1.0,1.0))*0.3183098861837907;
  return vec2<f32>(lon,lat);
}

fn cloudWeatherChannel(weather:vec4<f32>,row:vec4<f32>)->f32{
  let channel=u32(clamp(row.y+0.5,0.0,3.0));
  if(channel==0u){return weather.r;}
  if(channel==1u){return weather.g;}
  if(channel==2u){return weather.b;}
  return weather.a;
}

fn cloudShapeAlter(heightFraction:f32,bias:f32)->f32{
  let biased=pow(clamp(heightFraction,0.0,1.0),max(bias,0.0001));
  let x=clamp(biased*2.0-1.0,-1.0,1.0);
  return 1.0-x*x;
}

fn cloudDensityProfile(index:u32,heightFraction:f32)->f32{
  let p=cloudFrame.densityProfiles[index];
  return max(0.0,p.x*exp(p.y*heightFraction)+p.z*heightFraction+p.w);
}

fn cloudMipLevel(positionKm:vec3<f32>)->f32{
  // Reference mip selection uses metres * 1e-5; convert the camera-relative
  // kilometre distance once so distant samples filter instead of aliasing.
  let distanceKm=length(positionKm-cloudFrame.cameraKm.xyz);
  return log2(max(1.0,distanceKm*0.01));
}

fn cloudLayerWeatherDensity(weatherSample:vec4<f32>,index:u32,vertical:f32)->f32{
  let layer=cloudFrame.layers[index];
  let shapeRow=cloudFrame.shapes[index];
  let weatherRow=cloudFrame.weatherRows[index];
  let coverage=clamp(cloudFrame.global.x*layer.w,0.0,1.0);
  let heightScale=cloudShapeAlter(vertical,shapeRow.w);
  let rawWeather=pow(clamp(cloudWeatherChannel(weatherSample,weatherRow),0.0,1.0),max(shapeRow.z,0.0001));
  let localWeather=mix(rawWeather,1.0,weatherRow.x);
  let factor=1.0-coverage*heightScale;
  return cloudRemapClamped(localWeather,factor,factor+max(weatherRow.x,0.0001));
}

fn cloudLayerDensity(worldKm:vec3<f32>,windKm:vec3<f32>,weatherSample:vec4<f32>,weatherUv:vec2<f32>,index:u32,vertical:f32,mipLevel:f32)->f32{
  let layer=cloudFrame.layers[index];let shapeRow=cloudFrame.shapes[index];let weatherRow=cloudFrame.weatherRows[index];
  let enableDetail=select(0.0,1.0,cloudFrame.options.y>48.5);
  let enableTurbulence=select(0.0,1.0,cloudFrame.options.y>96.5);
  var density=cloudLayerWeatherDensity(weatherSample,index,vertical);
  let turbulenceInfluence=cloudRemapClamped(vertical,0.3,0.0)*density;
  let turbulenceFade=enableTurbulence*(1.0-cloudRemapClamped(mipLevel,2.0,5.0));
  let textureMip=clamp(mipLevel,0.0,7.0);
  let turbulence=(textureSampleLevel(cloudTurbulence,cloudSampler,weatherUv*2000.0,textureMip).rgb*2.0-vec3<f32>(1.0))*0.35*turbulenceInfluence*turbulenceFade;
  // Shape volumes are uploaded as single-mip 3D assets; clamp their LOD to the
  // resident level instead of asking the driver to resolve a missing mip.
  let shape=textureSampleLevel(cloudShape,cloudSampler,fract((worldKm+windKm+turbulence)*0.3),0.0).r;
  density=cloudRemapClamped(density,(1.0-shape)*shapeRow.x,1.0);
  let detailAmount=shapeRow.y*enableDetail*(1.0-cloudRemapClamped(mipLevel,0.5,1.0));
  if(detailAmount>0.0001){
    let detail=textureSampleLevel(cloudShapeDetail,cloudSampler,fract((worldKm+windKm+turbulence)*6.0),0.0).r;
    let modifier=mix(pow(detail,6.0),1.0-detail,cloudRemapClamped(vertical,0.2,0.4));
    let erosion=mix(0.0,modifier,detailAmount);
    density=cloudRemapClamped(density*2.0,erosion*0.5,1.0);
  }
  return clamp(density*layer.z*cloudDensityProfile(index,vertical),0.0,1.0);
}

fn cloudDensity(positionKm:vec3<f32>)->f32{
  let radius=length(positionKm);let wind=vec3<f32>(cos(cloudFrame.global.y),0.0,sin(cloudFrame.global.y))
    *cloudFrame.global.z*cloudFrame.global.w;
  // The ray origin already contains the corrected ECEF camera position, so every sampled
  // point is absolute local-sphere ECEF. Adding the origin again would offset textures twice.
  let worldKm=positionKm;let weatherUv=cloudWeatherUV(worldKm);
  let mipLevel=clamp(cloudMipLevel(positionKm),0.0,9.0);
  // Weather is a global coverage map; unlike detail/turbulence it must not tile
  // across the cube-sphere. Cesium's cloud noise frequency applies only to the
  // local shape field, otherwise the weather pattern becomes visible repetition.
  let weather=textureSampleLevel(cloudWeather,cloudSampler,weatherUv+wind.xz*0.001,mipLevel);
  var total=0.0;
  for(var i:u32=0u;i<4u;i++){
    if(i>=u32(cloudFrame.options.x)){break;}
    let layer=cloudFrame.layers[i];let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;let top=bottom+layer.y;
    if(radius>=bottom&&radius<=top){
      let vertical=clamp((radius-bottom)/max(layer.y,0.001),0.0,1.0);
      total+=cloudLayerDensity(worldKm,wind,weather,weatherUv,i,vertical,mipLevel);
    }
  }
  return total;
}

fn cloudSampleMedia(positionKm:vec3<f32>,selectedLayer:u32,mipLevel:f32)->CloudMediaSample{
  let radius=length(positionKm);
  var density=0.0;
  var weightedHeight=0.0;
  var weight=0.0;
  let weatherUv=cloudWeatherUV(positionKm);
  let wind=vec3<f32>(cos(cloudFrame.global.y),0.0,sin(cloudFrame.global.y))
    *cloudFrame.global.z*cloudFrame.global.w;
  let weather=textureSampleLevel(cloudWeather,cloudSampler,weatherUv+wind.xz*0.001,clamp(mipLevel,0.0,9.0));
  for(var i:u32=0u;i<4u;i++){
    if(i>=u32(cloudFrame.options.x)){break;}
    // Primary segments are partitioned by layer shell. Restricting the
    // participating medium to that owner prevents overlapping low/middle
    // shells from being integrated twice while sunlight still uses all layers.
    if(selectedLayer<4u&&i!=selectedLayer){continue;}
    let layer=cloudFrame.layers[i];
    let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;
    let top=bottom+layer.y;
    if(radius>=bottom&&radius<=top){
      let vertical=clamp((radius-bottom)/max(layer.y,0.001),0.0,1.0);
      let layerDensity=cloudLayerDensity(positionKm,wind,weather,weatherUv,i,vertical,mipLevel);
      density+=layerDensity;
      weightedHeight+=layerDensity*vertical;
      weight+=layerDensity;
    }
  }
  let heightFraction=select(0.5,weightedHeight/max(weight,0.00001),weight>CLOUD_EMPTY_DENSITY);
  // Keep coefficients per kilometre until the integration step explicitly
  // converts them to metres; this avoids mixing world and texture units.
  let scattering=density*(0.78+0.22*(1.0-heightFraction))*CLOUD_SCATTERING_ALBEDO;
  let extinction=max(density,0.0);
  return CloudMediaSample(density,scattering,extinction,heightFraction);
}

fn cloudHenyeyGreenstein(cosTheta:f32,anisotropy:f32)->f32{
  let g=clamp(anisotropy,-0.95,0.95);
  let g2=g*g;
  let denominator=pow(max(1.0+g2-2.0*g*cosTheta,0.0001),1.5);
  return (1.0-g2)/(4.0*CLOUD_PI*denominator);
}

fn cloudPhaseAttenuated(cosTheta:f32,attenuation:f32)->f32{
  // The reference default uses two HG lobes with equal weight. Attenuating
  // their anisotropy for higher scattering orders preserves a silver lining
  // without allowing the first lobe to turn sparse clouds into white sheets.
  let forward=cloudHenyeyGreenstein(cosTheta,CLOUD_PHASE_G_FORWARD*attenuation);
  let back=cloudHenyeyGreenstein(cosTheta,CLOUD_PHASE_G_BACK*attenuation);
  return mix(forward,back,CLOUD_PHASE_MIX);
}

fn cloudPhase(cosTheta:f32)->f32{
  return cloudPhaseAttenuated(cosTheta,1.0);
}

fn cloudApproximateMultipleScattering(opticalDepth:f32,cosTheta:f32)->f32{
  // Each octave attenuates both the Beer term and phase anisotropy. This is
  // the bounded approximation used by the reference implementation, avoiding
  // a second full-resolution light transport buffer in the WebGPU pass.
  var coefficients=vec3<f32>(1.0);
  let attenuation=vec3<f32>(0.5);
  var scattering=0.0;
  for(var i:u32=0u;i<CLOUD_MULTI_SCATTERING_OCTAVES;i++){
    let beer=exp(-max(opticalDepth,0.0)*coefficients.y);
    scattering+=coefficients.x*beer*cloudPhaseAttenuated(cosTheta,coefficients.z);
    coefficients*=attenuation;
  }
  return max(scattering,0.0);
}

fn cloudSunSkyRadiance(positionKm:vec3<f32>,sun:vec3<f32>,light:f32,heightFraction:f32,cosTheta:f32)->vec3<f32>{
  let normal=normalize(positionKm);
  let sunFacing=clamp(dot(normal,sun),0.0,1.0);
  let solarVisibility=cloudRemapClamped(sunFacing,0.0,CLOUD_SOLAR_VISIBILITY_END);
  let opticalDepth=max(-log(max(light,0.0001)),0.0);
  let sunMultiple=cloudApproximateMultipleScattering(opticalDepth,cosTheta);
  let sunIrradiance=vec3<f32>(1.35,1.08,0.86)*solarVisibility
    *(0.16+0.84*sunFacing)*sunMultiple;
  let skyVisibility=mix(CLOUD_NIGHT_SKY_SCALE,1.0,solarVisibility);
  let skyIrradiance=vec3<f32>(0.16,0.22,0.34)*(0.55+0.45*(1.0-heightFraction))*skyVisibility;
  let groundBounce=vec3<f32>(0.12,0.09,0.07)*(1.0-heightFraction)*(1.0-light)*0.7*skyVisibility;
  return (sunIrradiance+skyIrradiance*0.55+groundBounce)*CLOUD_DAYLIGHT_RADIANCE_SCALE;
}

fn cloudOrbitalDirectComposite(base:vec4<f32>,origin:vec3<f32>,direction:vec3<f32>,sun:vec3<f32>,groundDistance:f32)->vec4<f32>{
  if(groundDistance<=0.0||groundDistance>=CLOUD_EMPTY_DISTANCE){return base;}
  let surfacePoint=origin+direction*groundDistance;
  let globalPoint=surfacePoint-cloudFrame.correctionKm.xyz;
  let uv=cloudOrbitalWeatherUV(globalPoint);
  let wind=vec2<f32>(cos(cloudFrame.global.y),sin(cloudFrame.global.y))*cloudFrame.global.z*cloudFrame.global.w*0.00002;
  // The current pass does not yet have the reference implementation's STBN sequence and
  // history resolve. At orbital distance, sample the Blue Marble cloud coverage as a
  // resolved surface layer so unresolved volume steps cannot expose regular ray patterns.
  let mipLevel=1.75;
  let weather=(textureSampleLevel(cloudOrbitalWeather,cloudSampler,uv+wind,mipLevel).r*0.55
    +textureSampleLevel(cloudOrbitalWeather,cloudSampler,uv+wind+vec2<f32>(0.0017,0.0009),mipLevel).r*0.1125
    +textureSampleLevel(cloudOrbitalWeather,cloudSampler,uv+wind+vec2<f32>(-0.0013,0.0011),mipLevel).r*0.1125
    +textureSampleLevel(cloudOrbitalWeather,cloudSampler,uv+wind+vec2<f32>(0.0011,-0.0015),mipLevel).r*0.1125
    +textureSampleLevel(cloudOrbitalWeather,cloudSampler,uv+wind+vec2<f32>(-0.0015,-0.0011),mipLevel).r*0.1125);
  let normal=normalize(globalPoint);
  let sunFacing=clamp(dot(normal,sun)*0.5+0.5,0.0,1.0);
  let terminator=cloudRemapClamped(dot(normal,sun),-0.35,0.12);
  let resolvedCoverage=cloudRemapClamped(weather,0.18,0.95);
  let alpha=clamp(pow(resolvedCoverage,1.08)*cloudFrame.global.x*1.2,0.0,0.55)*terminator;
  let cloudColor=vec3<f32>(1.0,0.965,0.9)*(0.42+0.58*sunFacing);
  return vec4<f32>(base.rgb*(1.0-alpha)+cloudColor*alpha,base.a);
}

fn cloudMakeOutput(color:vec4<f32>,transmission:f32,distanceKm:f32)->CloudOutput{
  return CloudOutput(color,clamp(transmission,0.0,1.0),clamp(distanceKm,0.0,CLOUD_HISTORY_EMPTY_DISTANCE));
}

fn cloudLightTransmittance(positionKm:vec3<f32>,direction:vec3<f32>,layerIndex:u32)->f32{
  // The secondary ray only needs the finite cloud shell above this sample. The
  // previous implementation marched a primary-ray-sized distance, which left
  // almost every sample unshadowed and flattened the reference's silver lining.
  let layer=cloudFrame.layers[layerIndex];
  let top=CLOUD_EARTH_RADIUS_KM+layer.x+layer.y;
  let outer=cloudSphereInterval(positionKm,direction,top);
  if(outer.y<=0.0){return 1.0;}
  let ground=cloudSphereInterval(positionKm,direction,CLOUD_EARTH_RADIUS_KM);
  var finish=outer.y;
  if(ground.x>0.0){finish=min(finish,ground.x);}
  if(finish<=0.0){return 1.0;}
  let count=max(4u,min(CLOUD_MAX_LIGHT_STEPS,u32(cloudFrame.options.z)));
  // Keep local detail at 50–500 m while allowing a complete cloud shell to be
  // covered at the quality budget; this is the finite-ray equivalent of the
  // reference secondary optical-depth march.
  let stepKm=max(CLOUD_MIN_STEP_KM,min(0.5,finish/f32(count)));
  var distance=stepKm*0.5;
  var trans=1.0;
  for(var i:u32=0u;i<CLOUD_MAX_LIGHT_STEPS;i++){
    if(i>=count||distance>=finish){break;}
    let sample=positionKm+direction*distance;
    let density=cloudDensity(sample);
    if(density>CLOUD_EMPTY_DENSITY){trans*=exp(-density*stepKm*CLOUD_EXTINCTION_PER_KM*1.35);}
    if(trans<0.01){break;}
    distance+=stepKm;
  }
  return trans;
}

fn cloudVolumeShadowTransmittance(originKm:vec3<f32>,direction:vec3<f32>,jitter:f32)->f32{
  let radiusRange=cloudRadiusRange();
  if(radiusRange.x>=CLOUD_EMPTY_DISTANCE){return 1.0;}
  var trans=1.0;
  // Integrate each shell independently. A single outer-sphere step spans the
  // empty atmosphere and aliases the thin 650–1200 m cloud layers into dark
  // blotches, especially for a low sun angle.
  for(var layerIndex:u32=0u;layerIndex<4u;layerIndex++){
    if(layerIndex>=u32(cloudFrame.options.x)){break;}
    let layer=cloudFrame.layers[layerIndex];
    let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;
    let top=bottom+layer.y;
    let outer=cloudSphereInterval(originKm,direction,top);
    if(outer.y<=0.0){continue;}
    let inner=cloudSphereInterval(originKm,direction,bottom);
    let start=max(outer.x,0.0);
    let finish=min(outer.y,select(outer.y,inner.x,inner.x>start));
    if(finish<=start){continue;}
    let count=max(8u,min(CLOUD_MAX_SHADOW_STEPS,u32(cloudFrame.options.z)*8u));
    let step=max(CLOUD_MIN_STEP_KM,min(1.0,(finish-start)/f32(count)));
    var distance=start+step*clamp(jitter,0.05,0.95);
    for(var sampleIndex:u32=0u;sampleIndex<CLOUD_MAX_SHADOW_STEPS;sampleIndex++){
      if(sampleIndex>=count||distance>=finish){break;}
      let density=cloudDensity(originKm+direction*distance);
      if(density>CLOUD_EMPTY_DENSITY){trans*=exp(-density*step*CLOUD_EXTINCTION_PER_KM*1.35);}
      if(trans<0.02){return trans;}
      distance+=step;
    }
  }
  return trans;
}

fn cloudMarchSegment(origin:vec3<f32>,direction:vec3<f32>,sun:vec3<f32>,start:f32,finish:f32,budget:u32,jitter:f32,selectedLayer:u32)->CloudSegmentResult{
  // Match the reference's 200 km horizon, 50 m initial step and 1 km cap.
  // A perspective-growing step preserves near cloud shape while empty-space
  // jumps prevent the shell horizon from consuming every sample.
  let lengthKm=min(finish-start,CLOUD_MAX_RAY_DISTANCE_KM);
  if(lengthKm<=0.0){return CloudSegmentResult(vec3<f32>(0.0),1.0,CLOUD_HISTORY_EMPTY_DISTANCE);}
  let count=max(1u,min(CLOUD_MAX_STEPS,budget));
  var step=min(CLOUD_MAX_STEP_KM,CLOUD_MIN_PRIMARY_STEP_KM
    +(CLOUD_PERSPECTIVE_STEP_SCALE-1.0)*max(start,0.0));
  var distance=step*clamp(jitter,0.05,0.95)*2.0;
  var trans=1.0;
  var radiance=vec3<f32>(0.0);
  var weightedDistance=0.0;
  var distanceWeight=0.0;
  let cosTheta=clamp(dot(direction,sun),-1.0,1.0);
  for(var i:u32=0u;i<CLOUD_MAX_STEPS;i++){
    if(i>=count||distance>=lengthKm){break;}
    let point=origin+direction*(start+distance);
    let mipLevel=clamp(log2(max(1.0,(start+distance)*0.01)),0.0,9.0);
    let weatherUv=cloudWeatherUV(point);
    let wind=vec3<f32>(cos(cloudFrame.global.y),0.0,sin(cloudFrame.global.y))
      *cloudFrame.global.z*cloudFrame.global.w;
    let weather=textureSampleLevel(cloudWeather,cloudSampler,weatherUv+wind.xz*0.001,mipLevel);
    let radius=length(point);
    let layer=cloudFrame.layers[selectedLayer];
    let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;
    let vertical=clamp((radius-bottom)/max(layer.y,0.001),0.0,1.0);
    let coarseDensity=cloudLayerWeatherDensity(weather,selectedLayer,vertical);
    if(coarseDensity<=CLOUD_EMPTY_DENSITY){
      // Scale the empty jump with texture footprint, as in the reference
      // shader, but keep it bounded so a thin cloud layer is not skipped.
      step=min(CLOUD_MAX_STEP_KM,step*CLOUD_PERSPECTIVE_STEP_SCALE);
      distance+=mix(step,CLOUD_MAX_STEP_KM,clamp(mipLevel,0.0,1.0));
      continue;
    }
    let media=cloudSampleMedia(point,selectedLayer,mipLevel);
    if(media.density>CLOUD_EMPTY_DENSITY&&media.extinction>0.000001){
      let light=cloudLightTransmittance(point,sun,selectedLayer);
      let shaftLobe=pow(max(dot(-direction,sun),0.0),8.0);
      let shaftEnergy=select(1.0,1.0+1.35*shaftLobe*(0.35+0.65*light),cloudFrame.sunDirection.w>1.5);
      let powder=1.0-CLOUD_POWDER_SCALE*exp(-media.extinction*CLOUD_POWDER_EXPONENT);
      let source=cloudSunSkyRadiance(point,sun,light,media.heightFraction,cosTheta)*shaftEnergy*powder;
      let extinctionPerKm=media.extinction*CLOUD_EXTINCTION_PER_KM;
      let scatteringPerKm=media.scattering*CLOUD_EXTINCTION_PER_KM;
      let stepTrans=exp(-extinctionPerKm*step);
      let scatteringIntegral=source*scatteringPerKm*(1.0-stepTrans)/max(extinctionPerKm,0.0001);
      let opacity=trans*(1.0-stepTrans);
      radiance+=trans*scatteringIntegral;
      weightedDistance+=(start+distance)*opacity;
      distanceWeight+=opacity;
      trans*=stepTrans;
    }
    if(trans<0.002){break;}
    step=min(CLOUD_MAX_STEP_KM,step*CLOUD_PERSPECTIVE_STEP_SCALE);
    distance+=step;
  }
  let representative=select(CLOUD_HISTORY_EMPTY_DISTANCE,weightedDistance/max(distanceWeight,0.00001),distanceWeight>0.00001);
  return CloudSegmentResult(radiance,trans,representative);
}

fn cloudAccumulateSegment(segment:CloudSegmentResult,currentRadiance:vec3<f32>,currentTrans:f32)->CloudSegmentResult{
  return CloudSegmentResult(currentRadiance+currentTrans*segment.radiance,currentTrans*segment.transmittance,segment.distanceKm);
}

fn cloudResolveHistory(pixel:vec2<i32>,current:vec4<f32>,currentTransmission:f32,currentDistance:f32,direction:vec3<f32>)->vec4<f32>{
  if(cloudFrame.frame.y<=0.5){return current;}
  let dimensions=vec2<i32>(textureDimensions(cloudPreviousHistory));
  var uv=(vec2<f32>(pixel)+vec2<f32>(0.5))/cloudPrimarySize();
  // Reproject the representative cloud point into the previous camera. The
  // wind delta is added in world space because density samples use position
  // plus wind offset; this keeps moving cloud features attached to history.
  if(currentDistance<CLOUD_HISTORY_EMPTY_DISTANCE-1.0){
    let currentWind=vec3<f32>(cos(cloudFrame.global.y),0.0,sin(cloudFrame.global.y))
      *cloudFrame.global.z*cloudFrame.global.w;
    let currentPointKm=cloudFrame.cameraKm.xyz+direction*currentDistance;
    let previousPointMeters=(currentPointKm+currentWind-cloudFrame.previousWindKm.xyz
      -cloudFrame.previousCameraKm.xyz)*1000.0;
    let previousClip=cloudFrame.previousVP*vec4<f32>(previousPointMeters,1.0);
    if(abs(previousClip.w)>0.0001){
      let previousNdc=previousClip.xy/previousClip.w;
      uv=vec2<f32>(previousNdc.x*0.5+0.5,1.0-(previousNdc.y*0.5+0.5));
    }
  }
  let historyPixel=clamp(vec2<i32>(uv*vec2<f32>(dimensions)),vec2<i32>(0),dimensions-vec2<i32>(1));
  let previous=textureLoad(cloudPreviousHistory,historyPixel,0);
  let previousTransmission=textureLoad(cloudPreviousTransmission,historyPixel,0).x;
  let previousDistance=textureLoad(cloudPreviousDistance,historyPixel,0).x;
  let currentEmpty=currentDistance>=CLOUD_HISTORY_EMPTY_DISTANCE-1.0;
  let previousEmpty=previousDistance>=CLOUD_HISTORY_EMPTY_DISTANCE-1.0;
  let distanceValid=(currentEmpty&&previousEmpty)||(!currentEmpty&&!previousEmpty&&abs(previousDistance-currentDistance)<=max(0.25,currentDistance*0.08));
  let transmissionValid=abs(previousTransmission-currentTransmission)<=0.45;
  // Temporal upscale is the reconstruction filter for the stochastic cloud
  // march. A low weight leaves the half-resolution blue-noise pattern visible;
  // the validity tests above keep disocclusions and density changes current.
  let historyWeight=select(0.0,0.68,distanceValid&&transmissionValid);
  let clampRadius=vec3<f32>(mix(0.08,0.20,currentTransmission));
  let clamped=clamp(previous.rgb,current.rgb-clampRadius,current.rgb+clampRadius);
  return vec4<f32>(mix(current.rgb,clamped,historyWeight),current.a);
}

fn cloudSceneDistance(pixel:vec2<i32>,width:f32,height:f32)->f32{
  let fullPixel=cloudFullPixel(pixel,width,height);
  let depth=textureLoad(cloudDepth,fullPixel,0);if(depth<=0.0){return CLOUD_EMPTY_DISTANCE;}
  let fullWidth=max(cloudFrame.viewport.x,1.0);let fullHeight=max(cloudFrame.viewport.y,1.0);
  let clip=vec4<f32>(cloudNDC(fullPixel,fullWidth,fullHeight),depth,1.0);let world=cloudFrame.inverseVP*clip;
  // The inverse VP is RTE; its point is already relative to camera origin.
  return length((world.xyz/world.w)*0.001);
}

fn cloudSunRight(sun:vec3<f32>)->vec3<f32>{
  // Choose a stable tangent even when the sun approaches the ECEF pole; this
  // avoids a one-frame roll flip in the sun-space map.
  let reference=select(vec3<f32>(0.0,0.0,1.0),vec3<f32>(0.0,1.0,0.0),abs(sun.z)>0.92);
  return normalize(cross(reference,sun));
}

fn cloudSunUp(sun:vec3<f32>,right:vec3<f32>)->vec3<f32>{
  return normalize(cross(sun,right));
}

fn cloudShadowSample(worldKm:vec3<f32>)->f32{
  let sun=normalize(cloudFrame.sunDirection.xyz);
  let right=cloudSunRight(sun);let up=cloudSunUp(sun,right);
  let relative0=worldKm-cloudFrame.shadowCascades[0].xyz;
  let relative1=worldKm-cloudFrame.shadowCascades[1].xyz;
  let relative2=worldKm-cloudFrame.shadowCascades[2].xyz;
  let distance0=length(relative0);let distance1=length(relative1);
  let distance2=length(relative2);
  // Select the finest cascade while it still has a margin from its edge. The
  // fallback cascade keeps distant receivers lit instead of clamping every
  // sample to the nearest map border.
  let cascade=select(2u,select(1u,0u,distance0<=cloudFrame.shadowCascades[0].w*0.82),
    distance1<=cloudFrame.shadowCascades[1].w*0.82);
  var center=cloudFrame.shadowCascades[2].xyz;
  var extent=cloudFrame.shadowCascades[2].w;
  if(cascade==0u){center=cloudFrame.shadowCascades[0].xyz;extent=cloudFrame.shadowCascades[0].w;}
  else if(cascade==1u){center=cloudFrame.shadowCascades[1].xyz;extent=cloudFrame.shadowCascades[1].w;}
  extent=max(extent,1.0);
  let relative=worldKm-center;
  let uv=clamp(vec2<f32>(0.5+dot(relative,right)/extent,0.5-dot(relative,up)/extent),
    vec2<f32>(0.0),vec2<f32>(1.0));
  // Hardware filtering is essential here: the Beer maps are intentionally
  // reduced resolution and optical depth must not turn into block-shaped ground.
  let value0=textureSampleLevel(cloudShadow0,cloudSampler,uv,0.0).x;
  let value1=textureSampleLevel(cloudShadow1,cloudSampler,uv,0.0).x;
  let value2=textureSampleLevel(cloudShadow2,cloudSampler,uv,0.0).x;
  var value=value2;
  if(cascade==0u){value=value0;} else if(cascade==1u){value=value1;}
  return clamp(value,0.0,1.0);
}

fn cloudShadowCascadeOrigin(pixel:vec2<i32>,width:f32,height:f32,index:u32)->vec3<f32>{
  let shadowPixel=vec2<f32>(pixel)+vec2<f32>(0.5);
  let uv=shadowPixel/vec2<f32>(width,height);
  let sun=normalize(cloudFrame.sunDirection.xyz);
  let right=cloudSunRight(sun);let up=cloudSunUp(sun,right);
  let cascade=cloudFrame.shadowCascades[index];
  return cascade.xyz+right*((uv.x-0.5)*cascade.w)+up*((0.5-uv.y)*cascade.w);
}

fn computeShadow(input:FragmentInput)->CloudShadowOutput{
  // The three Beer maps are scene-aligned at half resolution and store
  // sun-direction transmittance, not depth. A single pass writes all cascades
  // so their texels share the same weather/time sample and jitter sequence.
  let shadowWidth=max(cloudFrame.viewport.x*0.5,1.0);
  let shadowHeight=max(cloudFrame.viewport.y*0.5,1.0);
  let shadowPixel=vec2<i32>(input.position.xy);
  let sun=normalize(cloudFrame.sunDirection.xyz);
  if(cloudFrame.options.x<=0.0||cloudFrame.global.x<=0.0001){
    return CloudShadowOutput(1.0,1.0,1.0);
  }
  let jitter=cloudHash13(vec3<f32>(vec2<f32>(shadowPixel),cloudFrame.frame.x));
  let origin0=cloudShadowCascadeOrigin(shadowPixel,shadowWidth,shadowHeight,0u);
  let origin1=cloudShadowCascadeOrigin(shadowPixel,shadowWidth,shadowHeight,1u);
  let origin2=cloudShadowCascadeOrigin(shadowPixel,shadowWidth,shadowHeight,2u);
  return CloudShadowOutput(
    cloudVolumeShadowTransmittance(origin0,sun,jitter),
    cloudVolumeShadowTransmittance(origin1,sun,fract(jitter+0.173)),
    cloudVolumeShadowTransmittance(origin2,sun,fract(jitter+0.347)));
}

fn computeColor(input:FragmentInput)->CloudOutput{
  let pixel=vec2<i32>(input.position.xy);let primarySize=cloudPrimarySize();
  let width=primarySize.x;let height=primarySize.y;
  let fullPixel=cloudFullPixel(pixel,width,height);
  let base=textureLoad(cloudColor,fullPixel,0);
  if(cloudFrame.options.x<=0.0||cloudFrame.global.x<=0.0001){return cloudMakeOutput(base,1.0,CLOUD_HISTORY_EMPTY_DISTANCE);}
  let frameJitter=cloudHash13(vec3<f32>(vec2<f32>(pixel),cloudFrame.frame.x));
  let ndc=cloudNDC(pixel,width,height);
  let nearClip=cloudFrame.inverseVP*vec4<f32>(ndc,1.0,1.0);
  let farClip=cloudFrame.inverseVP*vec4<f32>(ndc,0.0,1.0);
  let nearPoint=nearClip.xyz/nearClip.w;let farPoint=farClip.xyz/farClip.w;
  let direction=normalize(farPoint-nearPoint);let origin=cloudFrame.cameraKm.xyz;
  let radiusRange=cloudRadiusRange();
  if(radiusRange.x>=CLOUD_EMPTY_DISTANCE){return cloudMakeOutput(base,1.0,CLOUD_HISTORY_EMPTY_DISTANCE);}
  let outer=cloudSphereInterval(origin,direction,radiusRange.y);
  if(outer.y<=0.0||outer.x>=outer.y){return cloudMakeOutput(base,1.0,CLOUD_HISTORY_EMPTY_DISTANCE);}
  let ground=cloudSphereInterval(origin,direction,CLOUD_EARTH_RADIUS_KM);
  let sun=normalize(cloudFrame.sunDirection.xyz);
  let sceneDistance=cloudSceneDistance(pixel,width,height);
  var occluder=CLOUD_EMPTY_DISTANCE;
  if(ground.x>0.0){occluder=min(occluder,ground.x);}
  occluder=min(occluder,sceneDistance);
  let layerBudget=max(8u,min(CLOUD_MAX_STEPS,u32(cloudFrame.options.y)/max(1u,u32(cloudFrame.options.x))));
  if(length(origin)-CLOUD_EARTH_RADIUS_KM>CLOUD_ORBITAL_LOD_ALTITUDE_KM){
    let orbital=cloudOrbitalDirectComposite(base,origin,direction,sun,ground.x);
    return cloudMakeOutput(cloudResolveHistory(pixel,orbital,1.0,ground.x,direction),1.0,ground.x);
  }
  var sceneColor=base.rgb;
  if(cloudFrame.sunDirection.w>0.5&&sceneDistance<CLOUD_EMPTY_DISTANCE){
    let scenePoint=origin+direction*sceneDistance;
    let groundNormal=normalize(scenePoint-cloudFrame.correctionKm.xyz);
    let daylight=cloudRemapClamped(dot(groundNormal,sun),-0.05,0.15);
    let cloudShadow=cloudShadowSample(scenePoint);
    sceneColor*=mix(1.0,mix(0.42,1.0,cloudShadow),daylight);
  }
  var trans=1.0;var radiance=vec3<f32>(0.0);var firstCloudDistance=CLOUD_HISTORY_EMPTY_DISTANCE;
  // March each finite shell interval separately so a long empty space between
  // the camera and the atmosphere cannot consume the fixed primary-ray budget.
  for(var layerIndex:u32=0u;layerIndex<4u;layerIndex++){
    if(layerIndex>=u32(cloudFrame.options.x)){break;}
    let layer=cloudFrame.layers[layerIndex];
    let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;
    let top=bottom+layer.y;
    let topHit=cloudSphereInterval(origin,direction,top);
    if(topHit.x>=CLOUD_EMPTY_DISTANCE||topHit.y<=0.0){continue;}
    let bottomHit=cloudSphereInterval(origin,direction,bottom);
    if(bottomHit.x<CLOUD_EMPTY_DISTANCE){
      let frontStart=max(topHit.x,0.0);
      let frontEnd=min(bottomHit.x,occluder);
      if(frontEnd>frontStart){
        let segment=cloudMarchSegment(origin,direction,sun,frontStart,frontEnd,layerBudget,fract(frameJitter+f32(layerIndex)*0.271),layerIndex);
        firstCloudDistance=min(firstCloudDistance,segment.distanceKm);
        let merged=cloudAccumulateSegment(segment,radiance,trans);
        radiance=merged.radiance;trans=merged.transmittance;
      }
      let backStart=max(bottomHit.y,0.0);
      let backEnd=min(topHit.y,occluder);
      if(backEnd>backStart){
        let segment=cloudMarchSegment(origin,direction,sun,backStart,backEnd,layerBudget,fract(frameJitter+f32(layerIndex)*0.431+0.5),layerIndex);
        firstCloudDistance=min(firstCloudDistance,segment.distanceKm);
        let merged=cloudAccumulateSegment(segment,radiance,trans);
        radiance=merged.radiance;trans=merged.transmittance;
      }
    }else{
      let segmentStart=max(topHit.x,0.0);
      let segmentEnd=min(topHit.y,occluder);
      if(segmentEnd>segmentStart){
        let segment=cloudMarchSegment(origin,direction,sun,segmentStart,segmentEnd,layerBudget,fract(frameJitter+f32(layerIndex)*0.271),layerIndex);
        firstCloudDistance=min(firstCloudDistance,segment.distanceKm);
        let merged=cloudAccumulateSegment(segment,radiance,trans);
        radiance=merged.radiance;trans=merged.transmittance;
      }
    }
    if(trans<0.002){break;}
  }
  let cloudTransmission=trans;
  if(cloudFrame.options.w>0.0&&occluder<CLOUD_EMPTY_DISTANCE){trans*=exp(-cloudFrame.options.w*occluder);}
  let current=vec4<f32>(sceneColor*trans+radiance,base.a);
  return cloudMakeOutput(cloudResolveHistory(pixel,current,cloudTransmission,firstCloudDistance,direction),cloudTransmission,firstCloudDistance);
}
