// Full-screen single-scattering cloud volume. A deterministic procedural
// weather field keeps the first production pass self contained and testable;
// the layer/channel contract remains compatible with future weather textures.
@group(2) @binding(0) var cloudColor:texture_2d<f32>;
@group(2) @binding(1) var cloudDepth:texture_depth_2d;

const CLOUD_EARTH_RADIUS_KM:f32=6360.0;
const CLOUD_MAX_RADIUS_KM:f32=6460.0;
const CLOUD_MAX_STEPS:u32=192u;
const CLOUD_MAX_LIGHT_STEPS:u32=16u;
const CLOUD_EMPTY_DISTANCE:f32=1.0e20;
// Cloud density is a dimensionless artist control. Convert it to an optical
// coefficient in km^-1 before integrating; multiplying raw density by a km
// step makes the default density (1) optically opaque after only a few samples.
const CLOUD_EXTINCTION_PER_KM:f32=0.045;
const CLOUD_SCATTERING_PER_KM:f32=0.045;

fn cloudNDC(pixel:vec2<i32>,width:f32,height:f32)->vec2<f32>{
  let base=vec2<f32>((f32(pixel.x)+0.5)/width*2.0-1.0,1.0-(f32(pixel.y)+0.5)/height*2.0);
  // Geometry was rasterized with a pixel-space projection offset; undo it for the
  // unjittered inverse VP retained by the shared effects frame contract.
  return base+vec2<f32>(2.0*cloudFrame.viewport.z/width,-2.0*cloudFrame.viewport.w/height);
}

fn cloudSphereInterval(origin:vec3<f32>,direction:vec3<f32>,radius:f32)->vec2<f32>{
  let b=dot(origin,direction);let c=dot(origin,origin)-radius*radius;let discriminant=b*b-c;
  if(discriminant<=0.0){return vec2<f32>(CLOUD_EMPTY_DISTANCE,-CLOUD_EMPTY_DISTANCE);}
  let root=sqrt(discriminant);return vec2<f32>(-b-root,-b+root);
}

fn cloudHash(value:vec3<f32>)->f32{
  return fract(sin(dot(value,vec3<f32>(127.1,311.7,74.7)))*43758.5453123);
}

fn cloudNoise(position:vec3<f32>)->f32{
  let cell=floor(position);var local=fract(position);local=local*local*(3.0-2.0*local);
  let n000=cloudHash(cell+vec3<f32>(0.0,0.0,0.0));let n100=cloudHash(cell+vec3<f32>(1.0,0.0,0.0));
  let n010=cloudHash(cell+vec3<f32>(0.0,1.0,0.0));let n110=cloudHash(cell+vec3<f32>(1.0,1.0,0.0));
  let n001=cloudHash(cell+vec3<f32>(0.0,0.0,1.0));let n101=cloudHash(cell+vec3<f32>(1.0,0.0,1.0));
  let n011=cloudHash(cell+vec3<f32>(0.0,1.0,1.0));let n111=cloudHash(cell+vec3<f32>(1.0,1.0,1.0));
  let x00=mix(n000,n100,local.x);let x10=mix(n010,n110,local.x);let x01=mix(n001,n101,local.x);let x11=mix(n011,n111,local.x);
  return mix(mix(x00,x10,local.y),mix(x01,x11,local.y),local.z);
}

fn cloudFbm(position:vec3<f32>)->f32{
  var value=0.0;var amplitude=0.5;var frequency=1.0;
  // Three octaves preserve billow scale while keeping the full-screen pass
  // inside the frame budget on integrated GPUs.
  for(var octave:u32=0u;octave<3u;octave++){
    value+=cloudNoise(position*frequency)*amplitude;frequency*=2.03;amplitude*=0.5;
  }
  return value;
}

fn cloudDensity(positionKm:vec3<f32>)->f32{
  let radius=length(positionKm);let wind=vec3<f32>(cos(cloudFrame.global.y),0.0,sin(cloudFrame.global.y))
    *cloudFrame.global.z*cloudFrame.global.w*0.015;
  let field=cloudFbm(positionKm*0.022+wind);
  var total=0.0;
  for(var i:u32=0u;i<4u;i++){
    if(i>=u32(cloudFrame.options.x)){break;}
    let layer=cloudFrame.layers[i];let bottom=CLOUD_EARTH_RADIUS_KM+layer.x;let top=bottom+layer.y;
    if(radius>=bottom&&radius<=top){
      let vertical=clamp((radius-bottom)/max(layer.y,0.001),0.0,1.0);
      let profile=smoothstep(0.0,0.12,vertical)*smoothstep(1.0,0.82,vertical);
      let threshold=1.0-clamp(cloudFrame.global.x*layer.w,0.0,1.0);
      total+=smoothstep(threshold,1.0,field)*profile*layer.z;
    }
  }
  return total;
}

fn cloudLightTransmittance(positionKm:vec3<f32>,direction:vec3<f32>,stepKm:f32)->f32{
  var trans=1.0;var position=positionKm;
  let count=min(u32(cloudFrame.options.z),CLOUD_MAX_LIGHT_STEPS);
  for(var i:u32=0u;i<CLOUD_MAX_LIGHT_STEPS;i++){
    if(i>=count){break;}
    position+=direction*stepKm;
    trans*=exp(-cloudDensity(position)*stepKm*CLOUD_EXTINCTION_PER_KM*1.7);
  }
  return trans;
}

fn cloudSceneDistance(pixel:vec2<i32>,width:f32,height:f32)->f32{
  let depth=textureLoad(cloudDepth,pixel,0);if(depth<=0.0){return CLOUD_EMPTY_DISTANCE;}
  let clip=vec4<f32>(cloudNDC(pixel,width,height),depth,1.0);let world=cloudFrame.inverseVP*clip;
  // The inverse VP is RTE; its point is already relative to camera origin.
  return length((world.xyz/world.w)*0.001);
}

fn computeColor(input:FragmentInput)->vec4<f32>{
  let pixel=vec2<i32>(input.position.xy);let width=max(cloudFrame.viewport.x,1.0);let height=max(cloudFrame.viewport.y,1.0);
  let base=textureLoad(cloudColor,pixel,0);
  if(cloudFrame.options.x<=0.0||cloudFrame.global.x<=0.0001){return base;}
  let ndc=cloudNDC(pixel,width,height);
  let nearClip=cloudFrame.inverseVP*vec4<f32>(ndc,1.0,1.0);
  let farClip=cloudFrame.inverseVP*vec4<f32>(ndc,0.0,1.0);
  let nearPoint=nearClip.xyz/nearClip.w;let farPoint=farClip.xyz/farClip.w;
  let direction=normalize(farPoint-nearPoint);let origin=cloudFrame.cameraKm.xyz;
  let outer=cloudSphereInterval(origin,direction,CLOUD_MAX_RADIUS_KM);
  if(outer.y<=0.0||outer.x>=outer.y){return base;}
  let ground=cloudSphereInterval(origin,direction,CLOUD_EARTH_RADIUS_KM);
  let start=max(outer.x,0.0);var finish=outer.y;if(ground.x>start&&ground.x<finish){finish=ground.x;}
  let sceneDistance=cloudSceneDistance(pixel,width,height);finish=min(finish,sceneDistance);
  if(finish<=start){return base;}
  let sun=normalize(cloudFrame.sunDirection.xyz);
  let count=max(1u,min(u32(cloudFrame.options.y),CLOUD_MAX_STEPS));let step=(finish-start)/f32(count);
  var sceneColor=base.rgb;
  if(cloudFrame.sunDirection.w>0.5&&sceneDistance<CLOUD_EMPTY_DISTANCE){
    let scenePoint=origin+direction*sceneDistance;
    let cloudShadow=cloudLightTransmittance(scenePoint,sun,max(1.0,step*2.0));
    sceneColor*=mix(0.55,1.0,cloudShadow);
  }
  var trans=1.0;var radiance=vec3<f32>(0.0);
  let phase=0.5+0.5*pow(clamp(dot(direction,sun),-1.0,1.0),2.0);
  for(var i:u32=0u;i<CLOUD_MAX_STEPS;i++){
    if(i>=count){break;}
    let sampleDistance=start+(f32(i)+0.5)*step;let point=origin+direction*sampleDistance;let density=cloudDensity(point);
    if(density>0.0001){
      let light=cloudLightTransmittance(point,sun,max(step*2.5,0.25));
      // Light shafts add a narrow forward-scattering lobe only when explicitly enabled;
      // ordinary cloud shading remains unchanged and uses the same Beer transmittance.
      let shaftLobe=pow(max(dot(-direction,sun),0.0),8.0);
      let shaftEnergy=select(1.0,1.0+1.35*shaftLobe*(0.35+0.65*light),cloudFrame.sunDirection.w>1.5);
      let scattering=vec3<f32>(1.0,0.88,0.72)*(0.22+0.78*light)*phase*density*shaftEnergy;
      // Scattering and extinction share the same physical scale so the
      // single-scattering integral remains energy bounded as the step count changes.
      radiance+=trans*scattering*step*CLOUD_SCATTERING_PER_KM;
      trans*=exp(-density*step*CLOUD_EXTINCTION_PER_KM);
    }
    if(trans<0.002){break;}
  }
  if(cloudFrame.options.w>0.0){trans*=exp(-cloudFrame.options.w*finish);}
  return vec4<f32>(sceneColor*trans+radiance,base.a);
}
