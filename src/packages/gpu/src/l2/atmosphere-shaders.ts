/** Shared Bruneton/Hillaire WGSL registration for preparation and physical rendering. */
import type { ShaderAssembler } from './shader-types.ts';
import parameters from '../wgsl/feature/atmosphere-parameters.wgsl?raw';
import mapping from '../wgsl/feature/atmosphere-mapping.wgsl?raw';
import transmittance from '../wgsl/feature/atmosphere-transmittance.wgsl?raw';
import multiple from '../wgsl/feature/atmosphere-multiple.wgsl?raw';
import scattering from '../wgsl/feature/atmosphere-scattering.wgsl?raw';
import irradiance from '../wgsl/feature/atmosphere-irradiance.wgsl?raw';
import transmittanceCompute from '../wgsl/compute/atmosphere-transmittance.wgsl?raw';
import multipleCompute from '../wgsl/compute/atmosphere-multiple.wgsl?raw';
import scatteringCompute from '../wgsl/compute/atmosphere-scattering.wgsl?raw';
import irradianceCompute from '../wgsl/compute/atmosphere-irradiance.wgsl?raw';
import frame from '../wgsl/feature/atmosphere-frame.wgsl?raw';
import physicalStyle from '../wgsl/style/globe-physical-atmosphere.wgsl?raw';
import vertex from '../wgsl/templates/globe-fullscreen-vertex.wgsl?raw';
import fragment from '../wgsl/templates/globe-fullscreen-fragment.wgsl?raw';
import projection from '../wgsl/projection/globe-screen.wgsl?raw';
import geometry from '../wgsl/geometry/globe-fullscreen.wgsl?raw';

/** Register the complete reusable model without allocating GPU resources.
 * @param assembler Device-generation assembler. @returns No value.
 * @stability internal @example registerAtmosphereShaders(assembler);
 */
export function registerAtmosphereShaders(assembler: ShaderAssembler): void {
  assembler.registerModule({type:'feature',id:'atmosphere-parameters',wgslCode:parameters});
  assembler.registerModule({type:'feature',id:'atmosphere-mapping',wgslCode:mapping,dependencies:['atmosphere-parameters']});
  assembler.registerModule({type:'feature',id:'atmosphere-transmittance',wgslCode:transmittance,dependencies:['atmosphere-mapping']});
  assembler.registerModule({type:'feature',id:'atmosphere-multiple',wgslCode:multiple,dependencies:['atmosphere-transmittance']});
  assembler.registerModule({type:'feature',id:'atmosphere-scattering',wgslCode:scattering,dependencies:['atmosphere-transmittance']});
  assembler.registerModule({type:'feature',id:'atmosphere-irradiance',wgslCode:irradiance,dependencies:['atmosphere-transmittance']});
  for (const [id,code] of [['transmittance',transmittanceCompute],['multiple',multipleCompute],
    ['scattering',scatteringCompute],['irradiance',irradianceCompute]])
    assembler.registerComputeTemplate({id:`atmosphere-${id}`,code:code!});
  assembler.registerModule({type:'feature',id:'atmosphere-frame',wgslCode:frame,
    dependencies:['atmosphere-multiple','atmosphere-scattering','atmosphere-irradiance']});
  assembler.registerModule({type:'projection',id:'atmosphere-screen',wgslCode:projection});
  assembler.registerModule({type:'geometry',id:'atmosphere-screen',wgslCode:geometry});
  assembler.registerModule({type:'style',id:'atmosphere-physical',wgslCode:physicalStyle});
  assembler.registerRenderTemplate({id:'atmosphere-physical',vertexCode:vertex,fragmentCode:fragment});
}
