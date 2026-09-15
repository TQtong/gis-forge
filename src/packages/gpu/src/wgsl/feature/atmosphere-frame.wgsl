struct AtmosphereFrame {
  inverseVP:mat4x4<f32>,
  cameraKm:vec4<f32>,
  sunDirection:vec4<f32>,
  // Aerial enabled, visible sky enabled, maximum aerial samples, reserved.
  options:vec4<f32>,
  sunConversion:vec4<f32>,
  skyConversion:vec4<f32>,
  jitterAndViewport:vec4<f32>,
};
@group(0) @binding(1) var<uniform> atmosphereFrame:AtmosphereFrame;
struct AtmosphereTransfer { radiance:vec3<f32>,transmission:vec3<f32> };
// Integrate finite aerial segments directly. Dividing two f16 LUT transmissions
// would produce 0/0 for short paths below an optically thick horizon.
fn atmosphereAerial(origin:vec3<f32>,direction:vec3<f32>,distance:f32)->AtmosphereTransfer {
  var radiance=vec3<f32>(0.0);var transmission=vec3<f32>(1.0);
  let count=u32(atmosphereFrame.options.z);let nu=clamp(dot(direction,atmosphereFrame.sunDirection.xyz),-1.0,1.0);
  let phaseR=atmosphereRayleighPhase(nu);let phaseM=atmosphereMiePhase(nu);
  for(var i=0u;i<count;i++){
    let a=f32(i)/f32(count);let b=f32(i+1u)/f32(count);let start=a*a*distance;let step=(b*b-a*a)*distance;
    let position=origin+direction*(start+.3*step);let radius=length(position);
    let lightCos=clamp(dot(position,atmosphereFrame.sunDirection.xyz)/radius,-1.0,1.0);
    let medium=atmosphereMedium(max(radius-atmosphere.radiiAndPhase.x,0.0));
    let source=atmosphereTransmittanceToSun(radius,lightCos)*(medium.rayleigh*phaseR+medium.mie*phaseM)
      +atmosphereMultiple(radius,lightCos)*medium.scattering;
    radiance+=transmission*source*atmosphere.solarIrradiance.rgb*atmosphereSegmentWeight(medium.extinction,step);
    transmission*=exp(-medium.extinction*step);
  }
  return AtmosphereTransfer(radiance,transmission);
}
