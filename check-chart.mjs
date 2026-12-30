import {chromium} from "playwright-core";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {useId} from "react";
import {occupancyPath} from "./management-app/src/occupancyPath";
${readFileSync("management-app/src/Workspace.tsx","utf8").split("type VisitPoint=")[1].split("export function Home")[0].replace(/^.*?;/,"").slice(0).split("function MiniTrend").map((s,i)=>i?"function MiniTrend"+s:"").join("")}
import {Trend} from "./management-app/src/Trend";
const lines=["A","B","平均"].map((name,i)=>({name,color:["#0756d9","#ba4b07","#753bb7"][i],dashed:i===2,points:Array.from({length:61},(_,k)=>({at:k*60000,occupancy:1000+(k%10)*30+(k%3)*i}))}));
const rows=[{at:1500000,occupancy:1},{at:1500100,occupancy:2}];
const points=[{at:0,occupancy:0},...rows,{at:6060000,occupancy:2}];
createRoot(document.querySelector("main")).render(<><div id="compare"><Trend lines={lines} from={0} to={3600000}/></div>
<div id="actual"><Trend lines={[{actual:true,name:"滞在人数",points}]} from={0} to={6060000}/><MiniTrend rows={rows} start={0} end={6060000}/></div></>);`},jsx:"automatic",bundle:true,write:false});
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
for(const width of [320,390,1024]){
const p=await b.newPage({viewport:{width,height:760}});
await p.setContent('<main id="cm-content"></main>');
for(const f of ["counter-management","counter-workspace","luxnora/visual","festival","luxnora/chat"])await p.addStyleTag({content:readFileSync("management-app/src/"+f+".css","utf8")});
await p.addScriptTag({content:result.outputFiles[0].text});
const chart=p.locator("#compare .trend-open");await chart.waitFor();
await p.locator(".trend > .trend-key button").nth(1).click();
assert.equal(await chart.locator("g:last-of-type path").last().getAttribute("stroke"),"#ba4b07");
await chart.click();
await p.locator("#compare dialog").getByText("＋",{exact:true}).click();
await p.locator("#compare dialog .trend-key button").last().click();
assert.equal(await p.locator("#compare dialog .trend-plot").getAttribute("data-lux-end"),"2700000");
for(const sel of ["#compare dialog","#compare .trend-open"]){
const rows=await p.locator(sel+" .trend-plot").evaluate(el=>{
const box=el.getBoundingClientRect();
const spans=[...el.querySelectorAll("span")].map(e=>e.getBoundingClientRect()).filter(r=>r.width);
return [Math.max(...spans.slice(0,5).map((r,i)=>Math.abs(r.y+r.height/2-box.y-box.height*(.9-.2*i)))),Math.min(...spans.map(r=>r.left)),Math.max(...spans.map(r=>r.right)),spans.length];
});
console.log("CHART",width,sel,rows);
assert(rows[0]<1 && rows[1]>=0 && rows[2]<=width);
}
await p.locator("#compare dialog").getByText("閉じる").click();
for(const sel of ["#actual .trend-open g path:last-child","#actual .home-trend path:last-of-type"]){
 const d=await p.locator(sel).getAttribute("d");
 console.log("CHART",width,sel,d);
 assert.equal((d.match(/C/g)||[]).length,1);
 assert(!/NaN|Infinity|L/.test(d));
 assert.match(d,/^M[24] (54|90) H[2-3]/);
}
await p.locator("#actual .trend-open").click();
await p.locator("#actual dialog").getByText("＋",{exact:true}).click();
const zoom=await p.locator("#actual dialog g path:last-child").getAttribute("d");
assert(!zoom.includes("C"));
await p.close();
}
}finally{await b.close()}