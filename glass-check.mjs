import {chromium} from 'playwright-core';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=f=>readFileSync("counter-app/public/people-counter/"+f,"utf8");
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
const p=await b.newPage({locale:"ja-JP"});
p.on("pageerror",e=>console.log("GLASS",e.message));
await p.setContent(read("index.html").replace(/<script.*?<\/script>|<link[^>]*>/g,""));
for(const f of ["style.css","camera.css"])await p.addStyleTag({content:read(f)});
const dir="node_modules/@fontsource/noto-sans-jp/";
const css=readFileSync(dir+"400.css","utf8").replace(/url\((?:['"])?\.\/files\/([^'")]+)['"]?\)/g,(_,f)=>'url(data:font/woff2;base64,'+readFileSync(dir+"files/"+f).toString("base64")+')');
await p.addStyleTag({content:css+" body,button,span,p{font-family:'Noto Sans JP',sans-serif!important}"});
await p.evaluate(()=>{
 const el=id=>document.getElementById(id);
 window.reason="入口・出口が変更されました。認識調整で通過方向を確認してください。";
 window.counterLedger={paired:()=>true,role:()=>"in",captureBlockReason:()=>window.reason};
 window.counterTuning={paused:()=>false};
 document.querySelector(".station-shell").dataset.paired="true";
 el("stationWorkspace").dataset.page="capture";
 for(const e of document.querySelectorAll("[data-screen]"))e.hidden=!e.dataset.screen.includes("capture");
 el("pairingIntro").hidden=true;
 for(const id of ["directionShortcut","ledgerState","message"])el(id).hidden=false;
 for(const id of ["message","startHint","ledgerError"])el(id).textContent=reason;
 el("status").textContent=el("startTitle").textContent="方向確認待ち";
 el("stationCountLabel").textContent="この端末";el("stationCountMode").textContent="本番";
 el("ledgerState").textContent="本番 · 入口 · 通信 正常 · 同期 オンライン · 未同期 0件";
 el("startButton").disabled=false;el("stationCount").textContent="1234";el("venueCount").textContent="1024";
 document.querySelector("[data-side=in]").setAttribute("aria-pressed","true");
});
await p.addScriptTag({content:read("camera-ui.mjs").replace(/^import .*;/,"const setupSharing=()=>{};")});
await p.evaluate(()=>document.fonts.ready);
let errors=[];
for(const [width,height] of [[1080,724],[1024,686],[768,1024],[390,844],[320,568],[844,390],[667,375]]){
 await p.setViewportSize({width,height});
 for(const long of [false,true]){
 await p.evaluate(long=>{document.getElementById("status").textContent=long?"入口・出口が変更されました。認識調整で通過方向を確認してください。":"方向確認待ち"},long);
 const result=await p.evaluate(()=>{
 let problems=[];
 const elements=["#status",".switcher",".camera-tools","#directionShortcut",".count-card","#startButton","#ledgerState"];
 for(const [i,s] of elements.entries()){
 const e=document.querySelector(s),a=e.getBoundingClientRect();
 if(!a.width||e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1||a.top<0||a.right>innerWidth+1||a.bottom>innerHeight+1)problems.push(s+" bounds "+[a.x,a.y,a.width,a.height,e.scrollWidth,e.scrollHeight]);
 for(const s2 of elements.slice(i+1)){
 const b=document.querySelector(s2).getBoundingClientRect();
 if(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top)problems.push(s+" overlap "+s2);
 }}
 for(const s of ["#status",".switcher",".switcher [aria-pressed=true]","#tune","#directionShortcut",".count-card","#startButton","#ledgerState"]){
 const color=getComputedStyle(document.querySelector(s)).backgroundColor;
 if(!color.startsWith("rgba")||color.endsWith(", 0)"))problems.push(s+" "+color)
 }
 if(document.querySelector("#ledgerError").getBoundingClientRect().width)problems.push("duplicate");
 return problems;
 });
 console.log("GLASS",width,long,JSON.stringify(result));errors.push(...result);
 if(!long&&[1080,320,667].includes(width)){
 const img=(await p.screenshot({type:"jpeg",quality:80})).toString("base64");
 for(let i=0;i<img.length;i+=3000)console.log("SHOT"+width+"="+img.slice(i,i+3000));
 }
 }}
 assert.equal(errors.length,0);
}finally{await b.close()}