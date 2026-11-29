// Browser-WASM feasibility probe for the embedding model, with no remote model fetch.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [entry, executable, assets, reference] = process.argv.slice(2);
if(!reference) throw Error('Usage: node wasm_probe.mjs PLAYWRIGHT_ENTRY CHROMIUM ASSETS REFERENCE');
const {chromium}=await import(pathToFileURL(resolve(entry)));
const defaultAssets=['transformers.min.js','wasm/ort-wasm-simd-threaded.jsep.mjs','wasm/ort-wasm-simd-threaded.jsep.wasm',
  ...['onnx/model_quantized.onnx','tokenizer.json','tokenizer_config.json','config.json','special_tokens_map.json']
  .map(name=>'ruri-v3-30m/'+name)];
const server=createServer(async(request,response)=>{
  if(request.url==='/') { response.writeHead(200,{'Content-Type':'text/html'}).end('<title>Apeir WASM fixture</title>'); return; }
  const name=request.url.slice(1);
  if(!defaultAssets.includes(name)) { response.writeHead(404).end(); return; }
  try {
    const bytes=await readFile(resolve(assets,name));
    const type=name.endsWith('.wasm')?'application/wasm':name.endsWith('.json')?'application/json':
      name.endsWith('.onnx')?'application/octet-stream':'text/javascript';
    response.writeHead(200,{'Content-Type':type}).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  const expected=JSON.parse(await readFile(reference,'utf8'));
  browser=await chromium.launch({executablePath:executable,args:['--no-sandbox']});
  const page=await browser.newPage();
  const external=[];
  await page.route('**/*',route=>{
    if(new URL(route.request().url()).hostname==='127.0.0.1') return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  const result=await page.evaluate(async prompts=>{
    const begin=performance.now();
    const {env,pipeline}=await import('/transformers.min.js');
    env.allowRemoteModels=false;
    env.allowLocalModels=true;
    env.localModelPath=location.origin+'/';
    env.backends.onnx.wasm.numThreads=1;
    env.backends.onnx.wasm.wasmPaths=location.origin+'/wasm/';
    const extract=await pipeline('feature-extraction','ruri-v3-30m',{device:'wasm',dtype:'q8'});
    const coldMs=performance.now()-begin;
    const start=performance.now();
    const out=await extract(prompts.map(text=>'トピック: '+text),{pooling:'mean',normalize:true});
    return {coldMs,embedMs:performance.now()-start,shape:out.dims,vectors:out.tolist()};
  },expected.prompts);
  const maxAbsoluteDelta=result.vectors.map((row,i)=>Math.max(...row.map((v,j)=>Math.abs(v-expected.vectors[i][j]))));
  console.log(JSON.stringify({browser:browser.version(),coldMs:result.coldMs,embedMs:result.embedMs,
    shape:result.shape,maxAbsoluteDelta,externalRequests:external,
    prompts:expected.prompts,assetHashes:expected.assetHashes},null,2));
} finally {
  await browser?.close();
  server.close();
}
