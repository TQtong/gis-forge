@group(2) @binding(0) var atmosphereBackground:texture_2d<f32>;
@group(2) @binding(1) var atmosphereAlbedo:texture_2d<f32>;
@group(2) @binding(2) var atmosphereNormal:texture_2d<f32>;
@group(2) @binding(3) var atmosphereDepth:texture_depth_2d;
fn atmosphereNDC(pixel:vec2<i32>,size:vec2<f32>)->vec2<f32>{
  let base=vec2<f32>((f32(pixel.x)+0.5)/size.x*2.0-1.0,1.0-(f32(pixel.y)+0.5)/size.y*2.0);
  return base+vec2<f32>(2.0*atmosphereFrame.jitterAndViewport.x/size.x,-2.0*atmosphereFrame.jitterAndViewport.y/size.y);
}
fn atmosphereApplyFog(color:vec3<f32>,distanceKm:f32)->vec3<f32>{
  let trans=exp(-max(atmosphereFrame.options.w,0.0)*max(distanceKm,0.0)*1000.0);
  let fogColor=vec3<f32>(0.54,0.62,0.68);
  return color*trans+fogColor*(1.0-trans);
}
fn computeColor(input:FragmentInput)->vec4<f32> {
  let pixel=vec2<i32>(input.position.xy);let size=vec2<f32>(textureDimensions(atmosphereDepth));
  let ndc=atmosphereNDC(pixel,size);
  // Reversed-Z near=1, far=0. Directions use the same RTE inverse VP as picking.
  let nearH=atmosphereFrame.inverseVP*vec4<f32>(ndc,1.0,1.0);
  let farH=atmosphereFrame.inverseVP*vec4<f32>(ndc,0.0,1.0);
  let direction=normalize(farH.xyz/farH.w-nearH.xyz/nearH.w);
  let depth=textureLoad(atmosphereDepth,pixel,0);let camera=atmosphereFrame.cameraKm.xyz;
  var source=textureLoad(atmosphereBackground,pixel,0).rgb*atmosphereFrame.options.y;
  var pointDistance=1e20;
  if(depth>0.0){
    let pointH=atmosphereFrame.inverseVP*vec4<f32>(ndc,depth,1.0);let relativeKm=pointH.xyz/pointH.w*.001;
    pointDistance=length(relativeKm);let point=camera+relativeKm;let radius=max(length(point),atmosphere.radiiAndPhase.x);
    let radial=normalize(point);let normal=normalize(textureLoad(atmosphereNormal,pixel,0).xyz);
    let muS=clamp(dot(radial,atmosphereFrame.sunDirection.xyz),-1.0,1.0);
    var direct=atmosphere.solarIrradiance.rgb*max(dot(normal,atmosphereFrame.sunDirection.xyz),0.0);
    var indirect=vec3<f32>(0.0);
    if(radius<atmosphere.radiiAndPhase.y){
      direct*=atmosphereTransmittanceToSun(radius,muS);
      indirect=atmosphereIrradiance(radius,muS)*(1.0+dot(normal,radial))*.5;
    }
    let albedo=textureLoad(atmosphereAlbedo,pixel,0);
    let surface=albedo.rgb*(direct*atmosphereFrame.sunConversion.rgb+indirect*atmosphereFrame.skyConversion.rgb)/ATMO_PI;
    source=surface*albedo.a+source*(1.0-albedo.a);
    if(atmosphereFrame.options.x<.5){return vec4<f32>(atmosphereApplyFog(source,pointDistance),1.0);}
  }
  // Find the finite interval inside the optical sphere, including observers in space.
  let radius=length(camera);let b=dot(camera,direction);let top=atmosphere.radiiAndPhase.y;
  let discriminant=b*b-(radius-top)*(radius+top);
  if(discriminant<0.0){return vec4<f32>(source,1.0);}
  let root=sqrt(discriminant);let entry=max(-b-root,0.0);let exit=-b+root;
  if(exit<=entry||pointDistance<=entry){return vec4<f32>(source,1.0);}
  let start=camera+direction*entry;let startRadius=clamp(length(start),atmosphere.radiiAndPhase.x,top);
  let mu=clamp(dot(start,direction)/startRadius,-1.0,1.0);
  let muS=clamp(dot(start,atmosphereFrame.sunDirection.xyz)/startRadius,-1.0,1.0);
  let nu=clamp(dot(direction,atmosphereFrame.sunDirection.xyz),-1.0,1.0);
  let ground=atmosphereIntersectsGround(startRadius,mu);
  if(depth==0.0){
    let radiance=atmosphereSkyRadiance(startRadius,mu,muS,nu,ground);
    var transmission=atmosphereTransmittanceToTop(startRadius,mu);if(ground){transmission=vec3<f32>(0.0);}
    return vec4<f32>(radiance*atmosphereFrame.skyConversion.rgb+source*transmission,1.0);
  }
  let lengthInAir=min(pointDistance-entry,atmosphereNearestDistance(startRadius,mu,ground));
  let transfer=atmosphereAerial(start,direction,max(lengthInAir,0.0));
  let lit=transfer.radiance*atmosphereFrame.skyConversion.rgb+source*transfer.transmission;
  return vec4<f32>(atmosphereApplyFog(lit,pointDistance),1.0);
}
