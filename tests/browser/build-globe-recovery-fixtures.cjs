const {build}=require('vite'),path=require('node:path');
/** Bundle the real native recovery/regression fixtures to avoid dev-server module waterfalls. */
async function main(){await build({configFile:path.resolve('vite.config.ts'),base:'/artifacts/device-recovery-native.local/site/',
 build:{outDir:path.resolve('artifacts/device-recovery-native.local/site'),emptyOutDir:false,
 rollupOptions:{input:['globe-device-recovery','globe-clock','globe-postprocess','globe-temporal-history','globe-performance','globe-solar-disc','globe-lunar-disc'].map(name=>path.resolve('tests/browser/'+name+'.html'))}}});}
main().catch(error=>{console.error(error);process.exitCode=1;});
