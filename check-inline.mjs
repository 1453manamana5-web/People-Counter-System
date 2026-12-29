import {build} from "esbuild";
import {chromium} from "playwright-core";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const result=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
import {createRoot} from "react-dom/client";
import {ChatWorkspace} from "./management-app/src/luxnora/ChatWorkspace";
createRoot(document.querySelector("main")).render(<ChatWorkspace renderTool={(r,open)=><div data-action={r.tool} style={{height:660}}><button onClick={()=>open({tool:"alerts"})}>続き</button></div>} onToolChange={()=>{}} operator="tester" admin controls={{}} evidence={{now:Date.now(),scope:"demo",mode:"test"}} screen={{page:"home",tab:0,requests:0,hasEvent:false}}/>);
`},bundle:true,jsx:"automatic",write:false,plugins:[{name:"mock",setup(b){
 b.onResolve({filter:/firebaseConfig|luxnoraEndpoint/},a=>({path:a.path,namespace:"mock"}));b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:'export const luxnoraOrigin="https://test.invalid",counterAuth=()=>({})'}));
}}]});
const b=await chromium.launch({executablePath:"/usr/bin/google-chrome"});
try{
for(const width of [320,390,1240]){
const p=await b.newPage({viewport:{width,height:760}});p.setDefaultTimeout(5000);
p.on("pageerror",e=>console.log("INLINE error",e.message));
await p.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<div class="cm-shell"><div class="cm-main"><main id="cm-content" data-chat></main></div></div>'}));
await p.goto("https://test.invalid/");
for(const f of ["counter-management","counter-workspace","luxnora/visual","festival","luxnora/chat"])await p.addStyleTag({content:readFileSync("management-app/src/"+f+".css","utf8")});
await p.addScriptTag({content:result.outputFiles[0].text});
const field=p.locator(".lx-entry textarea"),send=p.locator(".lux-send"),card=p.locator(".lx-thread-log .lux-turn .lx-feature");
await field.waitFor();
const h=(await field.boundingBox()).height;
await field.fill("a\nb\nc");assert((await field.boundingBox()).height>h);
for(const [q,tool] of [["承認待ちを見せて","requests"],["入口の映像を見せて","in"]]){
 await field.fill(q);await send.click();await card.locator("[data-action="+tool+"]").waitFor();
 const bb=await card.boundingBox(),input=await field.boundingBox();
 console.log("INLINE",width,tool,bb.y,input.y,input.height);
 assert(bb.y>0&&bb.y<input.y&&input.y+input.height<760&&input.height<=h+1&&bb.x>=0&&bb.x+bb.width<=width+1);
}
await card.getByText("続き").click();await card.locator("[data-action=alerts]").waitFor();
await card.getByLabel("表示を閉じる").click();
await p.locator(".lux-turn").first().locator("button").click();
await card.locator("[data-action=requests]").waitFor();
await p.locator(".lx-top .lx-mobile:visible,.lx-history-top .lx-new:visible").last().click();
await p.locator(".lx-greeting").waitFor();
assert.equal(await card.count(),0);
await p.locator(".lx-add-tool").click();await p.locator(".lx-catalog").waitFor();
await p.close();
}
}finally{await b.close()}
