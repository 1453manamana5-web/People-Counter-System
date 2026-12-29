import {chromium} from "playwright-core";
import {build} from "esbuild";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {Trend} from "./management-app/src/Trend";
const lines=["A","B","平均"].map((name,i)=>({name,color:["#0756d9","#ba4b07","#753bb7"][i],dashed:i===2,points:Array.from({length:61},(_,k)=>({at:k*60000,occupancy:1000+(k%10)*30+(k%3)*i}))}));
createRoot(document.querySelector("main")).render(<Trend lines={lines} from={0} to={3600000}/>);`},jsx:"automatic",bundle:true,write:false});
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
for(const width of [320,390,1024]){
const p=await b.newPage({viewport:{width,height:760}});
await p.setContent('<main id="cm-content"></main>');
for(const f of ["counter-management","counter-workspace","luxnora/visual","festival","luxnora/chat"])await p.addStyleTag({content:readFileSync("management-app/src/"+f+".css","utf8")});
await p.addScriptTag({content:result.outputFiles[0].text});
const chart=p.locator(".trend-open");await chart.waitFor();
await p.locator(".trend > .trend-key button").nth(1).click();
assert.equal(await chart.locator("g:last-of-type polyline").last().getAttribute("stroke"),"#ba4b07");
await chart.click();
await p.locator("dialog").getByText("＋",{exact:true}).click();
await p.locator("dialog .trend-key button").last().click();
assert.equal(await p.locator("dialog .trend-plot").getAttribute("data-lux-end"),"2700000");
for(const sel of ["dialog",".trend-open"]){
const rows=await p.locator(sel+" .trend-plot").evaluate(el=>{
const box=el.getBoundingClientRect();
const spans=[...el.querySelectorAll("span")].map(e=>e.getBoundingClientRect()).filter(r=>r.width);
return [Math.max(...spans.slice(0,5).map((r,i)=>Math.abs(r.y+r.height/2-box.y-box.height*(.9-.2*i)))),Math.min(...spans.map(r=>r.left)),Math.max(...spans.map(r=>r.right)),spans.length];
});
console.log("CHART",width,sel,rows);
assert(rows[0]<1 && rows[1]>=0 && rows[2]<=width);
}
await p.close();
}
}finally{await b.close()}