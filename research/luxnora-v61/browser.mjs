import {createServer} from "node:http";
import {build} from "esbuild";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.argv[2]));
const {outputFiles:[app]}=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {LuxnoraPanel} from './management-app/src/luxnora/LuxnoraPanel';
import {fixture} from './research/luxnora-v6/scenarios.mjs';
const {snapshot}=fixture('history-failure');
createRoot(document.querySelector('main')).render(<LuxnoraPanel {...snapshot} catalog={null} operator="fixture" focus={(target)=>document.querySelector('output').textContent=target} cancel={()=>{}}/>);
`},jsx:"automatic",bundle:true,write:false,format:"esm",define:{"import.meta.env.VITE_LUXNORA_BUILD":'"fixture"',"import.meta.env.BASE_URL":'"/"'},
plugins:[{name:"static",setup(b){b.onResolve({filter:/\.svg\?url$/},()=>({path:"asset",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export default "/logo.svg"'}));}}]});
const svg=await readFile("management-app/src/luxnora/motion.svg");
const css=await readFile("management-app/src/counter-management.css");
const server=createServer((req,res)=>{
  const files={
    "/":["text/html",'<meta charset="utf-8"><link rel="stylesheet" href="/style.css"><main></main><output></output><script type="module" src="/app.js"></script>'],
    "/app.js":["text/javascript",app.contents],"/style.css":["text/css",css],"/logo.svg":["image/svg+xml",svg],
    "/sw.js":["text/javascript",`self.addEventListener('install',e=>e.waitUntil(caches.open('v61-fixture').then(c=>c.addAll(['/','/app.js','/style.css','/logo.svg'])).then(()=>self.skipWaiting())));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request))));`],
  };
  const file=files[req.url];
  if(!file){res.writeHead(404).end();return;}
  res.writeHead(200,{"Content-Type":file[0]}).end(file[1]);
});
await new Promise(done=>server.listen(0,"127.0.0.1",done));
const browser=await chromium.launch({executablePath:"/usr/bin/chromium",args:["--no-sandbox"]});
try {
  const context=await browser.newContext({reducedMotion:"reduce"});
  const url="http://127.0.0.1:"+server.address().port;
  await context.route("**/*", route=>route.request().url().startsWith(url+"/")?route.continue():route.abort());
  const run=async(page)=>{
    await page.goto(url);
    await page.locator(".lux-trigger").click();
    const send=async text=>{
      const n=await page.locator(".lux-turn").count();
      await page.locator(".lux-compose input, .lux-dock form input").first().fill(text);
      await page.locator(".lux-dock form").evaluate(form=>form.requestSubmit());
      await page.waitForFunction(n=>document.querySelectorAll(".lux-turn").length>n,n);
      return page.locator(".lux-turn").last();
    };
    const count=await send("出口端末の未同期件数を教えて");
    assert.match(await count.innerText(),/未同期は 4件/);
    const report=await send("今日の運営状況をまとめて");
    assert.equal(await report.getByLabel("報告書プレビュー").count(),1);
    await send("今日の来場の推移をグラフで表示して");
    assert.equal(await page.locator(".lux-turn").last().getByLabel("分析プレビュー").count(),1);
    await send("取り消して");
    const again=await send("同じ条件でもう一度確認して");
    assert.match(await again.innerText(),/どの|対象|条件/);
    return {count:true,report:true,chart:true,cancel:true};
  };
  const first=await context.newPage();
  const online=await run(first);
  await first.evaluate(async()=>{await navigator.serviceWorker.register("/sw.js");await navigator.serviceWorker.ready;});
  await first.close();
  await context.setOffline(true);
  const offline=await run(await context.newPage());
  console.log(JSON.stringify({browser:browser.version(),online,offline},null,2));
} finally {await browser.close();server.close();}
