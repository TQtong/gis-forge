const {build}=require('vite'),path=require('node:path');
/** Bundle the independent native camera regression without a development-module waterfall. */
async function main(){await build({configFile:path.resolve('vite.config.ts'),base:'/artifacts/camera-roll.local/site/',
 build:{outDir:path.resolve('artifacts/camera-roll.local/site'),emptyOutDir:false,
 rollupOptions:{input:path.resolve('tests/browser/globe-camera-roll.html')}}});}
main().catch(error=>{console.error(error);process.exitCode=1;});
