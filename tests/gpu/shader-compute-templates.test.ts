import {describe,expect,it} from 'vitest';
import {createShaderAssembler} from '../../src/packages/gpu/src/l2/shader-assembler.ts';
import {createUniformLayoutBuilder} from '../../src/packages/gpu/src/l2/uniform-layout.ts';
import {GeoForgeError} from '../../src/packages/core/src/infra/errors.ts';
const shell='{{FEATURE_MODULES}}\n@compute @workgroup_size(1) fn cs_main(){\n// HOOK: compute_visibility\n}';
describe('compute-only shader templates',()=>{
 it('expands feature roots once in dependency order, independently of same-name styles',()=>{
  const a=createShaderAssembler(createUniformLayoutBuilder());a.registerComputeTemplate({id:'physical',code:shell});
  a.registerModule({id:'density',type:'feature',wgslCode:'fn density(){}'});a.registerModule({id:'density',type:'style',wgslCode:'fn wrongStyle(){}'});
  a.registerModule({id:'optics',type:'feature',wgslCode:'fn optics(){}',dependencies:['density']});
  const code=a.assembleCompute({template:'physical',features:['optics','density','optics']});
  expect(code.match(/fn density/g)).toHaveLength(1);expect(code.indexOf('fn density')).toBeLessThan(code.indexOf('fn optics'));
  expect(code).not.toContain('wrongStyle');expect(code).not.toContain('{{');expect(code).not.toContain('@vertex');
 });
 it('snapshots entries and observes module, hook and template changes without stale source',()=>{
  const a=createShaderAssembler(createUniformLayoutBuilder()),definition={id:'entry',code:shell},key={template:'entry',features:['f']};
  a.registerComputeTemplate(definition);definition.code='broken';a.registerModule({id:'f',type:'feature',wgslCode:'fn before(){}'});
  expect(a.assembleCompute(key)).toContain('fn before');a.registerModule({id:'f',type:'feature',wgslCode:'fn after(){}'});
  a.registerHook({id:'visible',hookPoint:'compute_visibility',wgslCode:'let visible=true;'});
  expect(a.assembleCompute(key)).toContain('let visible=true;');expect(a.assembleCompute(key)).not.toContain('fn before');
  a.unregisterHook('visible');expect(a.assembleCompute(key)).not.toContain('let visible=true;');
  a.registerComputeTemplate({id:'entry',code:shell.replace('workgroup_size(1)','workgroup_size(8)')});expect(a.assembleCompute(key)).toContain('workgroup_size(8)');
  a.unregisterComputeTemplate('entry');expect(()=>a.assembleCompute(key)).toThrow(GeoForgeError);
 });
 it('accepts an empty feature set and rejects invalid templates, missing roots and cycles',()=>{
  const a=createShaderAssembler(createUniformLayoutBuilder());a.registerComputeTemplate({id:'entry',code:shell});
  expect(a.assembleCompute({template:'entry',features:[]})).toContain('fn cs_main');
  for(const code of ['',shell.replace('{{FEATURE_MODULES}}',''),shell+'{{STYLE_MODULE}}'])expect(()=>a.registerComputeTemplate({id:'entry',code})).toThrow(GeoForgeError);
  expect(()=>a.assembleCompute({template:'entry',features:['missing']})).toThrow(GeoForgeError);
  a.registerModule({id:'a',type:'feature',wgslCode:'fn a(){}',dependencies:['b']});a.registerModule({id:'b',type:'feature',wgslCode:'fn b(){}',dependencies:['a']});
  expect(()=>a.assembleCompute({template:'entry',features:['a']})).toThrow('circular module dependency');
  a.unregisterModule('feature','a');a.unregisterModule('feature','b');expect(a.assembleCompute({template:'entry',features:[]})).toContain('fn cs_main');
 });
});
