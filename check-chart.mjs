import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
const src=readFileSync("management-app/src/Workspace.tsx","utf8");
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {useId} from 'react';
import {createRoot} from 'react-dom/client';
import {Trend} from "./management-app/src/Trend";
import {occupancyPath} from "./management-app/src/occupancyPath";
${src.slice(src.indexOf("const fmt="),src.indexOf("function useManagerDirectory"))}
const opened=Date.parse("2026-12-30T09:00:00+09:00"),now=opened+120*60000;
let entries=0,exits=0,area=0,occupancy=0,last=opened;
const timeline=[],hours=[0,1].map(h=>({at:opened+h*3600000,entries:0,exits:0}));
for(const [m,n] of [[6,2],[12,6],[19,9],[25,13],[33,16],[42,13],[46,9],[54,7],[63,10],[68,14],[75,18],[82,24],[91,20],[94,17],[99,13],[105,11],[113,14]]){
 const at=opened+m*60000;
 const sign=Math.sign(n-occupancy);
 while(n!==occupancy){
   const t=at+Math.abs(n-occupancy)*-2400;
   area+=(t-last)*occupancy;last=t;
   const bin=hours[m<60?0:1];
   if(sign>0){entries++;bin.entries++}else{exits++;bin.exits++}
   occupancy+=sign;timeline.push({at:t,occupancy});
 }
}
area+=(now-last)*occupancy;
const peak=timeline.find(p=>p.occupancy===24);
const evidence={analysis:{entries,exits,occupancy,area,timeline,hours,issues:[]},config:{opened},now,stations:["in","out"].map(role=>({role,camera:true,ai:true,lastSeen:now,status:"approved",mode:"test"})),mode:"test",current:true,prediction:[]};
console.log("sample",entries,exits,occupancy,peak.occupancy,Math.round(area/(now-opened)));
createRoot(document.querySelector("main")).render(<><div id="home" className="cm-detail-surface cm-home-surface"><Home evidence={evidence} peak={peak} requests={0} connected/></div><div id="data" className="cm-detail-surface"><Summary evidence={evidence}/></div></>);
`},jsx:"automatic",bundle:true,write:false});
const browser=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
const page=await browser.newPage({viewport:{width:920,height:810},timezoneId:'Asia/Tokyo',locale:'ja-JP',deviceScaleFactor:1.5});
page.on("console",m=>console.log("CHART",m.text().slice(0,130)));
page.on("pageerror",m=>console.log("CHART",m.message));
await page.setContent('<meta charset="utf-8"><div class="cm-shell"><div class="cm-main"><main id="cm-content"></main></div></div>');
for(const f of ["counter-management","counter-workspace","luxnora/visual","festival","luxnora/chat"])await page.addStyleTag({content:readFileSync("management-app/src/"+f+".css","utf8")});
for(const weight of [400,700]){
const dir="node_modules/@fontsource/noto-sans-jp/";
const css=readFileSync(dir+weight+".css","utf8").replace(/url\((?:['"])?\.\/files\/([^'")]+)['"]?\)/g,(_,f)=>'url(data:font/woff2;base64,'+readFileSync(dir+"files/"+f).toString("base64")+')');
await page.addStyleTag({content:css});
}
await page.addStyleTag({content:'body,button,main,main *{font-family:"Noto Sans JP",sans-serif!important}'});
await page.addScriptTag({content:result.outputFiles[0].text});
await page.locator(".trend-open").waitFor();
await page.evaluate(()=>document.fonts.ready);
for(const [key,sel] of [["home",".festival-home"],["data","#data .trend"]]){
 const start=await page.locator(key==="home"?sel:".totals.four").boundingBox(),end=await page.locator(sel).boundingBox();
 const png=await page.screenshot({clip:{x:0,y:start.y-12,width:920,height:end.y+end.height-start.y+30}});
 const b64=png.toString("base64");
 console.log("CHART",key,b64.length);
 for(let i=0;i<b64.length;i+=3000)console.log("GRAPH"+key+i+"="+b64.slice(i,i+3000));
}
}finally{await browser.close()}
