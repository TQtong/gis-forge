const {build}=require('vite'),path=require('node:path');
/** Bundle production star validation without a dev-module waterfall. */
async function main(){await build({configFile:path.resolve('vite.config.ts'),base:'/artifacts/s2-stars.local/site/',
 build:{outDir:path.resolve('artifacts/s2-stars.local/site'),emptyOutDir:false,
 rollupOptions:{input:path.resolve('tests/browser/globe-stars.html')}}});}
main().catch(error=>{console.error(error);process.exitCode=1;});
