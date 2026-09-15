const {build}=require('vite'),path=require('node:path');
/** Bundle native six-LUT validation using the production shader and resource services. */
async function main(){await build({configFile:path.resolve('vite.config.ts'),base:'/artifacts/s2-atmosphere.local/site/',
 build:{outDir:path.resolve('artifacts/s2-atmosphere.local/site'),emptyOutDir:false,
 rollupOptions:{input:[path.resolve('tests/browser/atmosphere-luts.html'),path.resolve('tests/browser/globe-physical-atmosphere.html')]}}});}
main().catch(error=>{console.error(error);process.exitCode=1;});
